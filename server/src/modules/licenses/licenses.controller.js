const { endpoint } = require('../../utils/http.util');
const licenses = require('./licenses.service');

exports.getMyLicenses = endpoint(async req => ({ data: await licenses.list(req.user.userId) }));
exports.revealLicenseKey = endpoint(async req => ({ data: await licenses.reveal(req) }));
exports.createDownloadLink = endpoint(async req => ({ data: await licenses.link(req) }));
exports.downloadBySignedToken = endpoint(async (req, res) => {
  const { buffer, filename } = await licenses.download(req);
  res.attachment(filename).send(buffer);
});
