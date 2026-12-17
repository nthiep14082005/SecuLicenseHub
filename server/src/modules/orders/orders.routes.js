const express = require('express');
const ordersController = require('./orders.controller');
const { requireAuth, requireAdmin } = require('../../middlewares/auth.middleware');

const router = express.Router();

// Lưu ý thứ tự: /my phải đặt TRƯỚC /:id/*
router.post('/', requireAuth, ordersController.createOrder);
router.get('/my', requireAuth, ordersController.getMyOrders);
router.get('/', requireAuth, requireAdmin, ordersController.listAllOrders);
router.patch('/:id/status', requireAuth, requireAdmin, ordersController.updateOrderStatus);
router.get('/:id/verify-integrity', requireAuth, ordersController.verifyOrderIntegrity);

module.exports = router;
