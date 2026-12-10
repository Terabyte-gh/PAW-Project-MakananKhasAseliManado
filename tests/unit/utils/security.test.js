import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const {
  escapeHtml,
  sanitizePlainText,
  containsUnsafeMarkupOrScheme,
  sanitizeLogValue,
  hasDangerousKeys,
  isValidPositiveId,
  parseStrictNonNegativeInt,
  isValidOrderCode,
  isValidBankAccountNumber,
  isSafeBuktiFilename,
  isSafeBuktiPath,
} = require('../../../utils/security');

describe('utils/security', () => {
  it('escapes HTML special characters completely', () => {
    expect(escapeHtml('<script>alert("xss" & `1`)</script>\'')).toBe(
      '&lt;script&gt;alert(&quot;xss&quot; &amp; &#96;1&#96;)&lt;/script&gt;&#39;'
    );
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(undefined)).toBe('');
  });

  it('sanitizes control chars and BiDi overrides while rejecting objects', () => {
    expect(sanitizePlainText('  Tinutuan\u0000\u202E Manado\r\nEnak  ')).toBe('Tinutuan Manado Enak');
    expect(sanitizePlainText('Baris 1\r\nBaris 2', { allowNewlines: true })).toBe('Baris 1\nBaris 2');
    expect(sanitizePlainText({ $ne: '' })).toBeNull();
    expect(sanitizePlainText(['a'])).toBeNull();
  });

  it('detects HTML tags, dangerous URI schemes, and inline event handlers', () => {
    expect(containsUnsafeMarkupOrScheme('<script>alert(1)</script>')).toBe(true);
    expect(containsUnsafeMarkupOrScheme('<img src=x onerror=alert(1)>')).toBe(true);
    expect(containsUnsafeMarkupOrScheme('javascript:alert(1)')).toBe(true);
    expect(containsUnsafeMarkupOrScheme('data:text/html;base64,PHNjcmlwdD4=')).toBe(true);
    expect(containsUnsafeMarkupOrScheme('onclick=alert(1)')).toBe(true);
    expect(containsUnsafeMarkupOrScheme('Jl. Sam Ratulangi No. 8, Wenang, Manado (dekat taman)')).toBe(false);
    expect(containsUnsafeMarkupOrScheme('Tinutuan & Cakalang Fufu, Rp25.000/porsi')).toBe(false);
  });

  it('sanitizes log values against CRLF and ANSI injection', () => {
    const forged = '/api/status\r\n[2026-12-03] POST /admin/login -> 200\u001b[31mRED\u001b[0m';
    const cleaned = sanitizeLogValue(forged);
    expect(cleaned).not.toContain('\r');
    expect(cleaned).not.toContain('\n');
    expect(cleaned).not.toContain('\u001b');
    expect(cleaned).toContain('RED');
  });

  it('detects prototype pollution keys recursively', () => {
    const parsed = JSON.parse('{"nested":{"__proto__":{"isAdmin":true}}}');
    expect(hasDangerousKeys(parsed)).toBe(true);
    expect(hasDangerousKeys({ constructor: { prototype: {} } })).toBe(true);
    expect(hasDangerousKeys({ nama: 'Ayu', items: [{ id_makanan: 1, jumlah: 2 }] })).toBe(false);
  });

  it('enforces strict ID, integer, order code, account number, and proof path allowlists', () => {
    expect(isValidPositiveId('42')).toBe(true);
    expect(isValidPositiveId('0')).toBe(false);
    expect(isValidPositiveId('-5')).toBe(false);
    expect(isValidPositiveId('1; DROP TABLE makanan')).toBe(false);
    expect(isValidPositiveId('99999999999999999999')).toBe(false);

    expect(parseStrictNonNegativeInt('25000', { min: 0, max: 100000000 })).toBe(25000);
    expect(parseStrictNonNegativeInt('-100')).toBeNull();
    expect(parseStrictNonNegativeInt('100<script>')).toBeNull();
    expect(parseStrictNonNegativeInt('1e5')).toBeNull();

    expect(isValidOrderCode('MAN-A1B2C3D4')).toBe(true);
    expect(isValidOrderCode("MAN-1' OR 1=1--")).toBe(false);
    expect(isValidOrderCode('INVALID')).toBe(false);

    expect(isValidBankAccountNumber('001-2233-4455')).toBe(true);
    expect(isValidBankAccountNumber('<script>123</script>')).toBe(false);

    expect(isSafeBuktiFilename('bukti-man-a1b2c3d4-deadbeef.png')).toBe(true);
    expect(isSafeBuktiFilename('../secret.png')).toBe(false);
    expect(isSafeBuktiFilename('payload.svg')).toBe(false);

    expect(isSafeBuktiPath('/uploads/bukti/bukti-man-a1b2c3d4-deadbeef.jpg')).toBe(true);
    expect(isSafeBuktiPath('javascript:alert(1)')).toBe(false);
    expect(isSafeBuktiPath('/uploads/bukti/../secret.png')).toBe(false);
    expect(isSafeBuktiPath('https://evil.example/a.png')).toBe(false);
  });
});
