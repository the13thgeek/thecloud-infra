const db = require('../config/database');
const levels = require('../data/levels.json');

class UserService {
  constructor() {
    // EXP multipliers
    this.expStandard = 1.0;
    this.expPremium = 1.15;
    this.expGlobal = 1.0;
  }

  /**
   * Calculate player level and progress from EXP
   */
  getPlayerLevel(exp) {
    let currentLevel = levels[0];
    let nextLevel = null;

    for (let i = 0; i < levels.length; i++) {
      if (exp < levels[i].exp) {
        nextLevel = levels[i];
        break;
      }
      currentLevel = levels[i];
    }

    const progressLevel = nextLevel 
      ? ((exp - currentLevel.exp) / (nextLevel.exp - currentLevel.exp)) * 100 
      : 100;

    return {
      level: currentLevel.level,
      title: currentLevel.title,
      progressLevel: Math.floor(progressLevel)
    };
  }

  /**
   * Check if user has premium status based on roles
   */
  isPremium(roles) {
    if (!roles) return false;
    const premiumRoles = ['VIP', 'Subscriber', 'Artist', 'Moderator'];
    return premiumRoles.some(role => roles.includes(role));
  }

  /**
   * Get user by local ID
   */
  async getUserById(userId) {
    const user = await db.executeOne(
      'SELECT * FROM tbl_users WHERE id = ?',
      [userId]
    );

    if (!user) return null;

    return await this.enrichUserData(user);
  }

  /**
   * Get user by Twitch display name
   */
  async getUserByDisplayName(displayName) {
    const user = await db.executeOne(
      'SELECT * FROM tbl_users WHERE twitch_display_name = ?',
      [displayName]
    );

    if (!user) return null;

    return await this.enrichUserData(user);
  }

  /**
   * Get or create user by Twitch ID
   */
  async getUserByTwitchId(twitchId, displayName, avatar = null, isPremium = null) {
    if (!twitchId || !displayName) {
      throw new Error('Invalid user data: twitchId and displayName required');
    }

    let user = await db.executeOne(
      'SELECT * FROM tbl_users WHERE twitch_id = ?',
      [twitchId]
    );

    if (user) {
      // Update existing user
      await this.updateUser(user.id, displayName, avatar, isPremium);
      user = await db.executeOne(
        'SELECT * FROM tbl_users WHERE id = ?',
        [user.id]
      );
    } else {
      // Register new user
      user = await this.registerUser(twitchId, displayName, avatar, isPremium);
    }

    return await this.enrichUserData(user, isPremium);
  }

  /**
   * Find user by Twitch ID
   */
  async findByTwitchId(twitchId) {
    if (!twitchId) return null;

    const user = await db.executeOne(
      'SELECT * FROM tbl_users WHERE twitch_id = ?',
      [twitchId]
    );

    if (!user) return null;

    return await this.enrichUserData(user);
  }

  /**
   * Register new user
   */
  async registerUser(twitchId, displayName, avatar, isPremium = false) {
    const premiumValue = isPremium ? 1 : 0;
    
    const result = await db.execute(
      'INSERT INTO tbl_users(twitch_id, twitch_display_name, twitch_avatar, is_premium) VALUES(?,?,?,?)',
      [twitchId, displayName, avatar, premiumValue]
    );

    return await db.executeOne(
      'SELECT * FROM tbl_users WHERE id = ?',
      [result.insertId]
    );
  }

  /**
   * Update existing user
   */
  async updateUser(userId, displayName, avatar = null, isPremium = null) {
    const updates = [];
    const params = [];

    // Always update display name and activity timestamp
    updates.push('twitch_display_name = ?');
    params.push(displayName);

    // Only update avatar if provided (not null/blank/undefined)
    if (avatar !== null && avatar !== undefined && avatar === '') {
      updates.push('twitch_avatar = ?');
      params.push(avatar);
    }

    // Update premium status if provided
    if (isPremium !== null) {
      updates.push('is_premium = ?');
      params.push(isPremium ? 1 : 0);
    }

    // Always update activity timestamp
    updates.push('last_activity = CURRENT_TIMESTAMP()');

    // Add userId for WHERE clause
    params.push(userId);

    const query = `UPDATE tbl_users SET ${updates.join(', ')} WHERE id = ?`;
    
    await db.execute(query, params);
  }

  /**
   * Enrich user data with equipped items, stats, achievements, etc.
   */
  async enrichUserData(user, isPremium = null) {
    const [playerLevel, nameplateData, stats, achievements, team] = await Promise.all([
      this.getPlayerLevel(user.exp),
      this.getUserNameplates(user.id, isPremium),
      this.getUserStats(user.id),
      this.getUserAchievements(user.id),
      this.getUserTeam(user.id)
    ]);

    return {
      ...user,
      level: playerLevel.level,
      title: playerLevel.title,
      level_progress: playerLevel.progressLevel,
      nameplates: nameplateData.nameplates,
      // Equipped items, structured for future expansion (e.g. equipped.badges: up to 3,
      // equipped.title: 1) alongside tbl_user_active_badges / tbl_users.active_title_id.
      equipped: {
        nameplate: nameplateData.default
      },
      stats,
      achievements,
      team
    };
  }

  /**
   * Get user's team info
   */
  async getUserTeam(userId) {
    const team = await db.executeOne(
      `SELECT team_number from tbl_tourney WHERE user_id = ?`,
      [userId]
    );
    return team ? team.team_number : null;
  }

  /**
   * Get user's nameplates
   */
  async getUserNameplates(userId, isPremium = false) {
    const nameplates = await db.execute(
      `SELECT
            np.*,
            unp.user_id,
            unp.nameplate_id,
            CASE
                WHEN u.active_nameplate_id = np.id THEN 1
                ELSE 0
            END AS is_equipped
        FROM tbl_nameplates np
        INNER JOIN tbl_user_nameplates unp
            ON np.id = unp.nameplate_id
        INNER JOIN tbl_users u
            ON u.id = unp.user_id
        WHERE unp.user_id = ?
        ORDER BY
            CASE
                WHEN LEFT(np.catalog_no, 2) IN ('GX', 'EX', 'SP') THEN 1
                WHEN LEFT(np.catalog_no, 2) IN ('RG', 'RP') THEN 2
                ELSE 3
            END,
            np.is_premium DESC,
            np.catalog_no,
            np.name;`,
      [userId]
    );

    // Issue first nameplate if user has none
    if (nameplates.length === 0) {
      const nameplateId = isPremium ? 2 : 1;
      await db.execute(
        'INSERT INTO tbl_user_nameplates(user_id, nameplate_id) VALUES(?,?)',
        [userId, nameplateId]
      );
      await db.execute(
        'UPDATE tbl_users SET active_nameplate_id = ? WHERE id = ?',
        [nameplateId, userId]
      );
      return await this.getUserNameplates(userId, isPremium);
    }

    // Handle premium nameplate for existing users
    if (isPremium) {
      const hasPremium = nameplates.some(nameplate => nameplate.nameplate_id === 2);
      if (!hasPremium) {
        await db.execute(
          'UPDATE tbl_users SET active_nameplate_id = ? WHERE id = ?',
          [2, userId]
        );
        await db.execute(
          'INSERT INTO tbl_user_nameplates(user_id, nameplate_id) VALUES(?,?)',
          [userId, 2]
        );
        return await this.getUserNameplates(userId, isPremium);
      }
    }

    const defaultNameplate = await db.executeOne(
      `SELECT np.*
        FROM tbl_nameplates np
        INNER JOIN tbl_users u
          ON u.active_nameplate_id = np.id
        WHERE u.id = ?`,
      [userId]
    );

    return { nameplates, default: defaultNameplate };
  }

  /**
   * Get user stats
   */
  async getUserStats(userId) {
    const rows = await db.execute(
      'SELECT stat_key, stat_value FROM tbl_user_stats WHERE user_id = ?',
      [userId]
    );

    const stats = {};
    rows.forEach(row => {
      stats[row.stat_key] = row.stat_value;
    });
    return stats;
  }

  /**
   * Get user achievements
   */
  async getUserAchievements(userId) {
    return await db.execute(
      `SELECT a.name AS achievement_name, a.sysname, MAX(a.tier) AS achievement_tier, 
              a.description, ua.achieved_at
       FROM tbl_user_achievements ua
       JOIN tbl_achievements a ON ua.achievement_id = a.id
       WHERE ua.user_id = ?
       GROUP BY a.sysname
       ORDER BY ua.achieved_at DESC, a.name, a.tier DESC`,
      [userId]
    );
  } 

  /**
   * Update user timestamp
   */
  async updateTimestamp(userId, field) {
    const validFields = ['last_login', 'last_checkin', 'last_activity'];
    if (!validFields.includes(field)) {
      throw new Error(`Invalid timestamp field: ${field}`);
    }

    await db.execute(
      `UPDATE tbl_users SET ${field} = CURRENT_TIMESTAMP() WHERE id = ?`,
      [userId]
    );
  }

  /**
   * Award EXP to user
   */
  async awardExp(userId, isPremium, baseExp) {
    let exp = baseExp * (isPremium ? this.expPremium : this.expStandard);
    exp *= this.expGlobal;

    await db.execute(
      'UPDATE tbl_users SET exp = exp + ? WHERE id = ?',
      [exp, userId]
    );
    await this.updateTimestamp(userId, 'last_activity');
  }

  /**
   * Update user stats
   */
  async updateStat(userId, statName, value, increment = false) {
    const query = increment
      ? 'INSERT INTO tbl_user_stats(user_id, stat_key, stat_value) VALUES(?,?,?) ON DUPLICATE KEY UPDATE stat_value = stat_value + ?'
      : 'INSERT INTO tbl_user_stats(user_id, stat_key, stat_value) VALUES(?,?,?) ON DUPLICATE KEY UPDATE stat_value = ?';

    await db.execute(query, [userId, statName, value, value]);
    await this.updateTimestamp(userId, 'last_activity');
  }

  /**
   * Check and award achievements
   */
  async checkAchievements(userId, statName) {
    const newAchievements = await db.execute(
      `SELECT a.id, a.name, a.tier
       FROM tbl_achievements a
       LEFT JOIN tbl_user_achievements ua ON a.id = ua.achievement_id AND ua.user_id = ?
       WHERE a.stat_key = ?
         AND a.threshold <= (
           SELECT stat_value FROM tbl_user_stats 
           WHERE user_id = ? AND stat_key = ?
         )
         AND ua.achievement_id IS NULL`,
      [userId, statName, userId, statName]
    );

    if (newAchievements.length === 0) return null;

    // Award achievements
    for (const ach of newAchievements) {
      await db.execute(
        'INSERT INTO tbl_user_achievements(user_id, achievement_id) VALUES(?,?)',
        [userId, ach.id]
      );
    }

    return newAchievements.map(ach => `${ach.name} ${ach.tier}`).join(', ');
  }

  /**
   * Set number of months subscribed
   */
  async setSubMonths(userId, subMonths) {
    await db.execute(
      'UPDATE tbl_users SET sub_months = ? WHERE id = ?',
      [subMonths, userId]
    );
  }

  /**
   * Get Flight Report for Twitch Username
   */
  async getFlightReport(userName) {
    const report = await db.execute(
      `SELECT 
        u.id,
        u.twitch_display_name,
        u.twitch_avatar,
        u.exp,
        u.is_premium,
        u.sub_months,
        u.reg_date,
        u.last_checkin,
        u.last_activity,
        DATEDIFF(NOW(), u.reg_date) as days_as_member,
        
        -- EXP rank and percentile
        (SELECT COUNT(*) + 1 
        FROM tbl_users 
        WHERE last_activity >= DATE_SUB(NOW(), INTERVAL 4 WEEK)
          AND exp > u.exp) as exp_rank,
        
        ROUND(
            ((SELECT COUNT(*) 
              FROM tbl_users 
              WHERE last_activity >= DATE_SUB(NOW(), INTERVAL 4 WEEK)
                AND exp > u.exp) / 
            (SELECT COUNT(DISTINCT id) 
              FROM tbl_users 
              WHERE last_activity >= DATE_SUB(NOW(), INTERVAL 4 WEEK))) * 100,
            1
        ) as exp_percentile,
        
        -- Total active users for context
        (SELECT COUNT(DISTINCT id) 
        FROM tbl_users 
        WHERE last_activity >= DATE_SUB(NOW(), INTERVAL 4 WEEK)) as total_active_users,
        
        -- Stats from stats table (with COALESCE for 0 instead of NULL)
        COALESCE(MAX(CASE WHEN s.stat_key = 'checkin_count' THEN s.stat_value END), 0) as checkins,
        COALESCE(MAX(CASE WHEN s.stat_key = 'points_spend' THEN s.stat_value END), 0) as points_spent,
        COALESCE(MAX(CASE WHEN s.stat_key = 'redeems_count' THEN s.stat_value END), 0) as total_redeems,
        COALESCE(MAX(CASE WHEN s.stat_key = 'card_gacha_pulls' THEN s.stat_value END), 0) as gacha_pulls,
        COALESCE(MAX(CASE WHEN s.stat_key = 'card_gacha_pulls_success' THEN s.stat_value END), 0) as gacha_success,
        COALESCE(MAX(CASE WHEN s.stat_key = 'fortune_cookie' THEN s.stat_value END), 0) as fortune_cookies,
        COALESCE(MAX(CASE WHEN s.stat_key = 'bonks_redeem' THEN s.stat_value END), 0) as bonks,
        COALESCE(MAX(CASE WHEN s.stat_key = 'song_requests' THEN s.stat_value END), 0) as song_requests,
        COALESCE(MAX(CASE WHEN s.stat_key = 'incoming_raid' THEN s.stat_value END), 0) as raids_brought,
        COALESCE(MAX(CASE WHEN s.stat_key = 'bean_redeems' THEN s.stat_value END), 0) as beans,
        
        -- Check-ins percentile
        ROUND(
            ((SELECT COUNT(*) 
              FROM tbl_user_stats s2
              JOIN tbl_users u2 ON s2.user_id = u2.id
              WHERE s2.stat_key = 'checkin_count'
                AND u2.last_activity >= DATE_SUB(NOW(), INTERVAL 4 WEEK)
                AND s2.stat_value > COALESCE(MAX(CASE WHEN s.stat_key = 'checkin_count' THEN s.stat_value END), 0)) / 
            NULLIF((SELECT COUNT(DISTINCT s3.user_id) 
              FROM tbl_user_stats s3
              JOIN tbl_users u3 ON s3.user_id = u3.id
              WHERE s3.stat_key = 'checkin_count'
                AND u3.last_activity >= DATE_SUB(NOW(), INTERVAL 4 WEEK)), 0)) * 100,
            1
        ) as checkins_percentile,
        
        -- Points spent percentile
        ROUND(
            ((SELECT COUNT(*) 
              FROM tbl_user_stats s2
              JOIN tbl_users u2 ON s2.user_id = u2.id
              WHERE s2.stat_key = 'points_spend'
                AND u2.last_activity >= DATE_SUB(NOW(), INTERVAL 4 WEEK)
                AND s2.stat_value > COALESCE(MAX(CASE WHEN s.stat_key = 'points_spend' THEN s.stat_value END), 0)) / 
            NULLIF((SELECT COUNT(DISTINCT s3.user_id) 
              FROM tbl_user_stats s3
              JOIN tbl_users u3 ON s3.user_id = u3.id
              WHERE s3.stat_key = 'points_spend'
                AND u3.last_activity >= DATE_SUB(NOW(), INTERVAL 4 WEEK)), 0)) * 100,
            1
        ) as points_percentile,
        
        -- Redeems percentile
        ROUND(
            ((SELECT COUNT(*) 
              FROM tbl_user_stats s2
              JOIN tbl_users u2 ON s2.user_id = u2.id
              WHERE s2.stat_key = 'redeems_count'
                AND u2.last_activity >= DATE_SUB(NOW(), INTERVAL 4 WEEK)
                AND s2.stat_value > COALESCE(MAX(CASE WHEN s.stat_key = 'redeems_count' THEN s.stat_value END), 0)) / 
            NULLIF((SELECT COUNT(DISTINCT s3.user_id) 
              FROM tbl_user_stats s3
              JOIN tbl_users u3 ON s3.user_id = u3.id
              WHERE s3.stat_key = 'redeems_count'
                AND u3.last_activity >= DATE_SUB(NOW(), INTERVAL 4 WEEK)), 0)) * 100,
            1
        ) as redeems_percentile,
        
        -- Chaos score (destructive redeems + bean redeems!)
        COALESCE(MAX(CASE WHEN s.stat_key = 'shutdown_pc' THEN s.stat_value END), 0) +
        COALESCE(MAX(CASE WHEN s.stat_key = 'bonks_redeem' THEN s.stat_value END), 0) +
        COALESCE(MAX(CASE WHEN s.stat_key = 'ghost_calls' THEN s.stat_value END), 0) +
        COALESCE(MAX(CASE WHEN s.stat_key = 'bean_redeems' THEN s.stat_value END), 0) as chaos_score,
        
        -- Helper score (helpful redeems + incoming raids)
        COALESCE(MAX(CASE WHEN s.stat_key = 'hydrate_redeem' THEN s.stat_value END), 0) +
        COALESCE(MAX(CASE WHEN s.stat_key = 'incoming_raid' THEN s.stat_value END), 0) as helper_score,
        
        -- Gacha success rate
        ROUND(
            (COALESCE(MAX(CASE WHEN s.stat_key = 'card_gacha_pulls_success' THEN s.stat_value END), 0) * 100.0) / 
            NULLIF(COALESCE(MAX(CASE WHEN s.stat_key = 'card_gacha_pulls' THEN s.stat_value END), 0), 0), 
            1
        ) as gacha_success_rate

      FROM tbl_users u
      LEFT JOIN tbl_user_stats s ON u.id = s.user_id
      WHERE u.twitch_display_name = ?
      GROUP BY u.id;`,[userName]);

    if(report.length === 0) return null;

    return report;
  }

}

module.exports = new UserService();