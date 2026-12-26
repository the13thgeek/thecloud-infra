const express = require('express');
const router = express.Router();
const { ResponseHandler, asyncHandler } = require('../utils/ResponseHandler');
const { schemas } = require('../middleware/validation');
const publicLimiter = require('../middleware/publicLimiter');
const cached = require('../utils/cached');
const TwitchService = require('../services/TwitchService');
const RankingService = require('../services/RankingService');
const NameplateService = require('../services/NameplateService');
const TourneyService = require('../services/TourneyService');

// READ-ONLY, no key. Never add a route here that changes something.
const MINUTE = 60 * 1000;
const RANK_TYPES = schemas.ranking.rank_type.enum;

router.use(publicLimiter);

router.get('/live-data', asyncHandler(async (req, res) => {
  const live = await cached('live-data', MINUTE, () => TwitchService.getLiveData());
  return ResponseHandler.success(res, live, live ? 'Live stream data retrieved' : 'Stream is currently offline');
}));

// GET /public/ranking?type=exp&limit=3
router.get('/ranking', asyncHandler(async (req, res) => {
  const { type = 'exp', limit = '5' } = req.query;

  if (!RANK_TYPES.includes(type)) {
    return ResponseHandler.validationError(res, { type: `Must be one of: ${RANK_TYPES.join(', ')}` });
  }

  // Always load 10, then slice, so each type needs only one cache entry
  const top10 = await cached(`ranking:${type}`, MINUTE, () => RankingService.getRanking(type, 10));
  const count = Math.min(10, Math.max(1, parseInt(limit, 10) || 5));
  return ResponseHandler.success(res, top10.slice(0, count), 'Rankings retrieved');
}));

// GET live VODs
router.get('/live-vods/', asyncHandler(async (req, res) => {
  const vods = await cached('live-vods', MINUTE, () => TwitchService.getVODs());
  return ResponseHandler.success(res, vods, 'Live VODs retrieved');
}));

// GET live clips
router.get('/live-clips/', asyncHandler(async (req, res) => {
  const clips = await cached('live-clips', MINUTE, () => TwitchService.getClips());
  return ResponseHandler.success(res, clips, 'Live Clips retrieved');
}));

// GET nameplates
router.get('/nameplates', asyncHandler(async (req, res) => {
  const nameplates = await cached('nameplates', MINUTE, () => NameplateService.getAvailableNameplates());
  return ResponseHandler.success(res, { nameplates }, 'Nameplates retrieved');
}));

// Not cached: the score overlay re-reads this 300ms after each heist event
router.get('/tourney-scores', asyncHandler(async (req, res) => {
  const scores = await TourneyService.getScoreboard();
  return ResponseHandler.success(res, scores, 'Current Scores');
}));

module.exports = router;