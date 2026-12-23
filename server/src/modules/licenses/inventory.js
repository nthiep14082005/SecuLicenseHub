const path = require('node:path');
const fs = require('node:fs/promises');
const { randomBytes } = require('node:crypto');
const { CFB } = require('xlsx');
const { encryptAesGcm, computeSha256Hex } = require('../../utils/crypto.util');
const { check } = require('../../utils/http.util');

// The caller holds the product row lock. Keep previously issued keys intact
// when stock decreases; checkout still enforces products.quantity.
async function provisionKeys(client, productId, quantity) {
  const { rows } = await client.query(
    "SELECT count(*)::int AS n FROM license_keys WHERE product_id=$1 AND status='AVAILABLE'",
    [productId]
  );
  const missing = quantity - rows[0].n;
  check(missing <= 10000, 'Chỉ có thể cấp thêm tối đa 10.000 mã mỗi sản phẩm trong một lần.');
  for (let start = 0; start < missing; start += 500) {
    const keys = Array.from({ length: Math.min(500, missing - start) }, () =>
      encryptAesGcm(`SECU-${productId}-${randomBytes(16).toString('hex').toUpperCase()}`)
    );
    await client.query(
      `INSERT INTO license_keys(product_id,encrypted_key,iv,auth_tag)
       SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[])`,
      [productId, keys.map((k) => k.encryptedKey), keys.map((k) => k.iv), keys.map((k) => k.authTag)]
    );
  }
}

async function ensureProductDemoAsset(productRow, targetDir) {
  const dir = targetDir || process.env.LICENSE_ASSET_DIR || path.resolve(__dirname, '../../../uploads/assets');
  const archive = CFB.utils.cfb_new();
  const readmeContent = `${productRow.product_name}\n${productRow.description || 'Tài nguyên số SecuLicense Hub (Bản minh họa học tập)'}`;
  CFB.utils.cfb_add(archive, 'README.txt', Buffer.from(readmeContent, 'utf8'));
  const bytes = CFB.write(archive, { type: 'buffer', fileType: 'zip' });
  const hash = computeSha256Hex(bytes);
  const filename = `demo-${hash}.zip`;
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, filename), bytes, { flag: 'wx' }).catch((error) => {
    if (error.code !== 'EEXIST') throw error;
  });
  return { hash, filename };
}

/**
 * Đồng bộ bù license_keys mã hóa AES-256-GCM (và tệp tài nguyên ZIP mẫu nếu thiếu)
 * cho các sản phẩm tồn tại từ trước khi gắn hook provisionKeys.
 */
async function reconcileInventory({ withAssets = false } = {}) {
  const { withTransaction } = require('../../db/pool');
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT product_id, product_name, description, quantity, asset_filename, file_sha256
       FROM products
       ORDER BY product_id
       FOR UPDATE`
    );

    let keysAddedTotal = 0;
    let assetsAttached = 0;
    const assetDir = process.env.LICENSE_ASSET_DIR || path.resolve(__dirname, '../../../uploads/assets');

    for (const row of rows) {
      const beforeRes = await client.query(
        "SELECT count(*)::int AS n FROM license_keys WHERE product_id = $1 AND status = 'AVAILABLE'",
        [row.product_id]
      );
      const beforeCount = beforeRes.rows[0].n;

      if (row.quantity > beforeCount) {
        await provisionKeys(client, row.product_id, row.quantity);
        keysAddedTotal += row.quantity - beforeCount;
      }

      if (withAssets) {
        let needsAsset = !row.asset_filename || !row.file_sha256;
        if (!needsAsset) {
          const safeBase = path.basename(row.asset_filename);
          const stat = await fs.stat(path.join(assetDir, safeBase)).catch(() => null);
          if (!stat?.isFile()) needsAsset = true;
        }
        if (needsAsset) {
          const { hash, filename } = await ensureProductDemoAsset(row, assetDir);
          await client.query(
            'UPDATE products SET file_sha256 = $1, asset_filename = $2 WHERE product_id = $3',
            [hash, filename, row.product_id]
          );
          assetsAttached += 1;
        }
      }
    }

    return {
      productsChecked: rows.length,
      keysAddedTotal,
      assetsAttached
    };
  });
}

if (require.main === module) {
  const { pool } = require('../../db/pool');
  reconcileInventory({ withAssets: true })
    .then((summary) => {
      console.log('Đồng bộ kho license_keys & tệp tài nguyên hoàn tất:', summary);
    })
    .catch((err) => {
      console.error('Lỗi đồng bộ kho license:', err.message);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}

module.exports = {
  provisionKeys,
  ensureProductDemoAsset,
  reconcileInventory
};
