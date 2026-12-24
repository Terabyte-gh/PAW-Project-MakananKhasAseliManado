const crypto = require('crypto');
const dns = require('dns');
const config = require('../config/config');
const { getAllMakanan } = require('../models/makananModel');
const { getAllPesanan, getPesananAdminByKode } = require('../models/pesananModel');
const { formatRupiah } = require('../utils/format');
const {
  sanitizePlainText,
  sanitizeLogValue,
  isValidOrderCode,
} = require('../utils/security');

if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first');
}

const TELEGRAM_API_BASE = 'https://api.telegram.org';
const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;
const TELEGRAM_SAFE_TEXT_LIMIT = 3900;
const DEFAULT_MAX_ORDERS_SHOWN = 10;
const NOTIFY_MAX_ATTEMPTS = 3;
const NOTIFY_RETRY_DELAYS_MS = Object.freeze([1500, 3500]);
const ALLOWED_TELEGRAM_METHODS = new Set([
  'sendMessage',
  'setWebhook',
  'deleteWebhook',
  'getWebhookInfo',
  'setMyCommands',
  'getUpdates',
]);
const ALLOWED_ORDER_STATUS_MAP = Object.freeze({
  baru: 'Baru',
  diproses: 'Diproses',
  selesai: 'Selesai',
  ditolak: 'Ditolak',
});

function redactToken(value) {
  const text = String(value ?? '');
  const token = config.telegram.botToken;
  let redacted = text.replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot[REDACTED]');
  if (token) {
    redacted = redacted.split(token).join('[REDACTED]');
  }
  return redacted;
}

function sha256Digest(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

function verifyWebhookSecret(headerValue) {
  const expected = config.telegram.webhookSecret;
  if (!expected) {
    return { ok: false, status: 503, reason: 'not_configured' };
  }
  if (typeof headerValue !== 'string' || !headerValue.trim()) {
    return { ok: false, status: 401, reason: 'unauthorized' };
  }

  const provided = headerValue.trim();
  const matches = crypto.timingSafeEqual(sha256Digest(expected), sha256Digest(provided));
  if (!matches) {
    return { ok: false, status: 401, reason: 'unauthorized' };
  }
  return { ok: true, status: 200, reason: 'ok' };
}

function isValidTelegramUserId(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return false;
  const text = String(value).trim();
  return /^\d{1,20}$/.test(text);
}

function isAuthorizedMessage(message) {
  const allowedIds = config.telegram.adminChatIds;
  if (!allowedIds.length) return false;
  if (!message || typeof message !== 'object' || Array.isArray(message)) return false;
  if (message.chat?.type !== 'private') return false;
  if (message.from?.is_bot === true) return false;

  if (!isValidTelegramUserId(message.chat?.id) || !isValidTelegramUserId(message.from?.id)) {
    return false;
  }

  const chatId = String(message.chat.id).trim();
  const fromId = String(message.from.id).trim();
  if (chatId !== fromId) return false;

  return allowedIds.includes(chatId);
}

function parseTelegramCommand(rawText) {
  const clean = sanitizePlainText(rawText);
  if (!clean || clean.length > 512) {
    return { command: null, arg: '' };
  }

  const match = clean.match(/^\/([a-z0-9_]{1,32})(?:@[a-z0-9_]{3,64})?(?:\s+(.*))?$/i);
  if (!match) {
    return { command: null, arg: '' };
  }

  return {
    command: match[1].toLowerCase(),
    arg: sanitizePlainText(match[2] || '') || '',
  };
}

function formatDateSafe(value) {
  if (!value) return '-';
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  const text = sanitizePlainText(value);
  if (!text) return '-';
  return text.slice(0, 20);
}

function clampTelegramText(text) {
  const normalized = String(text || '').trim();
  if (normalized.length <= TELEGRAM_MAX_MESSAGE_LENGTH) return normalized;
  return `${normalized.slice(0, TELEGRAM_MAX_MESSAGE_LENGTH - 32).trimEnd()}\n\n[Pesan dipotong karena batas panjang Telegram]`;
}

function formatStockMessage(produkList) {
  if (!Array.isArray(produkList) || produkList.length === 0) {
    return 'Belum ada data stok makanan saat ini.';
  }

  const header = 'Daftar Stok Makanan Khas Aseli Manado';
  const lines = [header, ''];
  let totalStok = 0;
  let jumlahHabis = 0;
  let shownCount = 0;

  for (let i = 0; i < produkList.length; i += 1) {
    const item = produkList[i] || {};
    const nama = sanitizePlainText(item.makanan) || 'Tanpa Nama';
    const stokNum = Number(item.stok);
    const stokValid = Number.isFinite(stokNum) && stokNum >= 0 ? stokNum : 0;
    totalStok += stokValid;
    if (stokValid <= 0) jumlahHabis += 1;

    let label = '';
    if (stokValid <= 0) label = ' [HABIS]';
    else if (stokValid <= 5) label = ' [MENIPIS]';

    const entry = [
      `${i + 1}. ${nama}${label}`,
      `   Stok: ${stokValid} porsi | Harga: ${formatRupiah(item.harga)}`,
    ].join('\n');

    const candidate = [...lines, entry].join('\n');
    if (candidate.length <= TELEGRAM_SAFE_TEXT_LIMIT) {
      lines.push(entry);
      shownCount += 1;
    }
  }

  const hiddenCount = produkList.length - shownCount;
  if (hiddenCount > 0) {
    lines.push('', `... dan ${hiddenCount} menu lainnya.`);
  }

  lines.push(
    '',
    `Ringkasan: ${produkList.length} menu | Total stok: ${totalStok} porsi | Habis: ${jumlahHabis} menu`
  );

  return clampTelegramText(lines.join('\n'));
}

function formatSingleOrderBlock(pesanan, index = null) {
  const prefix = index !== null ? `${index + 1}. ` : '';
  const kode = sanitizePlainText(pesanan.kode_pesanan) || '-';
  const status = sanitizePlainText(pesanan.status) || '-';
  const nama = sanitizePlainText(pesanan.nama_pelanggan) || '-';
  const makanan = sanitizePlainText(pesanan.makanan) || '-';
  const jumlah = Number.isFinite(Number(pesanan.jumlah_porsi)) ? Number(pesanan.jumlah_porsi) : 0;
  const total = formatRupiah(pesanan.total_harga ?? 0);
  const metode = sanitizePlainText(pesanan.metode_pembayaran) || '-';
  const tanggal = formatDateSafe(pesanan.tanggal_acara);
  const alamat = sanitizePlainText(pesanan.alamat) || '-';
  const catatan = sanitizePlainText(pesanan.catatan);
  const alasan = sanitizePlainText(pesanan.alasan_penolakan);

  const block = [
    `${prefix}${kode} [${status}]`,
    `   Pelanggan: ${nama}`,
    `   Menu: ${makanan} (${jumlah} porsi)`,
    `   Total: ${total} | Bayar: ${metode}`,
    `   Tanggal acara: ${tanggal}`,
    `   Alamat: ${alamat}`,
  ];

  if (catatan) {
    block.push(`   Catatan: ${catatan}`);
  }
  if (status === 'Ditolak' && alasan) {
    block.push(`   Alasan ditolak: ${alasan}`);
  }

  return block.join('\n');
}

function formatPesananMessage(pesananList, filterStatus = null) {
  const all = Array.isArray(pesananList) ? pesananList : [];
  const filtered = filterStatus
    ? all.filter((item) => sanitizePlainText(item?.status) === filterStatus)
    : all;

  if (filtered.length === 0) {
    return filterStatus
      ? `Belum ada pesanan dengan status "${filterStatus}".`
      : 'Belum ada data pesanan saat ini.';
  }

  const counts = { Baru: 0, Diproses: 0, Selesai: 0, Ditolak: 0 };
  for (const item of all) {
    const st = sanitizePlainText(item?.status);
    if (st && Object.prototype.hasOwnProperty.call(counts, st)) {
      counts[st] += 1;
    }
  }

  const title = filterStatus
    ? `Daftar Pesanan (Status: ${filterStatus})`
    : 'Daftar Pesanan Makanan Khas Aseli Manado';

  const lines = [
    title,
    `Ringkasan semua status: Baru ${counts.Baru} | Diproses ${counts.Diproses} | Selesai ${counts.Selesai} | Ditolak ${counts.Ditolak}`,
    '',
  ];

  const subset = filtered.slice(0, DEFAULT_MAX_ORDERS_SHOWN);
  let shownCount = 0;

  for (let i = 0; i < subset.length; i += 1) {
    const block = formatSingleOrderBlock(subset[i], i);
    const candidate = [...lines, block, ''].join('\n');
    if (candidate.length > TELEGRAM_SAFE_TEXT_LIMIT) {
      break;
    }
    lines.push(block, '');
    shownCount += 1;
  }

  const remaining = filtered.length - shownCount;
  if (remaining > 0) {
    lines.push(`Menampilkan ${shownCount} dari ${filtered.length} pesanan terbaru. Gunakan /pesanan <status> atau /pesanan <KODE> untuk melihat lebih spesifik.`);
  }

  return clampTelegramText(lines.join('\n'));
}

function formatPesananDetailByKode(pesanan) {
  const kode = sanitizePlainText(pesanan.kode_pesanan) || '-';
  const status = sanitizePlainText(pesanan.status) || '-';
  const makanan = sanitizePlainText(pesanan.makanan) || '-';
  const jumlah = Number.isFinite(Number(pesanan.jumlah_porsi)) ? Number(pesanan.jumlah_porsi) : 0;
  const total = formatRupiah(pesanan.total_harga ?? 0);
  const metode = sanitizePlainText(pesanan.metode_pembayaran) || '-';
  const alasan = sanitizePlainText(pesanan.alasan_penolakan);

  const lines = [
    `Detail Pesanan ${kode}`,
    `Status: ${status}`,
    `Menu: ${makanan} (${jumlah} porsi)`,
    `Total: ${total}`,
    `Pembayaran: ${metode}`,
  ];

  if (pesanan.nama_pelanggan) {
    lines.splice(2, 0, `Pelanggan: ${sanitizePlainText(pesanan.nama_pelanggan)}`);
  }
  if (pesanan.tanggal_acara) {
    lines.push(`Tanggal acara: ${formatDateSafe(pesanan.tanggal_acara)}`);
  }
  if (pesanan.alamat) {
    lines.push(`Alamat: ${sanitizePlainText(pesanan.alamat)}`);
  }
  if (pesanan.catatan) {
    lines.push(`Catatan: ${sanitizePlainText(pesanan.catatan)}`);
  }
  if (status === 'Ditolak' && alasan) {
    lines.push(`Alasan ditolak: ${alasan}`);
  }

  return clampTelegramText(lines.join('\n'));
}

function formatHelpMessage() {
  return [
    `Bot Admin ${config.appName}`,
    '',
    'Perintah yang tersedia:',
    '/stock - Lihat daftar stok dan harga semua makanan',
    '/pesanan - Lihat daftar pesanan terbaru',
    '/pesanan <baru|diproses|selesai|ditolak> - Filter pesanan berdasarkan status',
    '/pesanan <KODE> - Cek detail pesanan (contoh: /pesanan MAN-A1B2C3D4)',
    '/help - Tampilkan bantuan ini',
  ].join('\n');
}

function formatNewOrderNotification(pesanan) {
  if (!pesanan || typeof pesanan !== 'object') return '';
  const kode = sanitizePlainText(pesanan.kode_pesanan) || '-';
  const nama = sanitizePlainText(pesanan.nama_pelanggan) || '-';
  const makanan = sanitizePlainText(pesanan.makanan) || '-';
  const jumlah = Number.isFinite(Number(pesanan.jumlah_porsi)) ? Number(pesanan.jumlah_porsi) : 0;
  const total = formatRupiah(pesanan.total_harga ?? 0);
  const metode = sanitizePlainText(pesanan.metode_pembayaran) || '-';
  const tanggal = formatDateSafe(pesanan.tanggal_acara);
  const alamat = sanitizePlainText(pesanan.alamat) || '-';
  const catatan = sanitizePlainText(pesanan.catatan);
  const adaBukti = Boolean(pesanan.bukti_pembayaran);

  const lines = [
    `Pesanan Baru Masuk! (${kode})`,
    '',
    `Pelanggan: ${nama}`,
    `Menu: ${makanan} (${jumlah} porsi)`,
    `Total: ${total}`,
    `Pembayaran: ${metode}${adaBukti ? ' (bukti terlampir di panel admin)' : ''}`,
    `Tanggal acara: ${tanggal}`,
    `Alamat: ${alamat}`,
  ];

  if (catatan) {
    lines.push(`Catatan: ${catatan}`);
  }

  lines.push('', `Cek detail: /pesanan ${kode}`);
  return clampTelegramText(lines.join('\n'));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableTelegramError(err) {
  if (!err) return false;
  if (err.retryable === true) return true;
  if (typeof err.status === 'number') {
    return err.status === 429 || err.status >= 500;
  }
  return false;
}

async function sendTelegramMessageWithRetry(chatId, text, {
  maxAttempts = NOTIFY_MAX_ATTEMPTS,
  retryDelaysMs = NOTIFY_RETRY_DELAYS_MS,
  timeoutMs = 12000,
} = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const result = await sendTelegramMessage(chatId, text, { timeoutMs });
      return { result, attempt };
    } catch (err) {
      lastError = err;
      const shouldRetry = attempt < maxAttempts && isRetryableTelegramError(err);
      if (!shouldRetry) break;

      const retryAfterMs = Number.isFinite(Number(err?.retryAfterSec))
        ? Math.min(Math.max(Number(err.retryAfterSec) * 1000, 500), 5000)
        : (retryDelaysMs[attempt - 1] ?? 2000);
      const safeReason = sanitizeLogValue(redactToken(err?.detail || err?.message || 'transient_error'));
      console.warn(`[telegram] percobaan ${attempt}/${maxAttempts} gagal (${safeReason}), retry dalam ${retryAfterMs}ms`);
      await sleep(retryAfterMs);
    }
  }
  throw lastError;
}

async function notifyAdminsNewOrder(pesanan, retryOptions = {}) {
  if (!config.telegram.notifyEnabled) {
    return { sent: 0, skipped: true };
  }

  const token = config.telegram.botToken;
  const adminIds = config.telegram.adminChatIds;
  if (!token || !adminIds.length) {
    return { sent: 0, skipped: true };
  }

  const text = formatNewOrderNotification(pesanan);
  if (!text) {
    return { sent: 0, skipped: true };
  }

  const kodeLog = sanitizeLogValue(pesanan?.kode_pesanan || 'unknown', 32);
  const results = await Promise.allSettled(
    adminIds.map((chatId) => sendTelegramMessageWithRetry(chatId, text, retryOptions))
  );

  let sent = 0;
  for (const res of results) {
    if (res.status === 'fulfilled') {
      sent += 1;
      console.log(`[telegram] notif pesanan ${kodeLog} terkirim (percobaan ${res.value.attempt})`);
    } else {
      const safeErr = sanitizeLogValue(redactToken(res.reason?.detail || res.reason?.message || 'notify_failed'));
      console.error(`[telegram] gagal kirim notif pesanan ${kodeLog}: ${safeErr}`);
    }
  }

  return { sent, skipped: false };
}

async function callTelegramApi(method, payload = {}, { timeoutMs = 12000 } = {}) {
  if (!ALLOWED_TELEGRAM_METHODS.has(method)) {
    throw new Error('Metode Telegram API tidak diizinkan.');
  }

  const token = config.telegram.botToken;
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN belum dikonfigurasi.');
  }

  const endpoint = `${TELEGRAM_API_BASE}/bot${token}/${method}`;
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const causeCode = err?.cause?.code || err?.name || '';
    const rawDetail = causeCode ? `${err?.message || 'network_error'} (${causeCode})` : (err?.message || 'network_error');
    const safeMsg = sanitizeLogValue(redactToken(rawDetail));
    console.error(`[telegram] ${method} network error: ${safeMsg}`);
    const error = new Error(`Gagal menghubungi Telegram API (${method}).`);
    error.retryable = true;
    error.detail = safeMsg;
    throw error;
  }

  let data = null;
  try {
    data = await response.json();
  } catch (_) {
    data = null;
  }

  if (!response.ok || !data?.ok) {
    const safeDesc = sanitizeLogValue(redactToken(data?.description || `HTTP ${response.status}`));
    console.error(`[telegram] ${method} failed status=${response.status} detail=${safeDesc}`);
    const error = new Error(`Telegram API ${method} gagal (${response.status}).`);
    error.status = response.status;
    error.retryable = response.status === 429 || response.status >= 500;
    error.detail = safeDesc;
    if (Number.isFinite(Number(data?.parameters?.retry_after))) {
      error.retryAfterSec = Number(data.parameters.retry_after);
    }
    throw error;
  }

  return data.result;
}

async function sendTelegramMessage(chatId, text, options = {}) {
  if (!isValidTelegramUserId(chatId)) {
    throw new Error('Chat ID Telegram tidak valid.');
  }

  return callTelegramApi('sendMessage', {
    chat_id: String(chatId).trim(),
    text: clampTelegramText(text),
    link_preview_options: { is_disabled: true },
  }, options);
}

async function buildAuthorizedReply(command, arg) {
  if (command === 'start' || command === 'help') {
    return formatHelpMessage();
  }

  if (command === 'stock' || command === 'stok') {
    const produk = await getAllMakanan();
    return formatStockMessage(produk);
  }

  if (command === 'pesanan') {
    if (!arg) {
      const pesananList = await getAllPesanan();
      return formatPesananMessage(pesananList);
    }

    const lowerArg = arg.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(ALLOWED_ORDER_STATUS_MAP, lowerArg)) {
      const pesananList = await getAllPesanan();
      return formatPesananMessage(pesananList, ALLOWED_ORDER_STATUS_MAP[lowerArg]);
    }

    const upperArg = arg.toUpperCase();
    if (isValidOrderCode(upperArg)) {
      const pesanan = await getPesananAdminByKode(upperArg);
      if (pesanan) {
        return formatPesananDetailByKode(pesanan);
      }
      return `Pesanan dengan kode ${upperArg} tidak ditemukan.`;
    }

    return 'Filter /pesanan tidak valid. Gunakan /pesanan, /pesanan baru|diproses|selesai|ditolak, atau /pesanan MAN-XXXXXXXX.';
  }

  return 'Perintah tidak dikenali. Gunakan /stock, /pesanan, atau /help.';
}

async function handleTelegramUpdate(update) {
  if (!update || typeof update !== 'object' || Array.isArray(update)) {
    return { handled: false, reason: 'invalid_update' };
  }

  const message = update.message;
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return { handled: false, reason: 'ignored_update' };
  }

  if (!isAuthorizedMessage(message)) {
    const isPrivateUser = message.chat?.type === 'private'
      && message.from?.is_bot !== true
      && isValidTelegramUserId(message.chat?.id);

    if (isPrivateUser) {
      await sendTelegramMessage(
        message.chat.id,
        'Akses ditolak. Bot ini hanya dapat digunakan oleh admin terdaftar.'
      );
      return { handled: true, authorized: false, command: null };
    }
    return { handled: false, authorized: false, reason: 'unauthorized_non_private' };
  }

  const chatId = String(message.chat.id).trim();
  const { command, arg } = parseTelegramCommand(message.text);
  const replyText = await buildAuthorizedReply(command, arg);

  await sendTelegramMessage(chatId, replyText);
  return {
    handled: true,
    authorized: true,
    command: command || 'unknown',
  };
}

module.exports = {
  verifyWebhookSecret,
  isValidTelegramUserId,
  isAuthorizedMessage,
  parseTelegramCommand,
  formatStockMessage,
  formatPesananMessage,
  formatPesananDetailByKode,
  formatHelpMessage,
  formatNewOrderNotification,
  callTelegramApi,
  sendTelegramMessage,
  notifyAdminsNewOrder,
  handleTelegramUpdate,
  redactToken,
};
