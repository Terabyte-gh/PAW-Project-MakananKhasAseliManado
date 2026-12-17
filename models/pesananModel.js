const fs = require('fs');
const path = require('path');
const pool = require('../config/database');

const migrationFiles = [
  path.join(__dirname, '..', 'database', 'migrations', '003_add_payment_to_pesanan.sql'),
  path.join(__dirname, '..', 'database', 'migrations', '004_add_rejected_status_to_pesanan.sql'),
];

let migrationPromise = null;

function ensureLatestSchema() {
  if (!migrationPromise) {
    migrationPromise = (async () => {
      for (const filePath of migrationFiles) {
        const sql = fs.readFileSync(filePath, 'utf8');
        await pool.query(sql);
      }
    })().catch((err) => {
      migrationPromise = null;
      throw err;
    });
  }
  return migrationPromise;
}

async function runWithSchemaFallback(queryFn) {
  try {
    return await queryFn();
  } catch (err) {
    if (err && (err.code === '42703' || err.code === '22001' || err.code === '23514')) {
      await ensureLatestSchema();
      return queryFn();
    }
    throw err;
  }
}

async function buatPesanan({
  kode,
  nama,
  makanan,
  jumlah,
  tanggal,
  alamat,
  latitude,
  longitude,
  total,
  metodePembayaran = 'COD',
  buktiPembayaran = null,
  catatan = null,
}) {
  const result = await runWithSchemaFallback(() =>
    pool.query(
      `INSERT INTO pesanan
        (kode_pesanan, nama_pelanggan, makanan, jumlah_porsi, tanggal_acara, alamat, latitude, longitude, total_harga, metode_pembayaran, bukti_pembayaran, catatan)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING id_pesanan, kode_pesanan, nama_pelanggan, makanan, jumlah_porsi,
         tanggal_acara, alamat, latitude, longitude, total_harga, metode_pembayaran, bukti_pembayaran, catatan, status, alasan_penolakan, dibuat_pada`,
      [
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
      ]
    )
  );
  return result.rows[0];
}

async function getPesananByKode(kode) {
  const result = await runWithSchemaFallback(() =>
    pool.query(
      `SELECT kode_pesanan, makanan, jumlah_porsi, total_harga, metode_pembayaran, status, alasan_penolakan, dibuat_pada
       FROM pesanan WHERE kode_pesanan = $1`,
      [kode]
    )
  );
  return result.rows[0];
}

async function getPesananAdminByKode(kode) {
  const result = await runWithSchemaFallback(() =>
    pool.query(
      `SELECT kode_pesanan, nama_pelanggan, makanan, jumlah_porsi, tanggal_acara, alamat,
         total_harga, metode_pembayaran, catatan, status, alasan_penolakan, dibuat_pada
       FROM pesanan WHERE kode_pesanan = $1`,
      [kode]
    )
  );
  return result.rows[0];
}

async function getAllPesanan() {
  const result = await runWithSchemaFallback(() =>
    pool.query(
      `SELECT id_pesanan, kode_pesanan, nama_pelanggan, makanan, jumlah_porsi,
         tanggal_acara, alamat, latitude, longitude, total_harga, metode_pembayaran, bukti_pembayaran, catatan, status, alasan_penolakan, dibuat_pada
       FROM pesanan ORDER BY dibuat_pada DESC`
    )
  );
  return result.rows;
}

async function updateStatusPesanan(id, status, alasanPenolakan = null) {
  const alasan = status === 'Ditolak' ? (alasanPenolakan || null) : null;
  const result = await runWithSchemaFallback(() =>
    pool.query(
      `UPDATE pesanan SET status = $1, alasan_penolakan = $2 WHERE id_pesanan = $3
       RETURNING id_pesanan, kode_pesanan, status, alasan_penolakan`,
      [status, alasan, id]
    )
  );
  return result.rows[0];
}

module.exports = {
  buatPesanan,
  getPesananByKode,
  getPesananAdminByKode,
  getAllPesanan,
  updateStatusPesanan,
};
