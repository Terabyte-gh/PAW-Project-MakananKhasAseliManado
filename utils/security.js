const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
};

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const BIDI_CHARS_RE = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const ANSI_ESCAPE_RE = /\u001B\[[0-9;?]*[ -/]*[@-~]/g;
const UNSAFE_SCHEME_RE = /(?:javascript|vbscript)\s*:|data\s*:\s*text\/html/i;
const INLINE_EVENT_RE = /\bon(?:abort|blur|change|click|dblclick|error|focus|input|keydown|keypress|keyup|load|mousedown|mouseenter|mouseleave|mousemove|mouseout|mouseover|mouseup|pointerdown|pointerenter|pointerover|reset|resize|scroll|select|submit|toggle|touchstart|unload|animationstart|transitionend)\s*=/i;

function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[&<>"'`]/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

function sanitizePlainText(value, { allowNewlines = false } = {}) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
    return null;
  }
  let text = String(value)
    .normalize('NFC')
    .replace(CONTROL_CHARS_RE, '')
    .replace(BIDI_CHARS_RE, '');

  if (allowNewlines) {
    text = text.replace(/\r\n?/g, '\n');
  } else {
    text = text.replace(/[\r\n]+/g, ' ');
  }

  return text.trim();
}

function containsUnsafeMarkupOrScheme(value) {
  if (typeof value !== 'string') return true;
  if (/[<>]/.test(value)) return true;
  if (UNSAFE_SCHEME_RE.test(value)) return true;
  if (INLINE_EVENT_RE.test(value)) return true;
  return false;
}

function sanitizeLogValue(value, maxLength = 240) {
  const cleaned = String(value ?? '')
    .replace(ANSI_ESCAPE_RE, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim();
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength)}...` : cleaned;
}

function hasDangerousKeys(value, depth = 0) {
  if (depth > 20 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasDangerousKeys(item, depth + 1));
  }
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) return true;
    if (hasDangerousKeys(value[key], depth + 1)) return true;
  }
  return false;
}

function isValidPositiveId(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return false;
  const text = String(raw).trim();
  if (!/^[1-9]\d{0,11}$/.test(text)) return false;
  const num = Number(text);
  return Number.isSafeInteger(num) && num > 0;
}

function parseStrictNonNegativeInt(raw, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) return null;
  const num = Number(text);
  if (!Number.isSafeInteger(num) || num < min || num > max) return null;
  return num;
}

function isValidOrderCode(value) {
  return typeof value === 'string' && /^MAN-[A-Z0-9]{4,16}$/.test(value);
}

function isValidBankAccountNumber(value) {
  return typeof value === 'string' && /^[0-9][0-9\s-]{2,49}$/.test(value);
}

function isSafeBuktiFilename(value) {
  return typeof value === 'string'
    && /^[a-z0-9][a-z0-9._-]{0,120}\.(jpg|jpeg|png|webp)$/i.test(value)
    && !value.includes('..');
}

function isSafeBuktiPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/uploads/bukti/')) return false;
  const filename = value.slice('/uploads/bukti/'.length);
  if (filename.includes('/') || filename.includes('\\')) return false;
  return isSafeBuktiFilename(filename);
}

function isSameOriginRequest(req) {
  const origin = req.get('origin');
  if (!origin) return true;
  if (origin === 'null') return false;

  const host = req.get('host');
  if (!host) return false;

  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return parsed.host.toLowerCase() === host.toLowerCase();
  } catch (_) {
    return false;
  }
}

module.exports = {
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
  isSameOriginRequest,
};
