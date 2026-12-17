const { randomBytes } = require('node:crypto');
const { encryptAesGcm } = require('../../utils/crypto.util');
const { check } = require('../../utils/http.util');

// The caller holds the product row lock. Keep previously issued keys intact
// when stock decreases; checkout still enforces products.quantity.
async function provisionKeys(client, productId, quantity) {
  const { rows } = await client.query(
    "SELECT count(*)::int AS n FROM license_keys WHERE product_id=$1 AND status='AVAILABLE'", [productId]
  );
  const missing = quantity - rows[0].n;
  check(missing <= 10000, 'Chỉ có thể cấp thêm tối đa 10.000 mã mỗi sản phẩm trong một lần.');
  for (let start = 0; start < missing; start += 500) {
    const keys = Array.from({ length: Math.min(500, missing - start) }, () =>
      encryptAesGcm(`SECU-${productId}-${randomBytes(16).toString('hex').toUpperCase()}`));
    await client.query(`INSERT INTO license_keys(product_id,encrypted_key,iv,auth_tag)
      SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[])`,
    [productId, keys.map(k => k.encryptedKey), keys.map(k => k.iv), keys.map(k => k.authTag)]);
  }
}

module.exports = { provisionKeys };
