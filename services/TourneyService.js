const db = require('../config/database');
const WebSocketService = require('./WebSocketService');
const logger = require('../utils/Logger');
const HeistMessages = require('./HeistMessages');

class TourneyService {
  constructor() {
    // Faction names
    this.TEAM_NAMES = {
      1: 'Delta Syndicate', // Delta Syndicate
      2: 'Sigma Collective', // Sigma Collective
      3: 'Zeta Enclave' // Zeta Enclave
    };
    
    // Variables/state
    this.diamondHolder = null; // Track current Diamond Holder
    this.lastHolder = null; // Track last Diamond Holder for cooldown checks
    this.isActive = false; // Track if the event is active
    this.lastPasser = null; // Track who passed it last

    // Queueing
    this.queue = Promise.resolve();
    this.queueList = [];

    // Rolls
    this.stealRates = {
      drop: 5,
      success: 50,
      fail: 45
    }

    // Contraband
    this.contraBandRates = {
      lupin: 20,
      smokescreen: 20,
      insurance: 20,
      flashpoint: 20,
      intel: 10,
      firewall: 10
    };
  }

  // Enqueue action
  enqueue(name, fn) {
    this.queueList.push(name);
    logger.info(`Current Queue: ${this.queueList.join(' > ')}`);

    const run = this.queue.then(() => fn()); // wait turn, run once

    this.queue = run
      .catch(err => logger.error(`Queue error in ${name}: ${err.message}`))
      .finally(() => {
        this.queueList.shift();
        if (this.queueList.length > 0) {
          logger.info(`Queue: ${this.queueList.join(' > ')}`);
        } else {
          logger.info(`Queue: empty`);
        }
      });
    return this.queue;
  }

  /**
   * Register user to a team (auto-balanced)
   */
  async registerUser(userId, userName) {
    // Check if already registered
    const existing = await db.executeOne(
      'SELECT team_number, points FROM tbl_tourney WHERE user_id = ?',
      [userId]
    );

    if (existing) {
      const message = this.getRandomMessage('TOURNEY_STATUS_MESSAGES', userName, this.TEAM_NAMES[existing.team_number], existing.points);
      return {
        success: false,
        team_number: existing.team_number,
        team_name: this.TEAM_NAMES[existing.team_number],
        message: message
      };
    }

    // // Get team counts for balancing
    // const teamCounts = await db.execute(`
    //   SELECT t.team_number, COUNT(m.user_id) AS count
    //   FROM (
    //     SELECT 1 AS team_number UNION ALL
    //     SELECT 2 UNION ALL
    //     SELECT 3
    //   ) AS t
    //   LEFT JOIN tbl_tourney m ON t.team_number = m.team_number
    //   GROUP BY t.team_number
    // `);

    // // Find teams with minimum members
    // const minCount = Math.min(...teamCounts.map(t => t.count));
    // const availableTeams = teamCounts
    //   .filter(t => t.count === minCount)
    //   .map(t => t.team_number);

    // // Random selection from available teams
    // const selectedTeam = availableTeams[Math.floor(Math.random() * availableTeams.length)];

    // // Register user
    // await db.execute(
    //   'INSERT INTO tbl_tourney(user_id, team_number) VALUES (?, ?)',
    //   [userId, selectedTeam]
    // );

    // // Issue faction nameplate
    // const teamNameplateIds = { 1: 33, 2: 34, 3: 35 }; // Delta Syndicate, Sigma Collective, Zeta Enclave
    // const NameplateService = require('./NameplateService');
    // await NameplateService.addNameplateToUser(userId, teamNameplateIds[selectedTeam]);

    return {
      success: true,
      message: this.getRandomMessage('TOURNEY_NOT_REGISTERED_MESSAGES', userName)
      //team_number: selectedTeam,
      //team_name: this.TEAM_NAMES[selectedTeam],
      //message: this.getRandomMessage('REGISTER_MESSAGES', userName, this.TEAM_NAMES[selectedTeam])
      //message: this.getRegisterMessage(userName, this.TEAM_NAMES[selectedTeam])
    };
  }

  // /**
  //  * getRegisterMessage
  //  */
  // getRegisterMessage(username, factionName) {
  //   const template = this.REGISTER_MESSAGES[Math.floor(Math.random() * this.REGISTER_MESSAGES.length)];
  //   return template(username, factionName);
  // }


  /**
   * Get user's faction info
   */
  async getUserFaction(userName) {
    const row = await db.executeOne(
      'SELECT * FROM vw_tourney_roster WHERE twitch_display_name = ?',
      [userName]
    );

    if (!row) {
      return {
        success: false,
        reason: 'not_registered', // covers both "doesn't exist" and "exists but not registered" since the view only returns rows for users with a tbl_tourney entry
        user_id: null,
        user_name: userName,
        team_number: null,
        team_name: null
      };
    }

    return {
      success: true,
      user_id: row.user_id,
      user_name: userName,
      team_number: row.team_number,
      team_name: this.TEAM_NAMES[row.team_number],
      points: row.points
    };
  }

  /**
   * Award points to user's team
   */
  async awardPoints(userName, points, details = '', broadcastName = 'SCORE_UPDATE') {
    const faction = await this.getUserFaction(userName);

    //logger.info(`awardPoints(): ${userName} [+${points}]`);

    if (!faction.success) {
      return {
        success: false,
        message: faction.message
      };
    }    

    // Award points   
    await db.execute(
      'UPDATE tbl_tourney SET points = points + ?, last_update = CURRENT_TIMESTAMP WHERE user_id = ?',
      [points, faction.user_id]
    );

    // Log score
    await this.logScore(userName, points, details, true);

    // Broadcast update
    WebSocketService.broadcast({ type: broadcastName });
    logger.info(`WebSocket broadcast: ${broadcastName}`);

    logger.info(`Awarded ${points} points to team ${faction.team_name} for user ${userName} (${details})`);

    return {
      success: true,
      team_number: faction.team_number,
      team_name: faction.team_name,
      points: points,
      message: `+${points} points for ${faction.team_name}!`
    };
  }

  /**
   * Get tournament scoreboard
   */
  async getScoreboard() {
    // Get team totals
    const totals = await db.execute(`
      SELECT team_number, SUM(points) AS total_points
      FROM tbl_tourney
      GROUP BY team_number
      ORDER BY team_number
    `);

    // Get MVPs (highest scorer per team)
    const mvps = await db.execute(`
      SELECT 
        t1.team_number,
        u.twitch_display_name AS mvp,
        t1.points AS mvp_points
      FROM tbl_tourney t1
      JOIN tbl_users u ON t1.user_id = u.id
      WHERE (t1.user_id, t1.team_number) IN (
        SELECT t2.user_id, t2.team_number
        FROM tbl_tourney t2
        WHERE NOT EXISTS (
          SELECT 1 FROM tbl_tourney t3
          WHERE t3.team_number = t2.team_number
          AND (
            t3.points > t2.points OR
            (t3.points = t2.points AND t3.last_update > t2.last_update)
          )
        )
      )
      ORDER BY t1.team_number
    `);

    // Combine results
    const scores = totals.map(team => {
      const mvpInfo = mvps.find(m => m.team_number === team.team_number);
      return {
        team_number: team.team_number,
        team_name: this.TEAM_NAMES[team.team_number],
        total_points: team.total_points || 0,
        mvp: mvpInfo?.mvp || null,
        mvp_points: mvpInfo?.mvp_points || null
      };
    });
    

    return {
      scores
    };
  }

  /**
   * Get members list and scores
   */
  async getMembersScore() {
    const user_scores = await db.execute(`SELECT
          t.team_number,
          u.twitch_display_name,
          t.points
      FROM tbl_tourney t
      JOIN tbl_users u
          ON u.id = t.user_id
      ORDER BY
          t.team_number,
          t.points DESC`);

    const teams = user_scores.reduce((acc, player) => {
      const team = player.team_number;

      if(!acc[team]) {
        acc[team] = [];
      }
      acc[team].push({
        name: player.twitch_display_name,
        points: player.points
      });

      return acc;
    }, {});

    const result = Object.entries(teams).map(([teamNumber, players]) => ({
      teamNumber: Number(teamNumber),
      players
    }));

    return result;
  }

  /**
   * Log tournament score activity
   */
  async logScore(source, points, details, hasCooldown = true) {
    await db.execute(
      'INSERT INTO tbl_tourney_log(source, points, details, has_cooldown) VALUES(?,?,?,?)',
      [source, points, details, hasCooldown ? 1 : 0]
    );
  }

  /* HEIST EVENT METHODS */

  /**
   * Initialize/reset heist event state
   */
  async initDiamondHeist() {
    this.diamondHolder = null;
    this.lastHolder = null;
    this.lastPasser = null;
    this.isActive = false;
    await this.clearActiveItem(); // reset all items
    logger.info('The Black Diamond Heist event has begun!');    
  }

  /** 
   * Drop the diamond
   * Sources: 'timer' | 'fumble' | 'flashpoint'
   */
  async dropDiamond(stealUser = null, source = 'timer') {
    let message;
    this.isActive = true;

    // First drop - no holder yet
    if(!this.diamondHolder) {
      message = this.getRandomMessage('INITIAL_DROP_MESSAGES');
      WebSocketService.broadcast({ type: 'HEIST_START', message });
      return {
        intercepted: false, message, newHolder: null
      };
    }

    // Check Insurance - Flashpoint bypass
    if(source !== 'flashpoint') {
      logger.debug('Insurance check - non-Flashpoint')
      const factionId = this.diamondHolder.factionId;
      logger.debug(`factionID: ${factionId}`);
      const insuredUser = await this.getFactionActiveItemHolder(factionId, 'insurance1');
      logger.debug(`insuredUser: ${JSON.stringify(insuredUser)}`);

      if(insuredUser) {
        // Pick a random teammate except the holder
        const newHolder = await db.executeOne(
          'SELECT * FROM vw_tourney_roster WHERE team_number = ? AND user_id != ? ORDER BY RAND() LIMIT 1',
          [factionId, this.diamondHolder.userId]
        );

        if(newHolder) {
          await this.clearActiveItem(insuredUser.twitch_display_name);

          this.lastHolder = this.diamondHolder;
          this.diamondHolder = {
            twitchId: newHolder.twitch_id,
            displayName: newHolder.twitch_display_name,
            avatar: newHolder.twitch_avatar,
            faction: this.TEAM_NAMES[newHolder.team_number],
            factionId: newHolder.team_number,
            userId: newHolder.user_id
          }
          if (source === 'fumble') {
            message = this.getRandomMessage('INSURANCE_SAVE_MESSAGES', this.lastHolder.displayName, newHolder.twitch_display_name, this.lastHolder.faction);
          } else {
            message = this.getRandomMessage('INSURANCE_TRIGGER_MESSAGES', this.diamondHolder.faction, newHolder.twitch_display_name);  
          }
          WebSocketService.broadcast({ type: 'HEIST_PASS', message });
          return {
            intercepted: true, message, newHolder: this.diamondHolder 
          }
        }
      }
    }

    if (stealUser && source !== 'flashpoint') {
      message = this.getRandomMessage('STEAL_DROP_MESSAGES', stealUser, this.diamondHolder.displayName);
    } else if(stealUser && source === 'flashpoint') {
      message = this.getRandomMessage('FLASHPOINT_TRIGGER_MESSAGES', stealUser, this.diamondHolder.displayName);
    } else {
      message = this.getRandomMessage('DROP_MESSAGES', this.diamondHolder.displayName);
    }
    WebSocketService.broadcast({ type: 'HEIST_DROP', message });
    logger.info(message);

    this.lastHolder = this.diamondHolder;
    this.diamondHolder = null;

    return { intercepted: false, message, newHolder: null };
  }

  /**
   * Retrieve diamond holder info
   */
  getDiamondHolder() {
    return this.diamondHolder;
  }

  /**
   * Issue diamond to user
   */
  async setDiamondHolder(user) {
    this.clearDiamondHolder();
    this.diamondHolder = user;
    
    logger.info(`${user.twitch_display_name} has become the Diamond Holder!`);

    return {
      success: true,
      user_name: user.twitch_display_name,
      message: `${user.twitch_display_name} has claimed the Black Diamond!`
    };
  } 

  /**
   * get random message by key with optional arguments for template functions
   */
  getRandomMessage(key, ...args) {
    // logger.debug(`Retrieving random message for key: ${key} with args: ${args}`);
    // const messages = HeistMessages[key];
    // logger.debug(`Found messages: ${messages ? messages.length : 0} for key: ${key}`);
    // if (!messages) return null;
    // const i = Math.floor(Math.random() * messages.length);
    // return messages[i](...args);
    const path = key.split('.');
    let pool = HeistMessages;

    for(const segment of path) {
      pool = pool?.[segment];
    }

    if (!pool) return null;

    const i = Math.floor(Math.random() * pool.length);
    return pool[i](...args);
  }

  /**
   * getStealRates
   */
  getStealRates() {
    return this.stealRates;
  }

  /**
   * setStealRates   */
  setStealRates(newRates = {}) {
    this.stealRates = { ...this.stealRates, ...newRates };
  }

  /**
   * Check if user is on cooldown
   */
  // async checkCooldown(userName, cooldownMinutes = 60) {
  //   const lastActivity = await db.executeOne(`
  //     SELECT TIMESTAMPDIFF(SECOND, transaction_time, NOW()) AS seconds_passed 
  //     FROM tbl_tourney_log
  //     WHERE source = ? AND has_cooldown = 1
  //     ORDER BY transaction_time DESC
  //     LIMIT 1
  //   `, [userName]);

  //   if (!lastActivity) {
  //     return { active: false };
  //   }

  //   const cooldownSeconds = cooldownMinutes * 60;
  //   const { seconds_passed } = lastActivity;

  //   if (seconds_passed >= cooldownSeconds) {
  //     return { active: false };
  //   }

  //   const remaining = cooldownSeconds - seconds_passed;
  //   const remainingMinutes = Math.floor(remaining / 60);
  //   const remainingSeconds = remaining % 60;

  //   const label = remainingMinutes >= 1
  //     ? `${remainingMinutes} minute${remainingMinutes !== 1 ? 's' : ''}`
  //     : `${remainingSeconds} second${remainingSeconds !== 1 ? 's' : ''}`;

  //   return {
  //     active: true,
  //     remaining_seconds: remaining,
  //     wait_label: label
  //   };
  // }

  /**
   * Get team standings (sorted by points)
   */
  async getStandings() {
    const scoreboard = await this.getScoreboard();
    return scoreboard.scores.sort((a, b) => b.total_points - a.total_points);
  }

  /**
   * Roll contraband item drop
   */
  rollContrabandItem() {
    const roll = Math.random() * 100;
    let cumulative = 0;

    for (const [item, rate] of Object.entries(this.contraBandRates)) {
      cumulative += rate;
      if (roll <= cumulative) {
        if(item === 'firewall') return 'firewall0';
        if(item === 'insurance') return 'insurance0'
        return item;
      }
    }

    // Fallback in case of floating point edge cases
    return 'inside_job';
  }

  /**
   * Contraband whisper message
   */
  getContrabandWhisper(itemName, userName) {
    return HeistMessages.CONTRABAND_WHISPER_MESSAGES[itemName](userName);
  }

  /**
   * Assign contraband item
   */
  async assignActiveItem(userId, itemName) {
    await db.execute(
      'UPDATE tbl_tourney SET active_item = ?, last_update = NOW() WHERE user_id = ?',
      [itemName, userId]
    );
  }

  /**
   * Retrieve a user's active contraband
   */
  async getActiveItem(userName) {
    const row = await db.executeOne(
      'SELECT active_item FROM vw_tourney_roster WHERE twitch_display_name = ?',
      [userName]
    );

    return row?.active_item || null;
  }

  /**
   * Remove a user's contraband
   * If null, removes all users' active items
   */
  async clearActiveItem(userName = null) {
    logger.debug(`clearActiveItem(${userName})`);
    if (!userName) {
      // Clear for everyone (e.g. round reset)
      await db.execute('UPDATE tbl_tourney SET active_item = NULL');
      return;
    }

    const user = await db.executeOne(
      'SELECT id FROM tbl_users WHERE twitch_display_name = ?',
      [userName]
    );

    if (!user) return;

    await db.execute(
      'UPDATE tbl_tourney SET active_item = NULL WHERE user_id = ?',
      [user.id]
    );
  }

  /**
   * Check if someone on a team has a contraband item
   */
  async getFactionActiveItemHolder(factionId, itemValue) {
    logger.debug(`getFactionActiveItemHolder(${factionId}, '${itemValue}')`)
    return await db.executeOne(
      'SELECT * FROM vw_tourney_roster WHERE team_number = ? AND active_item = ? LIMIT 1',
      [factionId, itemValue]
    );
  }
}

module.exports = new TourneyService();