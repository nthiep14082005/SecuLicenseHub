const { provisionKeys } = require('../modules/licenses/inventory');
const path = require('node:path');
const fs = require('node:fs/promises');
const bcrypt = require('bcryptjs');
const { CFB } = require('xlsx');
const { pool, withTransaction } = require('./pool');
const { computeSha256Hex } = require('../utils/crypto.util');
const { syncProductsToMeilisearch } = require('../modules/search/search.service');

const groups = [
  ['License Key', 'Key', 'Giấy phép phần mềm 12 tháng', [
    'JetBrains All Products Pack', 'Studio Code Pro', 'Photo Lab', 'Data Viewer', 'PDF Desk',
    'Vector Studio', 'Notes Plus', 'Backup Manager', 'Video Studio']],
  ['Source Code', 'Gói', 'Mã nguồn và hướng dẫn cài đặt', [
    'Node.js Auth & 2FA', 'React Store', 'Express REST API', 'Vue Portfolio', 'Next.js Blog',
    'Python Dashboard', 'TypeScript CLI', 'Flutter Notes', 'Go Chat']],
  ['Plugin & UI Kit', 'Gói', 'Bộ thành phần giao diện', [
    'Tailwind Admin', 'Figma Commerce', 'Calendar Plugin', 'Markdown Editor', 'Data Grid',
    'Mobile Banking', 'Chart Kit', 'Icon Library', 'React Forms']],
  ['API Quota', 'Quota', 'Hạn mức 100.000 lượt gọi API', [
    'Gemini Proxy', 'Speech to Text', 'Dịch thuật', 'Bản đồ', 'Nhận dạng hóa đơn',
    'Tổng hợp giọng nói', 'Email API', 'Xử lý ảnh', 'Thời tiết']],
  ['E-Book Kỹ thuật', 'Tài liệu', 'Sách điện tử tiếng Việt', [
    'Bảo mật Web', 'Học PostgreSQL', 'Nhập môn React', 'Cấu trúc dữ liệu', 'Git cho nhóm',
    'Docker thực hành', 'JavaScript hiện đại', 'Thiết kế REST API', 'Kiểm thử phần mềm']]
];
const products = groups.flatMap(([type, unit, description, names], group) =>
  names.map((name, i) => ({
    name, type, unit, description: description + ' · Phiên bản minh họa dành cho học tập.',
    price: [1250000, 490000, 210000, 180000, 90000][group] + i * 15000, quantity: 5 + i
  })));

async function demoAsset(product) {
  const archive = CFB.utils.cfb_new();
  CFB.utils.cfb_add(archive, 'README.txt', Buffer.from(product.name + '\n' + product.description));
  const bytes = CFB.write(archive, { type: 'buffer', fileType: 'zip' });
  const hash = computeSha256Hex(bytes);
  const filename = 'demo-' + hash + '.zip';
  const dir = process.env.LICENSE_ASSET_DIR || path.resolve(__dirname, '../../uploads/assets');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, filename), bytes, { flag: 'wx' }).catch(error => {
    if (error.code !== 'EEXIST') throw error;
  });
  return { hash, filename };
}

async function seed(password = process.env.SEED_PASSWORD) {
  if (process.env.NODE_ENV === 'production') throw new Error('Chỉ nạp dữ liệu mẫu trong môi trường phát triển.');
  if (!password || !/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{12,72}$/.test(password)) {
    throw new Error('Đặt SEED_PASSWORD dài 12–72 ký tự, có chữ hoa, chữ thường và số.');
  }
  const inserted = await withTransaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(4590145)');
    for (const name of ['admin', 'customer1', 'customer2']) {
      await client.query(`INSERT INTO users (full_name,email,password_hash,role)
        VALUES ($1,$2,$3,$4) ON CONFLICT (email) DO NOTHING`,
      [name, name + '@seculicense.vn', await bcrypt.hash(password, 10), name === 'admin' ? 'ADMIN' : 'CUSTOMER']);
    }
    let count = 0;
    for (const p of products) {
      const { hash, filename } = await demoAsset(p);
      const result = await client.query(`INSERT INTO products
        (product_name,product_type,unit,description,price,quantity,file_sha256,asset_filename)
        SELECT $1,$2,$3,$4,$5,$6,$7,$8::varchar WHERE NOT EXISTS
        (SELECT 1 FROM products WHERE asset_filename = $8::varchar) RETURNING product_id`,
      [p.name, p.type, p.unit, p.description, p.price, p.quantity, hash, filename]);
      if (!result.rowCount) continue;
      const id = result.rows[0].product_id;
      count++;
      await provisionKeys(client, id, p.quantity);
    }
    const existingProducts = await client.query('SELECT product_id, quantity FROM products ORDER BY product_id FOR UPDATE');
    for (const row of existingProducts.rows) {
      await provisionKeys(client, row.product_id, row.quantity);
    }
    return count;
  });
  await syncProductsToMeilisearch().catch(() => console.warn('Chưa đồng bộ được Meilisearch. Có thể đồng bộ lại từ trang quản trị.'));
  return inserted;
}

if (require.main === module) {
  seed().then(count => console.log('Số sản phẩm mới:', count))
    .catch(error => { console.error(error.message); process.exitCode = 1; })
    .finally(() => pool.end());
}

module.exports = { seed };
