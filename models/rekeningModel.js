const fs = require('fs');
const path = require('path');
const pool = require('../config/database');

const migrationPath = path.join(
  __dirname,
  '..',
  'database',
  'migrations',
  '005_create_rekening_atm.sql'
);

let tableInitPromise = null;

function ensureRekeningTable() {
  if (!tableInitPromise) {
    const sql = fs.readFileSync(migrationPath, 'utf8');
    tableInitPromise = pool.query(sql).catch((err) => {
      tableInitPromise = null;
      throw err;
    });
  }
  return tableInitPromise;
}

async function runWithTableFallback(queryFn) {
  try {
    return await queryFn();
  } catch (err) {
    if (err && err.code === '42P01') {
      await ensureRekeningTable();
      return queryFn();
    }
    throw err;
  }
}

async function getAllRekening() {
  const result = await runWithTableFallback(() =>
    pool.query(
      'SELECT id_rekening, nama_bank, nomor_rekening, atas_nama FROM rekening_atm ORDER BY id_rekening ASC'
    )
  );
  return result.rows;
}

async function createRekening({ nama_bank, nomor_rekening, atas_nama }) {
  const result = await runWithTableFallback(() =>
    pool.query(
      `INSERT INTO rekening_atm (nama_bank, nomor_rekening, atas_nama)
       VALUES ($1, $2, $3)
       RETURNING id_rekening, nama_bank, nomor_rekening, atas_nama`,
      [nama_bank, nomor_rekening, atas_nama]
    )
  );
  return result.rows[0];
}

async function updateRekening(id, { nama_bank, nomor_rekening, atas_nama }) {
  const result = await runWithTableFallback(() =>
    pool.query(
      `UPDATE rekening_atm
       SET nama_bank = $1, nomor_rekening = $2, atas_nama = $3
       WHERE id_rekening = $4
       RETURNING id_rekening, nama_bank, nomor_rekening, atas_nama`,
      [nama_bank, nomor_rekening, atas_nama, id]
    )
  );
  return result.rows[0];
}

async function deleteRekening(id) {
  const result = await runWithTableFallback(() =>
    pool.query(
      'DELETE FROM rekening_atm WHERE id_rekening = $1 RETURNING id_rekening, nama_bank, nomor_rekening, atas_nama',
      [id]
    )
  );
  return result.rows[0];
}

module.exports = {
  getAllRekening,
  createRekening,
  updateRekening,
  deleteRekening,
};
