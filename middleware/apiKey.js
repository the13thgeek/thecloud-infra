const { ResponseHandler } = require('../utils/ResponseHandler');
const logger = require('../utils/Logger');

const BOT_KEY = process.env.GEEK_BOT_KEY;    // Firebot only. Never put this one in a website
const SITE_KEY = process.env.GEEK_API_KEY;   // the old key, visible in the browser
const SITE_KEY_LOCKED = process.env.SITE_KEY_LOCKED === 'true';

// No key needed
const PUBLIC_PATHS = [
  '/public/',
  '/twitch-live/',
  '/theconsole/',   // checks its own Twitch token
  '/health',
  '/status/health',
  '/status/components',
  '/status/uptime'
];

// The only routes the old key needs: theMainframe and the current overlays
const SITE_ROUTES = [
  'POST /twitch/live-data',
  'POST /mainframe/ranking',
  'POST /mainframe/catalog',
  'POST /mainframe/user-profile',
  'POST /mainframe/flight-report',
  'POST /mainframe/get-available-nameplates',
  'POST /tourney/scores',
  'POST /tourney/members',
  'POST /srs/status',
  // Writes, until theMainframe 2.0 checks the Twitch login
  'POST /mainframe/login-widget',
  'POST /mainframe/change-nameplate',
  'POST /srs/request-song'
];

module.exports = function apiKey(req, res, next) {
  if (PUBLIC_PATHS.some(path => req.path.startsWith(path))) return next();

  const key = req.headers['x-api-key'];
  const route = `${req.method} ${req.path}`;

  if (key && key === BOT_KEY) return next();

  if (key && key === SITE_KEY) {
    if (SITE_ROUTES.includes(route)) return next();

    logger.warn(`Old key used on ${route}`);
    if (!SITE_KEY_LOCKED) return next();
  }

  logger.warn(`403 - Unauthorized: ${route}`, {
    ip: req.headers['fly-client-ip'] || req.ip,
    userAgent: req.headers['user-agent'],
    origin: req.headers.origin,
    hasApiKey: !!key
  });
  return ResponseHandler.unauthorized(res);
};