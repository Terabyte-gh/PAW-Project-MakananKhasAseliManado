const fs = require('fs');
const path = require('path');
const express = require('express');
const config = require('./config/config');
const logger = require('./middlewares/logger');
const webRoutes = require('./routes/webRoutes');
const apiRoutes = require('./routes/apiRoutes');
const { viewAdmin, sessionFor } = require('./middlewares/adminAuth');
const {
  securityHeaders,
  sanitizeRequestPayload,
  rejectCrossOriginMutation,
} = require('./middlewares/securityHeaders');
const { isSafeBuktiFilename, sanitizeLogValue } = require('./utils/security');

const app = express();
const BUKTI_DIR = path.resolve(__dirname, 'public', 'uploads', 'bukti');
const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

app.disable('x-powered-by');
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use(securityHeaders);
app.use(logger);

const urlencodedParser = express.urlencoded({ extended: false, limit: '50kb', parameterLimit: 50 });
const jsonSmall = express.json({ limit: '100kb' });
const jsonOrderUpload = express.json({ limit: '4mb' });

app.use(urlencodedParser);
app.use((req, res, next) => {
  const normalizedPath = req.path.replace(/\/+$/, '');
  if (req.method === 'POST' && normalizedPath === '/api/pesanan') {
    return jsonOrderUpload(req, res, next);
  }
  return jsonSmall(req, res, next);
});

app.use(sanitizeRequestPayload);
app.use(rejectCrossOriginMutation);
app.use(viewAdmin);

app.get('/uploads/bukti/:filename', (req, res) => {
  if (!sessionFor(req)) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    return res.status(401).json({ status: 'error', message: 'Login admin diperlukan.' });
  }

  const filename = String(req.params.filename || '');
  if (!isSafeBuktiFilename(filename)) {
    return res.status(400).json({ status: 'error', message: 'Nama file bukti tidak valid.' });
  }

  const targetPath = path.resolve(BUKTI_DIR, filename);
  if (!targetPath.startsWith(`${BUKTI_DIR}${path.sep}`)) {
    return res.status(400).json({ status: 'error', message: 'Jalur file tidak valid.' });
  }

  const ext = path.extname(filename).toLowerCase();
  const mime = MIME_BY_EXT[ext];
  if (!mime) {
    return res.status(404).json({ status: 'error', message: 'Bukti pembayaran tidak ditemukan.' });
  }

  let fd;
  try {
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
    fd = fs.openSync(targetPath, flags);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      return res.status(404).json({ status: 'error', message: 'Bukti pembayaran tidak ditemukan.' });
    }
    const data = fs.readFileSync(fd);
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    return res.status(200).send(data);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ELOOP')) {
      return res.status(404).json({ status: 'error', message: 'Bukti pembayaran tidak ditemukan.' });
    }
    return res.status(500).json({ status: 'error', message: 'Gagal membaca bukti pembayaran.' });
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }
});

app.use('/uploads/bukti', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  if (!sessionFor(req)) {
    return res.status(401).json({ status: 'error', message: 'Login admin diperlukan.' });
  }
  return res.status(404).json({ status: 'error', message: 'Bukti pembayaran tidak ditemukan.' });
});

app.use(express.static(path.join(__dirname, 'public'), {
  dotfiles: 'ignore',
  index: false,
  etag: true,
  maxAge: '1h',
}));

app.use('/', webRoutes);
app.use('/api', apiRoutes);

app.use((req, res) => {
  res.status(404).json({
    status: 'error',
    message: 'Endpoint tidak ditemukan',
  });
});

app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({
      status: 'error',
      message: 'Format JSON tidak valid.',
    });
  }
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({
      status: 'error',
      message: 'Ukuran permintaan melebihi batas yang diizinkan.',
    });
  }
  console.error(`[error] ${sanitizeLogValue(err?.message || 'Unexpected error')}`);
  res.status(500).json({
    status: 'error',
    message: 'Terjadi kesalahan pada server',
  });
});

if (require.main === module) {
  app.listen(config.port, () => {
    console.log(`Server ${config.appName} jalan di http://localhost:${config.port}`);
  });
}

module.exports = app;
