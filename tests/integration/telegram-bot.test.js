import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const request = require('supertest');
const app = require('../../app');
const pool = require('../../config/database');
const products = require('../fixtures/products');
const { resetRateLimiters } = require('../../middlewares/rateLimit');
const { redactToken, notifyAdminsNewOrder } = require('../../services/telegram.service');

const TEST_SECRET = 'test_telegram_secret_token_0123456789abcdef';
const TEST_BOT_TOKEN = '123456789:AAFakeTestBotTokenForVitestOnly0000';
const ADMIN_ID = 5799101197;

const SAMPLE_ORDERS = [
  {
    id_pesanan: 101,
    kode_pesanan: 'MAN-ORD001',
    nama_pelanggan: 'Budi <script>alert(1)</script>',
    makanan: 'Tinutuan',
    jumlah_porsi: 2,
    tanggal_acara: '2026-12-28',
    alamat: 'Wenang, Manado',
    total_harga: 50000,
    metode_pembayaran: 'COD',
    bukti_pembayaran: '/uploads/bukti/rahasia.png',
    catatan: 'Pedas sedang',
    status: 'Baru',
    alasan_penolakan: null,
  },
  {
    id_pesanan: 102,
    kode_pesanan: 'MAN-ORD002',
    nama_pelanggan: 'Siti',
    makanan: 'Cakalang Fufu',
    jumlah_porsi: 1,
    tanggal_acara: '2026-12-29',
    alamat: 'Malalayang, Manado',
    total_harga: 45000,
    metode_pembayaran: 'Transfer ATM',
    bukti_pembayaran: '/uploads/bukti/transfer2.jpg',
    catatan: null,
    status: 'Ditolak',
    alasan_penolakan: 'Bukti transfer buram',
  },
];

function makeUpdate({
  updateId = 1001,
  chatId = ADMIN_ID,
  fromId = ADMIN_ID,
  chatType = 'private',
  isBot = false,
  text = '/stock',
} = {}) {
  return {
    update_id: updateId,
    message: {
      message_id: 10,
      from: { id: fromId, is_bot: isBot, first_name: 'Tester' },
      chat: { id: chatId, type: chatType },
      text,
    },
  };
}

describe('Telegram bot webhook integration & security', () => {
  const prevBotToken = process.env.TELEGRAM_BOT_TOKEN;
  const prevAdminId = process.env.TELEGRAM_ADMIN_CHAT_ID;
  const prevWebhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const prevNotifyOrders = process.env.TELEGRAM_NOTIFY_ORDERS;
  let querySpy;
  let fetchMock;

  beforeEach(() => {
    resetRateLimiters();
    process.env.TELEGRAM_BOT_TOKEN = TEST_BOT_TOKEN;
    process.env.TELEGRAM_ADMIN_CHAT_ID = String(ADMIN_ID);
    process.env.TELEGRAM_WEBHOOK_SECRET = TEST_SECRET;
    process.env.TELEGRAM_NOTIFY_ORDERS = 'false';

    querySpy = vi.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
      if (sql.includes('WHERE id_makanan')) {
        return { rows: [products[0]] };
      }
      if (sql.includes('FROM makanan')) {
        return {
          rows: [
            ...products,
            { id_makanan: 99, makanan: 'Panada', harga: '5000', stok: '0', deskripsi: 'Kue isi cakalang' },
          ],
        };
      }
      if (sql.includes('INSERT INTO pesanan')) {
        return {
          rows: [{
            id_pesanan: 201,
            kode_pesanan: params?.[0] || 'MAN-NEW001',
            nama_pelanggan: params?.[1] || 'Rina',
            makanan: params?.[2] || 'Tinutuan',
            jumlah_porsi: params?.[3] || 2,
            tanggal_acara: params?.[4] || '2026-12-30',
            alamat: params?.[5] || 'Wenang, Manado',
            total_harga: params?.[8] || 50000,
            metode_pembayaran: params?.[9] || 'COD',
            bukti_pembayaran: params?.[10] || null,
            catatan: params?.[11] || null,
            status: 'Baru',
            alasan_penolakan: null,
          }],
        };
      }
      if (sql.includes('FROM pesanan WHERE kode_pesanan')) {
        const kode = params?.[0];
        const found = SAMPLE_ORDERS.find((o) => o.kode_pesanan === kode);
        return { rows: found ? [found] : [] };
      }
      if (sql.includes('FROM pesanan ORDER BY')) {
        return { rows: SAMPLE_ORDERS };
      }
      return { rows: [] };
    });

    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, result: { message_id: 42 } }),
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    process.env.TELEGRAM_BOT_TOKEN = prevBotToken;
    process.env.TELEGRAM_ADMIN_CHAT_ID = prevAdminId;
    process.env.TELEGRAM_WEBHOOK_SECRET = prevWebhookSecret;
    if (prevNotifyOrders === undefined) {
      delete process.env.TELEGRAM_NOTIFY_ORDERS;
    } else {
      process.env.TELEGRAM_NOTIFY_ORDERS = prevNotifyOrders;
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('fails closed with 503 when TELEGRAM_WEBHOOK_SECRET is not configured', async () => {
    process.env.TELEGRAM_WEBHOOK_SECRET = '';
    const res = await request(app)
      .post('/api/telegram/webhook')
      .set('X-Telegram-Bot-Api-Secret-Token', TEST_SECRET)
      .send(makeUpdate());

    expect(res.status).toBe(503);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(querySpy).not.toHaveBeenCalled();
  });

  it('rejects missing or invalid webhook secret token with 401 and no-store header', async () => {
    const missing = await request(app)
      .post('/api/telegram/webhook')
      .send(makeUpdate());
    expect(missing.status).toBe(401);
    expect(missing.headers['cache-control']).toContain('no-store');

    const wrong = await request(app)
      .post('/api/telegram/webhook')
      .set('X-Telegram-Bot-Api-Secret-Token', 'wrong-secret-token')
      .send(makeUpdate());
    expect(wrong.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(querySpy).not.toHaveBeenCalled();
  });

  it('blocks cross-origin browser requests and invalid update payloads', async () => {
    const crossOrigin = await request(app)
      .post('/api/telegram/webhook')
      .set('Origin', 'https://evil.example')
      .set('X-Telegram-Bot-Api-Secret-Token', TEST_SECRET)
      .send(makeUpdate());
    expect(crossOrigin.status).toBe(403);

    const badUpdate = await request(app)
      .post('/api/telegram/webhook')
      .set('X-Telegram-Bot-Api-Secret-Token', TEST_SECRET)
      .send({ update_id: 'not-a-number' });
    expect(badUpdate.status).toBe(400);
  });

  it('denies unauthorized Telegram users and does not query database', async () => {
    const res = await request(app)
      .post('/api/telegram/webhook')
      .set('X-Telegram-Bot-Api-Secret-Token', TEST_SECRET)
      .send(makeUpdate({ chatId: 999999999, fromId: 999999999, text: '/pesanan' }));

    expect(res.status).toBe(200);
    expect(querySpy).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.chat_id).toBe('999999999');
    expect(body.text).toContain('Akses ditolak');
  });

  it('ignores non-private group chats even when triggered by admin to prevent PII leakage', async () => {
    const res = await request(app)
      .post('/api/telegram/webhook')
      .set('X-Telegram-Bot-Api-Secret-Token', TEST_SECRET)
      .send(makeUpdate({ chatId: ADMIN_ID, fromId: ADMIN_ID, chatType: 'group', text: '/pesanan' }));

    expect(res.status).toBe(200);
    expect(querySpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns formatted stock list for authorized /stock and /stok@BotName commands', async () => {
    const res = await request(app)
      .post('/api/telegram/webhook')
      .set('X-Telegram-Bot-Api-Secret-Token', TEST_SECRET)
      .send(makeUpdate({ text: '/stock@ManadoBot' }));

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toContain('/sendMessage');
    const body = JSON.parse(options.body);
    expect(body.chat_id).toBe(String(ADMIN_ID));
    expect(body.parse_mode).toBeUndefined();
    expect(body.link_preview_options).toEqual({ is_disabled: true });
    expect(body.text).toContain('Daftar Stok Makanan Khas Aseli Manado');
    expect(body.text).toContain('Tinutuan');
    expect(body.text).toContain('Panada [HABIS]');
    expect(body.text).toContain('Ringkasan:');
  });

  it('returns formatted orders for /pesanan without exposing internal file paths', async () => {
    const res = await request(app)
      .post('/api/telegram/webhook')
      .set('X-Telegram-Bot-Api-Secret-Token', TEST_SECRET)
      .send(makeUpdate({ text: '/pesanan' }));

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.text).toContain('Daftar Pesanan Makanan Khas Aseli Manado');
    expect(body.text).toContain('MAN-ORD001 [Baru]');
    expect(body.text).toContain('MAN-ORD002 [Ditolak]');
    expect(body.text).toContain('Alasan ditolak: Bukti transfer buram');
    expect(body.text).not.toContain('/uploads/bukti/');
  });

  it('supports /pesanan <status>, /pesanan <KODE>, and rejects invalid filters safely', async () => {
    const resStatus = await request(app)
      .post('/api/telegram/webhook')
      .set('X-Telegram-Bot-Api-Secret-Token', TEST_SECRET)
      .send(makeUpdate({ updateId: 1002, text: '/pesanan baru' }));
    expect(resStatus.status).toBe(200);
    const statusBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(statusBody.text).toContain('MAN-ORD001');
    expect(statusBody.text).not.toContain('MAN-ORD002');

    const resKode = await request(app)
      .post('/api/telegram/webhook')
      .set('X-Telegram-Bot-Api-Secret-Token', TEST_SECRET)
      .send(makeUpdate({ updateId: 1003, text: '/pesanan man-ord002' }));
    expect(resKode.status).toBe(200);
    const kodeBody = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(kodeBody.text).toContain('Detail Pesanan MAN-ORD002');
    expect(kodeBody.text).toContain('Bukti transfer buram');

    querySpy.mockClear();
    const resInvalid = await request(app)
      .post('/api/telegram/webhook')
      .set('X-Telegram-Bot-Api-Secret-Token', TEST_SECRET)
      .send(makeUpdate({ updateId: 1004, text: '/pesanan 1; DROP TABLE pesanan;--' }));
    expect(resInvalid.status).toBe(200);
    expect(querySpy).not.toHaveBeenCalled();
    const invalidBody = JSON.parse(fetchMock.mock.calls[2][1].body);
    expect(invalidBody.text).toContain('Filter /pesanan tidak valid');
  });

  it('redacts Telegram bot tokens from error strings', () => {
    const leaked = `request to https://api.telegram.org/bot${TEST_BOT_TOKEN}/sendMessage failed`;
    const safe = redactToken(leaked);
    expect(safe).not.toContain(TEST_BOT_TOKEN);
    expect(safe).toContain('bot[REDACTED]');
  });

  it('rate limits excessive webhook requests with 429', async () => {
    let lastStatus = 200;
    for (let i = 0; i < 61; i += 1) {
      const res = await request(app)
        .post('/api/telegram/webhook')
        .set('X-Telegram-Bot-Api-Secret-Token', 'wrong-token')
        .send(makeUpdate({ updateId: 2000 + i }));
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);
  });

  it('sends automatic Telegram notification to admin when a new order is created', async () => {
    process.env.TELEGRAM_NOTIFY_ORDERS = 'true';
    const res = await request(app)
      .post('/api/pesanan')
      .send({
        nama: 'Rina Manado',
        id_makanan: 1,
        jumlah: 2,
        tanggal_acara: '2026-12-30',
        alamat: 'Jl. Sam Ratulangi, Wenang, Manado',
        latitude: 1.482384,
        longitude: 124.840379,
        metode_pembayaran: 'COD',
        catatan: 'Sambal dipisah',
      });

    expect(res.status).toBe(201);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toContain('/sendMessage');
    const body = JSON.parse(options.body);
    expect(body.chat_id).toBe(String(ADMIN_ID));
    expect(body.parse_mode).toBeUndefined();
    expect(body.link_preview_options).toEqual({ is_disabled: true });
    expect(body.text).toContain('Pesanan Baru Masuk!');
    expect(body.text).toContain('Rina Manado');
    expect(body.text).toContain('Tinutuan (2 porsi)');
    expect(body.text).toContain('Sambal dipisah');
    expect(body.text).not.toContain('/uploads/bukti/');
  });

  it('still returns 201 on order creation even if Telegram notification fails', async () => {
    process.env.TELEGRAM_NOTIFY_ORDERS = 'true';
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({ ok: false, description: 'Bad Request: chat not found' }),
    });

    const res = await request(app)
      .post('/api/pesanan')
      .send({
        nama: 'Andi',
        id_makanan: 1,
        jumlah: 1,
        tanggal_acara: '2026-12-30',
        alamat: 'Wenang, Manado',
        latitude: 1.482384,
        longitude: 124.840379,
        metode_pembayaran: 'COD',
      });

    expect(res.status).toBe(201);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries transient network errors when sending new order notifications', async () => {
    process.env.TELEGRAM_NOTIFY_ORDERS = 'true';
    fetchMock
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { message_id: 99 } }),
      });

    const result = await notifyAdminsNewOrder(SAMPLE_ORDERS[0], { retryDelaysMs: [5, 5] });
    expect(result).toEqual({ sent: 1, skipped: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
