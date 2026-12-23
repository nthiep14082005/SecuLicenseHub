const express = require('express');
const licensesController = require('./licenses.controller');
const { requireAuth } = require('../../middlewares/auth.middleware');

const router = express.Router();

router.get('/my', requireAuth, licensesController.getMyLicenses);
router.get('/download', licensesController.downloadBySignedToken);
router.post('/:id/reveal', requireAuth, licensesController.revealLicenseKey);
router.post('/:id/download-link', requireAuth, licensesController.createDownloadLink);

module.exports = router;
