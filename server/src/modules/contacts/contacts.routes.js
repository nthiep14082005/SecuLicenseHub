const express = require('express');
const contactsController = require('./contacts.controller');
const { requireAuth, requireAdmin } = require('../../middlewares/auth.middleware');

const router = express.Router();

router.post('/', contactsController.createContact);
router.get('/', requireAuth, requireAdmin, contactsController.listContacts);
router.patch('/:id/resolve', requireAuth, requireAdmin, contactsController.resolveContact);

module.exports = router;
