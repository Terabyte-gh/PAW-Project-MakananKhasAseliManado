const fs = require('fs');
const path = require('path');
const pool = require('../config/database');
const {
  GENESIS_PREV_HASH,
  buildOrderCreatedPayload,
  buildStatusUpdatedPayload,
  mineBlock,
  verifyChain,
} = require('../utils/blockchain');

const migrationPath = path.join(
  __dirname,
  '..',
  'database',
  'migrations',
  '006_create_pesanan_blockchain.sql'
);

const MAX_APPEND_RETRIES = 5;
const HEX_64_RE = /^[a-f0-9]{64}$/i;

let tableInitPromise = null;

function ensureBlockchainTable() {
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
      await ensureBlockchainTable();
      return queryFn();
    }
    throw err;
  }
}

function isBlockRow(row) {
  if (!row || typeof row !== 'object') return false;
  return row.block_index !== undefined
    && row.block_hash !== undefined
    && row.previous_hash !== undefined
    && row.kode_pesanan !== undefined;
}

function serializeBlockRow(row) {
  return {
    block_index: Number(row.block_index),
    kode_pesanan: String(row.kode_pesanan || '').trim().toUpperCase(),
    event_type: String(row.event_type || '').trim(),
    payload: row.payload && typeof row.payload === 'object' ? row.payload : null,
    payload_hash: String(row.payload_hash || '').trim().toLowerCase(),
    previous_hash: String(row.previous_hash || '').trim().toLowerCase(),
    nonce: Number(row.nonce) || 0,
    timestamp_iso: String(row.timestamp_iso || '').trim(),
    block_hash: String(row.block_hash || '').trim().toLowerCase(),
  };
}

async function getLatestBlockHead() {
  const result = await runWithTableFallback(() =>
    pool.query(
      'SELECT block_index, block_hash FROM pesanan_blockchain ORDER BY block_index DESC LIMIT 1'
    )
  );
  const row = result?.rows?.[0];
  if (
    row
    && Number.isSafeInteger(Number(row.block_index))
    && Number(row.block_index) > 0
    && typeof row.block_hash === 'string'
    && HEX_64_RE.test(row.block_hash.trim())
  ) {
    return {
      block_index: Number(row.block_index),
      block_hash: row.block_hash.trim().toLowerCase(),
    };
  }
  return null;
}

async function appendBlock({ kode_pesanan, event_type, payload, timestamp_iso }) {
  let lastErr = null;
  for (let attempt = 0; attempt < MAX_APPEND_RETRIES; attempt += 1) {
    const head = await getLatestBlockHead();
    const nextIndex = head ? head.block_index + 1 : 1;
    const prevHash = head ? head.block_hash : GENESIS_PREV_HASH;
    const mined = mineBlock({
      block_index: nextIndex,
      kode_pesanan,
      event_type,
      payload,
      previous_hash: prevHash,
      timestamp_iso: timestamp_iso || new Date().toISOString(),
    });

    try {
      const result = await runWithTableFallback(() =>
        pool.query(
          `INSERT INTO pesanan_blockchain
            (block_index, kode_pesanan, event_type, payload, payload_hash, previous_hash, nonce, timestamp_iso, block_hash)
           VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9)
           RETURNING block_index, kode_pesanan, event_type, payload, payload_hash, previous_hash, nonce, timestamp_iso, block_hash`,
          [
            mined.block_index,
            mined.kode_pesanan,
            mined.event_type,
            JSON.stringify(mined.payload),
            mined.payload_hash,
            mined.previous_hash,
            mined.nonce,
            mined.timestamp_iso,
            mined.block_hash,
          ]
        )
      );
      const inserted = result?.rows?.[0];
      return isBlockRow(inserted) ? serializeBlockRow(inserted) : mined;
    } catch (err) {
      if (err && err.code === '23505') {
        lastErr = err;
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new Error('Gagal menambahkan blok transaksi ke blockchain.');
}

async function recordOrderCreated(pesanan) {
  const payload = buildOrderCreatedPayload(pesanan);
  return appendBlock({
    kode_pesanan: payload.kode_pesanan,
    event_type: 'ORDER_CREATED',
    payload,
  });
}

async function recordStatusUpdated(pesanan, previousStatus = null) {
  const payload = buildStatusUpdatedPayload(pesanan, previousStatus);
  return appendBlock({
    kode_pesanan: payload.kode_pesanan,
    event_type: 'STATUS_UPDATED',
    payload,
  });
}

async function getAllBlocks() {
  const result = await runWithTableFallback(() =>
    pool.query(
      `SELECT block_index, kode_pesanan, event_type, payload, payload_hash, previous_hash, nonce, timestamp_iso, block_hash
       FROM pesanan_blockchain
       ORDER BY block_index ASC`
    )
  );
  const rows = Array.isArray(result?.rows) ? result.rows : [];
  return rows.filter(isBlockRow).map(serializeBlockRow);
}

async function getChainVerification() {
  const startedAt = process.hrtime.bigint();
  const blocks = await getAllBlocks();
  const verification = verifyChain(blocks);
  const verifiedInMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
  return {
    verification: {
      ...verification,
      verifiedInMs: Number(verifiedInMs.toFixed(3)),
    },
    blocks,
  };
}

async function getOrderLedgerSummary(kode) {
  const normalizedKode = String(kode || '').trim().toUpperCase();
  const { verification, blocks } = await getChainVerification();
  const orderBlocks = [];
  for (let i = 0; i < blocks.length; i += 1) {
    if (blocks[i].kode_pesanan === normalizedKode) {
      orderBlocks.push(blocks[i]);
    }
  }
  const latestBlock = orderBlocks.length > 0 ? orderBlocks[orderBlocks.length - 1] : null;
  const relatedIssues = verification.issues.filter(
    (issue) => !issue.kode_pesanan || issue.kode_pesanan === normalizedKode
  );

  return {
    chain_valid: verification.valid,
    total_chain_blocks: verification.totalBlocks,
    verified_in_ms: verification.verifiedInMs,
    recorded: orderBlocks.length > 0,
    latest_block: latestBlock,
    blocks: orderBlocks,
    issues: relatedIssues,
  };
}

module.exports = {
  appendBlock,
  recordOrderCreated,
  recordStatusUpdated,
  getAllBlocks,
  getChainVerification,
  getOrderLedgerSummary,
};
