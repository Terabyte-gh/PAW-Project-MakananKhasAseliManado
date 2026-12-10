import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const request = require('supertest');
const app = require('../../app');
const pool = require('../../config/database');
const products = require('../fixtures/products');
const { resetRateLimiters } = require('../../middlewares/rateLimit');
const { clearAllSessions } = require('../../middlewares/adminAuth');

const VALID_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

describe('Security hardening integration suite', () => {
  const prevUser = process.env.ADMIN_USERNAME;
  const prevHash = process.env.ADMIN_PASSWORD_HASH;
  const createdFiles = [];
  let query;

  beforeEach(() => {
    resetRateLimiters();
    clearAllSessions();

    const salt = 'fedcba9876543210fedcba9876543210';
    const hash = crypto.scryptSync('KunciAdminKu99!', salt, 64).toString('hex');
    process.env.ADMIN_USERNAME = 'admin_sec';
    process.env.ADMIN_PASSWORD_HASH = `scrypt$${salt}$${hash}`;

    query = vi.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (sql.includes('WHERE id_makanan')) return { rows: [products[0]] };
      if (sql.includes('FROM makanan')) return { rows: products };
      if (sql.includes('FROM rekening_atm')) return { rows: [] };
      if (sql.includes('FROM pesanan ORDER BY')) {
        return {
          rows: [{
            id_pesanan: 77,
            kode_pesanan: 'MAN-XSS77777',
            nama_pelanggan: 'Tester',
            makanan: 'Tinutuan',
            jumlah_porsi: 1,
            tanggal_acara: '2026-12-28',
            alamat: 'Wenang, Manado',
            latitude: 1.482384,
            longitude: 124.840379,
            total_harga: 25000,
            metode_pembayaran: 'Transfer ATM',
            bukti_pembayaran: 'javascript:alert(1)',
            catatan: null,
            status: 'Baru',
            alasan_penolakan: null,
          }],
        };
      }
      return { rows: [] };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetRateLimiters();
    clearAllSessions();
    while (createdFiles.length > 0) {
      const abs = createdFiles.pop();
      if (fs.existsSync(abs)) fs.unlinkSync(abs);
    }
    if (prevUser === undefined) delete process.env.ADMIN_USERNAME;
    else process.env.ADMIN_USERNAME = prevUser;
    if (prevHash === undefined) delete process.env.ADMIN_PASSWORD_HASH;
    else process.env.ADMIN_PASSWORD_HASH = prevHash;
  });

  async function loginAsAdmin() {
    const loginRes = await request(app)
      .post('/admin/login')
      .type('form')
      .send({ username: 'admin_sec', password: 'KunciAdminKu99!' });
    expect(loginRes.status).toBe(302);
    const cookies = loginRes.headers['set-cookie'];
    const adminPage = await request(app).get('/admin').set('Cookie', cookies);
    const csrfToken = adminPage.text.match(/const CSRF_TOKEN = '([^']+)'/)[1];
    return { cookies, csrfToken, adminPage };
  }

  it('sets strict HTTP security headers and rotating per-request CSP nonces without unsafe-inline scripts', async () => {
    const res1 = await request(app).get('/');
    const res2 = await request(app).get('/');

    expect(res1.status).toBe(200);
    expect(res1.headers['x-powered-by']).toBeUndefined();
    expect(res1.headers['x-content-type-options']).toBe('nosniff');
    expect(res1.headers['x-frame-options']).toBe('DENY');
    expect(res1.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(res1.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(res1.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(res1.headers['permissions-policy']).toContain('camera=()');

    const csp1 = res1.headers['content-security-policy'];
    const csp2 = res2.headers['content-security-policy'];
    expect(csp1).toContain("frame-ancestors 'none'");
    expect(csp1).toContain("object-src 'none'");
    const scriptDirective = csp1.split(';').find((d) => d.trim().startsWith('script-src'));
    expect(scriptDirective).toContain("'nonce-");
    expect(scriptDirective).not.toContain("'unsafe-inline'");

    const nonce1 = csp1.match(/'nonce-([^']+)'/)[1];
    const nonce2 = csp2.match(/'nonce-([^']+)'/)[1];
    expect(nonce1).not.toBe(nonce2);
    expect(res1.text).toContain(`nonce="${nonce1}"`);
  });

  it('enforces Cache-Control: no-store on sensitive admin, login, and order status endpoints', async () => {
    const loginGet = await request(app).get('/admin/login');
    expect(loginGet.headers['cache-control']).toContain('no-store');

    const { adminPage, cookies } = await loginAsAdmin();
    expect(adminPage.headers['cache-control']).toContain('no-store');

    const ordersApi = await request(app).get('/api/pesanan').set('Cookie', cookies);
    expect(ordersApi.headers['cache-control']).toContain('no-store');
  });

  it('blocks XSS markup payloads across order, product, rekening, and rejection inputs', async () => {
    const xssOrder = await request(app).post('/api/pesanan').send({
      nama: '<script>alert(1)</script>',
      tanggal_acara: '2026-12-25',
      alamat: 'Wenang, Manado',
      lokasi_manual: true,
      items: [{ id_makanan: 1, jumlah: 1 }],
    });
    expect(xssOrder.status).toBe(400);
    expect(xssOrder.body.message).toMatch(/HTML|skrip|tidak valid/i);
    expect(query).not.toHaveBeenCalled();

    const { cookies, csrfToken } = await loginAsAdmin();

    const xssProduk = await request(app)
      .post('/api/produk')
      .set('Cookie', cookies)
      .set('X-CSRF-Token', csrfToken)
      .send({
        makanan: '<img src=x onerror=alert(1)>',
        harga: 25000,
        stok: 5,
        deskripsi: 'Menu uji',
      });
    expect(xssProduk.status).toBe(400);

    const dirtyPriceProduk = await request(app)
      .post('/api/produk')
      .set('Cookie', cookies)
      .set('X-CSRF-Token', csrfToken)
      .send({
        makanan: 'Cakalang Uji',
        harga: '-25000',
        stok: 5,
        deskripsi: 'Menu uji',
      });
    expect(dirtyPriceProduk.status).toBe(400);

    const xssRekening = await request(app)
      .post('/api/rekening')
      .set('Cookie', cookies)
      .set('X-CSRF-Token', csrfToken)
      .send({
        nama_bank: 'Bank BCA',
        nomor_rekening: '1234-5678',
        atas_nama: 'javascript:alert(1)',
      });
    expect(xssRekening.status).toBe(400);

    const xssReject = await request(app)
      .patch('/api/pesanan/77/status')
      .set('Cookie', cookies)
      .set('X-CSRF-Token', csrfToken)
      .send({ status: 'Ditolak', alasan_penolakan: '<svg onload=alert(1)>' });
    expect(xssReject.status).toBe(400);
  });

  it('prevents single-item order stock bypass and SQL/malformed order-code probing', async () => {
    const overStockSingle = await request(app).post('/api/pesanan').send({
      nama: 'Budi',
      id_makanan: 1,
      jumlah: 99,
      tanggal_acara: '2026-12-25',
      alamat: 'Wenang, Manado',
      lokasi_manual: true,
    });
    expect(overStockSingle.status).toBe(400);
    expect(overStockSingle.body.message).toMatch(/tidak mencukupi/i);

    query.mockClear();
    const badCode = await request(app).get('/api/pesanan/status/MAN-1%27%20OR%201=1--');
    expect(badCode.status).toBe(400);
    expect(query).not.toHaveBeenCalled();

    const objInjectionChat = await request(app).post('/api/chat').send({ message: { $ne: '' } });
    expect(objInjectionChat.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it('blocks prototype pollution payloads, malformed JSON, and oversized non-upload payloads', async () => {
    const protoPollute = await request(app)
      .post('/api/chat')
      .set('Content-Type', 'application/json')
      .send('{"message":"halo","__proto__":{"polluted":true}}');
    expect(protoPollute.status).toBe(400);
    expect(protoPollute.body.message).toMatch(/tidak diizinkan/i);

    const malformed = await request(app)
      .post('/api/chat')
      .set('Content-Type', 'application/json')
      .send('{"message":');
    expect(malformed.status).toBe(400);
    expect(malformed.body.message).toMatch(/JSON tidak valid/i);

    const oversized = await request(app)
      .post('/api/chat')
      .send({ message: 'a'.repeat(120 * 1024) });
    expect(oversized.status).toBe(413);
  });

  it('blocks cross-origin mutations, enforces CSRF on logout, and strips dead CSRF scripts from public home page', async () => {
    const crossOrigin = await request(app)
      .post('/api/pesanan')
      .set('Origin', 'https://attacker.example')
      .send({ nama: 'Ayu' });
    expect(crossOrigin.status).toBe(403);

    const { cookies, csrfToken } = await loginAsAdmin();

    const homeAsAdmin = await request(app).get('/').set('Cookie', cookies);
    expect(homeAsAdmin.status).toBe(200);
    expect(homeAsAdmin.text).not.toContain('X-CSRF-Token');
    expect(homeAsAdmin.text).toContain('name="_csrf"');

    const logoutNoCsrf = await request(app)
      .post('/admin/logout')
      .set('Cookie', cookies);
    expect(logoutNoCsrf.status).toBe(403);

    const logoutWithCsrf = await request(app)
      .post('/admin/logout')
      .set('Cookie', cookies)
      .type('form')
      .send({ _csrf: csrfToken });
    expect(logoutWithCsrf.status).toBe(302);
    expect(logoutWithCsrf.headers.location).toBe('/');

    const afterLogout = await request(app).get('/admin').set('Cookie', cookies);
    expect(afterLogout.status).toBe(302);
    expect(afterLogout.headers.location).toBe('/admin/login');
  });

  it('locks out brute-force admin logins with escalating 1m -> 5m -> 10m cooldowns, disables login button on SSR, and rotates session tokens on re-login', async () => {
    let fakeNow = Date.now();
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeNow);

    try {
      for (let i = 0; i < 4; i += 1) {
        const failRes = await request(app)
          .post('/admin/login')
          .type('form')
          .send({ username: 'admin_sec', password: `salah-${i}` });
        expect(failRes.status).toBe(302);
        expect(failRes.headers.location).toBe('/admin/login?error=1');
      }

      // 5th failed login immediately locks out for 60s (1 minute) with Too many requests message.
      const strike1 = await request(app)
        .post('/admin/login')
        .set('X-Requested-With', 'fetch')
        .type('form')
        .send({ username: 'admin_sec', password: 'salah-4' });
      expect(strike1.status).toBe(429);
      expect(strike1.headers['retry-after']).toBe('60');
      expect(strike1.body).toMatchObject({
        code: 'RATE_LIMITED',
        scope: 'admin-login',
        strike: 1,
        retryAfterSeconds: 60,
        message: 'Too many requests, try again later.',
      });

      // Even refreshing GET /admin/login renders the submit button already disabled + message.
      const lockedPage = await request(app).get('/admin/login');
      expect(lockedPage.status).toBe(200);
      expect(lockedPage.text).toContain('Too many requests, try again later.');
      expect(lockedPage.text).toContain('id="btn-submit-login-page" class="btn btn-primary" disabled');

      // After 1 minute expires, 5 more failures escalate to Strike 2 -> 300s (5 minutes).
      fakeNow += 61 * 1000;
      for (let i = 0; i < 4; i += 1) {
        await request(app).post('/admin/login').type('form').send({ username: 'admin_sec', password: `bad2-${i}` });
      }
      const strike2 = await request(app)
        .post('/admin/login')
        .set('X-Requested-With', 'fetch')
        .type('form')
        .send({ username: 'admin_sec', password: 'bad2-4' });
      expect(strike2.status).toBe(429);
      expect(strike2.body).toMatchObject({ strike: 2, retryAfterSeconds: 300 });
    } finally {
      nowSpy.mockRestore();
    }

    resetRateLimiters();
    const first = await loginAsAdmin();
    const secondLogin = await request(app)
      .post('/admin/login')
      .set('Cookie', first.cookies)
      .type('form')
      .send({ username: 'admin_sec', password: 'KunciAdminKu99!' });
    expect(secondLogin.status).toBe(302);

    const oldSessionCheck = await request(app).get('/admin').set('Cookie', first.cookies);
    expect(oldSessionCheck.status).toBe(302);
    expect(oldSessionCheck.headers.location).toBe('/admin/login');
  });

  it('protects /uploads/bukti behind admin auth with sandbox CSP, blocks traversal, rejects MIME mismatch, and cleans orphan files on DB failure', async () => {
    const buktiDir = path.join(process.cwd(), 'public', 'uploads', 'bukti');
    fs.mkdirSync(buktiDir, { recursive: true });
    const sampleFilename = `bukti-man-deadbeef-${crypto.randomBytes(4).toString('hex')}.png`;
    const sampleAbs = path.join(buktiDir, sampleFilename);
    fs.writeFileSync(sampleAbs, Buffer.from(VALID_PNG_DATA_URL.split(',')[1], 'base64'));
    createdFiles.push(sampleAbs);

    const anonProof = await request(app).get(`/uploads/bukti/${sampleFilename}`);
    expect(anonProof.status).toBe(401);

    const { cookies, adminPage } = await loginAsAdmin();
    // Unsafe javascript: URL from DB must never be rendered as a clickable proof button.
    expect(adminPage.text).not.toContain('javascript:alert(1)');

    const adminProof = await request(app)
      .get(`/uploads/bukti/${sampleFilename}`)
      .set('Cookie', cookies);
    expect(adminProof.status).toBe(200);
    expect(adminProof.headers['content-type']).toContain('image/png');
    expect(adminProof.headers['x-content-type-options']).toBe('nosniff');
    expect(adminProof.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(adminProof.headers['cache-control']).toContain('no-store');

    const traversal = await request(app)
      .get('/uploads/bukti/..%2F..%2Fpackage.json')
      .set('Cookie', cookies);
    expect([400, 404]).toContain(traversal.status);

    const mimeMismatch = await request(app).post('/api/pesanan').send({
      nama: 'Sinta',
      tanggal_acara: '2026-12-26',
      alamat: 'Tikala, Manado',
      lokasi_manual: true,
      metode_pembayaran: 'Transfer ATM',
      bukti_pembayaran_data: VALID_PNG_DATA_URL.replace('data:image/png', 'data:image/jpeg'),
      items: [{ id_makanan: 1, jumlah: 1 }],
    });
    expect(mimeMismatch.status).toBe(400);

    // Simulate DB insert error after file write -> file must be cleaned up.
    const beforeFiles = new Set(fs.readdirSync(buktiDir));
    query.mockImplementation(async (sql) => {
      if (sql.includes('INSERT INTO pesanan')) throw new Error('DB insert failed');
      return { rows: products };
    });
    const failedInsert = await request(app).post('/api/pesanan').send({
      nama: 'Sinta',
      tanggal_acara: '2026-12-26',
      alamat: 'Tikala, Manado',
      lokasi_manual: true,
      metode_pembayaran: 'Transfer ATM',
      bukti_pembayaran_data: VALID_PNG_DATA_URL,
      items: [{ id_makanan: 1, jumlah: 1 }],
    });
    expect(failedInsert.status).toBe(500);
    const afterFiles = fs.readdirSync(buktiDir).filter((name) => !beforeFiles.has(name));
    expect(afterFiles).toEqual([]);
  });

  it('escalates user rate-limit cooldowns 1m -> 5m -> 10m -> 15m on order-status spam without querying DB', async () => {
    let fakeNow = Date.now();
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeNow);

    try {
      // Strike 1: 5 allowed attempts (even invalid format 'qe'), 6th locks for 60s (1 minute).
      for (let i = 0; i < 5; i += 1) {
        const res = await request(app).get('/api/pesanan/status/qe');
        expect(res.status).toBe(400);
      }
      const strike1 = await request(app).get('/api/pesanan/status/MAN-A1B2C3D4');
      expect(strike1.status).toBe(429);
      expect(strike1.body).toMatchObject({
        code: 'RATE_LIMITED',
        scope: 'order-status',
        strike: 1,
        retryAfterSeconds: 60,
        message: 'Too many requests, try again later.',
      });
      expect(strike1.headers['retry-after']).toBe('60');
      expect(query).not.toHaveBeenCalled();

      // Still blocked 30s later -> never hits DB even for valid order code.
      fakeNow += 30 * 1000;
      const stillBlocked = await request(app).get('/api/pesanan/status/MAN-A1B2C3D4');
      expect(stillBlocked.status).toBe(429);
      expect(stillBlocked.body.retryAfterSeconds).toBe(30);
      expect(query).not.toHaveBeenCalled();

      // After 1 minute expires, spamming again triggers Strike 2 -> 300s (5 minutes).
      fakeNow += 31 * 1000;
      for (let i = 0; i < 5; i += 1) {
        await request(app).get('/api/pesanan/status/qe');
      }
      const strike2 = await request(app).get('/api/pesanan/status/qe');
      expect(strike2.status).toBe(429);
      expect(strike2.body).toMatchObject({ strike: 2, retryAfterSeconds: 300 });

      // After 5 minutes expire, spamming again triggers Strike 3 -> 600s (10 minutes).
      fakeNow += 301 * 1000;
      for (let i = 0; i < 5; i += 1) {
        await request(app).get('/api/pesanan/status/qe');
      }
      const strike3 = await request(app).get('/api/pesanan/status/qe');
      expect(strike3.status).toBe(429);
      expect(strike3.body).toMatchObject({ strike: 3, retryAfterSeconds: 600 });

      // After 10 minutes expire, spamming again triggers Strike 4 -> 900s (15 minutes).
      fakeNow += 601 * 1000;
      for (let i = 0; i < 5; i += 1) {
        await request(app).get('/api/pesanan/status/qe');
      }
      const strike4 = await request(app).get('/api/pesanan/status/qe');
      expect(strike4.status).toBe(429);
      expect(strike4.body).toMatchObject({ strike: 4, retryAfterSeconds: 900 });
      expect(query).not.toHaveBeenCalled();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('enforces progressive rate limit on chat and order-create for guests, but lets authenticated admin bypass all user rate limits', async () => {
    // Guest chat spam: 10 allowed, 11th returns 429 (60s).
    for (let i = 0; i < 10; i += 1) {
      const okChat = await request(app).post('/api/chat').send({ message: 'halo' });
      expect(okChat.status).toBe(200);
    }
    const blockedChat = await request(app).post('/api/chat').send({ message: 'halo' });
    expect(blockedChat.status).toBe(429);
    expect(blockedChat.body).toMatchObject({ scope: 'chat', strike: 1, retryAfterSeconds: 60 });

    // Forged admin cookie MUST NOT bypass rate limit.
    const forgedAdmin = await request(app)
      .post('/api/chat')
      .set('Cookie', ['manado_admin=palsu_tidak_valid'])
      .send({ message: 'halo' });
    expect(forgedAdmin.status).toBe(429);

    // Real authenticated admin bypasses user rate limits completely (even on the same IP!).
    const { cookies } = await loginAsAdmin();
    for (let i = 0; i < 15; i += 1) {
      const adminStatus = await request(app)
        .get('/api/pesanan/status/qe')
        .set('Cookie', cookies);
      expect(adminStatus.status).toBe(400);
    }
    for (let i = 0; i < 12; i += 1) {
      const adminChat = await request(app)
        .post('/api/chat')
        .set('Cookie', cookies)
        .send({ message: 'halo' });
      expect(adminChat.status).toBe(200);
    }

    const guestHome = await request(app).get('/');
    expect(guestHome.text).toContain("const IS_ADMIN_USER = 'false' === 'true';");
    expect(guestHome.text).toContain('window.manadoCooldown');

    const adminHome = await request(app).get('/').set('Cookie', cookies);
    expect(adminHome.text).toContain("const IS_ADMIN_USER = 'true' === 'true';");
  });
});
