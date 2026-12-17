const { endpoint } = require('../../utils/http.util');
const contacts = require('./contacts.service');

exports.createContact = endpoint(async req => ({
  statusCode: 201, message: 'Đã nhận yêu cầu hỗ trợ.', data: await contacts.create(req.body)
}));
exports.listContacts = endpoint(req => contacts.list(req.query));
exports.resolveContact = endpoint(async req => ({ data: await contacts.resolve(req) }));
