const { sanitizeLogValue } = require('../utils/security');

function logger(req, res, next) {
  const timestamp = new Date().toISOString();
  const startedAt = Date.now();

  res.on('finish', () => {
    const duration = Date.now() - startedAt;
    const safeMethod = sanitizeLogValue(req.method, 16);
    const safeUrl = sanitizeLogValue(req.originalUrl, 240);
    console.log(
      `[${timestamp}] ${safeMethod} ${safeUrl} -> ${res.statusCode} (${duration}ms)`
    );
  });

  next();
}

module.exports = logger;
