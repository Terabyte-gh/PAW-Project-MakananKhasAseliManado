const config = require('../config/config');
const { getAllMakanan } = require('../models/makananModel');
const { getAllPesanan } = require('../models/pesananModel');
const { getAllRekening } = require('../models/rekeningModel');
const { getChainVerification } = require('../models/blockchainModel');
const { formatShortHash } = require('../utils/blockchain');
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
  const [produk, pesanan, rekening, chainState] = await Promise.all([
    getAllMakanan(),
    getAllPesanan(),
    getAllRekening(),
    getChainVerification(),
  ]);

  res.render('admin', {
    appName: config.appName,
    bankTransfer: config.bankTransfer,
    rekening,
    produk,
    pesanan,
    blockchainVerification: chainState.verification,
    blockchainBlocks: chainState.blocks.slice(-30).reverse(),
    formatShortHash,
    formatRupiah,
    isSafeBuktiPath,
  });
}

module.exports = { index, adminDashboard };
