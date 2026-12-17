const { endpoint, check } = require('../../utils/http.util');
const search = require('./search.service');

exports.searchProducts = endpoint(async req => {
  const result = await search.searchProducts(req.query);
  return { ...result, message: result.source === 'meilisearch' ? 'Tìm kiếm thông minh' : 'Danh mục sản phẩm' };
});
exports.syncAllProducts = endpoint(async () => {
  const data = await search.syncProductsToMeilisearch().catch(() => null);
  check(data, 'Không kết nối được Meilisearch.', 503);
  return { data, message: 'Đã đồng bộ danh mục.' };
});
