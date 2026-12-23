const express = require('express');
const searchController = require('./search.controller');
const { requireAuth, requireAdmin } = require('../../middlewares/auth.middleware');

const router = express.Router();

router.get('/', searchController.searchProducts);
router.post('/sync', requireAuth, requireAdmin, searchController.syncAllProducts);

module.exports = router;
