const crypto = require('crypto');
const auth = require('../middlewares/adminAuth');
const config = require('../config/config');
const { sanitizePlainText } = require('../utils/security');
const {
  isLoginLocked,
  recordLoginFailure,
  clearLoginFailures,
} = require('../middlewares/rateLimit');

const MAX_USERNAME_LEN = 100;
const MAX_PASSWORD_LEN = 256;
const RATE_LIMIT_MESSAGE = 'Too many requests, try again later.';

function wantsJsonResponse(req) {
  return req.get('x-requested-with') === 'fetch'
    || req.accepts(['html', 'json']) === 'json';
}

function sendLoginLockedResponse(req, res, lockState) {
  res.setHeader('Retry-After', String(lockState.retryAfterSec));
  if (wantsJsonResponse(req)) {
    return res.status(429).json({
      status: 'error',
      code: 'RATE_LIMITED',
      scope: 'admin-login',
      message: RATE_LIMIT_MESSAGE,
      retryAfterSeconds: lockState.retryAfterSec,
      blockedUntil: lockState.blockedUntil,
      strike: lockState.strike,
    });
  }
  return res.status(429).render('login', {
    appName: config.appName,
    loginError: RATE_LIMIT_MESSAGE,
    loginLockSeconds: lockState.retryAfterSec,
    loginBlockedUntil: lockState.blockedUntil,
  });
}

function loginPage(req, res) {
  if (res.locals.isAdmin) return res.redirect('/admin');
  const lockState = isLoginLocked(req, '');
  if (lockState.locked) {
    res.setHeader('Retry-After', String(lockState.retryAfterSec));
    res.locals.loginError = RATE_LIMIT_MESSAGE;
  } else if (req.query.locked) {
    res.locals.loginError = RATE_LIMIT_MESSAGE;
  } else if (req.query.error) {
    res.locals.loginError = 'Username atau password salah.';
  } else {
    res.locals.loginError = '';
  }
  res.render('login', {
    appName: config.appName,
    loginLockSeconds: lockState.locked ? lockState.retryAfterSec : 0,
    loginBlockedUntil: lockState.locked ? lockState.blockedUntil : 0,
  });
}

function login(req, res) {
  const rawUser = sanitizePlainText(req.body?.username);
  const rawPass = typeof req.body?.password === 'string' ? req.body.password : '';
  const username = rawUser === null ? '' : rawUser;
  const password = rawPass;

  const lockState = isLoginLocked(req, username);
  if (lockState.locked) {
    return sendLoginLockedResponse(req, res, lockState);
  }

  if (
    !username || username.length > MAX_USERNAME_LEN
    || !password || password.length > MAX_PASSWORD_LEN
  ) {
    const nextLock = recordLoginFailure(req, username);
    if (nextLock.locked) return sendLoginLockedResponse(req, res, nextLock);
    return res.redirect('/admin/login?error=1');
  }

  const expectedUser = process.env.ADMIN_USERNAME || '';
  const expectedHash = process.env.ADMIN_PASSWORD_HASH || '';
  const userBuffer = Buffer.from(username);
  const expectedBuffer = Buffer.from(expectedUser);
  const userMatches = expectedBuffer.length > 0
    && userBuffer.length === expectedBuffer.length
    && crypto.timingSafeEqual(userBuffer, expectedBuffer);
  const passwordMatches = auth.verifyPassword(password, expectedHash);

  if (!userMatches || !passwordMatches) {
    const nextLock = recordLoginFailure(req, username);
    if (nextLock.locked) return sendLoginLockedResponse(req, res, nextLock);
    return res.redirect('/admin/login?error=1');
  }

  clearLoginFailures(req, username);
  auth.createSession(res, req);
  res.redirect('/admin');
}

function logout(req, res) {
  auth.destroySession(req, res);
  res.redirect('/');
}

module.exports = { loginPage, login, logout };
