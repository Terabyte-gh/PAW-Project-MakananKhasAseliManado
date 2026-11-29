const express = require('express');
const apiController = require('../controllers/apiController');
const { requireAdmin } = require('../middlewares/adminAuth');

const router = express.Router();

router.get('/status', apiController.getStatus);
router.post('/chat', apiController.postChat);
router.post('/pesanan', apiController.createPesanan);
router.get('/pesanan/status/:kode', apiController.getStatusPesanan);
router.get('/pesanan', requireAdmin, apiController.getPesanan);
router.patch('/pesanan/:id/status', requireAdmin, apiController.updateStatusPesanan);
router.get('/produk', apiController.getProduk);
router.get('/produk/:id', apiController.getProdukById);
router.post('/produk', requireAdmin, apiController.createProduk);
router.put('/produk/:id', requireAdmin, apiController.updateProduk);
router.delete('/produk/:id', requireAdmin, apiController.deleteProduk);
router.get('/rekening', apiController.getRekening);
router.post('/rekening', requireAdmin, apiController.createRekening);
router.put('/rekening/:id', requireAdmin, apiController.updateRekening);
router.delete('/rekening/:id', requireAdmin, apiController.deleteRekening);

module.exports = router;
