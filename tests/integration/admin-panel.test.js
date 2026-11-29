import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const request = require('supertest');
const app = require('../../app');
const pool = require('../../config/database');
const products = require('../fixtures/products');

const sampleAdminOrders = [
  {
    id_pesanan: 55,
    kode_pesanan: 'MAN-ATM12345',
    nama_pelanggan: 'Rina',
    makanan: 'Tinutuan (2x)',
    jumlah_porsi: 2,
    tanggal_acara: '2026-12-28',
    alamat: 'Wenang, Manado',
    latitude: 1.482384,
    longitude: 124.840379,
    total_harga: 50000,
    metode_pembayaran: 'Transfer ATM',
    bukti_pembayaran: '/uploads/bukti/bukti-man-atm12345-test.png',
    catatan: 'pedas sedang',
    status: 'Baru',
    alasan_penolakan: null,
  },
];

describe('Admin panel separation & order rejection flow', () => {
  const prevUser = process.env.ADMIN_USERNAME;
  const prevHash = process.env.ADMIN_PASSWORD_HASH;
  let query;

  beforeEach(() => {
    const salt = '0123456789abcdef0123456789abcdef';
    const hash = crypto.scryptSync('rahasia123', salt, 64).toString('hex');
    process.env.ADMIN_USERNAME = 'admin_test';
    process.env.ADMIN_PASSWORD_HASH = `scrypt$${salt}$${hash}`;

    query = vi.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
      if (sql.includes('FROM makanan')) return { rows: products };
      if (sql.includes('FROM pesanan ORDER BY')) return { rows: sampleAdminOrders };
      if (sql.includes('UPDATE pesanan SET status')) {
        return {
          rows: [{
            id_pesanan: Number(params[2]),
            kode_pesanan: 'MAN-ATM12345',
            status: params[0],
            alasan_penolakan: params[1],
          }],
        };
      }
      return { rows: [] };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevUser === undefined) delete process.env.ADMIN_USERNAME;
    else process.env.ADMIN_USERNAME = prevUser;
    if (prevHash === undefined) delete process.env.ADMIN_PASSWORD_HASH;
    else process.env.ADMIN_PASSWORD_HASH = prevHash;
  });

  it('redirects unauthenticated visitors on /admin to /admin/login', async () => {
    const res = await request(app).get('/admin');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/admin/login');
  });

  it('redirects successful admin login to /admin and renders dedicated admin dashboard with proof viewer and reject action', async () => {
    const loginRes = await request(app)
      .post('/admin/login')
      .type('form')
      .send({ username: 'admin_test', password: 'rahasia123' });

    expect(loginRes.status).toBe(302);
    expect(loginRes.headers.location).toBe('/admin');
    const cookies = loginRes.headers['set-cookie'];
    expect(cookies && cookies.length).toBeGreaterThan(0);

    const adminPage = await request(app).get('/admin').set('Cookie', cookies);
    expect(adminPage.status).toBe(200);
    expect(adminPage.text).not.toContain('Panel Dapur Admin');
    expect(adminPage.text).not.toContain('<header class="site-header">');
    expect(adminPage.text).toContain('Daftar Pesanan Masuk');
    expect(adminPage.text).toContain('Kelola Katalog Menu');
    expect(adminPage.text).toContain('Logout Admin');
    expect(adminPage.text).toContain('Lihat Bukti');
    expect(adminPage.text).toContain('Tolak');
    expect(adminPage.text).toContain('id="modal-bukti"');
    expect(adminPage.text).toContain('id="modal-tolak"');

    const csrfMatch = adminPage.text.match(/const CSRF_TOKEN = '([^']+)'/);
    expect(csrfMatch).not.toBeNull();
    const csrfToken = csrfMatch[1];

    const rejectRes = await request(app)
      .patch('/api/pesanan/55/status')
      .set('Cookie', cookies)
      .set('X-CSRF-Token', csrfToken)
      .send({ status: 'Ditolak', alasan_penolakan: 'Bukti transfer tidak terbaca.' });

    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body.data).toMatchObject({
      id_pesanan: 55,
      status: 'Ditolak',
      alasan_penolakan: 'Bukti transfer tidak terbaca.',
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE pesanan SET status'),
      ['Ditolak', 'Bukti transfer tidak terbaca.', '55']
    );
  });

  it('rejects unsupported status values on PATCH /api/pesanan/:id/status', async () => {
    const loginRes = await request(app)
      .post('/admin/login')
      .type('form')
      .send({ username: 'admin_test', password: 'rahasia123' });
    const cookies = loginRes.headers['set-cookie'];
    const adminPage = await request(app).get('/admin').set('Cookie', cookies);
    const csrfToken = adminPage.text.match(/const CSRF_TOKEN = '([^']+)'/)[1];

    const badStatus = await request(app)
      .patch('/api/pesanan/55/status')
      .set('Cookie', cookies)
      .set('X-CSRF-Token', csrfToken)
      .send({ status: 'Ngawur' });

    expect(badStatus.status).toBe(400);
    expect(badStatus.body.message).toMatch(/Ditolak/);
  });
});
