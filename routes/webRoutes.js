const express = require('express');
const homeController = require('../controllers/homeController');
const authController = require('../controllers/authController');
const { requireAdminPage, requireAdminLogoutCsrf } = require('../middlewares/adminAuth');
const { noStore } = require('../middlewares/securityHeaders');
const { loginAttemptRateLimiter } = require('../middlewares/rateLimit');

const router = express.Router();

router.get('/', homeController.index);
router.get('/admin', noStore, requireAdminPage, homeController.adminDashboard);
router.get('/admin/login', noStore, authController.loginPage);
router.post('/admin/login', noStore, loginAttemptRateLimiter, authController.login);
router.post('/admin/logout', noStore, requireAdminLogoutCsrf, authController.logout);

module.exports = router;
