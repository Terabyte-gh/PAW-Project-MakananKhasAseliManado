const config = require('../config/config');
const { getAllMakanan } = require('../models/makananModel');
const { getAllPesanan } = require('../models/pesananModel');
const { formatRupiah } = require('../utils/format');

async function index(req, res) {
  const produk = await getAllMakanan();

  res.render('index', {
    appName: config.appName,
    bankTransfer: config.bankTransfer,
    produk,
    pesanan: [],
    formatRupiah,
  });
}

async function adminDashboard(req, res) {
  const [produk, pesanan] = await Promise.all([
    getAllMakanan(),
    getAllPesanan(),
  ]);

  res.render('admin', {
    appName: config.appName,
    bankTransfer: config.bankTransfer,
    produk,
    pesanan,
    formatRupiah,
  });
}

module.exports = { index, adminDashboard };
