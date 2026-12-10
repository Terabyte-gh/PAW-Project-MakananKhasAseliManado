import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const request = require('supertest');
process.env.GEMINI_API_KEY = 'test-api-key';
const app = require('../../app');
const pool = require('../../config/database');
const products = require('../fixtures/products');
let query;

describe('API integration: chat and order routes', () => {
  beforeEach(() => {
    query = vi.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
      if (sql.includes('WHERE id_makanan')) return { rows: [products[0]] };
      if (sql.includes('FROM pesanan WHERE kode_pesanan')) {
        const kode = params?.[0];
        if (kode === 'MAN-TEST123') {
          return {
            rows: [{
              kode_pesanan: 'MAN-TEST123',
              makanan: 'Tinutuan',
              jumlah_porsi: 2,
              total_harga: 50000,
              metode_pembayaran: 'COD',
              status: 'Diproses',
              alasan_penolakan: null,
            }],
          };
        }
        if (kode === 'MAN-TOLAK01') {
          return {
            rows: [{
              kode_pesanan: 'MAN-TOLAK01',
              makanan: 'Tinutuan',
              jumlah_porsi: 1,
              total_harga: 25000,
              metode_pembayaran: 'Transfer ATM',
              status: 'Ditolak',
              alasan_penolakan: 'Bukti transfer tidak valid.',
            }],
          };
        }
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO pesanan')) return { rows: [{
        id_pesanan: 11, kode_pesanan: 'MAN-TEST123', nama_pelanggan: 'Ayu',
        makanan: 'Tinutuan', jumlah_porsi: 2, total_harga: 50000,
      }] };
      return { rows: products };
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: 'Tinutuan seharga Rp25.000.' }] } }] }),
    }));
  });

  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('accepts a casual greeting and returns a friendly menu prompt', async () => {
    const response = await request(app).post('/api/chat').send({ message: 'halo bang' });
    expect(response.status).toBe(200);
    expect(response.body.reply).toMatch(/Halo, bro/i);
    expect(response.body.reply).toMatch(/lihat menu|pesan makanan/i);
    expect(query).not.toHaveBeenCalled();
  });

  it('validates chat input before searching or calling Gemini', async () => {
    const response = await request(app).post('/api/chat').send({ message: '   ' });
    expect(response.status).toBe(400);
    expect(response.body.message).toMatch(/wajib diisi/);
    expect(query).not.toHaveBeenCalled();
  });

  it('passes a catalog question through controller and model response formatting', async () => {
    const response = await request(app).post('/api/chat').send({ message: 'harga Tinutuan' });
    expect(response.status).toBe(200);
    expect(response.body.reply).toBe('Tinutuan seharga Rp25.000.');
    expect(query).toHaveBeenCalledWith(expect.stringContaining('SELECT id_makanan'));
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('rejects invalid orders and saves valid orders with the computed total', async () => {
    const invalid = await request(app).post('/api/pesanan').send({ nama: '', jumlah: 0 });
    expect(invalid.status).toBe(400);
    expect(query).not.toHaveBeenCalled();

    const response = await request(app).post('/api/pesanan').send({
      nama: 'Ayu', id_makanan: 1, jumlah: 2, tanggal_acara: '2026-12-25', alamat: 'Manado', lokasi_manual: true,
    });
    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({ nama_pelanggan: 'Ayu', makanan: 'Tinutuan', total_harga: 50000 });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO pesanan'), expect.arrayContaining(['Ayu', 'Tinutuan', 2, expect.any(String), 'Manado', 50000]));
  });

  it('checks order status directly inside chat for valid, rejected, and unknown codes (US-04)', async () => {
    const found = await request(app).post('/api/chat').send({ message: 'MAN-TEST123' });
    expect(found.status).toBe(200);
    expect(found.body.reply).toContain('Status pesanan MAN-TEST123: Diproses.');

    const rejected = await request(app).post('/api/chat').send({ message: 'cek status MAN-TOLAK01' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.reply).toContain('Status pesanan MAN-TOLAK01: Ditolak.');
    expect(rejected.body.reply).toContain('Bukti transfer tidak valid.');

    const missing = await request(app).post('/api/chat').send({ message: 'MAN-TIDAKADA' });
    expect(missing.status).toBe(200);
    expect(missing.body.reply).toBe('Kode pesanan tidak ditemukan.');
  });

  it('answers delivery area FAQ even when a dish name is mentioned and returns a real error if Gemini fails (US-01)', async () => {
    const areaRes = await request(app).post('/api/chat').send({ message: 'area antar tinutuan ke mana?' });
    expect(areaRes.status).toBe(200);
    expect(areaRes.body.reply).toMatch(/Manado/i);
    expect(fetch).not.toHaveBeenCalled();

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    const errorRes = await request(app).post('/api/chat').send({ message: 'harga Tinutuan berapa?' });
    expect(errorRes.status).toBe(503);
    expect(errorRes.body).toMatchObject({
      status: 'error',
      code: 'AI_UNAVAILABLE',
    });
    expect(errorRes.body.reply).toBeUndefined();
    expect(errorRes.body.message).toMatch(/tidak dapat terhubung|coba lagi/i);
  });
});
