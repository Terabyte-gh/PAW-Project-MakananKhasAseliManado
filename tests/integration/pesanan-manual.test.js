import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const request = require('supertest');
const app = require('../../app');
const pool = require('../../config/database');
const products = require('../fixtures/products');

const VALID_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

describe('API integration: manual cart checkout (COD & Transfer ATM)', () => {
  let query;
  const createdUploadPaths = [];

  beforeEach(() => {
    query = vi.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
      if (sql.includes('INSERT INTO pesanan')) {
        const [
          kode,
          nama,
          makanan,
          jumlah,
          tanggal,
          alamat,
          latitude,
          longitude,
          total,
          metodePembayaran,
          buktiPembayaran,
          catatan,
        ] = params;
        return {
          rows: [{
            id_pesanan: 21,
            kode_pesanan: kode,
            nama_pelanggan: nama,
            makanan,
            jumlah_porsi: jumlah,
            tanggal_acara: tanggal,
            alamat,
            latitude,
            longitude,
            total_harga: total,
            metode_pembayaran: metodePembayaran,
            bukti_pembayaran: buktiPembayaran,
            catatan,
            status: 'Baru',
          }],
        };
      }
      return { rows: products };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    while (createdUploadPaths.length > 0) {
      const relPath = createdUploadPaths.pop();
      const absPath = path.join(process.cwd(), 'public', relPath.replace(/^\/+/, ''));
      if (fs.existsSync(absPath)) fs.unlinkSync(absPath);
    }
  });

  it('saves a multi-item COD cart order with computed total, notes, and Manado coordinates', async () => {
    const response = await request(app).post('/api/pesanan').send({
      nama: 'Dina',
      tanggal_acara: '2026-12-25',
      alamat: 'Jl. Sam Ratulangi No. 8, Wenang, Manado',
      latitude: 1.482384,
      longitude: 124.840379,
      lokasi_manual: false,
      metode_pembayaran: 'COD',
      items: [
        { id_makanan: 1, jumlah: 2, catatan: 'pedas sedang' },
        { id_makanan: 2, jumlah: 3, catatan: 'hangat' },
      ],
    });

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({
      nama_pelanggan: 'Dina',
      makanan: 'Tinutuan (2x), Panada (3x)',
      jumlah_porsi: 5,
      total_harga: 74000,
      metode_pembayaran: 'COD',
      bukti_pembayaran: null,
      catatan: 'Tinutuan: pedas sedang | Panada: hangat',
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO pesanan'),
      expect.arrayContaining(['Dina', 'Tinutuan (2x), Panada (3x)', 5, 74000, 'COD', null])
    );
  });

  it('rejects Transfer ATM orders when bukti pembayaran is missing', async () => {
    const response = await request(app).post('/api/pesanan').send({
      nama: 'Rudi',
      tanggal_acara: '2026-12-25',
      alamat: 'Malalayang, Manado',
      lokasi_manual: true,
      metode_pembayaran: 'Transfer ATM',
      items: [{ id_makanan: 1, jumlah: 1 }],
    });

    expect(response.status).toBe(400);
    expect(response.body.message).toMatch(/Bukti pembayaran wajib diunggah/i);
    expect(query).not.toHaveBeenCalled();
  });

  it('rejects Transfer ATM orders when uploaded file has invalid image magic bytes', async () => {
    const fakeBase64 = `data:image/png;base64,${Buffer.from('bukan-file-gambar-asli').toString('base64')}`;
    const response = await request(app).post('/api/pesanan').send({
      nama: 'Rudi',
      tanggal_acara: '2026-12-25',
      alamat: 'Malalayang, Manado',
      lokasi_manual: true,
      metode_pembayaran: 'Transfer ATM',
      bukti_pembayaran_data: fakeBase64,
      items: [{ id_makanan: 1, jumlah: 1 }],
    });

    expect(response.status).toBe(400);
    expect(response.body.message).toMatch(/Format bukti pembayaran harus berupa gambar/i);
    expect(query).not.toHaveBeenCalled();
  });

  it('accepts Transfer ATM orders with valid PNG proof image and saves the receipt file', async () => {
    const response = await request(app).post('/api/pesanan').send({
      nama: 'Sinta',
      tanggal_acara: '2026-12-26',
      alamat: 'Tikala, Manado',
      lokasi_manual: true,
      metode_pembayaran: 'Transfer ATM',
      bukti_pembayaran_data: VALID_PNG_DATA_URL,
      items: [{ id_makanan: 1, jumlah: 2, catatan: 'tanpa kemangi' }],
    });

    expect(response.status).toBe(201);
    expect(response.body.data.metode_pembayaran).toBe('Transfer ATM');
    expect(response.body.data.bukti_pembayaran).toMatch(/^\/uploads\/bukti\/bukti-man-[a-f0-9]+-[a-f0-9]+\.png$/);
    createdUploadPaths.push(response.body.data.bukti_pembayaran);

    const savedFile = path.join(process.cwd(), 'public', response.body.data.bukti_pembayaran.replace(/^\/+/, ''));
    expect(fs.existsSync(savedFile)).toBe(true);
  });

  it('rejects cart items exceeding available stock', async () => {
    const response = await request(app).post('/api/pesanan').send({
      nama: 'Andi',
      tanggal_acara: '2026-12-26',
      alamat: 'Wanea, Manado',
      lokasi_manual: true,
      metode_pembayaran: 'COD',
      items: [{ id_makanan: 1, jumlah: 99 }],
    });

    expect(response.status).toBe(400);
    expect(response.body.message).toMatch(/Stok Tinutuan tidak mencukupi/i);
  });
});
