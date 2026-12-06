const jwt = require('jsonwebtoken');
const { ResponseHandler } = require('../utils/ResponseHandler');
const logger = require('../utils/Logger');

const secret = Buffer.from(process.env.TWITCH_EXT_SECRET || '', 'base64');

if (!process.env.TWITCH_EXT_SECRET) {
  logger.error('TWITCH_EXT_SECRET is not set; all /theconsole requests will be rejected');
}

module.exports = function twitchExtAuth(req, res, next) {
  if (secret.length === 0) return ResponseHandler.error(res, 'Extension auth not configured', 503);
    const token = req.headers.authorization?.replace(/^Bearer /, '');

  if (!token) {
    logger.warn('Extension request without token', { path: req.path, ip: req.ip });
    return ResponseHandler.unauthorized(res);
  }

  try {
    const claims = jwt.verify(token, secret, { algorithms: ['HS256'] });

    if (!claims.user_id) {
      // Expected for viewers who haven't shared their identity yet
      logger.info('Extension request without shared identity', { path: req.path });
      return ResponseHandler.error(res, 'Identity not shared', 403);
    }    

    req.twitch = { userId: claims.user_id, role: claims.role, channelId: claims.channel_id };
    next();
  } catch (error) {
    logger.warn('Extension JWT rejected', {
      reason: error.message,   // e.g. "invalid signature", "jwt expired", "jwt malformed"
      type: error.name,
      path: req.path,
      ip: req.ip
    });
    return ResponseHandler.unauthorized(res);
  }
};