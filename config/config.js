const fs = require('fs');
const path = require('path');

// Load local .env values without overriding environment values supplied by the shell.
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || match[1] in process.env) continue;
    process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

module.exports = {
  port: process.env.PORT || 8000,
  appName: 'Makanan Khas Aseli Manado',
  get geminiApiKey() {
    return process.env.GEMINI_API_KEY || '';
  },
  get geminiModel() {
    return process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  },
  telegram: {
    get botToken() {
      return String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
    },
    get adminChatIds() {
      const raw = String(process.env.TELEGRAM_ADMIN_CHAT_ID || process.env.TELEGRAM_ALLOWED_CHAT_IDS || '').trim();
      if (!raw) return [];
      return raw
        .split(',')
        .map((id) => id.trim())
        .filter((id) => /^\d{1,20}$/.test(id));
    },
    get webhookSecret() {
      return String(process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
    },
    get notifyEnabled() {
      const flag = String(process.env.TELEGRAM_NOTIFY_ORDERS || '').trim().toLowerCase();
      if (flag === 'false' || flag === '0') return false;
      if (flag === 'true' || flag === '1') return true;
      return !process.env.VITEST && process.env.NODE_ENV !== 'test';
    },
  },
  bankTransfer: {
    bankName: process.env.BANK_NAME || 'Bank BRI / BCA',
    accountNumber: process.env.BANK_ACCOUNT_NUMBER || '[Nomor Rekening Toko]',
    accountHolder: process.env.BANK_ACCOUNT_HOLDER || 'Makanan Khas Aseli Manado',
  },
  db: {
    host: process.env.PGHOST || process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.PGPORT || process.env.DB_PORT) || 5432,
    user: process.env.PGUSER || process.env.DB_USER || 'postgres',
    password: process.env.PGPASSWORD || process.env.DB_PASSWORD || '',
    database: process.env.PGDATABASE || process.env.DB_NAME || 'makanan_khas_aseli_manado',
  },
};
