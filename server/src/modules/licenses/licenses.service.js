const path = require('node:path');
const fs = require('node:fs/promises');
const { query } = require('../../db/pool');
const { check, integer } = require('../../utils/http.util');
const { writeAuditLog } = require('../../utils/audit.util');
const { decryptAesGcm, createSignedDownloadToken, verifySignedDownloadToken,
  verifyOrderHmac, computeSha256Hex } = require('../../utils/crypto.util');
const { assertNoPathTraversal } = require('../../middlewares/upload.middleware');

const assets = process.env.LICENSE_ASSET_DIR || path.resolve(__dirname, '../../../uploads/assets');
const ttlSeconds = 300;

async function audit(req, action, licenseId, severity = 'INFO', userId = req.user?.userId) {
  await writeAuditLog({ req, userId, action, resource: 'licenses', severity, metadata: { licenseId } });
}

async function list(userId) {
  const { rows } = await query(`SELECT k.license_id AS "licenseId", k.order_id AS "orderId",
      k.assigned_at AS "assignedAt", p.product_name AS "ProductName", o.status,
      p.file_sha256 AS "FileSha256", p.asset_filename IS NOT NULL AS "hasFile"
    FROM license_keys k JOIN products p USING (product_id) JOIN orders o USING (order_id)
    WHERE k.owner_user_id = $1 AND o.user_id = $1 AND k.status = 'ASSIGNED'
    ORDER BY k.license_id DESC`, [userId]);
  return rows.map(row => ({ ...row, maskedKey: 'XXXX-XXXX-••••' }));
}

async function authorized(req, id, userId, reveal = false) {
  const licenseId = integer(id);
  const { rows: [row] } = await query(`SELECT k.*, p.asset_filename, p.file_sha256,
      o.status AS order_status, o.user_id, o.integrity_hmac, o.created_at AS ordered, o.total_amount
    FROM license_keys k JOIN products p USING (product_id) LEFT JOIN orders o USING (order_id)
    WHERE k.license_id = $1`, [licenseId]);
  if (!row || row.owner_user_id !== userId || row.user_id !== userId) {
    await audit(req, reveal ? 'IDOR_KEY_REVEAL_BLOCKED' : 'IDOR_DOWNLOAD_BLOCKED', licenseId, 'CRITICAL', userId);
    check(false, 'Bạn không có quyền sử dụng license này.', 403);
  }
  check(row.status === 'ASSIGNED' && ['CONFIRMED', 'COMPLETED'].includes(row.order_status),
    'License chưa được kích hoạt.', 403);
  check(verifyOrderHmac({ orderId: row.order_id, userId, totalAmount: row.total_amount,
    createdAt: row.ordered, integrityHmac: row.integrity_hmac }), 'Hóa đơn không hợp lệ.', 403);
  return row;
}

async function reveal(req) {
  const row = await authorized(req, req.params.id, req.user.userId, true);
  const licenseKey = decryptAesGcm({ encryptedKey: row.encrypted_key, iv: row.iv, authTag: row.auth_tag });
  await audit(req, 'LICENSE_REVEALED', row.license_id);
  return { licenseKey };
}

function filePath(filename) {
  check(filename, 'Sản phẩm không có tệp tải.', 404);
  check(!/[\\/:\0]/.test(filename) && !filename.includes('..'), 'Tên tệp không hợp lệ.', 403);
  return assertNoPathTraversal(assets, filename);
}

async function link(req) {
  const userId = req.user.userId;
  const { license_id: licenseId, asset_filename: filename } = await authorized(req, req.params.id, userId);
  filePath(filename);
  const token = createSignedDownloadToken({ licenseId, userId, filename, ttlSeconds });
  await audit(req, 'DOWNLOAD_LINK_CREATED', licenseId);
  return { downloadUrl: '/api/licenses/download?token=' + token, expiresInSeconds: ttlSeconds };
}

async function download(req) {
  const { valid, payload } = verifySignedDownloadToken(req.query.token);
  if (!valid) {
    await audit(req, 'SIGNED_URL_BLOCKED', null, 'HIGH');
    check(false, 'Liên kết tải đã hết hạn hoặc không hợp lệ.', 403);
  }
  const { licenseId, userId, filename } = payload;
  const row = await authorized(req, licenseId, userId);
  check(row.asset_filename === filename, 'Tệp đã thay đổi.', 403);
  const target = filePath(filename);
  const stat = await fs.lstat(target).catch(() => null);
  check(stat?.isFile(), 'Không tìm thấy tài nguyên.', 404);
  const buffer = await fs.readFile(target);
  check(row.file_sha256 && computeSha256Hex(buffer) === row.file_sha256, 'Tệp không khớp mã SHA-256.', 409);
  await audit(req, 'LICENSE_DOWNLOADED', licenseId, 'INFO', userId);
  return { buffer, filename };
}

module.exports = { list, reveal, link, download };
