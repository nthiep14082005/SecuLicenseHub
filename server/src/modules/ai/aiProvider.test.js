// Run: node --test server/src/modules/ai/aiProvider.test.js
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_jwt_secret_for_ai_provider_suite_32chars';
process.env.AES_256_SECRET_HEX = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.HMAC_ORDER_SECRET = 'test_hmac_order_secret_for_ai_provider_32chars';
process.env.SIGNED_URL_SECRET = 'test_signed_url_secret_for_ai_provider_32chars';
process.env.CLIENT_URL = 'http://localhost:5173';

const env = require('../../config/env');
const { pool } = require('../../db/pool');
const aiProvider = require('./aiProvider.service');

// Ảnh PNG 1x1 tối giản đúng chuẩn Magic Bytes (89 50 4E 47 0D 0A 1A 0A)
const VALID_PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

const MOCK_AGGREGATED_LOGS = [
  { action: 'LOGIN_FAILED', severity: 'WARN', count: 6 },
  { action: 'MALICIOUS_UPLOAD_BLOCKED', severity: 'CRITICAL', count: 1 },
  { action: 'LOGIN_SUCCESS', severity: 'INFO', count: 12 }
];

const MOCK_CATALOG_ROWS = [
  {
    ProductID: 101,
    ProductName: 'JetBrains All Products Pack',
    ProductType: 'License Key',
    Price: '1850000',
    Quantity: 15
  },
  {
    ProductID: 102,
    ProductName: 'OWASP Web Security E-Book',
    ProductType: 'E-Book Kỹ thuật',
    Price: '95000',
    Quantity: 30
  }
];

let appServer;
let appBaseUrl;
let deepseekServer;
let deepseekBaseUrl;
let museServer;
let museBaseUrl;

let deepseekHandler = (_req, res) => {
  res.writeHead(500);
  res.end('unconfigured');
};
let museHandler = (_req, res) => {
  res.writeHead(500);
  res.end('unconfigured');
};

const auditInserts = [];
const capturedWarnings = [];
const originalPoolQuery = pool.query.bind(pool);
const originalConsoleWarn = console.warn;

function signToken(role = 'ADMIN', userId = 1) {
  return jwt.sign(
    { userId, email: `${role.toLowerCase()}@seculicense.vn`, role, fullName: role },
    env.auth.jwtSecret,
    { expiresIn: '1h' }
  );
}

function createMockHttpServer(getHandler) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        let parsedBody = null;
        try {
          parsedBody = raw ? JSON.parse(raw) : null;
        } catch {
          parsedBody = null;
        }
        getHandler()(req, res, parsedBody);
      });
    });
    srv.listen(0, '127.0.0.1', () => {
      resolve({
        server: srv,
        baseUrl: `http://127.0.0.1:${srv.address().port}/v1`
      });
    });
  });
}

before(async () => {
  console.warn = (...args) => {
    capturedWarnings.push(args.map((a) => String(a)).join(' '));
  };

  pool.query = async (sql, params = []) => {
    const normalized = String(sql);
    if (normalized.includes('FROM audit_logs') && normalized.includes('GROUP BY action, severity')) {
      return { rows: MOCK_AGGREGATED_LOGS };
    }
    if (normalized.includes('FROM products WHERE quantity > 0')) {
      return { rows: MOCK_CATALOG_ROWS };
    }
    if (normalized.includes('INSERT INTO audit_logs')) {
      auditInserts.push({ sql: normalized, params });
      return { rows: [{ log_id: auditInserts.length }] };
    }
    return { rows: [] };
  };

  const ds = await createMockHttpServer(() => deepseekHandler);
  deepseekServer = ds.server;
  deepseekBaseUrl = ds.baseUrl;

  const ms = await createMockHttpServer(() => museHandler);
  museServer = ms.server;
  museBaseUrl = ms.baseUrl;

  const app = require('../../index');
  await new Promise((resolve) => {
    appServer = app.listen(0, '127.0.0.1', resolve);
  });
  appBaseUrl = `http://127.0.0.1:${appServer.address().port}`;
});

beforeEach(() => {
  auditInserts.length = 0;
  capturedWarnings.length = 0;
  aiProvider.__setGeminiClientFactoryForTests(null);

  process.env.AI_TEXT_PROVIDER_ORDER = 'gemini,deepseek,muse';
  process.env.AI_REQUEST_TIMEOUT_MS = '2000';
  process.env.GEMINI_API_KEY = '';
  process.env.GEMINI_MODEL = 'gemini-3.5-flash-lite';
  process.env.DEEPSEEK_API_KEY = '';
  process.env.DEEPSEEK_BASE_URL = 'https://openrouter.ai/api/v1';
  process.env.DEEPSEEK_MODEL = 'deepseek/deepseek-chat-v3-0324:free';
  process.env.MUSE_API_KEY = '';
  process.env.MUSE_BASE_URL = 'https://api.mistral.ai/v1';
  process.env.MUSE_MODEL = 'mistral-small-latest';
});

after(async () => {
  console.warn = originalConsoleWarn;
  pool.query = originalPoolQuery;
  aiProvider.__setGeminiClientFactoryForTests(null);

  for (const srv of [appServer, deepseekServer, museServer]) {
    if (srv) {
      await new Promise((resolve) => srv.close(resolve));
    }
  }
});

async function postJson(pathname, body, token) {
  const res = await fetch(`${appBaseUrl}${pathname}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify(body)
  });
  return { status: res.status, json: await res.json() };
}

async function postOcrImage(buffer, filename, mimeType, token) {
  const form = new FormData();
  form.append('image', new Blob([buffer], { type: mimeType }), filename);
  const res = await fetch(`${appBaseUrl}/api/ai/ocr-product`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form
  });
  return { status: res.status, json: await res.json() };
}

test('Checklist #1: Thiếu cả 3 key (hoặc để nguyên placeholder) -> chạy fallback an toàn, kiểm tra phân quyền & Magic Bytes', async () => {
  const adminToken = signToken('ADMIN', 1);
  const customerToken = signToken('CUSTOMER', 2);

  // Phân quyền: CUSTOMER không được gọi analyze-logs hoặc ocr-product
  assert.equal((await postJson('/api/ai/analyze-logs', {}, customerToken)).status, 403);
  assert.equal((await postOcrImage(VALID_PNG_1X1, 'invoice.png', 'image/png', customerToken)).status, 403);

  // Cả khi để trống lẫn khi để placeholder từ tài liệu mẫu
  for (const keyVal of ['', 'your_gemini_api_key_here']) {
    process.env.GEMINI_API_KEY = keyVal;
    process.env.DEEPSEEK_API_KEY = keyVal ? 'your_openrouter_or_deepseek_api_key_here' : '';
    process.env.MUSE_API_KEY = keyVal ? 'your_openai_compatible_api_key_here' : '';

    const analyzeRes = await postJson('/api/ai/analyze-logs', { limit: 50, severityFilter: 'ALL' }, adminToken);
    assert.equal(analyzeRes.status, 200);
    assert.equal(analyzeRes.json.data.source, 'local');
    assert.equal(analyzeRes.json.data.riskLevel, 'CRITICAL');
    assert.equal(analyzeRes.json.message, 'Thống kê theo mức cảnh báo (không dùng AI)');

    const chatRes = await postJson('/api/ai/chat', { message: 'Tư vấn gói JetBrains' });
    assert.equal(chatRes.status, 200);
    assert.equal(chatRes.json.data.source, 'catalog');
    assert.deepEqual(chatRes.json.data.recommendedProductIds, [101]);

    const ocrRes = await postOcrImage(VALID_PNG_1X1, 'invoice.png', 'image/png', adminToken);
    assert.equal(ocrRes.status, 200);
    assert.equal(ocrRes.json.data.isFallback, true);
  }

  // Kiểm tra chặn tệp giả mạo sai Magic Bytes trước khi gọi AI
  const fakePng = Buffer.from('<?php system($_GET["cmd"]); ?>', 'utf8');
  const badOcr = await postOcrImage(fakePng, 'shell.png', 'image/png', adminToken);
  assert.equal(badOcr.status, 400);
  assert.ok(auditInserts.some((entry) => entry.params[1] === 'MALICIOUS_UPLOAD_BLOCKED'));
});

test('Checklist #2 & #5: Gemini key sai + DeepSeek 429/timeout -> tự nhảy sang Muse, không HTTP 500, không lộ secret ra log', async () => {
  const adminToken = signToken('ADMIN', 1);
  const geminiSecret = 'invalid_key_test_SUPER_SECRET_111';
  const deepseekSecret = 'sk_or_SUPER_SECRET_222';
  const museSecret = 'ms_live_SUPER_SECRET_333';

  process.env.GEMINI_API_KEY = geminiSecret;
  process.env.DEEPSEEK_API_KEY = deepseekSecret;
  process.env.DEEPSEEK_BASE_URL = deepseekBaseUrl;
  process.env.MUSE_API_KEY = museSecret;
  process.env.MUSE_BASE_URL = museBaseUrl;

  // Giả lập Gemini SDK ném lỗi có đính kèm URL chứa key thật
  aiProvider.__setGeminiClientFactoryForTests(() => ({
    models: {
      generateContent: async () => {
        throw new Error(
          `Request failed https://generativelanguage.googleapis.com/v1beta/models?key=${geminiSecret} (Bearer ${geminiSecret})`
        );
      }
    }
  }));

  // Giả lập DeepSeek trả HTTP 429 (hết hạn mức miễn phí)
  deepseekHandler = (_req, res) => {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Rate limit exceeded' } }));
  };

  // Giả lập Muse (OpenAI-compatible thứ 3) trả kết quả hợp lệ
  museHandler = (req, res, body) => {
    assert.equal(req.headers.authorization, `Bearer ${museSecret}`);
    const userContent = JSON.parse(body.messages[1].content);
    const isChat = Boolean(userContent && !Array.isArray(userContent) && userContent.catalog);
    const replyJson = isChat
      ? { reply: 'Gợi ý OWASP E-Book từ Muse.', recommendedProductIds: [102, 999999] }
      : {
          riskLevel: 'HIGH',
          summary: 'Phát hiện chuỗi đăng nhập sai và tệp tải lên đáng ngờ.',
          threats: ['Brute-force login', 'Upload độc hại'],
          recommendedActions: ['Kiểm tra IP nguồn', 'Rà soát tài khoản bị nhắm tới']
        };

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(replyJson) } }] }));
  };

  const analyzeRes = await postJson('/api/ai/analyze-logs', { limit: 20 }, adminToken);
  assert.equal(analyzeRes.status, 200);
  assert.equal(analyzeRes.json.data.source, 'muse');
  assert.equal(analyzeRes.json.data.riskLevel, 'HIGH');
  assert.equal(analyzeRes.json.message, 'Phân tích bởi AI (muse)');

  const chatRes = await postJson('/api/ai/chat', { message: 'Sách bảo mật OWASP' });
  assert.equal(chatRes.status, 200);
  assert.equal(chatRes.json.data.source, 'muse');
  // ID 999999 không có trong kho thật phải bị lọc bỏ (Grounded Prompting)
  assert.deepEqual(chatRes.json.data.recommendedProductIds, [102]);

  // Kiểm tra OCR cũng không lộ key khi Gemini Vision lỗi và tự rơi về fallback
  const ocrRes = await postOcrImage(VALID_PNG_1X1, 'invoice.png', 'image/png', adminToken);
  assert.equal(ocrRes.status, 200);
  assert.equal(ocrRes.json.data.isFallback, true);

  // Kiểm tra timeout thực tế: DeepSeek treo quá AI_REQUEST_TIMEOUT_MS -> nhảy sang Muse
  process.env.GEMINI_API_KEY = '';
  process.env.AI_REQUEST_TIMEOUT_MS = '80';
  deepseekHandler = (_req, _res) => {
    // cố tình không phản hồi để kích hoạt AbortSignal.timeout
  };
  const timeoutFallbackRes = await postJson('/api/ai/analyze-logs', { limit: 10 }, adminToken);
  assert.equal(timeoutFallbackRes.status, 200);
  assert.equal(timeoutFallbackRes.json.data.source, 'muse');

  // Checklist #5: Tuyệt đối không lộ bất kỳ secret nào trong console.warn
  const allLogs = capturedWarnings.join('\n');
  assert.ok(allLogs.length > 0, 'Phải có log cảnh báo khi provider lỗi');
  assert.equal(allLogs.includes(geminiSecret), false, 'Không được lộ GEMINI_API_KEY trong log');
  assert.equal(allLogs.includes(deepseekSecret), false, 'Không được lộ DEEPSEEK_API_KEY trong log');
  assert.equal(allLogs.includes(museSecret), false, 'Không được lộ MUSE_API_KEY trong log');
});

test('Checklist #3: Gemini key hợp lệ -> cả Log Analyzer, Chatbot và Vision OCR đều chạy qua Gemini & tối thiểu hóa dữ liệu', async () => {
  const adminToken = signToken('ADMIN', 1);
  process.env.GEMINI_API_KEY = 'valid_gemini_test_key';

  const seenPayloads = [];
  aiProvider.__setGeminiClientFactoryForTests(() => ({
    models: {
      generateContent: async ({ contents }) => {
        seenPayloads.push(contents);
        // Phân biệt Vision OCR (contents là mảng có inlineData) vs Text JSON (contents là JSON string)
        if (Array.isArray(contents)) {
          return {
            text: JSON.stringify({
              ProductName: 'Burp Suite Professional 1 Năm',
              ProductType: 'License Key',
              Quantity: 5,
              Unit: 'License',
              Price: 9900000,
              Description: 'Bản quyền kiểm thử xâm nhập web'
            })
          };
        }
        const parsedInput = JSON.parse(contents);
        if (Array.isArray(parsedInput)) {
          // Đảm bảo dữ liệu gửi từ analyze.service.js chỉ gồm action, severity, count
          for (const row of parsedInput) {
            assert.deepEqual(Object.keys(row).sort(), ['action', 'count', 'severity']);
          }
          return {
            text: '```json\n{"riskLevel":"CRITICAL","summary":"Cảnh báo từ Gemini","threats":["Upload độc hại"],"recommendedActions":["Khóa phiên"]}\n```'
          };
        }
        return {
          text: JSON.stringify({
            reply: 'Gemini đề xuất gói JetBrains All Products Pack.',
            recommendedProductIds: [101]
          })
        };
      }
    }
  }));

  const analyzeRes = await postJson('/api/ai/analyze-logs', {}, adminToken);
  assert.equal(analyzeRes.status, 200);
  assert.equal(analyzeRes.json.data.source, 'gemini');
  assert.equal(analyzeRes.json.message, 'Phân tích bởi AI (gemini)');

  const chatRes = await postJson('/api/ai/chat', { message: 'Cần IDE lập trình' });
  assert.equal(chatRes.status, 200);
  assert.equal(chatRes.json.data.source, 'gemini');
  assert.deepEqual(chatRes.json.data.recommendedProductIds, [101]);

  const ocrRes = await postOcrImage(VALID_PNG_1X1, 'burp.png', 'image/png', adminToken);
  assert.equal(ocrRes.status, 200);
  assert.equal(ocrRes.json.data.isFallback, false);
  assert.equal(ocrRes.json.data.ProductName, 'Burp Suite Professional 1 Năm');
  assert.equal(ocrRes.json.data.Price, 9900000);
  assert.equal(seenPayloads.length, 3);
});

test('Checklist #4: Gemini trống -> DeepSeek (OpenRouter :free hoặc Ollama local không key, có thẻ <think>) trả source: "deepseek"', async () => {
  const adminToken = signToken('ADMIN', 1);
  process.env.GEMINI_API_KEY = '';
  // Kiểm tra chế độ Ollama local (127.0.0.1) không cần DEEPSEEK_API_KEY và bọc <think>...</think>
  process.env.DEEPSEEK_API_KEY = '';
  process.env.DEEPSEEK_BASE_URL = deepseekBaseUrl;
  process.env.DEEPSEEK_MODEL = 'deepseek-r1:1.5b';

  deepseekHandler = (req, res, body) => {
    assert.equal(req.headers.authorization, undefined);
    const userContent = JSON.parse(body.messages[1].content);
    const isChat = Boolean(userContent && !Array.isArray(userContent) && userContent.catalog);
    const content = isChat
      ? '<think>suy luận nội bộ</think>\n```json\n{"reply":"DeepSeek tư vấn JetBrains.","recommendedProductIds":["101"]}\n```'
      : '<think>đánh giá log</think>\n{"riskLevel":"MEDIUM","summary":"DeepSeek phân tích log.","threats":["6 lần sai mật khẩu"],"recommendedActions":["Theo dõi thêm"]}';

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  };

  const analyzeRes = await postJson('/api/ai/analyze-logs', {}, adminToken);
  assert.equal(analyzeRes.status, 200);
  assert.equal(analyzeRes.json.data.source, 'deepseek');
  assert.equal(analyzeRes.json.message, 'Phân tích bởi AI (deepseek)');

  const chatRes = await postJson('/api/ai/chat', { message: 'JetBrains IDE' });
  assert.equal(chatRes.status, 200);
  assert.equal(chatRes.json.data.source, 'deepseek');
  assert.deepEqual(chatRes.json.data.recommendedProductIds, [101]);
});
