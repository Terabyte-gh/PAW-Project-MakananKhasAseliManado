const { sessionFor } = require('./adminAuth');

const MAX_BUCKETS = 10000;
const DEFAULT_STRIKE_DECAY_MS = 2 * 60 * 60 * 1000;
const PROGRESSIVE_PENALTY_SECONDS = Object.freeze([60, 300, 600, 900, 1800, 3600]);
const registries = [];

function getClientIp(req) {
  return String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 128);
}

function isAuthenticatedAdmin(req) {
  return Boolean(sessionFor(req));
}

function formatDurationId(seconds) {
  const safe = Math.max(1, Math.ceil(Number(seconds) || 1));
  if (safe < 60) return `${safe} detik`;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  if (secs === 0) return `${mins} menit`;
  return `${mins} menit ${secs} detik`;
}

function pruneExpired(store, now) {
  for (const [key, entry] of store) {
    const expiry = Math.max(entry.resetAt || 0, entry.windowResetAt || 0, entry.blockedUntil || 0, entry.strikeExpiresAt || 0);
    if (expiry <= now) store.delete(key);
  }
  while (store.size >= MAX_BUCKETS) {
    const oldestKey = store.keys().next().value;
    if (oldestKey === undefined) break;
    store.delete(oldestKey);
  }
}

function createRateLimiter({
  windowMs,
  max,
  message = 'Too many requests, try again later.',
  keyGenerator = getClientIp,
  skipAdmin = false,
} = {}) {
  const store = new Map();
  registries.push(store);

  return function rateLimitMiddleware(req, res, next) {
    if (skipAdmin && isAuthenticatedAdmin(req)) {
      return next();
    }

    const now = Date.now();
    if (store.size >= MAX_BUCKETS) {
      pruneExpired(store, now);
    }

    const key = String(keyGenerator(req) || 'unknown');
    let entry = store.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      store.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, max - entry.count);
    const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));

    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    if (entry.count > max) {
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        status: 'error',
        code: 'RATE_LIMITED',
        message,
        retryAfterSeconds: retryAfterSec,
        blockedUntil: entry.resetAt,
      });
    }

    next();
  };
}

function createProgressiveRateLimiter({
  windowMs,
  max,
  scope = 'user',
  penaltyStepsSeconds = PROGRESSIVE_PENALTY_SECONDS,
  strikeDecayMs = DEFAULT_STRIKE_DECAY_MS,
  message = null,
  messagePrefix = 'Terlalu banyak permintaan.',
  keyGenerator = getClientIp,
  skipAdmin = true,
} = {}) {
  const store = new Map();
  registries.push(store);

  function sendBlockedResponse(res, entry, now) {
    const retryAfterSeconds = Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000));
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', '0');
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(entry.blockedUntil / 1000)));
    res.setHeader('Retry-After', String(retryAfterSeconds));

    return res.status(429).json({
      status: 'error',
      code: 'RATE_LIMITED',
      scope,
      message: message || `${messagePrefix} Coba lagi dalam ${formatDurationId(retryAfterSeconds)}.`,
      retryAfterSeconds,
      blockedUntil: entry.blockedUntil,
      strike: entry.strike,
    });
  }

  return function progressiveRateLimitMiddleware(req, res, next) {
    if (skipAdmin && isAuthenticatedAdmin(req)) {
      return next();
    }

    const now = Date.now();
    if (store.size >= MAX_BUCKETS) {
      pruneExpired(store, now);
    }

    const key = String(keyGenerator(req) || 'unknown');
    let entry = store.get(key);
    if (!entry) {
      entry = {
        count: 0,
        windowResetAt: now + windowMs,
        blockedUntil: 0,
        strike: 0,
        strikeExpiresAt: 0,
      };
      store.set(key, entry);
    }

    if (entry.blockedUntil > now) {
      return sendBlockedResponse(res, entry, now);
    }

    if (entry.strikeExpiresAt && now > entry.strikeExpiresAt) {
      entry.strike = 0;
      entry.strikeExpiresAt = 0;
    }

    if (now >= entry.windowResetAt) {
      entry.count = 0;
      entry.windowResetAt = now + windowMs;
    }

    entry.count += 1;

    if (entry.count > max) {
      entry.strike += 1;
      const stepIndex = Math.min(entry.strike - 1, penaltyStepsSeconds.length - 1);
      const penaltySeconds = penaltyStepsSeconds[stepIndex];
      entry.blockedUntil = now + (penaltySeconds * 1000);
      entry.strikeExpiresAt = entry.blockedUntil + strikeDecayMs;
      entry.count = 0;
      entry.windowResetAt = entry.blockedUntil;
      return sendBlockedResponse(res, entry, now);
    }

    const remaining = Math.max(0, max - entry.count);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    next();
  };
}

// Tracks failed admin login attempts with progressive escalation (1m -> 5m -> 10m -> 15m -> 30m -> 60m).
const LOGIN_FAILURE_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5;
const loginFailures = new Map();
registries.push(loginFailures);

function loginFailureKey(req, username) {
  const ip = getClientIp(req);
  const userPart = String(username || '').trim().toLowerCase().slice(0, 64);
  return `${ip}|${userPart}`;
}

function isLoginLocked(req, username) {
  const now = Date.now();
  const keys = [`${getClientIp(req)}|*`];
  if (username) keys.unshift(loginFailureKey(req, username));

  let strongest = null;
  for (const key of keys) {
    const entry = loginFailures.get(key);
    if (!entry) continue;
    if (entry.blockedUntil > now) {
      if (!strongest || entry.blockedUntil > strongest.blockedUntil) {
        strongest = entry;
      }
    } else if (entry.strikeExpiresAt && now > entry.strikeExpiresAt && entry.windowResetAt <= now) {
      loginFailures.delete(key);
    }
  }

  if (strongest) {
    return {
      locked: true,
      retryAfterSec: Math.max(1, Math.ceil((strongest.blockedUntil - now) / 1000)),
      blockedUntil: strongest.blockedUntil,
      strike: strongest.strike,
    };
  }
  return { locked: false, retryAfterSec: 0, blockedUntil: 0, strike: 0 };
}

function recordLoginFailure(req, username) {
  const now = Date.now();
  if (loginFailures.size >= MAX_BUCKETS) {
    pruneExpired(loginFailures, now);
  }
  const keys = [`${getClientIp(req)}|*`];
  if (username) keys.unshift(loginFailureKey(req, username));

  let triggered = null;
  for (const key of keys) {
    let entry = loginFailures.get(key);
    if (!entry) {
      entry = {
        count: 0,
        windowResetAt: now + LOGIN_FAILURE_WINDOW_MS,
        blockedUntil: 0,
        strike: 0,
        strikeExpiresAt: 0,
      };
      loginFailures.set(key, entry);
    }
    if (entry.strikeExpiresAt && now > entry.strikeExpiresAt) {
      entry.strike = 0;
      entry.strikeExpiresAt = 0;
    }
    if (now >= entry.windowResetAt) {
      entry.count = 0;
      entry.windowResetAt = now + LOGIN_FAILURE_WINDOW_MS;
    }
    entry.count += 1;
    if (entry.count >= LOGIN_MAX_FAILURES) {
      entry.strike += 1;
      const stepIndex = Math.min(entry.strike - 1, PROGRESSIVE_PENALTY_SECONDS.length - 1);
      const penaltySeconds = PROGRESSIVE_PENALTY_SECONDS[stepIndex];
      entry.blockedUntil = now + (penaltySeconds * 1000);
      entry.strikeExpiresAt = entry.blockedUntil + DEFAULT_STRIKE_DECAY_MS;
      entry.count = 0;
      entry.windowResetAt = entry.blockedUntil;
      if (!triggered || entry.blockedUntil > triggered.blockedUntil) {
        triggered = {
          locked: true,
          retryAfterSec: penaltySeconds,
          blockedUntil: entry.blockedUntil,
          strike: entry.strike,
        };
      }
    }
  }
  return triggered || { locked: false, retryAfterSec: 0, blockedUntil: 0, strike: 0 };
}

function clearLoginFailures(req, username) {
  if (username) loginFailures.delete(loginFailureKey(req, username));
  loginFailures.delete(`${getClientIp(req)}|*`);
}

function resetRateLimiters() {
  for (const store of registries) {
    store.clear();
  }
}

const orderStatusRateLimiter = createProgressiveRateLimiter({
  windowMs: 30 * 1000,
  max: 5,
  scope: 'order-status',
  skipAdmin: true,
  message: 'Too many requests, try again later.',
});

const chatRateLimiter = createProgressiveRateLimiter({
  windowMs: 30 * 1000,
  max: 10,
  scope: 'chat',
  skipAdmin: true,
  message: 'Too many requests, try again later.',
});

const orderCreateRateLimiter = createProgressiveRateLimiter({
  windowMs: 60 * 1000,
  max: 6,
  scope: 'order-create',
  skipAdmin: true,
  message: 'Too many requests, try again later.',
});

const publicCatalogRateLimiter = createProgressiveRateLimiter({
  windowMs: 30 * 1000,
  max: 30,
  scope: 'catalog',
  skipAdmin: true,
  message: 'Too many requests, try again later.',
});

const loginAttemptRateLimiter = createProgressiveRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 25,
  scope: 'admin-login',
  skipAdmin: true,
  message: 'Too many requests, try again later.',
});

const telegramWebhookRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 60,
  skipAdmin: false,
  message: 'Too many requests, try again later.',
});

module.exports = {
  PROGRESSIVE_PENALTY_SECONDS,
  createRateLimiter,
  createProgressiveRateLimiter,
  chatRateLimiter,
  orderCreateRateLimiter,
  orderStatusRateLimiter,
  publicCatalogRateLimiter,
  loginAttemptRateLimiter,
  telegramWebhookRateLimiter,
  isLoginLocked,
  recordLoginFailure,
  clearLoginFailures,
  resetRateLimiters,
};
