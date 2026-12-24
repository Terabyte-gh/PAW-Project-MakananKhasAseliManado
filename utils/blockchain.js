const crypto = require('crypto');

const GENESIS_PREV_HASH = '0'.repeat(64);
const BLOCK_DIFFICULTY = 2;
const MAX_DIFFICULTY = 4;
const MAX_MINE_NONCE = 1000000;
const HEX_64_RE = /^[a-f0-9]{64}$/;
const ALLOWED_EVENT_TYPES = Object.freeze(['ORDER_CREATED', 'STATUS_UPDATED']);

function canonicalize(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  if (typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      const val = value[key];
      if (val !== undefined) {
        sorted[key] = canonicalize(val);
      }
    }
    return sorted;
  }
  return value;
}

function canonicalStringify(value) {
  return JSON.stringify(canonicalize(value));
}

function sha256Hex(input) {
  return crypto.createHash('sha256').update(String(input), 'utf8').digest('hex');
}

function buildCustomerFingerprint({ nama = '', alamat = '', tanggal = '' } = {}) {
  const normalized = [
    String(nama || '').trim().toLocaleLowerCase('id-ID'),
    String(alamat || '').trim().toLocaleLowerCase('id-ID'),
    String(tanggal || '').trim(),
  ].join('|');
  return sha256Hex(normalized).slice(0, 16);
}

function normalizeDateIso(value) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  return String(value).trim().slice(0, 10) || null;
}

function buildOrderCreatedPayload(pesanan) {
  return canonicalize({
    kode_pesanan: String(pesanan?.kode_pesanan || '').trim().toUpperCase(),
    makanan: String(pesanan?.makanan || '').trim(),
    jumlah_porsi: Number(pesanan?.jumlah_porsi) || 0,
    total_harga: Number(pesanan?.total_harga) || 0,
    metode_pembayaran: String(pesanan?.metode_pembayaran || 'COD').trim(),
    has_bukti_pembayaran: Boolean(pesanan?.bukti_pembayaran),
    tanggal_acara: normalizeDateIso(pesanan?.tanggal_acara),
    status: String(pesanan?.status || 'Baru').trim(),
    customer_fingerprint: buildCustomerFingerprint({
      nama: pesanan?.nama_pelanggan,
      alamat: pesanan?.alamat,
      tanggal: normalizeDateIso(pesanan?.tanggal_acara),
    }),
  });
}

function buildStatusUpdatedPayload(pesanan, previousStatus = null) {
  const status = String(pesanan?.status || '').trim();
  return canonicalize({
    kode_pesanan: String(pesanan?.kode_pesanan || '').trim().toUpperCase(),
    previous_status: previousStatus ? String(previousStatus).trim() : null,
    status,
    alasan_penolakan: status === 'Ditolak' && pesanan?.alasan_penolakan
      ? String(pesanan.alasan_penolakan).trim()
      : null,
  });
}

function computePayloadHash(payload) {
  return sha256Hex(canonicalStringify(payload));
}

function computeBlockHash({
  block_index,
  kode_pesanan,
  event_type,
  payload_hash,
  previous_hash,
  nonce,
  timestamp_iso,
}) {
  const preimage = [
    String(Number(block_index)),
    String(kode_pesanan || '').trim().toUpperCase(),
    String(event_type || '').trim(),
    String(payload_hash || '').trim().toLowerCase(),
    String(previous_hash || '').trim().toLowerCase(),
    String(Number(nonce)),
    String(timestamp_iso || '').trim(),
  ].join('|');
  return sha256Hex(preimage);
}

function mineBlock({
  block_index,
  kode_pesanan,
  event_type,
  payload,
  previous_hash = GENESIS_PREV_HASH,
  timestamp_iso = new Date().toISOString(),
  difficulty = BLOCK_DIFFICULTY,
}) {
  if (!ALLOWED_EVENT_TYPES.includes(event_type)) {
    throw new Error(`Unsupported blockchain event_type: ${event_type}`);
  }
  const indexNum = Number(block_index);
  if (!Number.isSafeInteger(indexNum) || indexNum < 1) {
    throw new Error('block_index must be a positive safe integer.');
  }

  const normalizedKode = String(kode_pesanan || '').trim().toUpperCase();
  if (!normalizedKode) {
    throw new Error('kode_pesanan is required for mining a block.');
  }
  const safeDifficulty = Math.min(MAX_DIFFICULTY, Math.max(0, Number(difficulty) || 0));
  const normalizedPayload = canonicalize(payload);
  const payloadHash = computePayloadHash(normalizedPayload);
  const prevHash = String(previous_hash || GENESIS_PREV_HASH).trim().toLowerCase();
  if (!HEX_64_RE.test(prevHash)) {
    throw new Error('previous_hash must be a valid 64-character SHA-256 hex digest.');
  }
  const targetPrefix = '0'.repeat(safeDifficulty);

  let nonce = 0;
  let blockHash = '';
  while (nonce <= MAX_MINE_NONCE) {
    blockHash = computeBlockHash({
      block_index: indexNum,
      kode_pesanan: normalizedKode,
      event_type,
      payload_hash: payloadHash,
      previous_hash: prevHash,
      nonce,
      timestamp_iso,
    });
    if (!targetPrefix || blockHash.startsWith(targetPrefix)) {
      break;
    }
    nonce += 1;
  }
  if (nonce > MAX_MINE_NONCE) {
    throw new Error('Exceeded maximum mining nonce limit.');
  }

  return {
    block_index: indexNum,
    kode_pesanan: normalizedKode,
    event_type,
    payload: normalizedPayload,
    payload_hash: payloadHash,
    previous_hash: prevHash,
    nonce,
    timestamp_iso,
    block_hash: blockHash,
  };
}

function parsePayloadObject(rawPayload) {
  if (rawPayload && typeof rawPayload === 'object') return rawPayload;
  if (typeof rawPayload === 'string') {
    try {
      return JSON.parse(rawPayload);
    } catch (_) {
      return null;
    }
  }
  return null;
}

function verifyChain(blocks, { difficulty = BLOCK_DIFFICULTY } = {}) {
  const list = Array.isArray(blocks) ? blocks : [];
  const targetPrefix = '0'.repeat(Math.max(0, Number(difficulty) || 0));
  const issues = [];

  let expectedPrevHash = GENESIS_PREV_HASH;

  for (let i = 0; i < list.length; i += 1) {
    const raw = list[i] || {};
    const expectedIndex = i + 1;
    const blockIndex = Number(raw.block_index);
    const kodePesanan = String(raw.kode_pesanan || '').trim().toUpperCase();
    const eventType = String(raw.event_type || '').trim();
    const prevHash = String(raw.previous_hash || '').trim().toLowerCase();
    const storedPayloadHash = String(raw.payload_hash || '').trim().toLowerCase();
    const storedBlockHash = String(raw.block_hash || '').trim().toLowerCase();
    const nonce = Number(raw.nonce);
    const timestampIso = String(raw.timestamp_iso || '').trim();
    const payloadObj = parsePayloadObject(raw.payload);

    if (blockIndex !== expectedIndex) {
      issues.push({
        block_index: Number.isFinite(blockIndex) ? blockIndex : expectedIndex,
        kode_pesanan: kodePesanan,
        reason: `Urutan block_index tidak sesuai (diharapkan ${expectedIndex}, terbaca ${raw.block_index}).`,
      });
    }

    if (!ALLOWED_EVENT_TYPES.includes(eventType)) {
      issues.push({
        block_index: expectedIndex,
        kode_pesanan: kodePesanan,
        reason: `Tipe event tidak valid (${eventType || 'kosong'}).`,
      });
    }

    if (prevHash !== expectedPrevHash) {
      issues.push({
        block_index: expectedIndex,
        kode_pesanan: kodePesanan,
        reason: 'previous_hash tidak cocok dengan block_hash blok sebelumnya.',
      });
    }

    if (!Number.isInteger(nonce) || nonce < 0) {
      issues.push({
        block_index: expectedIndex,
        kode_pesanan: kodePesanan,
        reason: 'Nilai nonce blok tidak valid.',
      });
    }

    if (!timestampIso || Number.isNaN(Date.parse(timestampIso))) {
      issues.push({
        block_index: expectedIndex,
        kode_pesanan: kodePesanan,
        reason: 'Format timestamp_iso blok tidak valid.',
      });
    }

    if (!HEX_64_RE.test(storedPayloadHash)) {
      issues.push({
        block_index: expectedIndex,
        kode_pesanan: kodePesanan,
        reason: 'Format payload_hash bukan SHA-256 64 karakter hex.',
      });
    } else if (!payloadObj) {
      issues.push({
        block_index: expectedIndex,
        kode_pesanan: kodePesanan,
        reason: 'Payload transaksi rusak atau tidak dapat dibaca.',
      });
    } else {
      const recalculatedPayloadHash = computePayloadHash(payloadObj);
      if (recalculatedPayloadHash !== storedPayloadHash) {
        issues.push({
          block_index: expectedIndex,
          kode_pesanan: kodePesanan,
          reason: 'payload_hash tidak cocok dengan isi transaksi (indikasi perubahan data).',
        });
      }
    }

    const recalculatedBlockHash = computeBlockHash({
      block_index: blockIndex,
      kode_pesanan: kodePesanan,
      event_type: eventType,
      payload_hash: storedPayloadHash,
      previous_hash: prevHash,
      nonce,
      timestamp_iso: timestampIso,
    });

    if (!HEX_64_RE.test(storedBlockHash) || recalculatedBlockHash !== storedBlockHash) {
      issues.push({
        block_index: expectedIndex,
        kode_pesanan: kodePesanan,
        reason: 'block_hash tidak cocok dengan perhitungan SHA-256 blok.',
      });
    } else if (targetPrefix && !storedBlockHash.startsWith(targetPrefix)) {
      issues.push({
        block_index: expectedIndex,
        kode_pesanan: kodePesanan,
        reason: `block_hash tidak memenuhi tingkat kesulitan bukti kerja (${difficulty} nol awal).`,
      });
    }

    expectedPrevHash = storedBlockHash;
  }

  return {
    valid: issues.length === 0,
    totalBlocks: list.length,
    latestHash: list.length > 0
      ? String(list[list.length - 1].block_hash || '').trim().toLowerCase()
      : GENESIS_PREV_HASH,
    difficulty,
    issues,
  };
}

function formatShortHash(hash) {
  const clean = String(hash || '').trim();
  if (clean.length <= 18) return clean || '-';
  return `${clean.slice(0, 10)}...${clean.slice(-6)}`;
}

module.exports = {
  GENESIS_PREV_HASH,
  BLOCK_DIFFICULTY,
  ALLOWED_EVENT_TYPES,
  canonicalStringify,
  sha256Hex,
  buildCustomerFingerprint,
  buildOrderCreatedPayload,
  buildStatusUpdatedPayload,
  computePayloadHash,
  computeBlockHash,
  mineBlock,
  verifyChain,
  formatShortHash,
};
