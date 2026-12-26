const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { ResponseHandler } = require('../utils/ResponseHandler');

module.exports = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.headers['fly-client-ip'] || req.ip),
  handler: (req, res) => ResponseHandler.error(res, 'Too many requests. Try again in a minute.', 429)
});