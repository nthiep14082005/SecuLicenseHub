// Local demo only. Keep credentials, data and ports separate from the configured database.
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const express = require('express');
const dotenv = require('dotenv');

const root = path.resolve(__dirname, '..');
const config = path.join(root, '.env.demo');
if (!fs.existsSync(config)) {
  const keys = ['DEMO_DB_PASSWORD', 'MEILI_MASTER_KEY', 'JWT_SECRET', 'AES_256_SECRET_HEX',
    'HMAC_ORDER_SECRET', 'SIGNED_URL_SECRET'];
  const values = keys.map(key => key + '=' + randomBytes(32).toString('hex'));
  values.unshift('SEED_PASSWORD=Demo1' + randomBytes(12).toString('hex'));
  fs.writeFileSync(config, values.join('\n') + '\n', { mode: 0o600, flag: 'wx' });
}
const local = dotenv.parse(fs.readFileSync(config));
Object.assign(process.env, local, {
  NODE_ENV: 'development', PORT: '5000', CLIENT_URL: 'http://localhost:5173',
  PGSSLMODE: 'disable', COOKIE_SECURE: 'false', COOKIE_NAME: 'hub_demo_session',
  DATABASE_URL: 'postgresql://postgres:' + encodeURIComponent(local.DEMO_DB_PASSWORD) + '@127.0.0.1:55432/hub_demo',
  MEILI_HOST: 'http://127.0.0.1:57700', MEILI_INDEX_PRODUCTS: 'seculicense_products',
  TWOFA_PREFS_PATH: path.join(__dirname, 'uploads/demo-2fa.json'),
  LICENSE_ASSET_DIR: path.join(__dirname, 'uploads/demo-assets'),
  VIETQR_ACCOUNT_NO: local.VIETQR_ACCOUNT_NO || '9704229262081070',
  VIETQR_BANK_ID: local.VIETQR_BANK_ID || 'MB',
  VIETQR_ACCOUNT_NAME: local.VIETQR_ACCOUNT_NAME || 'SECULICENSE SANDBOX',
  VIETQR_SANDBOX: local.VIETQR_SANDBOX || 'true',
  VIETQR_API_BASE_URL: local.VIETQR_API_BASE_URL || 'https://dev.vietqr.org',
  VIETQR_CLIENT_USERNAME: local.VIETQR_CLIENT_USERNAME || '',
  VIETQR_CLIENT_PASSWORD: local.VIETQR_CLIENT_PASSWORD || '',
  VIETQR_WEBHOOK_USERNAME: local.VIETQR_WEBHOOK_USERNAME || '',
  VIETQR_WEBHOOK_PASSWORD: local.VIETQR_WEBHOOK_PASSWORD || '',
  VIETQR_WEBHOOK_SECRET: local.VIETQR_WEBHOOK_SECRET || '',
  SEPAY_ENV: local.SEPAY_ENV || 'sandbox',
  SEPAY_MERCHANT_ID: local.SEPAY_MERCHANT_ID || '',
  SEPAY_SECRET_KEY: local.SEPAY_SECRET_KEY || '',
  GEMINI_API_KEY: local.GEMINI_API_KEY || '',
  DEEPSEEK_API_KEY: local.DEEPSEEK_API_KEY || '',
  MUSE_API_KEY: local.MUSE_API_KEY || '',
  SMTP_USER: '', SMTP_PASS: '', TELEGRAM_BOT_TOKEN: ''
});

async function start() {
  execFileSync('docker', ['compose', '--env-file', '.env.demo', '-f', 'compose.demo.yml', 'up', '-d', '--wait'],
    { cwd: root, stdio: 'inherit' });
  const { seed } = require('./src/db/seed');
  await seed();
  const api = require('./src/index');
  const client = express();
  const dist = path.join(root, 'client/dist');
  client.use(express.static(dist));
  client.get('*', (req, res) => res.sendFile(path.join(dist, 'index.html')));
  api.listen(5000, '127.0.0.1');
  client.listen(5173, '127.0.0.1', () => console.log('Demo http://localhost:5173 — mật khẩu trong .env.demo'));
}

start().catch(err => { console.error(err.message); process.exit(1); });
