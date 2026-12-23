const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const QRCode = require('qrcode');
const { query, withTransaction } = require('../../db/pool');
const { verifyOrderHmac } = require('../../utils/crypto.util');
const { writeAuditLog } = require('../../utils/audit.util');
const env = require('../../config/env');
const {
  getSepayRuntimeConfig,
  buildSepayCheckoutPayloadForOrder
} = require('./sepay.service');

const MAX_INTEGER = 2147483647;
const MAX_AMOUNT = 999999999999;
const REMOTE_TIMEOUT_MS = 8000;

// Bộ nhớ đệm access_token ngắn hạn theo cặp apiBaseUrl + clientUsername
const remoteTokenCache = new Map();

class VietqrServiceError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

/**
 * Đọc cấu hình VietQR động (cho phép override qua process.env trong môi trường test).
 */
function getVietqrRuntimeConfig() {
  const nodeEnv = process.env.NODE_ENV || env.nodeEnv || 'development';
  const isProd = nodeEnv === 'production';

  const bankId = (process.env.VIETQR_BANK_ID || env.vietqr.bankId || 'MB').trim();
  const accountNo = (process.env.VIETQR_ACCOUNT_NO || env.vietqr.accountNo || '0123456789').trim();
  const accountName = (process.env.VIETQR_ACCOUNT_NAME || env.vietqr.accountName || 'SECULICENSE HUB').trim();

  const sandboxEnabled =
    process.env.VIETQR_SANDBOX !== undefined
      ? process.env.VIETQR_SANDBOX === 'true'
      : !isProd;

  const rawBaseUrl = (process.env.VIETQR_API_BASE_URL || env.vietqr.apiBaseUrl || 'https://dev.vietqr.org')
    .trim()
    .replace(/\/+$/, '');

  const apiBaseUrl = validateVietqrApiBaseUrl(rawBaseUrl, isProd);
  const clientUsername = (process.env.VIETQR_CLIENT_USERNAME ?? env.vietqr.clientUsername ?? '').trim();
  const clientPassword = (process.env.VIETQR_CLIENT_PASSWORD ?? env.vietqr.clientPassword ?? '').trim();
  const webhookUsername = (process.env.VIETQR_WEBHOOK_USERNAME ?? env.vietqr.webhookUsername ?? '').trim();
  const webhookPassword = (process.env.VIETQR_WEBHOOK_PASSWORD ?? env.vietqr.webhookPassword ?? '').trim();
  const configuredWebhookSecret = (process.env.VIETQR_WEBHOOK_SECRET ?? env.vietqr.webhookSecret ?? '').trim();

  const hmacBase = process.env.HMAC_ORDER_SECRET || env.crypto.hmacOrderSecret;
  const fallbackWebhookSecret = !isProd
    ? crypto.createHmac('sha256', hmacBase).update('vietqr-webhook-secret-v1').digest('hex')
    : '';

  const effectiveWebhookSecret = configuredWebhookSecret || fallbackWebhookSecret;
  const hasRemoteCredentials = Boolean(clientUsername && clientPassword);

  return {
    isProduction: isProd,
    bankId,
    accountNo,
    accountName,
    sandboxEnabled,
    apiBaseUrl,
    clientUsername,
    clientPassword,
    webhookUsername,
    webhookPassword,
    effectiveWebhookSecret,
    hasRemoteCredentials,
    providerMode: sandboxEnabled
      ? (hasRemoteCredentials ? 'vietqr_dev_api' : 'local_sandbox')
      : 'live'
  };
}

/**
 * Chống SSRF: chỉ chấp nhận HTTPS cho VietQR API ngoài, hoặc HTTP loopback khi dev/test.
 */
function validateVietqrApiBaseUrl(rawUrl, isProd) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new VietqrServiceError(500, 'Cấu hình VIETQR_API_BASE_URL không hợp lệ');
  }

  const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
  if (parsed.protocol === 'https:') {
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  }
  if (!isProd && parsed.protocol === 'http:' && isLoopback) {
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  }
  throw new VietqrServiceError(500, 'VIETQR_API_BASE_URL bắt buộc dùng giao thức HTTPS');
}

/**
 * So sánh chuỗi bí mật hằng thời gian bằng digest SHA-256 (không rò rỉ độ dài secret).
 */
function constantTimeMatch(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || !left || !right) {
    return false;
  }
  const leftHash = crypto.createHash('sha256').update(left, 'utf8').digest();
  const rightHash = crypto.createHash('sha256').update(right, 'utf8').digest();
  return crypto.timingSafeEqual(leftHash, rightHash);
}

/**
 * Chuẩn hóa nội dung không dấu / chữ-số tối đa 23 ký tự theo đặc tả VietQR generate-customer.
 */
function buildVietqrApiContent(orderId) {
  return `SECULICENSE ${orderId}`.slice(0, 23);
}

function buildVietqrApiOrderRef(orderId) {
  return `SECU${orderId}`.slice(0, 13);
}

/**
 * Gọi POST /vqr/api/token_generate trên dev.vietqr.org (Basic Auth) để lấy Bearer token.
 */
async function fetchRemoteVietqrToken(cfg) {
  const cacheKey = `${cfg.apiBaseUrl}|${cfg.clientUsername}`;
  const cached = remoteTokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs > Date.now() + 15000) {
    return cached.token;
  }

  const basic = Buffer.from(`${cfg.clientUsername}:${cfg.clientPassword}`, 'utf8').toString('base64');
  const response = await fetch(`${cfg.apiBaseUrl}/vqr/api/token_generate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Basic ${basic}`
    },
    signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS)
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  const token = payload?.access_token || payload?.data?.access_token;
  if (!response.ok || typeof token !== 'string' || !token.trim()) {
    throw new Error(payload?.message || `VietQR token_generate trả HTTP ${response.status}`);
  }

  const expiresInSec = Math.max(30, Number(payload?.expires_in) || 300);
  remoteTokenCache.set(cacheKey, {
    token: token.trim(),
    expiresAtMs: Date.now() + expiresInSec * 1000
  });
  return token.trim();
}

/**
 * Gọi POST /vqr/api/qr/generate-customer trên dev.vietqr.org để tạo mã QR động chuẩn Sandbox.
 */
async function requestRemoteVietqrCode(order, cfg) {
  const token = await fetchRemoteVietqrToken(cfg);
  const response = await fetch(`${cfg.apiBaseUrl}/vqr/api/qr/generate-customer`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({
      bankCode: cfg.bankId,
      bankAccount: cfg.accountNo,
      userBankName: cfg.accountName.replace(/[^A-Za-z0-9 ]/g, ' ').trim() || 'SECULICENSE SANDBOX',
      content: buildVietqrApiContent(order.order_id),
      qrType: 0,
      amount: Number(order.total_amount),
      orderId: buildVietqrApiOrderRef(order.order_id),
      transType: 'C',
      note: `Thanh toan don hang #${order.order_id}`
    }),
    signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS)
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  const qrCode = payload?.qrCode || payload?.data?.qrCode || payload?.object?.qrCode || '';
  const qrLink = payload?.qrLink || payload?.data?.qrLink || payload?.object?.qrLink || '';
  if (!response.ok || (!qrCode && !qrLink)) {
    throw new Error(payload?.message || `VietQR generate-customer trả HTTP ${response.status}`);
  }

  return { qrCode, qrLink };
}

/**
 * Gọi POST /vqr/bank/api/test/transaction-callback trên dev.vietqr.org để kích hoạt callback Sandbox.
 */
async function triggerRemoteSandboxCallback(order, cfg, simulatedAmount) {
  const token = await fetchRemoteVietqrToken(cfg);
  const response = await fetch(`${cfg.apiBaseUrl}/vqr/bank/api/test/transaction-callback`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({
      bankAccount: cfg.accountNo,
      content: buildVietqrApiContent(order.order_id),
      amount: simulatedAmount,
      transType: 'C',
      bankCode: cfg.bankId,
      orderId: buildVietqrApiOrderRef(order.order_id)
    }),
    signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS)
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok || (payload?.status && String(payload.status).toUpperCase() !== 'SUCCESS' && payload?.error === true)) {
    throw new Error(payload?.message || `VietQR test/transaction-callback trả HTTP ${response.status}`);
  }

  return payload;
}

/**
 * Tạo chuỗi payload QR Sandbox an toàn (hiển thị được offline, quét camera đọc rõ thông tin đơn,
 * đồng thời ngăn ứng dụng ngân hàng chuyển nhầm tiền thật khi đang thử nghiệm).
 */
function buildLocalSandboxQrPayload(order, cfg) {
  const params = new URLSearchParams({
    env: 'SANDBOX',
    bank: cfg.bankId,
    acc: cfg.accountNo,
    name: cfg.accountName,
    amount: String(Number(order.total_amount)),
    addInfo: `SECULICENSE_${order.order_id}`,
    orderId: String(order.order_id)
  });
  return `VIETQR-SANDBOX://pay?${params.toString()}`;
}

function parsePositiveOrderId(rawValue, label = 'Mã đơn hàng') {
  const str = String(rawValue ?? '').trim();
  if (!/^[1-9]\d*$/.test(str)) {
    throw new VietqrServiceError(400, `${label} không hợp lệ`);
  }
  const num = Number(str);
  if (!Number.isInteger(num) || num < 1 || num > MAX_INTEGER) {
    throw new VietqrServiceError(400, `${label} phải là số nguyên dương hợp lệ`);
  }
  return num;
}

function requireValidSessionUser(user) {
  if (!Number.isInteger(user?.userId) || user.userId < 1 || user.userId > MAX_INTEGER) {
    throw new VietqrServiceError(401, 'Phiên đăng nhập không hợp lệ');
  }
  return user.userId;
}

/**
 * Lấy thông tin phiên QR (Data URL + trạng thái Sandbox) của một đơn hàng (kiểm tra chống IDOR).
 */
async function getOrderVietqrSession(orderIdParam, user, req) {
  const userId = requireValidSessionUser(user);
  const orderId = parsePositiveOrderId(orderIdParam);
  const cfg = getVietqrRuntimeConfig();

  const result = await query(
    `SELECT order_id, user_id, payment_method, total_amount, integrity_hmac, status, note, created_at
     FROM orders
     WHERE order_id = $1`,
    [orderId]
  );
  const order = result.rows[0];
  if (!order) {
    throw new VietqrServiceError(404, 'Không tìm thấy đơn hàng');
  }

  if (order.user_id !== userId && user.role !== 'ADMIN') {
    await writeAuditLog({
      userId,
      action: 'IDOR_ORDER_ACCESS_BLOCKED',
      resource: 'orders',
      req,
      severity: 'CRITICAL',
      metadata: { orderId }
    });
    throw new VietqrServiceError(403, 'Bạn không có quyền truy cập thông tin thanh toán của đơn hàng này');
  }

  const transferContent = `SECULICENSE_${order.order_id}`;
  const liveQrUrl = new URL(
    `https://img.vietqr.io/image/${encodeURIComponent(cfg.bankId)}-${encodeURIComponent(cfg.accountNo)}-compact2.png`
  );
  liveQrUrl.searchParams.set('amount', String(Number(order.total_amount)));
  liveQrUrl.searchParams.set('addInfo', transferContent);

  let provider = cfg.sandboxEnabled ? 'local_sandbox' : 'vietqr_live';
  let qrPayload = '';
  let remoteQrLink = '';
  let notice = cfg.sandboxEnabled
    ? 'Môi trường VietQR Sandbox: Dùng nút giả lập thanh toán bên dưới để xác nhận tự động, không chuyển tiền thật.'
    : 'Quét mã VietQR bằng ứng dụng ngân hàng với đúng số tiền và nội dung chuyển khoản.';

  if (cfg.sandboxEnabled && cfg.hasRemoteCredentials) {
    try {
      const remote = await requestRemoteVietqrCode(order, cfg);
      qrPayload = remote.qrCode || '';
      remoteQrLink = remote.qrLink || '';
      provider = 'vietqr_dev_api';
      notice = `Đã tạo mã QR từ VietQR Sandbox API (${cfg.apiBaseUrl}). Không phát sinh giao dịch tiền thật.`;
    } catch (err) {
      qrPayload = buildLocalSandboxQrPayload(order, cfg);
      provider = 'local_sandbox_fallback';
      notice = `Không kết nối được ${cfg.apiBaseUrl} (${err.message}). Đã chuyển sang mã QR Sandbox nội bộ.`;
    }
  } else if (cfg.sandboxEnabled) {
    qrPayload = buildLocalSandboxQrPayload(order, cfg);
  }

  const qrDataUrl = qrPayload
    ? await QRCode.toDataURL(qrPayload, {
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 320,
        color: { dark: '#0f172a', light: '#ffffff' }
      })
    : null;

  const detailsResult = await query(
    `SELECT od.product_id, p.product_name, od.quantity, od.unit_price
     FROM order_details od
     JOIN products p ON p.product_id = od.product_id
     WHERE od.order_id = $1
     ORDER BY od.order_detail_id`,
    [orderId]
  );
  const items = detailsResult.rows.map((line) => ({
    ProductID: line.product_id,
    ProductName: line.product_name,
    Quantity: Number(line.quantity),
    unitPrice: Number(line.unit_price)
  }));
  const totalQuantity = items.reduce((sum, line) => sum + line.Quantity, 0);

  const sepayCfg = getSepayRuntimeConfig();
  const sepayCheckout =
    order.status === 'PENDING' && sepayCfg.enabled
      ? buildSepayCheckoutPayloadForOrder(order, sepayCfg)
      : { enabled: false };

  return {
    orderId: order.order_id,
    status: order.status,
    paymentMethod: order.payment_method,
    totalAmount: Number(order.total_amount),
    note: order.note || '',
    createdAt: new Date(order.created_at).toISOString(),
    items,
    totalQuantity,
    sandboxEnabled: cfg.sandboxEnabled,
    provider: sepayCheckout.enabled ? `sepay_${sepayCfg.env}` : provider,
    qrDataUrl,
    vietqrUrl: remoteQrLink || liveQrUrl.toString(),
    notice: sepayCheckout.enabled
      ? `Đã kết nối Cổng thanh toán VietQR SePay (${sepayCfg.env.toUpperCase()} · ${sepayCfg.merchantId}). Bấm nút Thanh toán qua SePay để mở trang quét mã QR Sandbox.`
      : notice,
    sepayCheckout,
    payment: {
      bankId: cfg.bankId,
      accountNo: cfg.accountNo,
      accountName: cfg.accountName,
      transferContent,
      sandboxEnabled: cfg.sandboxEnabled,
      providerMode: sepayCheckout.enabled ? `sepay_${sepayCfg.env}` : cfg.providerMode,
      sepayEnabled: sepayCfg.enabled
    }
  };
}

/**
 * Endpoint đối tác (Partner Inbound Auth): cấp Bearer token ngắn hạn 300s cho hệ thống VietQR
 * khi VietQR gọi POST /api/orders/vietqr/token_generate bằng Basic Auth trước khi bắn transaction-sync.
 */
async function issuePartnerWebhookToken(authHeader, req) {
  const cfg = getVietqrRuntimeConfig();
  if (!cfg.webhookUsername || !cfg.webhookPassword || !cfg.effectiveWebhookSecret) {
    await writeAuditLog({
      action: 'VIETQR_WEBHOOK_AUTH_FAILED',
      resource: 'orders:vietqr:token_generate',
      req,
      severity: 'HIGH',
      metadata: { reason: 'Webhook Basic Auth credentials not configured' }
    });
    throw new VietqrServiceError(401, 'Chưa cấu hình thông tin xác thực VietQR Webhook');
  }

  if (typeof authHeader !== 'string' || !authHeader.startsWith('Basic ')) {
    await writeAuditLog({
      action: 'VIETQR_WEBHOOK_AUTH_FAILED',
      resource: 'orders:vietqr:token_generate',
      req,
      severity: 'HIGH',
      metadata: { reason: 'Missing Basic Authorization header' }
    });
    throw new VietqrServiceError(401, 'Thiếu thông tin xác thực Basic Authorization');
  }

  let decoded = '';
  try {
    decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
  } catch {
    decoded = '';
  }

  const sepIdx = decoded.indexOf(':');
  const providedUser = sepIdx >= 0 ? decoded.slice(0, sepIdx) : '';
  const providedPass = sepIdx >= 0 ? decoded.slice(sepIdx + 1) : '';

  const userOk = constantTimeMatch(providedUser, cfg.webhookUsername);
  const passOk = constantTimeMatch(providedPass, cfg.webhookPassword);
  if (!userOk || !passOk) {
    await writeAuditLog({
      action: 'VIETQR_WEBHOOK_AUTH_FAILED',
      resource: 'orders:vietqr:token_generate',
      req,
      severity: 'HIGH',
      metadata: { reason: 'Invalid Basic credentials' }
    });
    throw new VietqrServiceError(401, 'Thông tin xác thực VietQR Webhook không hợp lệ');
  }

  const expiresIn = 300;
  const accessToken = jwt.sign(
    { purpose: 'vietqr_webhook', iss: 'seculicense-hub' },
    cfg.effectiveWebhookSecret,
    { expiresIn }
  );

  return {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: expiresIn
  };
}

/**
 * Kiểm tra Bearer token trên header Authorization của request Webhook transaction-sync.
 */
function verifyWebhookBearerToken(authHeader, cfg) {
  if (!cfg.effectiveWebhookSecret) return false;
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return false;
  }
  const token = authHeader.slice(7).trim();
  if (!token) return false;

  if (constantTimeMatch(token, cfg.effectiveWebhookSecret)) {
    return true;
  }

  try {
    const decoded = jwt.verify(token, cfg.effectiveWebhookSecret);
    return decoded?.purpose === 'vietqr_webhook';
  } catch {
    return false;
  }
}

/**
 * Trích xuất mã đơn hàng từ trường orderId hoặc nội dung chuyển khoản content.
 * Nếu cả hai cùng xuất hiện nhưng mâu thuẫn nhau -> từ chối để chống giả mạo tham chiếu.
 */
function extractOrderIdFromWebhookPayload(payload) {
  let fromOrderField = null;
  if (payload?.orderId !== undefined && payload?.orderId !== null && String(payload.orderId).trim() !== '') {
    const raw = String(payload.orderId).trim();
    const match = raw.match(/^(?:SECULICENSE[_ -]?|SECU[_ -]?|DH)?([1-9]\d*)$/i);
    if (!match) return null;
    const parsed = Number(match[1]);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_INTEGER) return null;
    fromOrderField = parsed;
  }

  let fromContent = null;
  if (typeof payload?.content === 'string' && payload.content.trim()) {
    const match = payload.content.match(/SECULICENSE[_ -]?([1-9]\d*)\b/i);
    if (match) {
      const parsed = Number(match[1]);
      if (Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_INTEGER) {
        fromContent = parsed;
      }
    }
  }

  if (fromOrderField !== null && fromContent !== null && fromOrderField !== fromContent) {
    return null;
  }

  return fromOrderField ?? fromContent;
}

function buildVietqrWebhookResponse(httpStatus, error, errorReason, toastMessage, object = null) {
  return {
    httpStatus,
    body: {
      error,
      errorReason,
      toastMessage,
      object
    }
  };
}

/**
 * Xử lý đồng bộ giao dịch VietQR (Inbound Webhook transaction-sync & Local Sandbox Pipeline).
 * Kiểm tra: Bearer Token -> transType='C' -> tài khoản nhận -> Order ID -> HMAC-SHA256 -> khớp số tiền -> Idempotency.
 */
async function handleVietqrTransactionSync(payload, authHeader, req, options = {}) {
  const cfg = getVietqrRuntimeConfig();

  if (!verifyWebhookBearerToken(authHeader, cfg)) {
    await writeAuditLog({
      action: 'VIETQR_WEBHOOK_AUTH_FAILED',
      resource: 'orders:vietqr:webhook',
      req,
      severity: 'HIGH',
      metadata: { reason: 'Invalid or missing Bearer token' }
    });
    return buildVietqrWebhookResponse(
      401,
      true,
      'INVALID_TOKEN',
      'Authorization token không hợp lệ hoặc đã hết hạn'
    );
  }

  if (!payload || typeof payload !== 'object') {
    return buildVietqrWebhookResponse(400, true, 'INVALID_PAYLOAD', 'Payload giao dịch không hợp lệ');
  }

  const transType = String(payload.transType || 'C').trim().toUpperCase();
  if (transType !== 'C') {
    return buildVietqrWebhookResponse(
      400,
      true,
      'INVALID_TRANS_TYPE',
      'Chỉ ghi nhận giao dịch ghi có (transType = C)'
    );
  }

  if (payload.bankAccount !== undefined && payload.bankAccount !== null && String(payload.bankAccount).trim() !== '') {
    const normalizedIncomingAcc = String(payload.bankAccount).replace(/\s+/g, '');
    const normalizedConfiguredAcc = String(cfg.accountNo).replace(/\s+/g, '');
    if (normalizedConfiguredAcc && normalizedIncomingAcc !== normalizedConfiguredAcc) {
      await writeAuditLog({
        action: 'VIETQR_WEBHOOK_ACCOUNT_MISMATCH',
        resource: 'orders:vietqr:webhook',
        req,
        severity: 'WARN',
        metadata: { receivedBankAccount: normalizedIncomingAcc }
      });
      return buildVietqrWebhookResponse(
        400,
        true,
        'INVALID_BANK_ACCOUNT',
        'Số tài khoản thụ hưởng không khớp cấu hình hệ thống'
      );
    }
  }

  const orderId = extractOrderIdFromWebhookPayload(payload);
  if (!orderId) {
    await writeAuditLog({
      action: 'VIETQR_WEBHOOK_INVALID_ORDER',
      resource: 'orders:vietqr:webhook',
      req,
      severity: 'WARN',
      metadata: {
        orderIdField: payload.orderId ?? null,
        content: typeof payload.content === 'string' ? payload.content.slice(0, 100) : null
      }
    });
    return buildVietqrWebhookResponse(
      400,
      true,
      'ORDER_REF_INVALID',
      'Không xác định được mã đơn hàng SECULICENSE hợp lệ từ giao dịch'
    );
  }

  const rawAmount = typeof payload.amount === 'string' && /^\d+$/.test(payload.amount.trim())
    ? Number(payload.amount.trim())
    : payload.amount;
  if (!Number.isSafeInteger(rawAmount) || rawAmount < 0 || rawAmount > MAX_AMOUNT) {
    return buildVietqrWebhookResponse(400, true, 'INVALID_AMOUNT', 'Số tiền giao dịch không hợp lệ');
  }

  const rawRef = String(payload.referenceNumber || payload.id || '').trim();
  const safeReference = rawRef
    ? rawRef.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64)
    : `VQR-${orderId}-${Date.now().toString(36).toUpperCase()}`;

  const txOutcome = await withTransaction(async (client) => {
    const existingResult = await client.query(
      `SELECT order_id, user_id, total_amount, integrity_hmac, status, created_at
       FROM orders
       WHERE order_id = $1
       FOR UPDATE`,
      [orderId]
    );

    const order = existingResult.rows[0];
    if (!order) {
      return { kind: 'NOT_FOUND' };
    }

    const expectedAmount = Number(order.total_amount);
    const hmacValid = verifyOrderHmac({
      orderId: order.order_id,
      userId: order.user_id,
      totalAmount: expectedAmount,
      createdAt: order.created_at,
      integrityHmac: order.integrity_hmac
    });

    if (!hmacValid) {
      return { kind: 'HMAC_INVALID', order };
    }

    if (rawAmount !== expectedAmount) {
      return { kind: 'AMOUNT_MISMATCH', order, expectedAmount };
    }

    if (order.status === 'CONFIRMED' || order.status === 'COMPLETED') {
      return { kind: 'ALREADY_CONFIRMED', order };
    }

    if (order.status === 'CANCELLED') {
      return { kind: 'CANCELLED', order };
    }

    const updated = await client.query(
      `UPDATE orders
       SET status = 'CONFIRMED'
       WHERE order_id = $1
       RETURNING order_id, user_id, status`,
      [orderId]
    );

    return { kind: 'CONFIRMED', order: updated.rows[0], expectedAmount };
  });

  if (txOutcome.kind === 'NOT_FOUND') {
    return buildVietqrWebhookResponse(404, true, 'ORDER_NOT_FOUND', `Không tìm thấy đơn hàng #${orderId}`);
  }

  if (txOutcome.kind === 'HMAC_INVALID') {
    await writeAuditLog({
      userId: options.actorUserId ?? txOutcome.order.user_id ?? null,
      action: 'ORDER_INTEGRITY_FAILED',
      resource: `order:${orderId}`,
      req,
      severity: 'CRITICAL',
      metadata: { orderId, trigger: 'vietqr_webhook' }
    });
    return buildVietqrWebhookResponse(
      409,
      true,
      'ORDER_INTEGRITY_FAILED',
      'Từ chối xác nhận tự động: Chữ ký toàn vẹn HMAC của hóa đơn không hợp lệ'
    );
  }

  if (txOutcome.kind === 'AMOUNT_MISMATCH') {
    await writeAuditLog({
      userId: options.actorUserId ?? txOutcome.order.user_id ?? null,
      action: 'VIETQR_AMOUNT_MISMATCH',
      resource: `order:${orderId}`,
      req,
      severity: 'HIGH',
      metadata: {
        orderId,
        expectedAmount: txOutcome.expectedAmount,
        receivedAmount: rawAmount,
        referenceNumber: safeReference
      }
    });
    return buildVietqrWebhookResponse(
      400,
      true,
      'INVALID_AMOUNT',
      `Số tiền chuyển khoản (${rawAmount}) không khớp tổng tiền hóa đơn (${txOutcome.expectedAmount})`
    );
  }

  if (txOutcome.kind === 'CANCELLED') {
    await writeAuditLog({
      userId: options.actorUserId ?? txOutcome.order.user_id ?? null,
      action: 'VIETQR_WEBHOOK_CANCELLED_ORDER',
      resource: `order:${orderId}`,
      req,
      severity: 'WARN',
      metadata: { orderId, referenceNumber: safeReference }
    });
    return buildVietqrWebhookResponse(
      409,
      true,
      'ORDER_CANCELLED',
      'Đơn hàng đã bị hủy, không thể tự động xác nhận thanh toán'
    );
  }

  if (txOutcome.kind === 'ALREADY_CONFIRMED') {
    return buildVietqrWebhookResponse(
      200,
      false,
      '000',
      'Đơn hàng đã được xác nhận thanh toán trước đó',
      {
        reftransactionid: safeReference,
        orderId,
        status: txOutcome.order.status,
        idempotent: true
      }
    );
  }

  await writeAuditLog({
    userId: options.actorUserId ?? txOutcome.order.user_id ?? null,
    action: options.auditAction || 'ORDER_PAID_VIETQR_WEBHOOK',
    resource: `order:${orderId}`,
    req,
    severity: 'INFO',
    metadata: {
      orderId,
      amount: rawAmount,
      referenceNumber: safeReference,
      bankCode: String(payload.bankCode || cfg.bankId).slice(0, 20),
      source: options.source || 'vietqr_webhook'
    }
  });

  return buildVietqrWebhookResponse(
    200,
    false,
    '000',
    'Xác nhận thanh toán VietQR thành công',
    {
      reftransactionid: safeReference,
      orderId,
      status: 'CONFIRMED',
      idempotent: false
    }
  );
}

/**
 * Giả lập thanh toán VietQR trên môi trường Sandbox (chỉ mở khi VIETQR_SANDBOX=true / non-production).
 * - Nếu cấu hình tài khoản dev.vietqr.org: gọi thêm API test/transaction-callback chuẩn của VietQR.
 * - Luôn đi qua cùng pipeline kiểm tra Bearer token, chữ ký HMAC-SHA256, khớp số tiền và khóa dòng FOR UPDATE.
 */
async function simulateVietqrSandboxPayment(orderIdParam, body = {}, user, req) {
  const userId = requireValidSessionUser(user);
  const cfg = getVietqrRuntimeConfig();

  if (!cfg.sandboxEnabled) {
    await writeAuditLog({
      userId,
      action: 'SANDBOX_PAYMENT_BLOCKED',
      resource: 'orders:vietqr:simulate',
      req,
      severity: 'HIGH',
      metadata: { orderIdParam: String(orderIdParam ?? '') }
    });
    throw new VietqrServiceError(
      403,
      'Chế độ VietQR Sandbox đang tắt ở môi trường hiện tại. Không thể giả lập thanh toán.'
    );
  }

  const orderId = parsePositiveOrderId(orderIdParam);
  const orderResult = await query(
    `SELECT *
     FROM orders
     WHERE order_id = $1`,
    [orderId]
  );
  const order = orderResult.rows[0];
  if (!order) {
    throw new VietqrServiceError(404, 'Không tìm thấy đơn hàng');
  }

  if (order.user_id !== userId && user.role !== 'ADMIN') {
    await writeAuditLog({
      userId,
      action: 'IDOR_ORDER_ACCESS_BLOCKED',
      resource: 'orders',
      req,
      severity: 'CRITICAL',
      metadata: { orderId, attemptedAction: 'vietqr_simulate' }
    });
    throw new VietqrServiceError(403, 'Bạn không có quyền giả lập thanh toán cho đơn hàng của người khác');
  }

  const simulatedAmount =
    body && body.amount !== undefined
      ? body.amount
      : Number(order.total_amount);

  let remoteCallback = { attempted: false, triggered: false, message: '' };
  if (cfg.hasRemoteCredentials && body?.skipRemote !== true) {
    remoteCallback.attempted = true;
    try {
      await triggerRemoteSandboxCallback(order, cfg, simulatedAmount);
      remoteCallback.triggered = true;
      remoteCallback.message = `Đã kích hoạt test/transaction-callback trên ${cfg.apiBaseUrl}`;
    } catch (err) {
      remoteCallback.triggered = false;
      remoteCallback.message = `Không gọi được callback từ xa (${err.message}); xử lý qua Sandbox nội bộ.`;
    }

    if (body?.remoteOnly === true) {
      if (!remoteCallback.triggered) {
        throw new VietqrServiceError(502, remoteCallback.message);
      }
      return {
        orderId,
        status: order.status,
        mode: 'remote_callback_dispatched',
        remoteCallback
      };
    }
  }

  const internalToken = jwt.sign(
    { purpose: 'vietqr_webhook', iss: 'seculicense-hub-sandbox' },
    cfg.effectiveWebhookSecret,
    { expiresIn: 60 }
  );
  const referenceNumber = `VQR-SBX-${orderId}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  const syncResult = await handleVietqrTransactionSync(
    {
      bankCode: cfg.bankId,
      bankAccount: cfg.accountNo,
      amount: simulatedAmount,
      transType: 'C',
      content: `SECULICENSE_${orderId}`,
      referenceNumber,
      terminalCode: 'SANDBOX01',
      orderId: `SECU${orderId}`
    },
    `Bearer ${internalToken}`,
    req,
    {
      actorUserId: userId,
      auditAction: 'ORDER_PAID_VIETQR_SANDBOX',
      source: remoteCallback.triggered ? 'vietqr_hybrid_sandbox' : 'vietqr_local_sandbox'
    }
  );

  if (syncResult.body.error) {
    throw new VietqrServiceError(syncResult.httpStatus, syncResult.body.toastMessage);
  }

  const refreshedOrder = await query('SELECT * FROM orders WHERE order_id = $1', [orderId]);
  const details = await query(
    `SELECT od.product_id, p.product_name, od.quantity, od.unit_price
     FROM order_details od
     JOIN products p ON p.product_id = od.product_id
     WHERE od.order_id = $1
     ORDER BY od.order_detail_id`,
    [orderId]
  );

  const row = refreshedOrder.rows[0];
  const transferContent = `SECULICENSE_${row.order_id}`;
  const qr = new URL(
    `https://img.vietqr.io/image/${encodeURIComponent(cfg.bankId)}-${encodeURIComponent(cfg.accountNo)}-compact2.png`
  );
  qr.searchParams.set('amount', String(Number(row.total_amount)));
  qr.searchParams.set('addInfo', transferContent);

  return {
    order: {
      orderId: row.order_id,
      totalAmount: Number(row.total_amount),
      paymentMethod: row.payment_method,
      status: row.status,
      note: row.note,
      createdAt: new Date(row.created_at).toISOString(),
      integrityHmac: row.integrity_hmac,
      vietqrUrl: qr.toString(),
      payment: {
        bankId: cfg.bankId,
        accountNo: cfg.accountNo,
        accountName: cfg.accountName,
        transferContent,
        sandboxEnabled: cfg.sandboxEnabled,
        providerMode: cfg.providerMode
      },
      items: details.rows.map((line) => ({
        ProductID: line.product_id,
        ProductName: line.product_name,
        Quantity: line.quantity,
        unitPrice: Number(line.unit_price)
      }))
    },
    transaction: {
      referenceNumber: syncResult.body.object.reftransactionid,
      idempotent: syncResult.body.object.idempotent,
      providerMode: remoteCallback.triggered ? 'vietqr_hybrid_sandbox' : 'vietqr_local_sandbox',
      remoteCallback
    }
  };
}

module.exports = {
  VietqrServiceError,
  getVietqrRuntimeConfig,
  getOrderVietqrSession,
  issuePartnerWebhookToken,
  handleVietqrTransactionSync,
  simulateVietqrSandboxPayment
};
