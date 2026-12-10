const config = require('../config/config');
const { getAllMakanan } = require('../models/makananModel');
const { getAllPesanan } = require('../models/pesananModel');
const { getAllRekening } = require('../models/rekeningModel');
const { formatRupiah } = require('../utils/format');
const { isSafeBuktiPath } = require('../utils/security');

async function index(req, res) {
  const [produk, rekening] = await Promise.all([
    getAllMakanan(),
    getAllRekening(),
  ]);

  res.render('index', {
    appName: config.appName,
    bankTransfer: config.bankTransfer,
    rekening,
    produk,
    pesanan: [],
    formatRupiah,
  });
}

async function adminDashboard(req, res) {
  const [produk, pesanan, rekening] = await Promise.all([
    getAllMakanan(),
    getAllPesanan(),
    getAllRekening(),
  ]);

  res.render('admin', {
    appName: config.appName,
    bankTransfer: config.bankTransfer,
    rekening,
    produk,
    pesanan,
    formatRupiah,
    isSafeBuktiPath,
  });
}

module.exports = { index, adminDashboard };
