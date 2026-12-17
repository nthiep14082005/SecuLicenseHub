const { sendSuccess } = require('./response.util');

function check(condition, message, statusCode = 400) {
  if (!condition) throw Object.assign(new Error(message), { statusCode });
}

function endpoint(handler) {
  return async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store');
      const response = await handler(req, res);
      if (!res.headersSent) return sendSuccess(res, response);
    } catch (error) {
      next(error);
    }
  };
}

function integer(value, max = 2147483647, min = 1) {
  check(['number', 'string'].includes(typeof value) && /^\d+$/.test(value) &&
    Number(value) >= min && Number(value) <= max, 'Giá trị số không hợp lệ.');
  return Number(value);
}

module.exports = { check, endpoint, integer };
