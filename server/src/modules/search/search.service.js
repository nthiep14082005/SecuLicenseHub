const { setTimeout: delay } = require('node:timers/promises');
const { query, mapProductRow } = require('../../db/pool');
const { meili } = require('../../config/env');
const { check, integer } = require('../../utils/http.util');

const index = '/indexes/' + encodeURIComponent(meili.indexProducts);
// Expand category names without changing the ten fields of the product document.
const aliases = {
  'ban quyen': 'license key',
  'giay phep': 'license key',
  'tai lieu': 'e book',
  'sach dien tu': 'e book',
  'ebook': 'e book',
  'ma nguon': 'source code',
  'giao dien': 'ui kit',
  'han muc api': 'api quota'
};

function normalize(text) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd');
}

function words(text) {
  return normalize(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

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

async function sync(changedIds) {
  if (!changedIds) {
    await applyTask('/settings', 'PATCH', {
      searchableAttributes: ['ProductName', 'ProductType', 'Description'],
      filterableAttributes: ['ProductType', 'Price', 'Quantity'],
      sortableAttributes: ['Price', 'CreateDate'],
      synonyms: Object.fromEntries(Object.entries(aliases).map(([term, target]) => [term, [target]]))
    });
  }
  const { rows } = changedIds
    ? await query('SELECT * FROM products WHERE product_id = ANY($1::int[])', [changedIds])
    : await query('SELECT * FROM products ORDER BY product_id');
  const documents = rows.map(row => mapProductRow(row));
  if (documents.length) await applyTask('/documents?primaryKey=ProductID', 'POST', documents);

  const ids = new Set(documents.map(p => p.ProductID));
  const outdated = [];
  if (changedIds) {
    for (const id of changedIds) if (!ids.has(id)) outdated.push(id);
  } else {
    for (let offset = 0; ; offset += 500) {
      const { results, total } = await request(index + '/documents?fields=ProductID&limit=500&offset=' + offset);
      for (const p of results) if (!ids.has(p.ProductID)) outdated.push(p.ProductID);
      if (offset + results.length >= total || !results.length) break;
    }
  }
  if (outdated.length) await applyTask('/documents/delete-batch', 'POST', outdated);
  return { synced: true, count: documents.length };
}

let pending = Promise.resolve();
let initialized = false;
let needsRebuild = false;

// Serialize writes and re-read committed rows. Repair missed writes after an outage.
function syncProductsToMeilisearch(changedIds) {
  const task = pending.then(async () => {
    const result = await sync(initialized && !needsRebuild ? changedIds : undefined);
    initialized = true;
    needsRebuild = false;
    return result;
  });
  pending = task.catch(() => { needsRebuild = true; });
  return task;
}

async function syncChangedProducts(ids) {
  try {
    await syncProductsToMeilisearch(ids);
  } catch (err) {
    console.warn('[Search] Không thể đồng bộ Meilisearch:', err.message);
  }
}

const filters = "($1 = '' OR product_type = $1) AND price <= $2";

async function catalog(params, limit, offset) {
  const count = await query('SELECT COUNT(*)::int AS total FROM products WHERE ' + filters, params);
  const { rows } = await query(`SELECT * FROM products WHERE ${filters}
    ORDER BY product_id LIMIT $3 OFFSET $4`, [...params, limit, offset]);
  return { items: rows.map(row => mapProductRow(row)), total: count.rows[0].total };
}

async function fallback(q, params, limit, offset) {
  const { rows } = await query('SELECT * FROM products WHERE ' + filters + ' ORDER BY product_id', params);
  const terms = q.split(' ');
  const matches = [];
  for (const row of rows) {
    const name = words(row.product_name);
    const type = words(row.product_type);
    const synonyms = Object.keys(aliases).filter(key => type.includes(aliases[key]));
    const tokens = [name, type, words(row.description || ''), words(row.unit), ...synonyms].join(' ').split(' ');
    if (!terms.every(term => tokens.some(token => token.startsWith(term)))) continue;
    const score = terms.filter(term => name.includes(term)).length;
    matches.push({ row, score });
  }
  matches.sort((a, b) => b.score - a.score);
  return { items: matches.slice(offset, offset + limit).map(m => mapProductRow(m.row)), total: matches.length };
}

async function searchProducts({ q = '', type = '', maxPrice, page = 1, limit = 12 }) {
  check(typeof q === 'string' && q.length <= 200 && typeof type === 'string' && type.length <= 80,
    'Từ khóa hoặc loại sản phẩm không hợp lệ.');
  const ceiling = maxPrice == null || maxPrice === '' ? 999999999999 : integer(maxPrice, 999999999999, 0);
  page = integer(page, 100000);
  limit = integer(limit, 50);
  const offset = (page - 1) * limit;
  const params = [type, ceiling];
  const keyword = words(q);
  function result({ items, total }, source = 'postgres') {
    return { data: items, source, pagination: { page, limit, totalItems: total, totalPages: Math.ceil(total / limit) } };
  }
  if (!q.trim()) return result(await catalog(params, limit, offset));
  if (!keyword) return result({ items: [], total: 0 });

  const filter = ['Price <= ' + ceiling];
  if (type) filter.push('ProductType = ' + JSON.stringify(type));
  const found = !needsRebuild && await request(index + '/search', 'POST', {
    q: keyword, matchingStrategy: 'all', filter, page, hitsPerPage: limit, attributesToRetrieve: ['ProductID']
  }).catch(() => null);

  if (found) {
    const ids = found.hits.map(hit => hit.ProductID);
    if (!ids.length) return result({ items: [], total: found.totalHits }, 'meilisearch');
    // Keep Meilisearch relevance, but always show current stock and prices from PostgreSQL.
    const { rows } = await query(`SELECT * FROM products WHERE ${filters}
      AND product_id = ANY($3::int[]) ORDER BY array_position($3::int[], product_id)`, [...params, ids]);
    if (rows.length === ids.length) {
      return result({ items: rows.map(row => mapProductRow(row)), total: found.totalHits }, 'meilisearch');
    }
  }
  return result(await fallback(keyword, params, limit, offset));
}

function waitForIndexing() {
  return pending;
}

module.exports = { searchProducts, syncProductsToMeilisearch, syncChangedProducts, waitForIndexing, normalize };
