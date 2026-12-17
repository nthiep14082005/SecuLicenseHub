const { sendSuccess, sendError } = require('../../utils/response.util');
const ordersService = require('./orders.service');

function handleOrderError(res, error) {
  const expected = error instanceof ordersService.OrderError;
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
