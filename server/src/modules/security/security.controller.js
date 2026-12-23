const { sendSuccess } = require('../../utils/response.util');
const securityService = require('./security.service');

exports.listAuditLogs = async (req, res, next) => {
  try {
    const result = await securityService.listAuditLogs({
      page: req.query.page,
      limit: req.query.limit,
      severity: req.query.severity,
      action: req.query.action,
      keyword: req.query.keyword
    });

    return sendSuccess(res, {
      statusCode: 200,
      message: 'Lấy nhật ký kiểm toán thành công',
      data: result.items,
      pagination: result.pagination
    });
  } catch (err) {
    return next(err);
  }
};

exports.getSecuritySummary = async (req, res, next) => {
  try {
    const data = await securityService.getSecuritySummary();
    return sendSuccess(res, {
      statusCode: 200,
      message: 'Lấy thống kê bảo mật thành công',
      data
    });
  } catch (err) {
    return next(err);
  }
};

const { endpoint } = require('../../utils/http.util');
const { analyze } = require('./analyze.service');

exports.analyzeAuditLogsWithAi = endpoint(async req => {
  const data = await analyze(req.body);
  return {
    data,
    message:
      data.source !== 'local'
        ? `Phân tích bởi AI (${data.source})`
        : 'Thống kê theo mức cảnh báo (không dùng AI)'
  };
});
