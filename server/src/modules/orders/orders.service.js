const { query, withTransaction } = require('../../db/pool');
const { signOrderHmac, verifyOrderHmac } = require('../../utils/crypto.util');
const { writeAuditLog } = require('../../utils/audit.util');
const { syncChangedProducts } = require('../search/search.service');
const { getVietqrRuntimeConfig } = require('./vietqr.service');

const MAX_INTEGER = 2147483647;
const MAX_AMOUNT = 999999999999; // orders.total_amount NUMERIC(12, 0)

class OrderError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

function positiveInteger(value, label, max = MAX_INTEGER) {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new OrderError(400, `${label} phải là số nguyên dương hợp lệ`);
  }
  return value;
}

function parseInteger(value, label, fallback, max = MAX_INTEGER) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) {
    throw new OrderError(400, `${label} không hợp lệ`);
  }
  return positiveInteger(Number(value), label, max);
}

function authenticatedUser(user) {
  if (!Number.isInteger(user?.userId) || user.userId < 1 || user.userId > MAX_INTEGER) {
    throw new OrderError(401, 'Phiên đăng nhập không hợp lệ');
  }
  return user.userId;
}

function normalizeOrder(body) {
  if (!body || !['VIETQR', 'BANK_TRANSFER'].includes(body.paymentMethod)) {
    throw new OrderError(400, 'Phương thức thanh toán không hợp lệ');
  }
  if (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 2000)) {
    throw new OrderError(400, 'Ghi chú phải là chuỗi tối đa 2000 ký tự');
  }
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 100) {
    throw new OrderError(400, 'Đơn hàng phải có từ 1 đến 100 dòng sản phẩm');
  }
  const quantities = new Map();
  for (const item of body.items) {
    const id = positiveInteger(item?.ProductID, 'Mã sản phẩm');
    const quantity = positiveInteger(item?.Quantity, 'Số lượng');
    quantities.set(id, positiveInteger((quantities.get(id) || 0) + quantity, 'Tổng số lượng'));
  }
  // Lock products in a stable order to avoid deadlocks between overlapping carts.
  const items = [...quantities].sort(([a], [b]) => a - b)
    .map(([ProductID, Quantity]) => ({ ProductID, Quantity }));
  return { paymentMethod: body.paymentMethod, note: body.note?.trim() || '', items };
}

function mapOrder(row) {
  const transferContent = `SECULICENSE_${row.order_id}`;
  const vqrCfg = getVietqrRuntimeConfig();
  const qr = new URL(`https://img.vietqr.io/image/${encodeURIComponent(vqrCfg.bankId)}-${encodeURIComponent(vqrCfg.accountNo)}-compact2.png`);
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
      providerMode: vqrCfg.providerMode
    }
  };
}

async function createOrder(body, user, req) {
  const userId = authenticatedUser(user);
  const input = normalizeOrder(body);
  const result = await withTransaction(async (client) => {
    const customer = await client.query('SELECT full_name, email FROM users WHERE user_id = $1', [userId]);
    if (!customer.rows.length) throw new OrderError(401, 'Tài khoản không còn tồn tại');
    const lines = [];
    let totalAmount = 0;
    for (const item of input.items) {
      const productResult = await client.query(
        'SELECT product_id, product_name, price, quantity FROM products WHERE product_id = $1 FOR UPDATE',
        [item.ProductID]
      );
      const product = productResult.rows[0];
      if (!product) throw new OrderError(400, 'Có sản phẩm không còn tồn tại');
      if (product.quantity < item.Quantity) throw new OrderError(400, 'Số lượng sản phẩm còn lại không đủ');
      const unitPrice = Number(product.price);
      totalAmount += unitPrice * item.Quantity;
      if (!Number.isSafeInteger(totalAmount) || totalAmount < 0 || totalAmount > MAX_AMOUNT) {
        throw new OrderError(400, 'Tổng tiền vượt giới hạn cho phép');
      }
      const keys = await client.query(
        `SELECT license_id FROM license_keys
         WHERE product_id = $1 AND status = 'AVAILABLE'
         ORDER BY license_id LIMIT $2 FOR UPDATE`,
        [item.ProductID, item.Quantity]
      );
      if (keys.rows.length !== item.Quantity) throw new OrderError(400, 'Kho license chưa đủ để cấp cho đơn hàng');
      lines.push({ ...item, ProductName: product.product_name, unitPrice, licenseIds: keys.rows.map((key) => key.license_id) });
    }
    // The temporary signature is replaced before this transaction can commit.
    const inserted = await client.query(
      `INSERT INTO orders (user_id, customer_name, customer_email, payment_method, total_amount, integrity_hmac, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [userId, customer.rows[0].full_name, customer.rows[0].email, input.paymentMethod, totalAmount, '', input.note]
    );
    const order = inserted.rows[0];
    order.integrity_hmac = signOrderHmac({ orderId: order.order_id, userId, totalAmount, createdAt: order.created_at });
    await client.query('UPDATE orders SET integrity_hmac = $1 WHERE order_id = $2', [order.integrity_hmac, order.order_id]);
    for (const line of lines) {
      await client.query(
        'INSERT INTO order_details (order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4)',
        [order.order_id, line.ProductID, line.Quantity, line.unitPrice]
      );
      await client.query('UPDATE products SET quantity = quantity - $1 WHERE product_id = $2', [line.Quantity, line.ProductID]);
      await client.query(
        `UPDATE license_keys SET status = 'ASSIGNED', order_id = $1, owner_user_id = $2, assigned_at = NOW()
         WHERE license_id = ANY($3::int[]) AND status = 'AVAILABLE'`,
        [order.order_id, userId, line.licenseIds]
      );
    }
    return { ...mapOrder(order), items: lines.map(({ licenseIds, ...line }) => line) };
  });
  // Search reads live stock from PostgreSQL, so indexing must not delay checkout.
  void syncChangedProducts(result.items.map(item => item.ProductID));
  await writeAuditLog({ userId, action: 'ORDER_CREATED', resource: 'orders', req, metadata: { orderId: result.orderId } });
  return result;
}

async function getMyOrders(params, user) {
  const userId = authenticatedUser(user);
  const page = parseInteger(params.page, 'Trang', 1);
  const limit = parseInteger(params.limit, 'Số dòng', 12, 50);

  const rawStatus = typeof params.status === 'string' ? params.status.trim().toUpperCase() : '';
  const whereParts = ['user_id = $1'];
  const whereArgs = [userId];

  if (rawStatus && rawStatus !== 'ALL') {
    if (rawStatus === 'PAID') {
      whereParts.push("status IN ('CONFIRMED', 'COMPLETED')");
    } else if (VALID_ORDER_STATUSES.has(rawStatus)) {
      whereArgs.push(rawStatus);
      whereParts.push(`status = $${whereArgs.length}`);
    } else {
      throw new OrderError(400, 'Trạng thái lọc đơn hàng không hợp lệ');
    }
  }

  const whereSql = whereParts.join(' AND ');
  const count = await query(`SELECT COUNT(*) FROM orders WHERE ${whereSql}`, whereArgs);
  const result = await query(
    `SELECT * FROM orders WHERE ${whereSql} ORDER BY created_at DESC, order_id DESC LIMIT $${whereArgs.length + 1} OFFSET $${whereArgs.length + 2}`,
    [...whereArgs, limit, (page - 1) * limit]
  );
  const details = result.rows.length ? await query(
    `SELECT od.order_id, od.product_id, p.product_name, od.quantity, od.unit_price
     FROM order_details od JOIN products p ON p.product_id = od.product_id
     JOIN orders o ON o.order_id = od.order_id
     WHERE o.user_id = $1 AND od.order_id = ANY($2::int[]) ORDER BY od.order_detail_id`,
    [userId, result.rows.map((order) => order.order_id)]
  ) : { rows: [] };
  const totalItems = Number(count.rows[0].count);
  return {
    orders: result.rows.map((order) => ({
      ...mapOrder(order),
      items: details.rows.filter((line) => line.order_id === order.order_id).map((line) => ({
        ProductID: line.product_id, ProductName: line.product_name, Quantity: line.quantity, unitPrice: Number(line.unit_price)
      }))
    })),
    pagination: { page, limit, totalItems, totalPages: Math.ceil(totalItems / limit) }
  };
}

async function getMyOrdersSummary(user) {
  const userId = authenticatedUser(user);
  const result = await query(
    `SELECT
       COUNT(*)::int AS "totalOrders",
       COUNT(*) FILTER (WHERE status = 'PENDING')::int AS "pendingOrders",
       COUNT(*) FILTER (WHERE status IN ('CONFIRMED', 'COMPLETED'))::int AS "confirmedOrders",
       COUNT(*) FILTER (WHERE status = 'CANCELLED')::int AS "cancelledOrders"
     FROM orders
     WHERE user_id = $1`,
    [userId]
  );
  return result.rows[0] || {
    totalOrders: 0,
    pendingOrders: 0,
    confirmedOrders: 0,
    cancelledOrders: 0
  };
}

async function verifyOrderIntegrity(id, user, req) {
  const userId = authenticatedUser(user);
  const orderId = parseInteger(id, 'Mã đơn hàng');
  const result = await query('SELECT order_id, user_id, total_amount, created_at, integrity_hmac FROM orders WHERE order_id = $1', [orderId]);
  const order = result.rows[0];
  if (!order) throw new OrderError(404, 'Không tìm thấy đơn hàng');
  if (order.user_id !== userId && user.role !== 'ADMIN') {
    await writeAuditLog({ userId, action: 'IDOR_ORDER_ACCESS_BLOCKED', resource: 'orders', req, severity: 'CRITICAL', metadata: { orderId } });
    throw new OrderError(403, 'Bạn không có quyền kiểm chứng đơn hàng này');
  }
  const valid = verifyOrderHmac({ orderId, userId: order.user_id, totalAmount: order.total_amount, createdAt: order.created_at, integrityHmac: order.integrity_hmac });
  if (!valid) {
    await writeAuditLog({ userId, action: 'ORDER_INTEGRITY_FAILED', resource: 'orders', req, severity: 'CRITICAL', metadata: { orderId } });
  }
  return { orderId, valid };
}

const VALID_ORDER_STATUSES = new Set(['PENDING', 'CONFIRMED', 'COMPLETED', 'CANCELLED']);

function createHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function parsePositiveInt(value, fieldLabel = 'ID') {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw createHttpError(400, `${fieldLabel} phải là số nguyên dương hợp lệ`);
  }
  return num;
}

function mapOrderRow(row, items = []) {
  const totalAmount = Number(row.total_amount);
  const createdAtIso = row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at;

  return {
    orderId: row.order_id,
    userId: row.user_id,
    customerName: row.customer_name,
    customerEmail: row.customer_email,
    paymentMethod: row.payment_method,
    totalAmount,
    integrityHmac: row.integrity_hmac,
    hmacValid: verifyOrderHmac({
      orderId: row.order_id,
      userId: row.user_id,
      totalAmount,
      createdAt: row.created_at,
      integrityHmac: row.integrity_hmac
    }),
    status: row.status,
    note: row.note || '',
    createdAt: createdAtIso,
    items
  };
}

/**
 * [Thành viên A] Danh sách toàn bộ hóa đơn cho Admin (phân trang, lọc status, kiểm chứng HMAC).
 */
async function listAllOrders({ page = 1, limit = 20, status = '' }) {
  const parsedPage = Math.max(1, Number.parseInt(page, 10) || 1);
  const rawLimit = Number.parseInt(limit, 10) || 20;
  const clampedLimit = Math.min(100, Math.max(1, rawLimit));
  const offset = (parsedPage - 1) * clampedLimit;

  const cleanStatus = typeof status === 'string' ? status.trim().toUpperCase() : '';
  if (cleanStatus && !VALID_ORDER_STATUSES.has(cleanStatus)) {
    throw createHttpError(400, 'Trạng thái đơn hàng lọc không hợp lệ (PENDING/CONFIRMED/COMPLETED/CANCELLED)');
  }

  const params = [];
  const whereClauses = [];
  if (cleanStatus) {
    params.push(cleanStatus);
    whereClauses.push(`status = $${params.length}`);
  }
  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const countResult = await query(
    `SELECT COUNT(*)::int AS total FROM orders ${whereSql}`,
    params
  );
  const totalItems = countResult.rows[0]?.total || 0;
  const totalPages = Math.max(1, Math.ceil(totalItems / clampedLimit));

  const dataParams = [...params, clampedLimit, offset];
  const ordersResult = await query(
    `SELECT order_id, user_id, customer_name, customer_email, payment_method,
            total_amount, integrity_hmac, status, note, created_at
     FROM orders
     ${whereSql}
     ORDER BY created_at DESC, order_id DESC
     LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
    dataParams
  );

  const orderIds = ordersResult.rows.map((r) => r.order_id);
  const itemsByOrderId = new Map();

  if (orderIds.length > 0) {
    const detailsResult = await query(
      `SELECT od.order_detail_id, od.order_id, od.product_id, od.quantity, od.unit_price,
              p.product_name
       FROM order_details od
       LEFT JOIN products p ON p.product_id = od.product_id
       WHERE od.order_id = ANY($1::int[])
       ORDER BY od.order_detail_id ASC`,
      [orderIds]
    );

    for (const d of detailsResult.rows) {
      if (!itemsByOrderId.has(d.order_id)) {
        itemsByOrderId.set(d.order_id, []);
      }
      itemsByOrderId.get(d.order_id).push({
        orderDetailId: d.order_detail_id,
        ProductID: d.product_id,
        ProductName: d.product_name || null,
        Quantity: Number(d.quantity),
        UnitPrice: Number(d.unit_price)
      });
    }
  }

  const items = ordersResult.rows.map((row) =>
    mapOrderRow(row, itemsByOrderId.get(row.order_id) || [])
  );

  return {
    items,
    pagination: {
      page: parsedPage,
      limit: clampedLimit,
      totalItems,
      totalPages
    }
  };
}

/**
 * [Thành viên A] Admin duyệt / cập nhật trạng thái đơn hàng.
 * Nếu chuyển sang CANCELLED từ trạng thái khác: hoàn tồn kho & giải phóng license_keys.
 */
async function updateOrderStatus({ orderId, status, user, req }) {
  const parsedOrderId = parsePositiveInt(orderId, 'OrderID');
  const nextStatus = typeof status === 'string' ? status.trim().toUpperCase() : '';

  if (!VALID_ORDER_STATUSES.has(nextStatus)) {
    throw createHttpError(
      400,
      'Trạng thái đơn hàng phải thuộc: PENDING, CONFIRMED, COMPLETED hoặc CANCELLED'
    );
  }

  const { updatedOrder, previousStatus, restockedIds } = await withTransaction(async (client) => {
    const existingResult = await client.query(
      `SELECT order_id, user_id, customer_name, customer_email, payment_method,
              total_amount, integrity_hmac, status, note, created_at
       FROM orders
       WHERE order_id = $1
       FOR UPDATE`,
      [parsedOrderId]
    );

    if (existingResult.rows.length === 0) {
      throw createHttpError(404, `Không tìm thấy đơn hàng ID ${parsedOrderId}`);
    }

    const existing = existingResult.rows[0];
    const transitions = { PENDING: ['CONFIRMED', 'CANCELLED'], CONFIRMED: ['COMPLETED'] };
    if (!transitions[existing.status]?.includes(nextStatus)) {
      throw createHttpError(409, 'Không thể chuyển trạng thái đơn hàng này.');
    }
    if (nextStatus !== 'CANCELLED' && !mapOrderRow(existing).hmacValid) {
      throw createHttpError(409, 'Chữ ký hóa đơn không hợp lệ.');
    }

    const updateResult = await client.query(
      `UPDATE orders
       SET status = $1
       WHERE order_id = $2
       RETURNING order_id, user_id, customer_name, customer_email, payment_method,
                 total_amount, integrity_hmac, status, note, created_at`,
      [nextStatus, parsedOrderId]
    );

    const restockedIds = [];
    if (nextStatus === 'CANCELLED') {
      const detailsResult = await client.query(
        `SELECT product_id, quantity
         FROM order_details
         WHERE order_id = $1`,
        [parsedOrderId]
      );

      for (const detail of detailsResult.rows) {
        restockedIds.push(detail.product_id);
        await client.query(
          `UPDATE products
           SET quantity = quantity + $1
           WHERE product_id = $2`,
          [detail.quantity, detail.product_id]
        );
      }

      await client.query(
        `UPDATE license_keys
         SET status = 'AVAILABLE',
             order_id = NULL,
             owner_user_id = NULL,
             assigned_at = NULL
         WHERE order_id = $1 AND status = 'ASSIGNED'`,
        [parsedOrderId]
      );
    }

    return {
      updatedOrder: updateResult.rows[0],
      restockedIds,
      previousStatus: existing.status
    };
  });

  if (restockedIds.length) void syncChangedProducts(restockedIds);
  await writeAuditLog({
    userId: user?.userId || null,
    action: 'ORDER_STATUS_UPDATED',
    resource: `order:${parsedOrderId}`,
    req,
    severity: 'INFO',
    metadata: {
      orderId: parsedOrderId,
      previousStatus,
      newStatus: nextStatus
    }
  });

  return mapOrderRow(updatedOrder);
}

module.exports = {
  createOrder, getMyOrders, getMyOrdersSummary, verifyOrderIntegrity, OrderError,
  listAllOrders,
  updateOrderStatus
};
