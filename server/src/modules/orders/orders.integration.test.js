// Run: node --test src/modules/orders/orders.integration.test.js (from server/).
// Uses a disposable PostgreSQL 16 Docker container; never uses the project's DB.
const { test, before, beforeEach, afterEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { readFileSync, mkdtempSync, readdirSync, unlinkSync, rmdirSync } = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const containerName = `seculicense-orders-test-${randomUUID()}`;
let searchStarted = false;
let assetDir;
let pool;
let server;
let baseUrl;
let jwt;
let cryptoHelpers;
let containerStarted = false;

function docker(args) {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 120000 });
  if (result.status !== 0) throw new Error('Docker test setup failed. Check Docker Desktop and postgres:16 availability.');
  return result.stdout.trim();
}

before(async () => {
  const password = randomBytes(24).toString('hex');
  docker(['run', '--detach', '--rm', '--name', containerName,
    '--publish', '127.0.0.1::5432', '--tmpfs', '/var/lib/postgresql/data',
    '--env', `POSTGRES_PASSWORD=${password}`, '--env', 'POSTGRES_DB=seculicense_orders_test', 'postgres:16']);
  containerStarted = true;
  const binding = docker(['port', containerName, '5432/tcp']);
  assert.match(binding, /^127\.0\.0\.1:\d+$/);
  process.env.DATABASE_URL = `postgresql://postgres:${password}@${binding}/seculicense_orders_test`;
  process.env.NODE_ENV = 'test';
  process.env.GEMINI_API_KEY = '';
  process.env.DEEPSEEK_API_KEY = '';
  process.env.MUSE_API_KEY = '';
  assetDir = mkdtempSync(path.join(require('node:os').tmpdir(), 'hub-test-'));
  process.env.LICENSE_ASSET_DIR = assetDir;
  process.env.MEILI_HOST = 'http://127.0.0.1:1';
  if (process.env.TEST_MEILI === '1') {
    process.env.MEILI_MASTER_KEY = randomBytes(32).toString('hex');
    docker(['run', '--detach', '--rm', '--name', containerName + '-search',
      '--publish', '127.0.0.1::7700', '--env', 'MEILI_NO_ANALYTICS=true',
      '--env', 'MEILI_MASTER_KEY=' + process.env.MEILI_MASTER_KEY, 'getmeili/meilisearch:v1.11']);
    searchStarted = true;
    process.env.MEILI_HOST = 'http://' + docker(['port', containerName + '-search', '7700/tcp']);
  }
  process.env.TWOFA_PREFS_PATH = path.join(assetDir, 'prefs.json');
  process.env.PGSSLMODE = 'disable';
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  process.env.HMAC_ORDER_SECRET = randomBytes(32).toString('hex');
  process.env.AES_256_SECRET_HEX = randomBytes(32).toString('hex');
  process.env.SIGNED_URL_SECRET = randomBytes(32).toString('hex');
  process.env.COOKIE_NAME = 'orders_test_session';
  process.env.CLIENT_URL = 'http://localhost:5173';
  process.env.VIETQR_BANK_ID = 'MB';
  process.env.VIETQR_ACCOUNT_NO = '0000000000';
  process.env.VIETQR_ACCOUNT_NAME = 'TEST ONLY';
  process.env.SEPAY_ENV = 'sandbox';
  process.env.SEPAY_MERCHANT_ID = '';
  process.env.SEPAY_SECRET_KEY = '';
  ({ pool } = require('../../db/pool'));
  jwt = require('jsonwebtoken');
  cryptoHelpers = require('../../utils/crypto.util');
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { await pool.query('SELECT 1'); ready = true; break; } catch { await delay(500); }
  }
  assert.equal(ready, true, 'Temporary PostgreSQL must be ready');
  await pool.query(readFileSync(path.resolve(__dirname, '../../../../specs/init.sql'), 'utf8'));
  const app = require('../../index');
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/orders`;
}, { timeout: 180000 });

// Do not truncate the next fixture or stop Docker while a stock update is in flight.
afterEach(async () => {
  if (pool) await require('../search/search.service').waitForIndexing();
});

after(async () => {
  try {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (pool) await pool.end();
  } finally {
    if (assetDir) {
      for (const name of readdirSync(assetDir)) unlinkSync(path.join(assetDir, name));
      rmdirSync(assetDir);
    }
    if (searchStarted) docker(['rm', '--force', containerName + '-search']);
    if (containerStarted) docker(['rm', '--force', containerName]);
  }
});

async function product({ quantity = 3, keyCount = quantity, price = 125000 } = {}) {
  const result = await pool.query(
    `INSERT INTO products (product_name, product_type, quantity, unit, price)
     VALUES ('Test license', 'License Key', $1, 'Key', $2) RETURNING product_id`, [quantity, price]
  );
  const id = result.rows[0].product_id;
  for (let index = 0; index < keyCount; index += 1) {
    const encrypted = cryptoHelpers.encryptAesGcm(`TEST-${randomUUID()}`);
    await pool.query(
      'INSERT INTO license_keys (product_id, encrypted_key, iv, auth_tag) VALUES ($1, $2, $3, $4)',
      [id, encrypted.encryptedKey, encrypted.iv, encrypted.authTag]
    );
  }
  return id;
}

beforeEach(async () => {
  await pool.query('TRUNCATE users, products, orders, order_details, license_keys, contacts, audit_logs RESTART IDENTITY CASCADE');
  for (const [name, role] of [['Owner', 'CUSTOMER'], ['Other', 'CUSTOMER'], ['Admin', 'ADMIN']]) {
    await pool.query('INSERT INTO users (full_name, email, password_hash, role) VALUES ($1, $2, $3, $4)',
      [name, `${name.toLowerCase()}@example.test`, randomBytes(32).toString('hex'), role]);
  }
  await product();
});

function body(items = [{ ProductID: 1, Quantity: 1 }]) {
  return { paymentMethod: 'VIETQR', items };
}

async function request(route = '', { method = 'GET', payload, userId = 1, role = 'CUSTOMER', cookie = false, origin } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (userId !== null) {
    const token = jwt.sign({ userId, role }, process.env.JWT_SECRET, { expiresIn: '5m' });
    if (cookie) headers.Cookie = `${process.env.COOKIE_NAME}=${token}`;
    else headers.Authorization = `Bearer ${token}`;
  }
  if (origin) headers.Origin = origin;
  const response = await fetch(baseUrl + route, { method, headers, body: payload === undefined ? undefined : JSON.stringify(payload) });
  return { status: response.status, headers: response.headers, body: await response.json() };
}

async function place(payload = body(), options = {}) {
  return request('', { method: 'POST', payload, ...options });
}

test('requires authentication on all three customer routes', async () => {
  for (const [route, method, payload] of [['', 'POST', body()], ['/my', 'GET'], ['/1/verify-integrity', 'GET']]) {
    assert.equal((await request(route, { method, payload, userId: null })).status, 401);
  }
  assert.equal((await place(body(), { userId: '1' })).status, 401);
});

test('ignores browser prices and owner, assigns encrypted keys, signs HMAC and builds VietQR', async () => {
  const response = await place({ ...body([{ ProductID: 1, Quantity: 2, unitPrice: 1 }]), totalAmount: 1, userId: 2 }, { cookie: true });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const order = response.body.data;
  assert.equal(order.totalAmount, 250000);
  assert.equal(order.status, 'PENDING');
  assert.match(order.integrityHmac, /^[a-f0-9]{64}$/);
  const qr = new URL(order.vietqrUrl);
  assert.equal(qr.origin, 'https://img.vietqr.io');
  assert.equal(qr.searchParams.get('amount'), '250000');
  assert.equal(qr.searchParams.get('addInfo'), `SECULICENSE_${order.orderId}`);
  assert.equal((await request(`/${order.orderId}/verify-integrity`)).body.data.valid, true);
  assert.equal((await pool.query('SELECT quantity FROM products WHERE product_id = 1')).rows[0].quantity, 1);
  const keys = (await pool.query("SELECT owner_user_id, order_id, encrypted_key, assigned_at FROM license_keys WHERE status = 'ASSIGNED'")).rows;
  assert.equal(keys.length, 2);
  assert.ok(keys.every((key) => key.owner_user_id === 1 && key.order_id === order.orderId && key.assigned_at));
  assert.ok(keys.every((key) => !JSON.stringify(response.body).includes(key.encrypted_key)));
  assert.equal((await pool.query("SELECT COUNT(*) FROM audit_logs WHERE action = 'ORDER_CREATED'")).rows[0].count, '1');
});

test('validates input, duplicate quantities and amount overflow before persisting', async () => {
  const invalid = [
    null, {}, { ...body(), paymentMethod: 'CASH' }, body([]),
    body([{ ProductID: '1', Quantity: 1 }]), body([{ ProductID: 1, Quantity: 0 }]),
    body([{ ProductID: 1, Quantity: 1.5 }]), body([{ ProductID: 1, Quantity: -1 }]),
    body([{ ProductID: 2147483648, Quantity: 1 }]), body([null]),
    { ...body(), note: {} }, { ...body(), note: 'x'.repeat(2001) },
    body(Array.from({ length: 101 }, () => ({ ProductID: 1, Quantity: 1 }))),
    body([{ ProductID: 1, Quantity: 2 }, { ProductID: 1, Quantity: 2 }]),
    body([{ ProductID: 1, Quantity: 2147483647 }, { ProductID: 1, Quantity: 1 }])
  ];
  // Express rejects JSON null before the controller; other cases exercise module validation.
  for (const payload of invalid) assert.equal((await place(payload)).status, 400);
  const expensiveId = await product({ price: 999999999999, quantity: 2 });
  assert.equal((await place(body([{ ProductID: expensiveId, Quantity: 2 }]))).status, 400);
  assert.equal((await pool.query('SELECT COUNT(*) FROM orders')).rows[0].count, '0');
});

test('merges duplicate product lines without allocating the same key twice', async () => {
  const response = await place(body([{ ProductID: 1, Quantity: 1 }, { ProductID: 1, Quantity: 2 }]));
  assert.equal(response.status, 201);
  assert.equal(response.body.data.items.length, 1);
  assert.equal(response.body.data.totalAmount, 375000);
  assert.equal((await pool.query("SELECT COUNT(*) FROM license_keys WHERE status = 'ASSIGNED'")).rows[0].count, '3');
});

test('missing products, stock or license pool leave the whole cart unchanged', async () => {
  const missingKeys = await product({ quantity: 2, keyCount: 0 });
  for (const items of [
    [{ ProductID: 1, Quantity: 1 }, { ProductID: 999, Quantity: 1 }],
    [{ ProductID: 1, Quantity: 4 }],
    [{ ProductID: 1, Quantity: 1 }, { ProductID: missingKeys, Quantity: 1 }]
  ]) assert.equal((await place(body(items))).status, 400);
  assert.equal((await pool.query('SELECT quantity FROM products WHERE product_id = 1')).rows[0].quantity, 3);
  assert.equal((await pool.query('SELECT COUNT(*) FROM orders')).rows[0].count, '0');
  assert.equal((await pool.query("SELECT COUNT(*) FROM license_keys WHERE status = 'ASSIGNED'")).rows[0].count, '0');
});

test('database failure mid-write rolls back orders, details, stock, keys and hides internals', async () => {
  await pool.query(`CREATE FUNCTION fail_test_assignment() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'PRIVATE_TEST_SQL_ERROR'; END; $$ LANGUAGE plpgsql;
    CREATE TRIGGER test_assignment_failure BEFORE UPDATE ON license_keys FOR EACH ROW EXECUTE FUNCTION fail_test_assignment()`);
  try {
    const result = await place();
    assert.equal(result.status, 500);
    assert.ok(!JSON.stringify(result.body).includes('PRIVATE_TEST_SQL_ERROR'));
    assert.deepEqual(result.body.errors, []);
    assert.equal((await pool.query('SELECT COUNT(*) FROM orders')).rows[0].count, '0');
    assert.equal((await pool.query('SELECT COUNT(*) FROM order_details')).rows[0].count, '0');
    assert.equal((await pool.query('SELECT quantity FROM products WHERE product_id = 1')).rows[0].quantity, 3);
    assert.equal((await pool.query("SELECT COUNT(*) FROM license_keys WHERE status = 'ASSIGNED'")).rows[0].count, '0');
    assert.equal((await pool.query("SELECT COUNT(*) FROM audit_logs WHERE action = 'ORDER_CREATED'")).rows[0].count, '0');
  } finally {
    await pool.query('DROP TRIGGER test_assignment_failure ON license_keys; DROP FUNCTION fail_test_assignment()');
  }
});

test('concurrent purchases cannot oversell or double-assign licenses', async () => {
  const results = await Promise.all([place(body([{ ProductID: 1, Quantity: 2 }])), place(body([{ ProductID: 1, Quantity: 2 }]), { userId: 2 })]);
  assert.deepEqual(results.map((result) => result.status).sort(), [201, 400]);
  assert.equal((await pool.query('SELECT quantity FROM products WHERE product_id = 1')).rows[0].quantity, 1);
  assert.equal((await pool.query('SELECT COUNT(*) FROM orders')).rows[0].count, '1');
  assert.equal((await pool.query("SELECT COUNT(*) FROM license_keys WHERE status = 'ASSIGNED'")).rows[0].count, '2');
});

test('opposite cart order completes without deadlock', async () => {
  const second = await product();
  const firstCart = [{ ProductID: 1, Quantity: 1 }, { ProductID: second, Quantity: 1 }];
  const results = await Promise.all([place(body(firstCart)), place(body([...firstCart].reverse()), { userId: 2 })]);
  assert.deepEqual(results.map((result) => result.status), [201, 201]);
});

test('history is owner-scoped and paginated with details at the purchase price', async () => {
  const first = await place();
  await place({ ...body(), paymentMethod: 'BANK_TRANSFER' }, { userId: 2 });
  await place();
  await pool.query('UPDATE products SET price = 999 WHERE product_id = 1');
  const response = await request('/my?page=2&limit=1');
  assert.equal(response.status, 200);
  assert.equal(response.body.data[0].orderId, first.body.data.orderId);
  assert.equal(response.body.data[0].items[0].unitPrice, 125000);
  assert.deepEqual(response.body.pagination, { page: 2, limit: 1, totalItems: 2, totalPages: 2 });
  for (const queryString of ['page=0', 'limit=51', 'page=1%20OR%201=1', 'page[]=1']) {
    assert.equal((await request(`/my?${queryString}`)).status, 400);
  }
});

test('only owner or admin can verify; tampered DB amount fails HMAC with audit', async () => {
  const created = await place();
  const id = created.body.data.orderId;
  assert.equal((await request(`/${id}/verify-integrity`, { userId: 2 })).status, 403);
  assert.equal((await request(`/${id}/verify-integrity`, { userId: 3, role: 'ADMIN' })).body.data.valid, true);
  assert.equal((await request('/999/verify-integrity')).status, 404);
  assert.equal((await request('/1abc/verify-integrity')).status, 400);
  await pool.query('UPDATE orders SET total_amount = 1000 WHERE order_id = $1', [id]);
  assert.equal((await request(`/${id}/verify-integrity`)).body.data.valid, false);
  const logs = (await pool.query("SELECT action, severity FROM audit_logs WHERE severity = 'CRITICAL' ORDER BY log_id")).rows;
  assert.deepEqual(logs.map((log) => log.action), ['IDOR_ORDER_ACCESS_BLOCKED', 'ORDER_INTEGRITY_FAILED']);
});

test('foreign origins are blocked and stored notes are sanitized without SQL execution', async () => {
  assert.equal((await place(body(), { origin: 'https://attacker.example' })).status, 403);
  const note = "<script>alert(1)</script> '; DROP TABLE orders; --";
  const response = await place({ ...body(), note });
  assert.equal(response.status, 201);
  const stored = (await pool.query('SELECT note FROM orders')).rows[0].note;
  assert.ok(!stored.includes('<script>'));
  assert.ok(stored.includes('DROP TABLE orders'));
});

async function api(route, token, payload, method = payload ? 'POST' : 'GET', status = 200) {
  const response = await fetch(new URL('/api/' + route, baseUrl), {
    method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    body: JSON.stringify(payload)
  });
  const result = await response.json();
  assert.equal(response.status, status, route + ' ' + result.message);
  return result.data;
}

test('seed, catalog, checkout, admin confirmation, key and signed file download', async () => {
  const { seed } = require('../../db/seed');
  const password = 'Ab1' + randomBytes(14).toString('hex');
  assert.equal(await seed(password), 45);
  assert.equal(await seed(password), 0);
  const login = async name => (await api('auth/login', null, { email: name + '@seculicense.vn', password })).accessToken;
  const customer = await login('customer1');
  const other = await login('customer2');
  const admin = await login('admin');
  const results = await api('search?q=bao%20mat&type=E-Book%20K%E1%BB%B9%20thu%E1%BA%ADt&maxPrice=100000', customer);
  assert.equal(results.length, 1);
  if (searchStarted) {
    const search = require('../search/search.service');
    const found = await search.searchProducts({ q: 'jetbrans' });
    assert.equal(found.source, 'meilisearch');
    assert.match(found.data[0].ProductName, /JetBrains/);
  }
  const item = await api('products/' + results[0].ProductID, customer);
  const order = await api('orders', customer, body([{ ProductID: item.ProductID, Quantity: 1 }]), 'POST', 201);
  const [license] = await api('licenses/my', customer);
  assert.equal(license.licenseKey, undefined);
  const target = 'licenses/' + license.licenseId;
  await api(target + '/reveal', customer, {}, 'POST', 403);
  const statusPath = 'orders/' + order.orderId + '/status';
  await api(statusPath, customer, { status: 'CONFIRMED' }, 'PATCH', 403);
  await api(statusPath, admin, { status: 'CONFIRMED' }, 'PATCH');
  await api(statusPath, admin, { status: 'CANCELLED' }, 'PATCH', 409);
  await api(target + '/reveal', other, {}, 'POST', 403);
  await api(target + '/download-link', other, {}, 'POST', 403);
  assert.match((await api(target + '/reveal', customer, {})).licenseKey, /^SECU-/);
  const { downloadUrl, expiresInSeconds } = await api(target + '/download-link', customer, {});
  assert.equal(expiresInSeconds, 300);
  const url = new URL(downloadUrl, baseUrl);
  const file = await fetch(url);
  assert.equal(file.status, 200);
  assert.equal(cryptoHelpers.computeSha256Hex(Buffer.from(await file.arrayBuffer())), item.FileSha256);
  assert.equal((await fetch(url.href + '.extra')).status, 403);
  const expired = cryptoHelpers.createSignedDownloadToken({ ttlSeconds: -1 });
  await api('licenses/download?token=' + expired, null, undefined, 'GET', 403);
  const chat = await api('ai/chat', customer, { message: 'JetBrains' });
  assert.equal(chat.products[0].ProductName, 'JetBrains All Products Pack');
  await api('ai/analyze-logs', other, {}, 'POST', 403);
  assert.equal((await api('ai/analyze-logs', admin, {})).riskLevel, 'CRITICAL');
  const data = { email: 'test@example.test', fullName: 'Test', subject: 'Help', message: '<script>demo</script>' };
  const contact = await api('contacts', customer, data, 'POST', 201);
  await api('contacts', customer, undefined, 'GET', 403);
  assert.ok(!(await api('contacts', admin))[0].message.includes('<script>'));
  assert.equal((await api('contacts/' + contact.contactId + '/resolve', admin, {}, 'PATCH')).status, 'RESOLVED');
});

test('failed sign-ins lock the account without deleting it and challenge tokens cannot access orders', async () => {
  const email = 'lock@example.test';
  const password = 'Ab1' + randomBytes(10).toString('hex');
  await api('auth/register', null, { email, fullName: 'Test Customer', password }, 'POST', 201);
  for (let i = 1; i <= 5; i++) {
    await api('auth/login', null, { email, password: 'incorrect' }, 'POST', i === 5 ? 423 : 401);
  }
  await api('auth/login', null, { email, password }, 'POST', 423);
  const challenge = jwt.sign({ userId: 1, purpose: '2fa_challenge' }, process.env.JWT_SECRET);
  await api('orders/my', challenge, undefined, 'GET', 401);
});

test('admin stock changes provision unique keys, cancellation releases a reservation only once', async () => {
  const admin = jwt.sign({ userId: 3, role: 'ADMIN' }, process.env.JWT_SECRET);
  const product = { ProductName: 'Starter', ProductType: 'License Key', Quantity: 1, Price: 50000, Unit: 'Key' };
  const created = await api('products', admin, product, 'POST', 201);
  await api('products/' + created.ProductID, admin, { ...product, Quantity: 2 }, 'PUT');
  const { rows } = await pool.query('SELECT encrypted_key FROM license_keys WHERE product_id=$1', [created.ProductID]);
  assert.equal(new Set(rows.map(row => row.encrypted_key)).size, 2);
  const order = await place(body([{ ProductID: created.ProductID, Quantity: 2 }]));
  assert.equal(order.status, 201);
  const route = 'orders/' + order.body.data.orderId + '/status';
  await api(route, admin, { status: 'CANCELLED' }, 'PATCH');
  await api(route, admin, { status: 'CANCELLED' }, 'PATCH', 409);
  assert.equal((await api('products/' + created.ProductID)).Quantity, 2);
  assert.equal((await place(body([{ ProductID: created.ProductID, Quantity: 2 }]))).status, 201);
});

test('TOTP challenge requires the second factor before returning a session', async () => {
  const auth = require('../auth/auth.service');
  const { authenticator } = require('otplib');
  const password = randomBytes(16).toString('hex');
  const hash = await require('bcryptjs').hash(password, 10);
  await pool.query('UPDATE users SET password_hash=$1 WHERE user_id=3', [hash]);
  const { secret } = await auth.setup2fa({ userId: 3 });
  await auth.verify2fa({ userId: 3, token: authenticator.generate(secret) });
  const challenge = await auth.login({ email: 'admin@example.test', password });
  assert.equal(challenge.requires2fa, true);
  assert.equal(challenge.token, undefined);
  await api('orders', challenge.challengeToken, undefined, 'GET', 401);
  const verified = await auth.verifyLogin2fa({
    challengeToken: challenge.challengeToken, method: 'totp', code: authenticator.generate(secret)
  });
  assert.deepEqual(await api('orders', verified.token), []);
});

test('Vietnamese category phrases, strict matching, filters and page boundaries', async () => {
  const { seed } = require('../../db/seed');
  await seed('Az1' + randomBytes(15).toString('hex'));
  const { searchProducts } = require('../search/search.service');
  for (const [q, name] of [
    ['Bản quyền JetBrains!', 'JetBrains All Products Pack'],
    ['ban quyen jetbrains', 'JetBrains All Products Pack'],
    ['tai lieu bao mat', 'Bảo mật Web'],
    ['TÀI LIỆU   BẢO MẬT', 'Bảo mật Web'],
    ['ma nguon node 2fa', 'Node.js Auth & 2FA'],
    ['jetbrain', 'JetBrains All Products Pack']
  ]) {
    const result = await searchProducts({ q });
    assert.equal(result.source, searchStarted ? 'meilisearch' : 'postgres', q);
    assert.deepEqual(result.data.map(item => item.ProductName), [name], q);
    assert.equal(Object.keys(result.data[0]).length, 10);
  }
  for (const params of [
    { q: 'ban quyen zzznonexistent' }, { q: 'jetbrain', maxPrice: 1000000 },
    { q: 'jetbrains', type: 'API Quota' }, { q: '!!!' }
  ]) assert.equal((await searchProducts(params)).pagination.totalItems, 0);
  const params = { q: 'tai lieu', type: 'E-Book Kỹ thuật', maxPrice: 150000, limit: 3 };
  const first = await searchProducts(params);
  const second = await searchProducts({ ...params, page: 2 });
  assert.deepEqual(first.pagination, { page: 1, limit: 3, totalItems: 5, totalPages: 2 });
  assert.equal(second.data.length, 2);
  assert.equal(new Set([...first.data, ...second.data].map(p => p.ProductID)).size, 5);
  assert.equal((await searchProducts({ ...params, page: 3 })).data.length, 0);
  assert.equal((await searchProducts({ type: 'Plugin & UI Kit', limit: 4 })).pagination.totalItems, 9);
  await api('search?limit=0', null, undefined, 'GET', 400);
  await api('search/sync', null, {}, 'POST', 401);
  const customer = jwt.sign({ userId: 1, role: 'CUSTOMER' }, process.env.JWT_SECRET);
  await api('search/sync', customer, {}, 'POST', 403);
});

test('product edits, deletion and stock changes reach the search index', { skip: process.env.TEST_MEILI !== '1' }, async () => {
  const admin = jwt.sign({ userId: 3, role: 'ADMIN' }, process.env.JWT_SECRET);
  const product = { ProductName: 'OrbitCatalog', ProductType: 'Source Code', Quantity: 2, Price: 50000, Unit: 'Gói' };
  await api('search/sync', admin, {});
  const { ProductID } = await api('products', admin, product, 'POST', 201);
  const route = 'products/' + ProductID;
  const path = process.env.MEILI_HOST + '/indexes/' + require('../../config/env').meili.indexProducts + '/documents/';
  const indexed = id => fetch(path + id, { headers: { Authorization: 'Bearer ' + process.env.MEILI_MASTER_KEY } });
  assert.equal((await api('search?q=OrbitCatalog'))[0].ProductID, ProductID);
  await api(route, admin, { ...product, ProductName: 'LunarShelf' }, 'PUT');
  assert.deepEqual(await api('search?q=OrbitCatalog'), []);
  assert.equal((await api('search?q=LunarShelf'))[0].ProductID, ProductID);
  const clone = await api(route + '/clone', admin, {}, 'POST', 201);
  await api('products/' + clone.ProductID, admin, undefined, 'DELETE');
  assert.equal((await indexed(clone.ProductID)).status, 404);
  async function expectStock(quantity) {
    const results = await api('search?q=LunarShelf');
    assert.equal(results[0].Quantity, quantity);
    for (let attempt = 0; attempt < 50; attempt++) {
      const response = await indexed(ProductID);
      if (response.ok && (await response.json()).Quantity === quantity) return;
      await delay(100);
    }
    assert.fail('Expected stock in Meilisearch: ' + quantity);
  }

  const order = await place(body([{ ProductID, Quantity: 1 }]));
  assert.equal(order.status, 201);
  await expectStock(1);
  await api('orders/' + order.body.data.orderId + '/status', admin, { status: 'CANCELLED' }, 'PATCH');
  await expectStock(2);
});

test('VietQR local sandbox QR session, IDOR protection, sandbox guard, underpayment check and license unlock', async () => {
  process.env.VIETQR_SANDBOX = 'true';
  process.env.VIETQR_CLIENT_USERNAME = '';
  process.env.VIETQR_CLIENT_PASSWORD = '';

  const created = await place(body([{ ProductID: 1, Quantity: 1 }]));
  assert.equal(created.status, 201);
  const orderId = created.body.data.orderId;
  assert.equal(created.body.data.payment.sandboxEnabled, true);

  const qrRes = await request(`/${orderId}/vietqr`);
  assert.equal(qrRes.status, 200);
  assert.equal(qrRes.body.data.provider, 'local_sandbox');
  assert.match(qrRes.body.data.qrDataUrl, /^data:image\/png;base64,/);

  // IDOR: Customer 2 cannot view QR session or simulate payment on Customer 1's order
  assert.equal((await request(`/${orderId}/vietqr`, { userId: 2 })).status, 403);
  assert.equal((await request(`/${orderId}/vietqr/simulate`, { method: 'POST', payload: {}, userId: 2 })).status, 403);

  // Production guard: disabling VIETQR_SANDBOX blocks simulation
  process.env.VIETQR_SANDBOX = 'false';
  assert.equal((await request(`/${orderId}/vietqr/simulate`, { method: 'POST', payload: {} })).status, 403);
  process.env.VIETQR_SANDBOX = 'true';

  // Underpayment simulation is rejected and leaves order PENDING
  assert.equal((await request(`/${orderId}/vietqr/simulate`, { method: 'POST', payload: { amount: 1000 } })).status, 400);
  assert.equal((await pool.query('SELECT status FROM orders WHERE order_id = $1', [orderId])).rows[0].status, 'PENDING');

  // Valid sandbox payment simulation confirms order and unlocks license reveal
  const simRes = await request(`/${orderId}/vietqr/simulate`, { method: 'POST', payload: {} });
  assert.equal(simRes.status, 200);
  assert.equal(simRes.body.data.order.status, 'CONFIRMED');
  assert.match(simRes.body.data.transaction.referenceNumber, /^VQR-SBX-/);

  const customerToken = jwt.sign({ userId: 1, role: 'CUSTOMER' }, process.env.JWT_SECRET);
  const [license] = await api('licenses/my', customerToken);
  assert.match((await api(`licenses/${license.licenseId}/reveal`, customerToken, {})).licenseKey, /^TEST-/);
});

test('VietQR dev.vietqr.org API client and inbound transaction-sync webhook verify auth, HMAC and idempotency', async () => {
  const http = require('node:http');
  const calls = [];
  const mockVietqr = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      calls.push({ url: req.url, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : null });
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/vqr/api/token_generate') {
        res.end(JSON.stringify({ access_token: 'mock_vqr_access_token', token_type: 'Bearer', expires_in: 300 }));
        return;
      }
      if (req.url === '/vqr/api/qr/generate-customer') {
        res.end(JSON.stringify({ qrCode: '00020101021238570010A00000072701270006970422011300000000000208QRIBFTTA530370454061250005802VN6304ABCD' }));
        return;
      }
      if (req.url === '/vqr/bank/api/test/transaction-callback') {
        res.end(JSON.stringify({ status: 'SUCCESS', message: '' }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ message: 'Not found' }));
    });
  });

  await new Promise((resolve) => mockVietqr.listen(0, '127.0.0.1', resolve));
  const mockPort = mockVietqr.address().port;

  process.env.VIETQR_SANDBOX = 'true';
  process.env.VIETQR_API_BASE_URL = `http://127.0.0.1:${mockPort}`;
  process.env.VIETQR_CLIENT_USERNAME = 'sandbox_client';
  process.env.VIETQR_CLIENT_PASSWORD = 'sandbox_password';
  process.env.VIETQR_WEBHOOK_USERNAME = 'partner_hook_user';
  process.env.VIETQR_WEBHOOK_PASSWORD = 'partner_hook_pass';
  process.env.VIETQR_WEBHOOK_SECRET = 'webhook_shared_secret_key_test';

  try {
    const created = await place(body([{ ProductID: 1, Quantity: 1 }]));
    const orderId = created.body.data.orderId;

    // 1. Outbound dev.vietqr.org QR generation
    const qrRes = await request(`/${orderId}/vietqr`);
    assert.equal(qrRes.status, 200);
    assert.equal(qrRes.body.data.provider, 'vietqr_dev_api');
    assert.match(qrRes.body.data.qrDataUrl, /^data:image\/png;base64,/);
    assert.ok(calls.some((c) => c.url === '/vqr/api/qr/generate-customer'));

    // 2. Partner Inbound token_generate (Basic Auth)
    const badTokenRes = await fetch(`${baseUrl}/vietqr/token_generate`, {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from('wrong:creds').toString('base64') }
    });
    assert.equal(badTokenRes.status, 401);

    const okTokenRes = await fetch(`${baseUrl}/vietqr/token_generate`, {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from('partner_hook_user:partner_hook_pass').toString('base64') }
    });
    assert.equal(okTokenRes.status, 200);
    const { access_token: webhookJwt } = await okTokenRes.json();
    assert.ok(webhookJwt);

    // 3. Forged Bearer token rejected on transaction-sync
    const forgedHook = await fetch(`${baseUrl}/vietqr/transaction-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer forged_token' },
      body: JSON.stringify({ bankCode: 'MB', bankAccount: '0000000000', amount: 125000, transType: 'C', content: `SECULICENSE_${orderId}` })
    });
    assert.equal(forgedHook.status, 401);

    // 4. Valid inbound transaction-sync confirms order and duplicate retry is idempotent
    const payload = {
      bankCode: 'MB',
      bankAccount: '0000000000',
      amount: 125000,
      transType: 'C',
      content: `Chuyen khoan SECULICENSE ${orderId}`,
      referenceNumber: 'FT26357000123',
      orderId: `SECU${orderId}`
    };
    const firstSync = await fetch(`${baseUrl}/vietqr/transaction-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${webhookJwt}` },
      body: JSON.stringify(payload)
    });
    assert.equal(firstSync.status, 200);
    const firstJson = await firstSync.json();
    assert.equal(firstJson.error, false);
    assert.equal(firstJson.errorReason, '000');
    assert.equal(firstJson.object.idempotent, false);

    const secondSync = await fetch(`${baseUrl}/vietqr/transaction-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${webhookJwt}` },
      body: JSON.stringify(payload)
    });
    assert.equal(secondSync.status, 200);
    assert.equal((await secondSync.json()).object.idempotent, true);

    // 5. Tampered DB total_amount breaks HMAC and blocks webhook confirmation
    const secondOrder = await place(body([{ ProductID: 1, Quantity: 1 }]));
    const secondId = secondOrder.body.data.orderId;
    await pool.query('UPDATE orders SET total_amount = 1000 WHERE order_id = $1', [secondId]);
    const tamperedSync = await fetch(`${baseUrl}/vietqr/transaction-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${webhookJwt}` },
      body: JSON.stringify({
        bankCode: 'MB',
        bankAccount: '0000000000',
        amount: 1000,
        transType: 'C',
        content: `SECULICENSE_${secondId}`
      })
    });
    assert.equal(tamperedSync.status, 409);
    assert.equal((await tamperedSync.json()).errorReason, 'ORDER_INTEGRITY_FAILED');
  } finally {
    delete process.env.VIETQR_API_BASE_URL;
    delete process.env.VIETQR_CLIENT_USERNAME;
    delete process.env.VIETQR_CLIENT_PASSWORD;
    delete process.env.VIETQR_WEBHOOK_USERNAME;
    delete process.env.VIETQR_WEBHOOK_PASSWORD;
    delete process.env.VIETQR_WEBHOOK_SECRET;
    await new Promise((resolve) => mockVietqr.close(resolve));
  }
});

test('SePay Payment Gateway SDK signs VietQR checkout form and IPN validates secret, amount, HMAC and idempotency', async () => {
  process.env.SEPAY_ENV = 'sandbox';
  process.env.SEPAY_MERCHANT_ID = 'SP-TEST-MOCK123';
  process.env.SEPAY_SECRET_KEY = 'spsk_test_' + randomBytes(12).toString('hex');

  try {
    const created = await place(body([{ ProductID: 1, Quantity: 1 }]));
    const orderId = created.body.data.orderId;

    // 1. IDOR check on SePay checkout initialization
    assert.equal((await request(`/${orderId}/sepay/checkout`, { method: 'POST', payload: {}, userId: 2 })).status, 403);

    // 2. Signed SePay form fields via sepay-pg-node
    const initRes = await request(`/${orderId}/sepay/checkout`, { method: 'POST', payload: {} });
    assert.equal(initRes.status, 200);
    assert.equal(initRes.body.data.checkoutUrl, 'https://pay-sandbox.sepay.vn/v1/checkout/init');
    assert.equal(initRes.body.data.checkoutFormFields.merchant, 'SP-TEST-MOCK123');
    assert.equal(initRes.body.data.checkoutFormFields.payment_method, 'BANK_TRANSFER');
    assert.equal(initRes.body.data.checkoutFormFields.order_amount, 125000);
    assert.ok(initRes.body.data.checkoutFormFields.signature);
    const invoiceNumber = initRes.body.data.invoiceNumber;

    const ipnUrl = new URL('/sepay/ipn', baseUrl).toString();

    // 3. Invalid X-Secret-Key rejected with 401
    const badAuth = await fetch(ipnUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Secret-Key': 'wrong_secret' },
      body: JSON.stringify({
        notification_type: 'ORDER_PAID',
        order: { order_invoice_number: invoiceNumber, order_status: 'CAPTURED', order_amount: '125000.00', order_currency: 'VND' }
      })
    });
    assert.equal(badAuth.status, 401);

    // 4. Underpayment IPN rejected with 400
    const underpay = await fetch(ipnUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Secret-Key': process.env.SEPAY_SECRET_KEY },
      body: JSON.stringify({
        notification_type: 'ORDER_PAID',
        order: { order_invoice_number: invoiceNumber, order_status: 'CAPTURED', order_amount: '10000.00', order_currency: 'VND' }
      })
    });
    assert.equal(underpay.status, 400);

    // 5. Valid IPN confirms order and unlocks license reveal; retry is idempotent
    const okIpnPayload = {
      notification_type: 'ORDER_PAID',
      order: { order_id: 'PAY_MOCK_01', order_invoice_number: invoiceNumber, order_status: 'CAPTURED', order_amount: '125000.00', order_currency: 'VND' },
      transaction: { transaction_id: 'TX_SEPAY_001' }
    };
    const firstIpn = await fetch(ipnUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Secret-Key': process.env.SEPAY_SECRET_KEY },
      body: JSON.stringify(okIpnPayload)
    });
    assert.equal(firstIpn.status, 200);
    assert.equal((await firstIpn.json()).idempotent, false);

    const retryIpn = await fetch(ipnUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Secret-Key': process.env.SEPAY_SECRET_KEY },
      body: JSON.stringify(okIpnPayload)
    });
    assert.equal(retryIpn.status, 200);
    assert.equal((await retryIpn.json()).idempotent, true);

    const customerToken = jwt.sign({ userId: 1, role: 'CUSTOMER' }, process.env.JWT_SECRET);
    const [license] = await api('licenses/my', customerToken);
    assert.match((await api(`licenses/${license.licenseId}/reveal`, customerToken, {})).licenseKey, /^TEST-/);

    // 6. Tampered DB amount fails HMAC check on SePay IPN
    const tampered = await place(body([{ ProductID: 1, Quantity: 1 }]));
    const tamperedId = tampered.body.data.orderId;
    const tamperedInit = await request(`/${tamperedId}/sepay/checkout`, { method: 'POST', payload: {} });
    await pool.query('UPDATE orders SET total_amount = 1000 WHERE order_id = $1', [tamperedId]);
    const tamperedIpn = await fetch(ipnUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Secret-Key': process.env.SEPAY_SECRET_KEY },
      body: JSON.stringify({
        notification_type: 'ORDER_PAID',
        order: { order_invoice_number: tamperedInit.body.data.invoiceNumber, order_status: 'CAPTURED', order_amount: '1000.00', order_currency: 'VND' }
      })
    });
    assert.equal(tamperedIpn.status, 409);
  } finally {
    process.env.SEPAY_MERCHANT_ID = '';
    process.env.SEPAY_SECRET_KEY = '';
  }
});
