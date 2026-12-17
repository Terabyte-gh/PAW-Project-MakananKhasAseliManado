const config = require('../config/config');
const { callTelegramApi } = require('../services/telegram.service');

const BOT_COMMANDS = [
  { command: 'stock', description: 'Lihat daftar stok dan harga makanan' },
  { command: 'pesanan', description: 'Lihat daftar pesanan pelanggan' },
  { command: 'help', description: 'Tampilkan panduan perintah bot' },
];

function validateHttpsBaseUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch (_) {
    throw new Error('URL publik tidak valid. Contoh: https://xxxx.ngrok-free.app');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Webhook Telegram wajib menggunakan HTTPS.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URL webhook tidak boleh mengandung kredensial.');
  }
  return parsed.origin;
}

async function main() {
  const arg = String(process.argv[2] || '').trim();

  if (!config.telegram.botToken) {
    console.error('Error: TELEGRAM_BOT_TOKEN belum diisi di .env');
    process.exit(1);
  }

  if (arg === '--info') {
    const info = await callTelegramApi('getWebhookInfo', {});
    console.log(JSON.stringify({
      url: info.url || '(belum diset)',
      pending_update_count: info.pending_update_count ?? 0,
      last_error_date: info.last_error_date || null,
      last_error_message: info.last_error_message || null,
    }, null, 2));
    return;
  }

  if (arg === '--delete') {
    await callTelegramApi('deleteWebhook', { drop_pending_updates: false });
    console.log('Webhook Telegram berhasil dihapus.');
    return;
  }

  if (!arg) {
    console.error('Penggunaan:');
    console.error('  npm run telegram:webhook -- https://<domain-ngrok-anda>');
    console.error('  npm run telegram:webhook -- --info');
    console.error('  npm run telegram:webhook -- --delete');
    process.exit(1);
  }

  const secret = config.telegram.webhookSecret;
  if (!secret || !/^[A-Za-z0-9_-]{32,256}$/.test(secret)) {
    console.error('Error: TELEGRAM_WEBHOOK_SECRET wajib minimal 32 karakter alfanumerik/garis bawah/tanda hubung di .env');
    process.exit(1);
  }

  const origin = validateHttpsBaseUrl(arg);
  const webhookUrl = `${origin}/api/telegram/webhook`;

  await callTelegramApi('setWebhook', {
    url: webhookUrl,
    secret_token: secret,
    allowed_updates: ['message'],
    drop_pending_updates: false,
  });

  await callTelegramApi('setMyCommands', {
    commands: BOT_COMMANDS,
  });

  console.log(`Webhook Telegram aktif di: ${webhookUrl}`);
  console.log('Menu perintah (/stock, /pesanan, /help) berhasil didaftarkan.');
  console.log(`Admin Telegram terdaftar: ${config.telegram.adminChatIds.length} ID`);
}

main().catch((err) => {
  console.error(`Gagal: ${err.message}`);
  process.exit(1);
});
