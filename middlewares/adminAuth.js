const crypto = require('crypto');

const sessions = new Map();
const cookieName = 'manado_admin';
const maxAgeMs = 8 * 60 * 60 * 1000;
const idleTimeoutMs = 2 * 60 * 60 * 1000;
const maxActiveSessions = 100;

function isSecureCookie(req) {
  return process.env.NODE_ENV === 'production' || Boolean(req && req.secure);
}

function cookieOptions(req) {
  return `Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(maxAgeMs / 1000)}${isSecureCookie(req) ? '; Secure' : ''}`;
}

function readCookie(req) {
  const raw = req.headers.cookie || '';
  const entry = raw.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${cookieName}=`));
  return entry ? entry.slice(cookieName.length + 1) : '';
}

function pruneSessions(now) {
  for (const [token, session] of sessions) {
    if (session.expiresAt < now || (now - session.lastActivityAt) > idleTimeoutMs) {
      sessions.delete(token);
    }
  }
  while (sessions.size >= maxActiveSessions) {
    const oldestToken = sessions.keys().next().value;
    if (oldestToken === undefined) break;
    sessions.delete(oldestToken);
  }
}

function sessionFor(req) {
  const token = readCookie(req);
  if (!token) return null;
  const session = sessions.get(token);
  const now = Date.now();
  if (!session || session.expiresAt < now || (now - session.lastActivityAt) > idleTimeoutMs) {
    sessions.delete(token);
    return null;
  }
  session.lastActivityAt = now;
  return session;
}

function hasValidCsrf(req, session) {
  const csrf = req.get('x-csrf-token') || req.body?._csrf;
  const csrfBuffer = Buffer.from(String(csrf || ''));
  const expectedCsrfBuffer = Buffer.from(session.csrf);
  return csrfBuffer.length === expectedCsrfBuffer.length
    && crypto.timingSafeEqual(csrfBuffer, expectedCsrfBuffer);
}

function requireAdmin(req, res, next) {
  const session = sessionFor(req);
  if (!session) {
    return res.status(401).json({ status: 'error', message: 'Login admin diperlukan.' });
  }
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    req.admin = true;
    return next();
  }
  if (!hasValidCsrf(req, session)) {
    return res.status(403).json({ status: 'error', message: 'Token keamanan tidak valid.' });
  }
  req.admin = true;
  next();
}

function requireAdminPage(req, res, next) {
  const session = sessionFor(req);
  if (!session) {
    return res.redirect('/admin/login');
  }
  req.admin = true;
  next();
}

function requireAdminLogoutCsrf(req, res, next) {
  const session = sessionFor(req);
  if (!session) {
    return next();
  }
  if (!hasValidCsrf(req, session)) {
    return res.status(403).json({ status: 'error', message: 'Token keamanan tidak valid.' });
  }
  next();
}

function viewAdmin(req, res, next) {
  const session = sessionFor(req);
  res.locals.isAdmin = Boolean(session);
  res.locals.csrfToken = session?.csrf || '';
  next();
}

function createSession(res, req) {
  const now = Date.now();
  if (req) {
    const existingToken = readCookie(req);
    if (existingToken) sessions.delete(existingToken);
  }
  pruneSessions(now);
  const token = crypto.randomBytes(32).toString('base64url');
  const csrf = crypto.randomBytes(32).toString('base64url');
  sessions.set(token, {
    csrf,
    createdAt: now,
    lastActivityAt: now,
    expiresAt: now + maxAgeMs,
  });
  res.setHeader('Set-Cookie', `${cookieName}=${token}; ${cookieOptions(req)}`);
  return csrf;
}

function destroySession(req, res) {
  const token = readCookie(req);
  if (token) sessions.delete(token);
  res.setHeader(
    'Set-Cookie',
    `${cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${isSecureCookie(req) ? '; Secure' : ''}`
  );
}

function verifyPassword(password, encoded) {
  const [algorithm, salt, expected] = String(encoded || '').split('$');
  if (algorithm !== 'scrypt' || !salt || !/^[a-f0-9]{128}$/i.test(expected || '')) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(actual, Buffer.from(expected, 'hex'));
}

function clearAllSessions() {
  sessions.clear();
}

module.exports = {
  requireAdmin,
  requireAdminPage,
  requireAdminLogoutCsrf,
  viewAdmin,
  createSession,
  destroySession,
  verifyPassword,
  sessionFor,
  clearAllSessions,
};
