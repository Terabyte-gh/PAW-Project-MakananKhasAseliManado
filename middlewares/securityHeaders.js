const crypto = require('crypto');
const { hasDangerousKeys, isSameOriginRequest } = require('../utils/security');

function buildCspHeader(nonce) {
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https://tile.openstreetmap.org https://*.tile.openstreetmap.org",
    "connect-src 'self'",
    "manifest-src 'self'",
  ].join('; ');
}

function securityHeaders(req, res, next) {
  const nonce = crypto.randomBytes(16).toString('base64');
  res.locals.cspNonce = nonce;

  res.setHeader('Content-Security-Policy', buildCspHeader(nonce));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), payment=(), usb=(), geolocation=(self)');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');

  if (req.secure || process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  next();
}

function noStore(req, res, next) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
}

function sanitizeRequestPayload(req, res, next) {
  if (hasDangerousKeys(req.body) || hasDangerousKeys(req.query)) {
    return res.status(400).json({
      status: 'error',
      message: 'Permintaan mengandung properti yang tidak diizinkan.',
    });
  }
  next();
}

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function rejectCrossOriginMutation(req, res, next) {
  if (MUTATION_METHODS.has(req.method) && !isSameOriginRequest(req)) {
    return res.status(403).json({
      status: 'error',
      message: 'Permintaan lintas origin tidak diizinkan.',
    });
  }
  next();
}

module.exports = {
  buildCspHeader,
  securityHeaders,
  noStore,
  sanitizeRequestPayload,
  rejectCrossOriginMutation,
};
