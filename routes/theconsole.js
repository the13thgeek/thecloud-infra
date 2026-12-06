const express = require('express');
const router = express.Router();
const { ResponseHandler, asyncHandler } = require('../utils/ResponseHandler');
const UserService = require('../services/UserService');
const NameplateService = require('../services/NameplateService');
const twitchExtAuth = require('../middleware/twitchExtAuth');

router.use(twitchExtAuth);

const toPanelNameplate = (n) => ({ sysname: n.sysname, name: n.name, is_premium: n.is_premium });
const toPanelUser = (user) => ({
  display_name: user.twitch_display_name,
  level: user.level,
  equipped: { nameplate: toPanelNameplate(user.equipped.nameplate) },
  nameplates: user.nameplates.map(toPanelNameplate)
});
  
router.get('/me', asyncHandler(async (req, res) => {
  const user = await UserService.findByTwitchId(req.twitch.userId);
  if (!user) return ResponseHandler.notFound(res, 'User');
  return ResponseHandler.success(res, toPanelUser(user), 'OK');
}));

router.post('/equip-nameplate', asyncHandler(async (req, res) => {
  const { nameplate } = req.body;
  if (!nameplate || typeof nameplate !== 'string') {
    return ResponseHandler.validationError(res, { nameplate: 'Required' });
  }

  const user = await UserService.findByTwitchId(req.twitch.userId);
  if (!user) return ResponseHandler.notFound(res, 'User');

  const result = await NameplateService.equipBySysname(user, nameplate);

  if (!result.ok) {
    return result.code === 'ALREADY_ACTIVE'
      ? ResponseHandler.error(res, 'Already equipped.', 400)
      : ResponseHandler.error(res, 'You do not own that nameplate.', 404);
  }

  return ResponseHandler.success(res, { equipped: { nameplate: toPanelNameplate(result.nameplate) } }, 'Equipped');
}));

module.exports = router;