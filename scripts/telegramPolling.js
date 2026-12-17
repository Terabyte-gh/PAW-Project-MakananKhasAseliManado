const config = require('../config/config');
const { callTelegramApi, handleTelegramUpdate, redactToken } = require('../services/telegram.service');
const { sanitizeLogValue } = require('../utils/security');

const BOT_COMMANDS = [
  { command: 'stock', description: 'Lihat daftar stok dan harga makanan' },
  { command: 'pesanan', description: 'Lihat daftar pesanan pelanggan' },
  { command: 'help', description: 'Tampilkan panduan perintah bot' },
];

let running = true;

process.on('SIGINT', () => {
  running = false;
  console.log('\n[telegram] Menghentikan mode polling...');
});
process.on('SIGTERM', () => {
  running = false;
  console.log('\n[telegram] Menghentikan mode polling...');
});

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  if (!config.telegram.botToken) {
    console.error('Error: TELEGRAM_BOT_TOKEN belum diisi di .env');
    process.exit(1);
  }
  if (!config.telegram.adminChatIds.length) {
    console.error('Error: TELEGRAM_ADMIN_CHAT_ID belum diisi di .env');
    process.exit(1);
  }

  await callTelegramApi('deleteWebhook', { drop_pending_updates: false });
  await callTelegramApi('setMyCommands', { commands: BOT_COMMANDS });

  console.log('[telegram] Mode polling aktif (tanpa ngrok). Tekan Ctrl+C untuk berhenti.');
  console.log(`[telegram] Admin terdaftar: ${config.telegram.adminChatIds.length} ID`);

  let offset = 0;
  while (running) {
    try {
      const updates = await callTelegramApi(
        'getUpdates',
        {
          offset,
          timeout: 25,
          allowed_updates: ['message'],
        },
        { timeoutMs: 35000 }
      );

      if (Array.isArray(updates)) {
        for (const update of updates) {
          if (Number.isSafeInteger(update?.update_id)) {
            offset = Math.max(offset, update.update_id + 1);
          }
          try {
            const result = await handleTelegramUpdate(update);
            const safeCmd = sanitizeLogValue(result.command || result.reason || 'none', 40);
            console.log(`[telegram] poll handled=${Boolean(result.handled)} authorized=${Boolean(result.authorized)} detail=${safeCmd}`);
          } catch (err) {
            console.error(`[telegram] gagal memproses update: ${sanitizeLogValue(redactToken(err?.message))}`);
          }
        }
      }
    } catch (err) {
      if (!running) break;
      console.error(`[telegram] polling error: ${sanitizeLogValue(redactToken(err?.message))}`);
      await sleep(3000);
    }
  }
}

main().catch((err) => {
  console.error(`Gagal memulai polling Telegram: ${sanitizeLogValue(redactToken(err?.message))}`);
  process.exit(1);
});
