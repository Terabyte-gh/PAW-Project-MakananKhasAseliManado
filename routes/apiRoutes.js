const express = require('express');
const apiController = require('../controllers/apiController');
const telegramController = require('../controllers/telegramController');
const { requireAdmin } = require('../middlewares/adminAuth');
const { noStore } = require('../middlewares/securityHeaders');
const {
  chatRateLimiter,
  orderCreateRateLimiter,
  orderStatusRateLimiter,
  publicCatalogRateLimiter,
  telegramWebhookRateLimiter,
} = require('../middlewares/rateLimit');

const router = express.Router();

router.get('/status', apiController.getStatus);
router.post('/chat', chatRateLimiter, apiController.postChat);
router.post('/telegram/webhook', noStore, telegramWebhookRateLimiter, telegramController.postWebhook);
router.post('/pesanan', noStore, orderCreateRateLimiter, apiController.createPesanan);
router.get('/pesanan/status/:kode', noStore, orderStatusRateLimiter, apiController.getStatusPesanan);
router.get('/pesanan', noStore, requireAdmin, apiController.getPesanan);
router.patch('/pesanan/:id/status', noStore, requireAdmin, apiController.updateStatusPesanan);
router.get('/blockchain', noStore, publicCatalogRateLimiter, apiController.getBlockchain);
router.get('/blockchain/verify', noStore, publicCatalogRateLimiter, apiController.verifyBlockchain);
router.get('/blockchain/pesanan/:kode', noStore, orderStatusRateLimiter, apiController.getBlockchainByOrder);
router.get('/produk', publicCatalogRateLimiter, apiController.getProduk);
router.get('/produk/:id', publicCatalogRateLimiter, apiController.getProdukById);
router.post('/produk', noStore, requireAdmin, apiController.createProduk);
router.put('/produk/:id', noStore, requireAdmin, apiController.updateProduk);
router.delete('/produk/:id', noStore, requireAdmin, apiController.deleteProduk);
router.get('/rekening', publicCatalogRateLimiter, apiController.getRekening);
router.post('/rekening', noStore, requireAdmin, apiController.createRekening);
router.put('/rekening/:id', noStore, requireAdmin, apiController.updateRekening);
router.delete('/rekening/:id', noStore, requireAdmin, apiController.deleteRekening);

module.exports = router;
