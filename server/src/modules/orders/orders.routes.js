const express = require('express');
const ordersController = require('./orders.controller');
const { requireAuth, requireAdmin } = require('../../middlewares/auth.middleware');

const router = express.Router();

// Lưu ý thứ tự: các route tĩnh (/my, /vietqr/*) phải đặt TRƯỚC /:id/*
router.post('/', requireAuth, ordersController.createOrder);
router.get('/my/summary', requireAuth, ordersController.getMyOrdersSummary);
router.get('/my', requireAuth, ordersController.getMyOrders);

// VietQR Partner Auth & Transaction-Sync Webhook + SePay IPN
router.post('/vietqr/token_generate', ordersController.generateVietqrPartnerToken);
router.post('/vietqr/webhook', ordersController.handleVietqrWebhook);
router.post('/vietqr/transaction-sync', ordersController.handleVietqrWebhook);
router.post('/sepay/ipn', ordersController.handleSepayIpn);

router.get('/', requireAuth, requireAdmin, ordersController.listAllOrders);
router.patch('/:id/status', requireAuth, requireAdmin, ordersController.updateOrderStatus);
router.get('/:id/verify-integrity', requireAuth, ordersController.verifyOrderIntegrity);
router.get('/:id/vietqr', requireAuth, ordersController.getOrderVietqrSession);
router.post('/:id/vietqr/simulate', requireAuth, ordersController.simulateVietqrPayment);
router.post('/:id/sepay/checkout', requireAuth, ordersController.createSepayCheckout);
router.post('/:id/sepay/verify', requireAuth, ordersController.verifySepayPayment);

module.exports = router;
