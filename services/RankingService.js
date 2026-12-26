const db = require('../config/database');
const UserService = require('./UserService');

class RankingService {
  constructor() {
    this.TEAM_NAMES = { 1: 'Delta Syndicate', 2: 'Sigma Collective', 3: 'Zeta Enclave' };
  }

  /**
   * Get rankings based on type
   */
  async getRanking(rankType, limit = 5) {
    const parsed = Math.floor(Number(limit));
    const safe = Number.isFinite(parsed) ? parsed : 5;
    const safeLimit = Math.min(10, Math.max(1, safe));

    const queries = {
      exp: `
        SELECT u.id, u.twitch_display_name, u.twitch_avatar, u.exp, 
               u.is_premium, u.exp as 'value', u.sub_months, 
               n.sysname, n.name AS active_nameplate
        FROM tbl_users u
        JOIN tbl_nameplates n ON u.active_nameplate_id = n.id
        WHERE u.id NOT IN (1,2) 
          AND u.last_activity >= DATE_SUB(CURDATE(), INTERVAL 2 MONTH)
        ORDER BY u.exp DESC 
        LIMIT ${safeLimit}`,

      spender: `
        SELECT u.id, u.twitch_display_name, u.twitch_avatar, u.exp, 
               u.is_premium, u.sub_months, s.stat_value AS 'value'
        FROM tbl_users u
        JOIN tbl_user_stats s ON u.id = s.user_id
        WHERE s.stat_key = 'points_spend' AND u.id NOT IN (1,2)
        ORDER BY s.stat_value DESC 
        LIMIT ${safeLimit}`,

      redeems: `
        SELECT u.id, u.twitch_display_name, u.twitch_avatar, u.exp,
               u.is_premium, u.sub_months, s.stat_value AS 'value'
        FROM tbl_users u
        JOIN tbl_user_stats s ON u.id = s.user_id
        WHERE s.stat_key = 'redeems_count' AND u.id NOT IN (1,2)
        ORDER BY s.stat_value DESC 
        LIMIT ${safeLimit}`,

      checkins_last: `
        SELECT u.id, u.twitch_display_name, u.twitch_avatar, u.exp, 
               u.is_premium, u.sub_months, u.last_checkin AS 'value',
               n.sysname, n.name AS active_nameplate
        FROM tbl_users u
        JOIN tbl_nameplates n ON u.active_nameplate_id = n.id
        WHERE u.id NOT IN (1,2)
        ORDER BY u.last_checkin DESC 
        LIMIT ${safeLimit}`,

      checkins: `
        SELECT u.id, u.twitch_display_name, u.twitch_avatar, u.exp,
               u.is_premium, u.sub_months, s.stat_value AS 'value'
        FROM tbl_users u
        JOIN tbl_user_stats s ON u.id = s.user_id
        WHERE s.stat_key = 'checkin_count' AND u.id NOT IN (1,2)
        ORDER BY s.stat_value DESC 
        LIMIT ${safeLimit}`,

      achievements: `
        SELECT u.id, u.twitch_avatar, u.twitch_display_name, u.exp,
               u.is_premium, u.sub_months, a.name as 'ach_name', 
               a.tier, a.sysname as 'ach_sysname', ua.achieved_at
        FROM tbl_user_achievements ua
        JOIN tbl_users u ON ua.user_id = u.id
        JOIN tbl_achievements a ON ua.achievement_id = a.id
        WHERE u.id NOT IN (1,2)
        ORDER BY ua.achieved_at DESC 
        LIMIT ${safeLimit}`
    };

    const query = queries[rankType];
    if (!query) {
      throw new Error(`Invalid rank type: ${rankType}`);
    }

    const results = await db.execute(query, []);

    // Enrich with level and team data
    return await Promise.all(results.map(async (user) => {
      const playerData = UserService.getPlayerLevel(user.exp);
      const teamData = await db.executeOne(
        'SELECT team_number FROM tbl_tourney WHERE user_id = ? LIMIT 1',
        [user.id]
      );

      return {
        ...user,
        level: playerData.level,
        title: playerData.title,
        level_progress: playerData.progressLevel,
        //team: teamData ? this.TEAM_NAMES[teamData.team_number] : null
        team: teamData ? teamData.team_number : null
      };
    }));
  }
}

module.exports = new RankingService();