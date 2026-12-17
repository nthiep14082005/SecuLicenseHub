const { setTimeout: delay } = require('node:timers/promises');
const { query, mapProductRow } = require('../../db/pool');
const { meili } = require('../../config/env');
const { check, integer } = require('../../utils/http.util');

const index = '/indexes/' + encodeURIComponent(meili.indexProducts);
async function request(path, method = 'GET', body) {
  const response = await fetch(meili.host + path, {
    method, headers: { Authorization: 'Bearer ' + meili.masterKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(2000)
  });
  if (!response.ok) throw new Error('Meilisearch HTTP ' + response.status);
  return response.json();
}

async function applyTask(path, method, body) {
  const { taskUid } = await request(index + path, method, body);
  for (let i = 0; i < 60; i++) {
    const task = await request('/tasks/' + taskUid);
    if (task.status === 'succeeded') return;
    if (['failed', 'canceled'].includes(task.status)) break;
    await delay(75);
  }
  throw new Error('Meilisearch chưa hoàn thành đồng bộ.');
}

async function sync() {
  const { rows } = await query('SELECT * FROM products ORDER BY product_id');
  const documents = rows.map(row => mapProductRow(row));
  await applyTask('/settings', 'PATCH', {
    searchableAttributes: ['ProductName', 'ProductType', 'Description'],
    filterableAttributes: ['ProductType', 'Price', 'Quantity'],
    sortableAttributes: ['Price', 'CreateDate']
  });
  if (documents.length) await applyTask('/documents?primaryKey=ProductID', 'POST', documents);
  const ids = new Set(documents.map(p => p.ProductID));
  const outdated = [];
  for (let offset = 0; ; offset += 500) {
    const { results, total } = await request(index + '/documents?fields=ProductID&limit=500&offset=' + offset);
    for (const p of results) if (!ids.has(p.ProductID)) outdated.push(p.ProductID);
    if (offset + results.length >= total || !results.length) break;
  }
  if (outdated.length) await applyTask('/documents/delete-batch', 'POST', outdated);
  return { synced: true, count: documents.length };
}

let pending = Promise.resolve();
function syncProductsToMeilisearch() {
  pending = pending.then(sync, sync);
  return pending;
}

function normalize(text) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd');
}

async function searchProducts({ q = '', type = '', maxPrice, page = 1, limit = 12 }) {
  check(typeof q === 'string' && q.length <= 200 && typeof type === 'string' && type.length <= 80,
    'Từ khóa hoặc loại sản phẩm không hợp lệ.');
  const ceiling = maxPrice == null || maxPrice === '' ? 999999999999 : integer(maxPrice, 999999999999, 0);
  page = integer(page, 100000);
  limit = integer(limit, 50);
  const offset = (page - 1) * limit;
  const { rows } = await query(`SELECT * FROM products WHERE ($1 = '' OR product_type = $1)
    AND price <= $2 ORDER BY product_id`, [type, ceiling]);
  let products = rows.map(row => mapProductRow(row));
  let source = 'postgres';
  if (q.trim()) {
    const terms = normalize(q).trim().split(/\s+/);
    const matches = products.filter(p => {
      const text = normalize([p.ProductName, p.ProductType, p.Description].join(' '));
      return terms.every(term => text.includes(term));
    });
    try {
      const filter = ['Price <= ' + ceiling];
      if (type) filter.push('ProductType = ' + JSON.stringify(type));
      const { hits } = await request(index + '/search', 'POST', {
        q, filter, limit: 1000, attributesToRetrieve: ['ProductID']
      });
      const catalog = new Map(products.map(p => [p.ProductID, p]));
      const ids = new Set([...hits.map(p => p.ProductID), ...matches.map(p => p.ProductID)]);
      products = [...ids].map(id => catalog.get(id)).filter(Boolean);
      source = 'meilisearch';
    } catch {
      products = matches;
    }
  }
  return { data: products.slice(offset, offset + limit), source,
    pagination: { page, limit, totalItems: products.length, totalPages: Math.ceil(products.length / limit) } };
}

module.exports = { searchProducts, syncProductsToMeilisearch, normalize };
