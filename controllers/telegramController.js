const {
  verifyWebhookSecret,
  handleTelegramUpdate,
  redactToken,
} = require('../services/telegram.service');
const { sanitizeLogValue } = require('../utils/security');

async function postWebhook(req, res) {
  const secretHeader = req.get('x-telegram-bot-api-secret-token');
  const verification = verifyWebhookSecret(secretHeader);
  if (!verification.ok) {
    if (verification.status === 503) {
      return res.status(503).json({
        status: 'error',
        message: 'Webhook Telegram belum dikonfigurasi.',
      });
    }
    return res.status(401).json({
      status: 'error',
      message: 'Unauthorized.',
    });
  }

  const update = req.body;
  if (!update || typeof update !== 'object' || Array.isArray(update)) {
    return res.status(400).json({
      status: 'error',
      message: 'Payload webhook tidak valid.',
    });
  }

  if (!Number.isSafeInteger(update.update_id) || update.update_id < 0) {
    return res.status(400).json({
      status: 'error',
      message: 'Format update_id Telegram tidak valid.',
    });
  }

  try {
    const result = await handleTelegramUpdate(update);
    const safeCmd = sanitizeLogValue(result.command || result.reason || 'none', 40);
    console.log(`[telegram] webhook handled=${Boolean(result.handled)} authorized=${Boolean(result.authorized)} detail=${safeCmd}`);
    return res.status(200).json({ ok: true });
  } catch (err) {
    const safeErr = sanitizeLogValue(redactToken(err?.message || 'unexpected_error'));
    console.error(`[telegram] webhook error: ${safeErr}`);
    return res.status(502).json({
      status: 'error',
      message: 'Gagal memproses pembaruan Telegram.',
    });
  }
}

module.exports = { postWebhook };
