const crypto = require('node:crypto');
const { SePayPgClient } = require('sepay-pg-node');
const { query, withTransaction } = require('../../db/pool');
const { verifyOrderHmac } = require('../../utils/crypto.util');
const { writeAuditLog } = require('../../utils/audit.util');
const env = require('../../config/env');

const MAX_INTEGER = 2147483647;
const MAX_AMOUNT = 999999999999;

class SepayServiceError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

/**
 * Đọc cấu hình SePay động (hỗ trợ override qua process.env khi chạy integration test).
 */
function getSepayRuntimeConfig() {
  const rawEnv = (process.env.SEPAY_ENV || env.sepay?.env || (env.isProduction ? 'production' : 'sandbox'))
    .trim()
    .toLowerCase();
  const sepayEnv = rawEnv === 'production' ? 'production' : 'sandbox';
  const merchantId = (process.env.SEPAY_MERCHANT_ID ?? env.sepay?.merchantId ?? '').trim();
  const secretKey = (process.env.SEPAY_SECRET_KEY ?? env.sepay?.secretKey ?? '').trim();
  const clientUrl = (process.env.CLIENT_URL || env.clientUrl || 'http://localhost:5173')
    .trim()
    .replace(/\/+$/, '');

  return {
    env: sepayEnv,
    merchantId,
    secretKey,
    clientUrl,
    enabled: Boolean(merchantId && secretKey)
  };
}

function createSepayClient(cfg = getSepayRuntimeConfig()) {
  if (!cfg.enabled) {
    throw new SepayServiceError(
      503,
      'Cổng thanh toán SePay chưa được cấu hình (thiếu SEPAY_MERCHANT_ID hoặc SEPAY_SECRET_KEY).'
    );
  }
  return new SePayPgClient({
    env: cfg.env,
    merchant_id: cfg.merchantId,
    secret_key: cfg.secretKey
  });
}

function constantTimeSecretMatch(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || !left || !right) {
    return false;
  }
  const leftDigest = crypto.createHash('sha256').update(left, 'utf8').digest();
  const rightDigest = crypto.createHash('sha256').update(right, 'utf8').digest();
  return crypto.timingSafeEqual(leftDigest, rightDigest);
}

function parsePositiveOrderId(rawValue, label = 'Mã đơn hàng') {
  const str = String(rawValue ?? '').trim();
  if (!/^[1-9]\d*$/.test(str)) {
    throw new SepayServiceError(400, `${label} không hợp lệ`);
  }
  const num = Number(str);
  if (!Number.isInteger(num) || num < 1 || num > MAX_INTEGER) {
    throw new SepayServiceError(400, `${label} phải là số nguyên dương hợp lệ`);
  }
  return num;
}

function requireValidSessionUser(user) {
  if (!Number.isInteger(user?.userId) || user.userId < 1 || user.userId > MAX_INTEGER) {
    throw new SepayServiceError(401, 'Phiên đăng nhập không hợp lệ');
  }
  return user.userId;
}

/**
 * Tạo mã hóa đơn duy nhất gắn với từng bản ghi đơn hàng (tránh đụng mã giữa các môi trường DB,
 * đồng thời giữ tính tất định cho cùng một đơn hàng mà không cần sửa schema init.sql).
 */
function buildSepayInvoiceNumber(orderRow) {
  const hmacTag = String(orderRow.integrity_hmac || '')
    .slice(0, 8)
    .toUpperCase();
  return hmacTag ? `SECU_${orderRow.order_id}_${hmacTag}` : `SECULICENSE_${orderRow.order_id}`;
}

/**
 * Bóc tách order_id và tiền tố HMAC (nếu có) từ order_invoice_number của SePay.
 */
function parseSepayInvoiceNumber(invoiceNumber) {
  if (typeof invoiceNumber !== 'string' || !invoiceNumber.trim()) {
    return null;
  }
  const trimmed = invoiceNumber.trim();
  const tagged = trimmed.match(/^SECU_([1-9]\d*)_([0-9A-F]{8})$/i);
  if (tagged) {
    const orderId = Number(tagged[1]);
    if (Number.isInteger(orderId) && orderId >= 1 && orderId <= MAX_INTEGER) {
      return { orderId, hmacTag: tagged[2].toUpperCase() };
    }
  }
  const legacy = trimmed.match(/^(?:SECULICENSE|SECU|DH)[_-]?([1-9]\d*)$/i);
  if (legacy) {
    const orderId = Number(legacy[1]);
    if (Number.isInteger(orderId) && orderId >= 1 && orderId <= MAX_INTEGER) {
      return { orderId, hmacTag: null };
    }
  }
  return null;
}

/**
 * Chuẩn hóa số tiền VND từ SePay (ví dụ "10000.00" hoặc 10000) thành số nguyên an toàn.
 */
function parseSepayVndAmount(rawAmount) {
  const num = typeof rawAmount === 'number' ? rawAmount : Number(String(rawAmount ?? '').trim());
  if (!Number.isFinite(num) || num < 0 || num > MAX_AMOUNT) {
    return null;
  }
  const rounded = Math.round(num);
  if (Math.abs(num - rounded) > 1e-6 || !Number.isSafeInteger(rounded)) {
    return null;
  }
  return rounded;
}

/**
 * Tạo checkoutURL & checkoutFormFields đã ký HMAC-SHA256 bằng SePayPgClient
 * để Frontend render <form action={checkoutUrl} method="POST">.
 */
function buildSepayCheckoutPayloadForOrder(orderRow, cfg = getSepayRuntimeConfig()) {
  if (!cfg.enabled) {
    return { enabled: false };
  }
  const client = createSepayClient(cfg);
  const checkoutUrl = client.checkout.initCheckoutUrl();
  const invoiceNumber = buildSepayInvoiceNumber(orderRow);
  const paymentPageUrl = `${cfg.clientUrl}/orders/${orderRow.order_id}/payment`;

  const checkoutFormFields = client.checkout.initOneTimePaymentFields({
    operation: 'PURCHASE',
    payment_method: 'BANK_TRANSFER',
    order_invoice_number: invoiceNumber,
    order_amount: Number(orderRow.total_amount),
    currency: 'VND',
    order_description: `Thanh toan don hang SecuLicense Hub ${orderRow.order_id}`,
    customer_id: orderRow.user_id ? String(orderRow.user_id) : undefined,
    success_url: `${paymentPageUrl}?payment=success&invoice=${encodeURIComponent(invoiceNumber)}`,
    error_url: `${paymentPageUrl}?payment=error&invoice=${encodeURIComponent(invoiceNumber)}`,
    cancel_url: `${paymentPageUrl}?payment=cancel&invoice=${encodeURIComponent(invoiceNumber)}`
  });

  return {
    enabled: true,
    env: cfg.env,
    merchantId: cfg.merchantId,
    invoiceNumber,
    checkoutUrl,
    checkoutFormFields
  };
}

/**
 * API khởi tạo phiên thanh toán SePay VietQR cho một đơn hàng cụ thể (kiểm tra chống IDOR + HMAC).
 */
async function createOrderSepayCheckout(orderIdParam, user, req) {
  const userId = requireValidSessionUser(user);
  const orderId = parsePositiveOrderId(orderIdParam);
  const cfg = getSepayRuntimeConfig();

  if (!cfg.enabled) {
    throw new SepayServiceError(
      503,
      'Cổng thanh toán SePay chưa được cấu hình trên máy chủ.'
    );
  }

  const result = await query(
    `SELECT order_id, user_id, total_amount, integrity_hmac, status, created_at
     FROM orders
     WHERE order_id = $1`,
    [orderId]
  );
  const order = result.rows[0];
  if (!order) {
    throw new SepayServiceError(404, 'Không tìm thấy đơn hàng');
  }

  if (order.user_id !== userId && user.role !== 'ADMIN') {
    await writeAuditLog({
      userId,
      action: 'IDOR_ORDER_ACCESS_BLOCKED',
      resource: 'orders',
      req,
      severity: 'CRITICAL',
      metadata: { orderId, attemptedAction: 'sepay_checkout_init' }
    });
    throw new SepayServiceError(403, 'Bạn không có quyền khởi tạo thanh toán cho đơn hàng này');
  }

  const hmacValid = verifyOrderHmac({
    orderId: order.order_id,
    userId: order.user_id,
    totalAmount: Number(order.total_amount),
    createdAt: order.created_at,
    integrityHmac: order.integrity_hmac
  });
  if (!hmacValid) {
    await writeAuditLog({
      userId,
      action: 'ORDER_INTEGRITY_FAILED',
      resource: `order:${orderId}`,
      req,
      severity: 'CRITICAL',
      metadata: { orderId, trigger: 'sepay_checkout_init' }
    });
    throw new SepayServiceError(409, 'Phát hiện sai lệch chữ ký toàn vẹn HMAC của hóa đơn');
  }

  if (order.status !== 'PENDING') {
    throw new SepayServiceError(409, `Đơn hàng đang ở trạng thái ${order.status}, không cần thanh toán lại`);
  }

  const checkout = buildSepayCheckoutPayloadForOrder(order, cfg);
  await writeAuditLog({
    userId,
    action: 'SEPAY_CHECKOUT_INITIATED',
    resource: `order:${orderId}`,
    req,
    severity: 'INFO',
    metadata: {
      orderId,
      invoiceNumber: checkout.invoiceNumber,
      env: cfg.env
    }
  });

  return checkout;
}

/**
 * Xác nhận đơn hàng nguyên tử sau khi đã xác thực giao dịch CAPTURED từ SePay.
 */
async function confirmOrderFromVerifiedSepay({
  orderId,
  expectedHmacTag = null,
  paidAmount,
  currency = 'VND',
  invoiceNumber,
  sepayOrderId = '',
  transactionId = '',
  source = 'sepay_ipn',
  actorUserId = null,
  req = null
}) {
  if (String(currency || 'VND').toUpperCase() !== 'VND') {
    return { ok: false, statusCode: 400, code: 'INVALID_CURRENCY', message: 'Đơn vị tiền tệ không hợp lệ' };
  }

  const outcome = await withTransaction(async (client) => {
    const existing = await client.query(
      `SELECT order_id, user_id, total_amount, integrity_hmac, status, created_at
       FROM orders
       WHERE order_id = $1
       FOR UPDATE`,
      [orderId]
    );
    const order = existing.rows[0];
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

    if (expectedHmacTag) {
      const actualTag = String(order.integrity_hmac || '').slice(0, 8).toUpperCase();
      if (actualTag !== expectedHmacTag.toUpperCase()) {
        return { kind: 'INVOICE_TAG_MISMATCH', order };
      }
    }

    if (paidAmount !== expectedAmount) {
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

  if (outcome.kind === 'NOT_FOUND') {
    return { ok: false, statusCode: 404, code: 'ORDER_NOT_FOUND', message: `Không tìm thấy đơn hàng #${orderId}` };
  }

  if (outcome.kind === 'HMAC_INVALID' || outcome.kind === 'INVOICE_TAG_MISMATCH') {
    await writeAuditLog({
      userId: actorUserId ?? outcome.order.user_id ?? null,
      action: 'ORDER_INTEGRITY_FAILED',
      resource: `order:${orderId}`,
      req,
      severity: 'CRITICAL',
      metadata: { orderId, invoiceNumber, trigger: source }
    });
    return {
      ok: false,
      statusCode: 409,
      code: 'ORDER_INTEGRITY_FAILED',
      message: 'Từ chối xác nhận: Chữ ký toàn vẹn HMAC của hóa đơn không hợp lệ'
    };
  }

  if (outcome.kind === 'AMOUNT_MISMATCH') {
    await writeAuditLog({
      userId: actorUserId ?? outcome.order.user_id ?? null,
      action: 'SEPAY_AMOUNT_MISMATCH',
      resource: `order:${orderId}`,
      req,
      severity: 'HIGH',
      metadata: {
        orderId,
        invoiceNumber,
        expectedAmount: outcome.expectedAmount,
        receivedAmount: paidAmount
      }
    });
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_AMOUNT',
      message: `Số tiền thanh toán (${paidAmount}) không khớp tổng tiền hóa đơn (${outcome.expectedAmount})`
    };
  }

  if (outcome.kind === 'CANCELLED') {
    await writeAuditLog({
      userId: actorUserId ?? outcome.order.user_id ?? null,
      action: 'SEPAY_CANCELLED_ORDER_PAID',
      resource: `order:${orderId}`,
      req,
      severity: 'WARN',
      metadata: { orderId, invoiceNumber }
    });
    return {
      ok: false,
      statusCode: 409,
      code: 'ORDER_CANCELLED',
      message: 'Đơn hàng đã bị hủy trước đó'
    };
  }

  if (outcome.kind === 'ALREADY_CONFIRMED') {
    return {
      ok: true,
      idempotent: true,
      orderId,
      status: outcome.order.status,
      referenceNumber: transactionId || sepayOrderId || invoiceNumber
    };
  }

  await writeAuditLog({
    userId: actorUserId ?? outcome.order.user_id ?? null,
    action: source === 'sepay_ipn' ? 'ORDER_PAID_SEPAY_IPN' : 'ORDER_PAID_SEPAY_VERIFY',
    resource: `order:${orderId}`,
    req,
    severity: 'INFO',
    metadata: {
      orderId,
      amount: paidAmount,
      invoiceNumber,
      sepayOrderId,
      transactionId,
      source
    }
  });

  return {
    ok: true,
    idempotent: false,
    orderId,
    status: 'CONFIRMED',
    referenceNumber: transactionId || sepayOrderId || invoiceNumber
  };
}

async function fetchMappedOrderWithItems(orderId) {
  const { getVietqrRuntimeConfig } = require('./vietqr.service');
  const vqrCfg = getVietqrRuntimeConfig();
  const sepCfg = getSepayRuntimeConfig();

  const orderRes = await query('SELECT * FROM orders WHERE order_id = $1', [orderId]);
  const row = orderRes.rows[0];
  if (!row) return null;

  const details = await query(
    `SELECT od.product_id, p.product_name, od.quantity, od.unit_price
     FROM order_details od
     JOIN products p ON p.product_id = od.product_id
     WHERE od.order_id = $1
     ORDER BY od.order_detail_id`,
    [orderId]
  );

  const transferContent = `SECULICENSE_${row.order_id}`;
  const qr = new URL(
    `https://img.vietqr.io/image/${encodeURIComponent(vqrCfg.bankId)}-${encodeURIComponent(vqrCfg.accountNo)}-compact2.png`
  );
  qr.searchParams.set('amount', String(Number(row.total_amount)));
  qr.searchParams.set('addInfo', transferContent);

  return {
    orderId: row.order_id,
    totalAmount: Number(row.total_amount),
    paymentMethod: row.payment_method,
    status: row.status,
    note: row.note,
    createdAt: new Date(row.created_at).toISOString(),
    integrityHmac: row.integrity_hmac,
    vietqrUrl: qr.toString(),
    payment: {
      bankId: vqrCfg.bankId,
      accountNo: vqrCfg.accountNo,
      accountName: vqrCfg.accountName,
      transferContent,
      sandboxEnabled: vqrCfg.sandboxEnabled,
      providerMode: sepCfg.enabled ? `sepay_${sepCfg.env}` : vqrCfg.providerMode,
      sepayEnabled: sepCfg.enabled
    },
    items: details.rows.map((line) => ({
      ProductID: line.product_id,
      ProductName: line.product_name,
      Quantity: line.quantity,
      unitPrice: Number(line.unit_price)
    }))
  };
}

/**
 * Đối soát trực tiếp Server-to-Server với SePay REST API (client.order.retrieve) khi người dùng
 * được redirect từ trang thanh toán SePay về success_url (hoạt động ngay trên localhost không cần ngrok,
 * đồng thời không bao giờ tin mù quáng query string ?payment=success từ trình duyệt).
 */
async function verifyOrderWithSepayApi(orderIdParam, user, req) {
  const userId = requireValidSessionUser(user);
  const orderId = parsePositiveOrderId(orderIdParam);
  const cfg = getSepayRuntimeConfig();

  if (!cfg.enabled) {
    throw new SepayServiceError(503, 'Cổng thanh toán SePay chưa được cấu hình');
  }

  const orderRes = await query(
    `SELECT order_id, user_id, total_amount, integrity_hmac, status, created_at
     FROM orders
     WHERE order_id = $1`,
    [orderId]
  );
  const order = orderRes.rows[0];
  if (!order) {
    throw new SepayServiceError(404, 'Không tìm thấy đơn hàng');
  }

  if (order.user_id !== userId && user.role !== 'ADMIN') {
    await writeAuditLog({
      userId,
      action: 'IDOR_ORDER_ACCESS_BLOCKED',
      resource: 'orders',
      req,
      severity: 'CRITICAL',
      metadata: { orderId, attemptedAction: 'sepay_verify' }
    });
    throw new SepayServiceError(403, 'Bạn không có quyền kiểm tra thanh toán của đơn hàng này');
  }

  if (order.status === 'CONFIRMED' || order.status === 'COMPLETED') {
    return {
      paid: true,
      sepayOrderStatus: 'CAPTURED',
      order: await fetchMappedOrderWithItems(orderId),
      transaction: {
        referenceNumber: buildSepayInvoiceNumber(order),
        idempotent: true
      }
    };
  }

  const invoiceNumber = buildSepayInvoiceNumber(order);
  const client = createSepayClient(cfg);

  let remoteOrder = null;
  try {
    const response = await client.order.retrieve(invoiceNumber);
    remoteOrder = response?.data?.data || response?.data || null;
  } catch (err) {
    const httpCode = err?.response?.status;
    if (httpCode === 404) {
      return {
        paid: false,
        sepayOrderStatus: 'NOT_INITIALIZED',
        order: await fetchMappedOrderWithItems(orderId)
      };
    }
    throw new SepayServiceError(
      502,
      'Không thể kết nối tới máy chủ SePay để đối soát trạng thái thanh toán. Vui lòng thử lại sau ít giây.'
    );
  }

  const remoteStatus = String(remoteOrder?.order_status || 'PENDING').toUpperCase();
  if (remoteStatus !== 'CAPTURED') {
    return {
      paid: false,
      sepayOrderStatus: remoteStatus,
      order: await fetchMappedOrderWithItems(orderId)
    };
  }

  const paidAmount = parseSepayVndAmount(remoteOrder?.order_amount);
  if (paidAmount === null) {
    throw new SepayServiceError(502, 'Dữ liệu số tiền đối soát từ SePay không hợp lệ');
  }

  const firstTx = Array.isArray(remoteOrder?.transactions) ? remoteOrder.transactions[0] : null;
  const confirmation = await confirmOrderFromVerifiedSepay({
    orderId,
    expectedHmacTag: String(order.integrity_hmac || '').slice(0, 8).toUpperCase(),
    paidAmount,
    currency: remoteOrder?.order_currency || 'VND',
    invoiceNumber,
    sepayOrderId: String(remoteOrder?.order_id || ''),
    transactionId: String(firstTx?.transaction_id || firstTx?.id || remoteOrder?.order_id || invoiceNumber),
    source: `sepay_${cfg.env}_verify`,
    actorUserId: userId,
    req
  });

  if (!confirmation.ok) {
    throw new SepayServiceError(confirmation.statusCode, confirmation.message);
  }

  return {
    paid: true,
    sepayOrderStatus: 'CAPTURED',
    order: await fetchMappedOrderWithItems(orderId),
    transaction: {
      referenceNumber: confirmation.referenceNumber,
      sepayOrderId: String(remoteOrder?.order_id || ''),
      invoiceNumber,
      idempotent: confirmation.idempotent
    }
  };
}

/**
 * Xử lý thông báo thanh toán tức thời IPN (POST /sepay/ipn hoặc POST /api/orders/sepay/ipn) từ SePay.
 * - Hỗ trợ xác thực bằng header X-Secret-Key / Authorization (so sánh hằng thời gian).
 * - Nếu request không gửi X-Secret-Key, tự động gọi ngược client.order.retrieve(invoiceNumber) lên SePay
 *   để chống giả mạo IPN tuyệt đối.
 */
async function handleSepayIpnNotification(payload, headers = {}, req = null) {
  const cfg = getSepayRuntimeConfig();
  if (!cfg.enabled) {
    return { httpStatus: 503, body: { success: false, message: 'SePay chưa được cấu hình' } };
  }

  const xSecret = headers['x-secret-key'];
  const authHeader = headers.authorization;
  let headerAuthenticated = false;

  if (typeof xSecret === 'string' && xSecret.trim()) {
    if (!constantTimeSecretMatch(xSecret.trim(), cfg.secretKey)) {
      await writeAuditLog({
        action: 'SEPAY_IPN_AUTH_FAILED',
        resource: 'orders:sepay:ipn',
        req,
        severity: 'HIGH',
        metadata: { reason: 'Invalid X-Secret-Key header' }
      });
      return { httpStatus: 401, body: { success: false, message: 'X-Secret-Key không hợp lệ' } };
    }
    headerAuthenticated = true;
  } else if (typeof authHeader === 'string' && authHeader.trim()) {
    const tokenPart = authHeader.replace(/^(?:Apikey|Bearer)\s+/i, '').trim();
    if (!constantTimeSecretMatch(tokenPart, cfg.secretKey)) {
      await writeAuditLog({
        action: 'SEPAY_IPN_AUTH_FAILED',
        resource: 'orders:sepay:ipn',
        req,
        severity: 'HIGH',
        metadata: { reason: 'Invalid Authorization header on SePay IPN' }
      });
      return { httpStatus: 401, body: { success: false, message: 'Authorization không hợp lệ' } };
    }
    headerAuthenticated = true;
  }

  if (!payload || typeof payload !== 'object') {
    return { httpStatus: 400, body: { success: false, message: 'IPN payload không hợp lệ' } };
  }

  const notificationType = String(payload.notification_type || '').trim().toUpperCase();
  if (notificationType && notificationType !== 'ORDER_PAID') {
    return {
      httpStatus: 200,
      body: { success: true, ignored: true, notificationType }
    };
  }

  const orderObj = payload.order || {};
  const invoiceNumber = String(orderObj.order_invoice_number || payload.order_invoice_number || '').trim();
  const parsedRef = parseSepayInvoiceNumber(invoiceNumber);
  if (!parsedRef) {
    await writeAuditLog({
      action: 'SEPAY_IPN_INVALID_INVOICE',
      resource: 'orders:sepay:ipn',
      req,
      severity: 'WARN',
      metadata: { invoiceNumber: invoiceNumber.slice(0, 80) }
    });
    return { httpStatus: 400, body: { success: false, message: 'Mã hóa đơn order_invoice_number không hợp lệ' } };
  }

  let verifiedOrderStatus = String(orderObj.order_status || '').toUpperCase();
  let verifiedAmount = parseSepayVndAmount(orderObj.order_amount);
  let verifiedCurrency = String(orderObj.order_currency || 'VND').toUpperCase();
  let verifiedSepayOrderId = String(orderObj.order_id || '');
  let verifiedTxId = String(payload.transaction?.transaction_id || payload.transaction?.id || '');

  // Chống giả mạo IPN khi không có X-Secret-Key: đối soát trực tiếp với máy chủ SePay bằng secret_key
  if (!headerAuthenticated) {
    try {
      const client = createSepayClient(cfg);
      const remoteRes = await client.order.retrieve(invoiceNumber);
      const remoteOrder = remoteRes?.data?.data || remoteRes?.data || null;
      verifiedOrderStatus = String(remoteOrder?.order_status || '').toUpperCase();
      verifiedAmount = parseSepayVndAmount(remoteOrder?.order_amount);
      verifiedCurrency = String(remoteOrder?.order_currency || 'VND').toUpperCase();
      verifiedSepayOrderId = String(remoteOrder?.order_id || verifiedSepayOrderId);
    } catch {
      await writeAuditLog({
        action: 'SEPAY_IPN_FORGERY_BLOCKED',
        resource: 'orders:sepay:ipn',
        req,
        severity: 'HIGH',
        metadata: { invoiceNumber }
      });
      return { httpStatus: 401, body: { success: false, message: 'Không thể xác thực nguồn gửi IPN' } };
    }
  }

  if (verifiedOrderStatus !== 'CAPTURED') {
    return {
      httpStatus: 200,
      body: { success: true, ignored: true, reason: `order_status=${verifiedOrderStatus}` }
    };
  }

  if (verifiedAmount === null) {
    return { httpStatus: 400, body: { success: false, message: 'Số tiền order_amount không hợp lệ' } };
  }

  const confirmation = await confirmOrderFromVerifiedSepay({
    orderId: parsedRef.orderId,
    expectedHmacTag: parsedRef.hmacTag,
    paidAmount: verifiedAmount,
    currency: verifiedCurrency,
    invoiceNumber,
    sepayOrderId: verifiedSepayOrderId,
    transactionId: verifiedTxId,
    source: 'sepay_ipn',
    req
  });

  if (!confirmation.ok) {
    return {
      httpStatus: confirmation.statusCode,
      body: { success: false, code: confirmation.code, message: confirmation.message }
    };
  }

  return {
    httpStatus: 200,
    body: {
      success: true,
      orderId: confirmation.orderId,
      status: confirmation.status,
      idempotent: confirmation.idempotent,
      referenceNumber: confirmation.referenceNumber
    }
  };
}

module.exports = {
  SepayServiceError,
  getSepayRuntimeConfig,
  buildSepayInvoiceNumber,
  parseSepayInvoiceNumber,
  buildSepayCheckoutPayloadForOrder,
  createOrderSepayCheckout,
  verifyOrderWithSepayApi,
  handleSepayIpnNotification
};
