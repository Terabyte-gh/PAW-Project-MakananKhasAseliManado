import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const {
  GENESIS_PREV_HASH,
  BLOCK_DIFFICULTY,
  canonicalStringify,
  buildCustomerFingerprint,
  buildOrderCreatedPayload,
  buildStatusUpdatedPayload,
  computePayloadHash,
  computeBlockHash,
  mineBlock,
  verifyChain,
  formatShortHash,
} = require('../../../utils/blockchain');

describe('utils/blockchain', () => {
  it('canonicalizes JSON keys deterministically regardless of insertion order', () => {
    const a = { z: 1, a: { c: 3, b: 2 } };
    const b = { a: { b: 2, c: 3 }, z: 1 };
    expect(canonicalStringify(a)).toBe(canonicalStringify(b));
    expect(computePayloadHash(a)).toBe(computePayloadHash(b));
  });

  it('builds a non-PII customer fingerprint and canonical order payloads', () => {
    const fp1 = buildCustomerFingerprint({ nama: 'Ayu', alamat: 'Wenang, Manado', tanggal: '2026-12-25' });
    const fp2 = buildCustomerFingerprint({ nama: '  ayu ', alamat: 'wenang, manado', tanggal: '2026-12-25' });
    expect(fp1).toMatch(/^[a-f0-9]{16}$/);
    expect(fp1).toBe(fp2);

    const payload = buildOrderCreatedPayload({
      kode_pesanan: 'man-abc12345',
      nama_pelanggan: 'Ayu Rahasia',
      alamat: 'Jl. Rahasia No. 1, Manado',
      makanan: 'Tinutuan',
      jumlah_porsi: 2,
      total_harga: 50000,
      metode_pembayaran: 'COD',
      tanggal_acara: '2026-12-25',
      status: 'Baru',
    });

    expect(payload.kode_pesanan).toBe('MAN-ABC12345');
    expect(payload.customer_fingerprint).toMatch(/^[a-f0-9]{16}$/);
    expect(JSON.stringify(payload)).not.toContain('Ayu Rahasia');
    expect(JSON.stringify(payload)).not.toContain('Jl. Rahasia');
  });

  it('mines chained blocks with SHA-256 PoW difficulty and verifies an intact chain', () => {
    const b1 = mineBlock({
      block_index: 1,
      kode_pesanan: 'MAN-CHAIN001',
      event_type: 'ORDER_CREATED',
      payload: buildOrderCreatedPayload({
        kode_pesanan: 'MAN-CHAIN001',
        nama_pelanggan: 'Dina',
        alamat: 'Manado',
        makanan: 'Tinutuan',
        jumlah_porsi: 2,
        total_harga: 50000,
        metode_pembayaran: 'COD',
        tanggal_acara: '2026-12-25',
        status: 'Baru',
      }),
      previous_hash: GENESIS_PREV_HASH,
      timestamp_iso: '2026-12-24T07:00:00.000Z',
    });

    expect(b1.previous_hash).toBe(GENESIS_PREV_HASH);
    expect(b1.block_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(b1.block_hash.startsWith('0'.repeat(BLOCK_DIFFICULTY))).toBe(true);
    expect(computeBlockHash(b1)).toBe(b1.block_hash);

    const b2 = mineBlock({
      block_index: 2,
      kode_pesanan: 'MAN-CHAIN001',
      event_type: 'STATUS_UPDATED',
      payload: buildStatusUpdatedPayload({
        kode_pesanan: 'MAN-CHAIN001',
        status: 'Diproses',
        alasan_penolakan: null,
      }),
      previous_hash: b1.block_hash,
      timestamp_iso: '2026-12-24T07:05:00.000Z',
    });

    const verification = verifyChain([b1, b2]);
    expect(verification.valid).toBe(true);
    expect(verification.totalBlocks).toBe(2);
    expect(verification.latestHash).toBe(b2.block_hash);
    expect(verification.issues).toEqual([]);
  });

  it('detects payload tampering, broken previous_hash links, and invalid block hashes', () => {
    const b1 = mineBlock({
      block_index: 1,
      kode_pesanan: 'MAN-TAMPER01',
      event_type: 'ORDER_CREATED',
      payload: buildOrderCreatedPayload({
        kode_pesanan: 'MAN-TAMPER01',
        makanan: 'Tinutuan',
        jumlah_porsi: 2,
        total_harga: 50000,
        status: 'Baru',
      }),
      previous_hash: GENESIS_PREV_HASH,
      timestamp_iso: '2026-12-24T07:00:00.000Z',
    });

    const b2 = mineBlock({
      block_index: 2,
      kode_pesanan: 'MAN-TAMPER01',
      event_type: 'STATUS_UPDATED',
      payload: buildStatusUpdatedPayload({ kode_pesanan: 'MAN-TAMPER01', status: 'Selesai' }),
      previous_hash: b1.block_hash,
      timestamp_iso: '2026-12-24T07:10:00.000Z',
    });

    const tamperedPayload = { ...b1, payload: { ...b1.payload, total_harga: 1000 } };
    const payloadCheck = verifyChain([tamperedPayload, b2]);
    expect(payloadCheck.valid).toBe(false);
    expect(payloadCheck.issues.some((i) => i.reason.includes('payload_hash'))).toBe(true);

    const brokenLink = { ...b2, previous_hash: 'f'.repeat(64) };
    const linkCheck = verifyChain([b1, brokenLink]);
    expect(linkCheck.valid).toBe(false);
    expect(linkCheck.issues.some((i) => i.reason.includes('previous_hash'))).toBe(true);

    const badIndex = { ...b2, block_index: 5 };
    const indexCheck = verifyChain([b1, badIndex]);
    expect(indexCheck.valid).toBe(false);
    expect(indexCheck.issues.some((i) => i.reason.includes('block_index'))).toBe(true);
  });

  it('rejects malformed hashes, negative nonces, invalid timestamps, and empty order codes', () => {
    expect(() => mineBlock({
      block_index: 1,
      kode_pesanan: '',
      event_type: 'ORDER_CREATED',
      payload: {},
    })).toThrow(/kode_pesanan/);

    expect(() => mineBlock({
      block_index: 1,
      kode_pesanan: 'MAN-BADPREV1',
      event_type: 'ORDER_CREATED',
      payload: {},
      previous_hash: 'not-a-hex-hash',
    })).toThrow(/previous_hash/);

    const check = verifyChain([{
      block_index: 1,
      kode_pesanan: 'MAN-BADBLK01',
      event_type: 'ORDER_CREATED',
      payload: { status: 'Baru' },
      payload_hash: 'not-hex',
      previous_hash: GENESIS_PREV_HASH,
      nonce: -1,
      timestamp_iso: 'bukan-tanggal',
      block_hash: 'not-hex',
    }]);

    expect(check.valid).toBe(false);
    expect(check.issues.some((i) => i.reason.includes('nonce'))).toBe(true);
    expect(check.issues.some((i) => i.reason.includes('timestamp_iso'))).toBe(true);
    expect(check.issues.some((i) => i.reason.includes('payload_hash'))).toBe(true);
  });

  it('formats hashes cleanly into short previews', () => {
    expect(formatShortHash('00112233445566778899aabbccddeeff')).toBe('0011223344...ddeeff');
    expect(formatShortHash('')).toBe('-');
  });
});
