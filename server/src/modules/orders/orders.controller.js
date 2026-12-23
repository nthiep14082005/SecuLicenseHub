const { sendSuccess, sendError } = require('../../utils/response.util');
const ordersService = require('./orders.service');
const vietqrService = require('./vietqr.service');
const sepayService = require('./sepay.service');

function handleOrderError(res, error) {
  const expected =
    error instanceof ordersService.OrderError ||
    error instanceof vietqrService.VietqrServiceError ||
    error instanceof sepayService.SepayServiceError;
  return sendError(res, {
    statusCode: expected ? error.statusCode : 500,
    message: expected ? error.message : 'Không thể xử lý đơn hàng lúc này. Vui lòng thử lại sau.'
  });
}

exports.createOrder = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const data = await ordersService.createOrder(req.body, req.user, req);
    return sendSuccess(res, { statusCode: 201, message: 'Đặt đơn thành công, đang chờ xác nhận thanh toán', data });
  } catch (error) {
    return handleOrderError(res, error);
  }
};

exports.getMyOrders = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const { orders, pagination } = await ordersService.getMyOrders(req.query, req.user);
    return sendSuccess(res, { data: orders, pagination });
  } catch (error) {
    return handleOrderError(res, error);
  }
};

exports.getMyOrdersSummary = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const summary = await ordersService.getMyOrdersSummary(req.user);
    return sendSuccess(res, {
      message: 'Lấy thống kê đơn hàng cá nhân thành công',
      data: summary
    });
  } catch (error) {
    return handleOrderError(res, error);
  }
};

exports.listAllOrders = async (req, res, next) => {
  try {
    const result = await ordersService.listAllOrders({
      page: req.query.page,
      limit: req.query.limit,
      status: req.query.status
    });

    return sendSuccess(res, {
      statusCode: 200,
      message: 'Lấy danh sách hóa đơn thành công',
      data: result.items,
      pagination: result.pagination
    });
  } catch (err) {
    return next(err);
  }
};

exports.updateOrderStatus = async (req, res, next) => {
  try {
    const data = await ordersService.updateOrderStatus({
      orderId: req.params.id,
      status: req.body?.status,
      user: req.user,
      req
    });

    return sendSuccess(res, {
      statusCode: 200,
      message: 'Cập nhật trạng thái đơn hàng thành công',
      data
    });
  } catch (err) {
    return next(err);
  }
};

exports.verifyOrderIntegrity = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const data = await ordersService.verifyOrderIntegrity(req.params.id, req.user, req);
    return sendSuccess(res, { message: data.valid ? 'Hóa đơn còn nguyên vẹn' : 'Phát hiện hóa đơn đã bị thay đổi', data });
  } catch (error) {
    return handleOrderError(res, error);
  }
};

exports.getOrderVietqrSession = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const data = await vietqrService.getOrderVietqrSession(req.params.id, req.user, req);
    return sendSuccess(res, {
      message: data.sandboxEnabled
        ? 'Khởi tạo phiên thanh toán VietQR Sandbox thành công'
        : 'Khởi tạo mã VietQR thanh toán thành công',
      data
    });
  } catch (error) {
    return handleOrderError(res, error);
  }
};

exports.simulateVietqrPayment = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const data = await vietqrService.simulateVietqrSandboxPayment(
      req.params.id,
      req.body || {},
      req.user,
      req
    );
    return sendSuccess(res, {
      message:
        data.mode === 'remote_callback_dispatched'
          ? 'Đã gửi yêu cầu giả lập callback tới VietQR Sandbox'
          : 'Thanh toán VietQR Sandbox thành công, đơn hàng đã được xác nhận',
      data
    });
  } catch (error) {
    return handleOrderError(res, error);
  }
};

exports.generateVietqrPartnerToken = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const tokenPayload = await vietqrService.issuePartnerWebhookToken(
      req.get('authorization'),
      req
    );
    return res.status(200).json(tokenPayload);
  } catch (error) {
    const statusCode =
      error instanceof vietqrService.VietqrServiceError ? error.statusCode : 500;
    return res.status(statusCode).json({
      status: 'FAILED',
      message:
        error instanceof vietqrService.VietqrServiceError
          ? error.message
          : 'Không thể cấp token VietQR Webhook'
    });
  }
};

exports.handleVietqrWebhook = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const result = await vietqrService.handleVietqrTransactionSync(
      req.body,
      req.get('authorization'),
      req
    );
    return res.status(result.httpStatus).json(result.body);
  } catch {
    return res.status(500).json({
      error: true,
      errorReason: 'INTERNAL_ERROR',
      toastMessage: 'Lỗi xử lý đồng bộ giao dịch VietQR',
      object: null
    });
  }
};

exports.createSepayCheckout = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const data = await sepayService.createOrderSepayCheckout(req.params.id, req.user, req);
    return sendSuccess(res, {
      message: 'Khởi tạo biểu mẫu thanh toán SePay VietQR thành công',
      data
    });
  } catch (error) {
    return handleOrderError(res, error);
  }
};

exports.verifySepayPayment = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const data = await sepayService.verifyOrderWithSepayApi(req.params.id, req.user, req);
    return sendSuccess(res, {
      message: data.paid
        ? 'Thanh toán qua cổng SePay VietQR đã được xác nhận thành công'
        : `Đơn hàng chưa ghi nhận thanh toán hoàn tất trên SePay (trạng thái: ${data.sepayOrderStatus})`,
      data
    });
  } catch (error) {
    return handleOrderError(res, error);
  }
};

exports.handleSepayIpn = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const result = await sepayService.handleSepayIpnNotification(req.body, req.headers, req);
    return res.status(result.httpStatus).json(result.body);
  } catch {
    return res.status(500).json({
      success: false,
      message: 'Lỗi xử lý IPN SePay'
    });
  }
};
