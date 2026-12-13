const https = require('https');
const { URL } = require('url');
const { header, verifyHmac } = require('../signature');
const { gatedRequest } = require('../liveGate');

function shopHost(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');
}

function secretOf(creds) {
  return creds?.webhookSecret || creds?.apiSecret || '';
}

function shopOf(creds) {
  return shopHost(creds?.shopUrl);
}

const TOKEN_REFRESH_BUFFER_MS = 60 * 60 * 1000;

function hasShopifyAuth(creds) {
  const shop = shopOf(creds);
  if (!shop) return false;
  if (String(creds?.adminToken || '').trim()) return true;
  return Boolean(String(creds?.clientId || '').trim() && String(creds?.apiSecret || '').trim());
}

function tokenFresh(creds, now) {
  const token = String(creds?.adminToken || '').trim();
  if (!token) return false;
  if (!creds?.tokenExpiresAt) return true;
  const exp = new Date(creds.tokenExpiresAt).getTime();
  if (Number.isNaN(exp)) return true;
  return exp - TOKEN_REFRESH_BUFFER_MS > now;
}

async function ensureShopifyCreds(creds, opts = {}) {
  const now = opts.now == null ? Date.now() : new Date(opts.now).getTime();
  if (tokenFresh(creds, now)) return creds;
  const shop = shopOf(creds);
  const clientId = String(creds?.clientId || '').trim();
  const secret = String(creds?.apiSecret || '').trim();
  if (!shop || !clientId || !secret) return creds;
  const http = gatedRequest(creds, opts.request, httpCall, { allowSandbox: true });
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: secret,
  }).toString();
  const res = await http('POST', `https://${shop}/admin/oauth/access_token`, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
  });
  let parsed = {};
  try { parsed = JSON.parse(res.text || '{}'); } catch { parsed = {}; }
  const access = String(parsed.access_token || '').trim();
  if (!res || res.status < 200 || res.status >= 300 || !access) {
    const err = new Error('Shopify did not issue an Admin API token. Check the shop URL, Client ID, and API secret, and that the app is installed on the store.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  const seconds = Number(parsed.expires_in) > 0 ? Number(parsed.expires_in) : 86400;
  return {
    ...creds,
    adminToken: access,
    tokenExpiresAt: new Date(now + seconds * 1000).toISOString(),
  };
}

function verify({ rawBody, headers, creds }) {
  return verifyHmac({ rawBody, headers, secret: secretOf(creds) });
}

function eventId(headers, body) {
  return header(headers, 'x-oms-event-id')
    || header(headers, 'x-shopify-webhook-id')
    || (body && (body.eventId || body.id))
    || '';
}

function shopHint(headers) {
  return shopHost(header(headers, 'x-oms-shop') || header(headers, 'x-shopify-shop-domain'));
}

function topicOf(headers, body) {
  return header(headers, 'x-oms-topic') || header(headers, 'x-shopify-topic') || body?.topic || '';
}

function httpCall(method, url, { headers = {}, body } = {}) {
  const payload = body == null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'https:') {
      const err = new Error('Channel calls must use HTTPS');
      err.statusCode = 400;
      reject(err);
      return;
    }
    const req = https.request({
      protocol: 'https:',
      hostname: u.hostname,
      port: 443,
      path: `${u.pathname}${u.search}`,
      method,
      family: 4,
      timeout: 20000,
      headers: {
        ...headers,
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        text: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Timed out reaching ${u.hostname}`));
    });
    req.on('error', (err) => reject(err));
    if (payload) req.write(payload);
    req.end();
  });
}

function httpGet(url, headers) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request({
      protocol: 'https:',
      hostname: u.hostname,
      port: 443,
      path: `${u.pathname}${u.search}`,
      method: 'GET',
      family: 4,
      timeout: 20000,
      headers,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        text: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Timed out reaching ${u.hostname}`));
    });
    req.on('error', (err) => reject(err));
    req.end();
  });
}

function nextPage(linkHeader) {
  const parts = String(linkHeader || '').split(',');
  for (const part of parts) {
    const match = part.match(/<([^>]+)>;\s*rel="next"/);
    if (match) return match[1];
  }
  return '';
}

async function listProductVendors(creds, opts = {}) {
  const ready = await ensureShopifyCreds(creds, { request: opts.tokenRequest, now: opts.now });
  const shop = shopOf(ready);
  const token = String(ready?.adminToken || '').trim();
  if (!shop || !token) {
    const err = new Error('Save the Shopify shop URL and Admin API token in Settings → Channel Connections first');
    err.statusCode = 400;
    throw err;
  }
  const request = gatedRequest(ready, undefined, httpGet, { allowSandbox: true });
  const names = new Set();
  let url = `https://${shop}/admin/api/2024-10/products.json?fields=vendor&limit=250`;
  for (let page = 0; page < 4 && url; page += 1) {
    const res = await request(url, {
      'X-Shopify-Access-Token': token,
      Accept: 'application/json',
    });
    if (res.status === 401 || res.status === 403) {
      const err = new Error('Shopify rejected the Admin API token');
      err.statusCode = 400;
      throw err;
    }
    if (res.status < 200 || res.status >= 300) {
      const err = new Error('Shopify did not return product vendors');
      err.statusCode = 502;
      throw err;
    }
    const body = JSON.parse(res.text || '{}');
    (body.products || []).forEach((product) => {
      const name = String(product.vendor || '').trim();
      if (name && !/^(null|void)$/i.test(name)) names.add(name);
    });
    url = nextPage(res.headers.link);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

function shopifyImage(product, variant) {
  const images = product?.images || [];
  const matched = variant?.image_id
    ? images.find((img) => String(img.id) === String(variant.image_id))
    : null;
  return matched?.src || product?.image?.src || images[0]?.src || '';
}

function variantRows(product, hsnByItem = new Map()) {
  return (product?.variants || []).flatMap((variant) => {
    const sku = String(variant?.sku || '').trim();
    if (!sku) return [];
    const title = [product.title, variant.title].filter((part) => part && part !== 'Default Title').join(' / ');
    return [{
      channelSkuCode: sku,
      channelVariantId: String(variant.id),
      channelProductId: String(product.id),
      channelTitle: title || sku,
      barcode: variant.barcode || '',
      price: variant.price,
      image: shopifyImage(product, variant),
      productImage: shopifyImage(product),
      vendor: String(product.vendor || '').trim(),
      category: String(product.product_type || '').trim(),
      hsnCode: hsnByItem.get(String(variant.inventory_item_id)) || '',
    }];
  });
}

async function hsnByInventoryItem(shop, request, headers, products) {
  const ids = products.flatMap((product) => (product.variants || [])
    .filter((variant) => variant?.sku && variant.inventory_item_id)
    .map((variant) => String(variant.inventory_item_id)));
  const out = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100).join(',');
    const res = await request(`https://${shop}/admin/api/2024-10/inventory_items.json?ids=${batch}&limit=100`, headers);
    if (!res || res.status < 200 || res.status >= 300) continue;
    const body = JSON.parse(res.text || '{}');
    (body.inventory_items || []).forEach((item) => {
      const hsn = String(item.harmonized_system_code || '').trim();
      if (hsn) out.set(String(item.id), hsn);
    });
  }
  return out;
}

async function pullCatalog(creds, opts = {}) {
  const ready = await ensureShopifyCreds(creds, { request: opts.tokenRequest, now: opts.now });
  const shop = shopOf(ready);
  const token = String(ready?.adminToken || '').trim();
  if (!shop || !token) {
    const err = new Error('Shopify catalog was not pulled. Shop URL and Admin API token are missing, so the products API was not called.');
    err.statusCode = 400;
    throw err;
  }
  const request = gatedRequest(ready, opts.request, httpGet, { allowSandbox: true });
  const headers = { 'X-Shopify-Access-Token': token, Accept: 'application/json' };
  const products = [];
  let url = `https://${shop}/admin/api/2024-10/products.json?limit=250`;
  for (let page = 0; page < 400 && url; page += 1) {
    const res = await request(url, headers);
    if (res.status === 401 || res.status === 403) {
      const err = new Error('Shopify rejected the Admin API token. Products were not pulled.');
      err.statusCode = 400;
      throw err;
    }
    if (res.status < 200 || res.status >= 300) {
      const err = new Error(`Shopify products API returned ${res.status}. Catalog was not pulled.`);
      err.statusCode = 502;
      throw err;
    }
    const body = JSON.parse(res.text || '{}');
    products.push(...(body.products || []));
    url = nextPage(res.headers?.link || res.headers?.Link);
  }
  const locRes = await request(`https://${shop}/admin/api/2024-10/locations.json`, headers);
  let locations = [];
  if (locRes.status >= 200 && locRes.status < 300) {
    const body = JSON.parse(locRes.text || '{}');
    locations = (body.locations || []).map((loc) => ({
      id: String(loc.id),
      name: loc.name || '',
      active: loc.active !== false,
    }));
  }
  const hsnByItem = await hsnByInventoryItem(shop, request, headers, products);
  return { rows: products.flatMap((product) => variantRows(product, hsnByItem)), locations };
}

const LOCATION_ON_HAND_QUERY = `query LocationOnHand($id: ID!, $after: String) {
  location(id: $id) {
    inventoryLevels(first: 200, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        quantities(names: ["on_hand"]) { name quantity }
        item { variant { id } }
      }
    }
  }
}`;

async function pullLocationOnHand(creds, opts = {}) {
  const ready = await ensureShopifyCreds(creds, { request: opts.tokenRequest, now: opts.now });
  const shop = shopOf(ready);
  const token = String(ready?.adminToken || '').trim();
  if (!shop || !token) {
    const err = new Error('Shopify stock was not read. Shop URL and Admin API token are missing.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  const request = gatedRequest(ready, opts.request, httpCall, { allowSandbox: true });
  const sleep = opts.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const url = `https://${shop}/admin/api/2024-10/graphql.json`;
  const rows = [];
  let after = null;
  let waits = 0;
  for (let page = 0; page < 500; page += 1) {
    const res = await request('POST', url, {
      headers: shopifyHeaders(token),
      body: JSON.stringify({ query: LOCATION_ON_HAND_QUERY, variables: { id: `gid://shopify/Location/${opts.locationId}`, after } }),
    });
    if (res.status === 401 || res.status === 403) {
      const err = new Error('Shopify rejected the Admin API token. Stock was not read.');
      err.statusCode = 400;
      err.terminal = true;
      throw err;
    }
    const body = JSON.parse(res.text || '{}');
    const throttled = (body.errors || []).some((e) => e?.extensions?.code === 'THROTTLED');
    if (throttled && waits < 30) {
      waits += 1;
      await sleep(2000);
      page -= 1;
      continue;
    }
    if (res.status < 200 || res.status >= 300 || body.errors?.length) {
      const err = new Error(`Shopify stock read failed: ${body.errors?.[0]?.message || res.status}`);
      err.statusCode = 502;
      throw err;
    }
    const levels = body.data?.location?.inventoryLevels;
    (levels?.nodes || []).forEach((node) => {
      const variantId = String(node?.item?.variant?.id || '').split('/').pop();
      if (!variantId) return;
      const onHand = Number((node.quantities || []).find((q) => q.name === 'on_hand')?.quantity) || 0;
      rows.push({ variantId, onHand });
    });
    if (!levels?.pageInfo?.hasNextPage) break;
    after = levels.pageInfo.endCursor;
    const cost = body.extensions?.cost;
    const left = Number(cost?.throttleStatus?.currentlyAvailable);
    const need = Number(cost?.requestedQueryCost) || 0;
    const rate = Number(cost?.throttleStatus?.restoreRate) || 50;
    if (Number.isFinite(left) && left < need) await sleep(Math.ceil(((need - left) / rate) * 1000));
  }
  return rows;
}

function shopifyHeaders(token) {
  return {
    'X-Shopify-Access-Token': token,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
}

function requireShop(creds) {
  const shop = shopOf(creds);
  const token = String(creds?.adminToken || '').trim();
  if (!shop || !token) {
    const err = new Error('Shopify stock was not pushed. Shop URL and Admin API token are missing, so the inventory API was not called.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  return { shop, token };
}

async function inventoryItemId(shop, token, variantId, request) {
  const res = await request('GET', `https://${shop}/admin/api/2024-10/variants/${encodeURIComponent(variantId)}.json`, {
    headers: shopifyHeaders(token),
  });
  if (res.status < 200 || res.status >= 300) {
    const err = new Error(`Shopify variant ${variantId} returned ${res.status}. Stock was not pushed.`);
    err.statusCode = res.status === 401 || res.status === 403 || res.status === 404 ? 400 : 502;
    err.terminal = err.statusCode === 400;
    throw err;
  }
  const id = JSON.parse(res.text || '{}').variant?.inventory_item_id;
  if (!id) {
    const err = new Error(`Shopify variant ${variantId} has no inventory item. Stock was not pushed.`);
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  return id;
}

async function pushInventory(creds, opts = {}) {
  const rows = opts.rows || [];
  const ready = await ensureShopifyCreds(creds, { request: opts.tokenRequest, now: opts.now });
  const { shop, token } = requireShop(ready);
  const request = gatedRequest(ready, opts.request, httpCall, { allowSandbox: true });
  const sent = [];
  for (const row of rows) {
    const locationId = String(row.locationId || '');
    if (!locationId || locationId.startsWith('shopify-location-')) {
      const err = new Error('Shopify stock was not pushed. Location A and B are still placeholders. Bind the real Shopify location ids first.');
      err.statusCode = 400;
      err.terminal = true;
      throw err;
    }
    const itemId = await inventoryItemId(shop, token, row.variantId, request);
    const available = Math.max(0, Math.floor(Number(row.available) || 0));
    const res = await request('POST', `https://${shop}/admin/api/2024-10/inventory_levels/set.json`, {
      headers: shopifyHeaders(token),
      body: { location_id: Number(locationId), inventory_item_id: itemId, available },
    });
    if (res.status < 200 || res.status >= 300) {
      const err = new Error(`Shopify inventory set returned ${res.status}. Stock was not pushed.`);
      err.statusCode = res.status === 401 || res.status === 403 || res.status === 404 || res.status === 422 ? 400 : 502;
      err.terminal = err.statusCode === 400;
      throw err;
    }
    sent.push({ locationId, available });
  }
  return { sent };
}

async function adjustInventory(creds, opts = {}) {
  const ready = await ensureShopifyCreds(creds, { request: opts.tokenRequest, now: opts.now });
  const { shop, token } = requireShop(ready);
  const request = gatedRequest(ready, opts.request, httpCall, { allowSandbox: true });
  const locationId = String(opts.locationId || '');
  if (!locationId || locationId.startsWith('shopify-location-')) {
    const err = new Error('Shopify stock was not reduced. Location A is still a placeholder. Bind the real Shopify location id first.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  const delta = Math.trunc(Number(opts.delta) || 0);
  if (!delta) return { locationId, delta: 0 };
  const itemId = await inventoryItemId(shop, token, opts.variantId, request);
  const res = await request('POST', `https://${shop}/admin/api/2024-10/inventory_levels/adjust.json`, {
    headers: shopifyHeaders(token),
    body: { location_id: Number(locationId), inventory_item_id: itemId, available_adjustment: delta },
  });
  if (res.status < 200 || res.status >= 300) {
    const err = new Error(`Shopify inventory adjust returned ${res.status}. Stock was not reduced.`);
    err.statusCode = res.status === 401 || res.status === 403 || res.status === 404 || res.status === 422 ? 400 : 502;
    err.terminal = err.statusCode === 400;
    throw err;
  }
  return { locationId, delta };
}

async function readVariantCost(creds, opts = {}) {
  const ready = await ensureShopifyCreds(creds, { request: opts.tokenRequest, now: opts.now });
  const { shop, token } = requireShop(ready);
  const request = gatedRequest(ready, opts.request, httpCall, { allowSandbox: true });
  const itemId = await inventoryItemId(shop, token, opts.variantId, request);
  const res = await request('GET', `https://${shop}/admin/api/2024-10/inventory_items/${encodeURIComponent(itemId)}.json`, {
    headers: shopifyHeaders(token),
  });
  if (res.status < 200 || res.status >= 300) {
    const err = new Error(`Shopify inventory item returned ${res.status}. Cost was not read.`);
    err.statusCode = res.status === 401 || res.status === 403 || res.status === 404 ? 400 : 502;
    throw err;
  }
  const raw = JSON.parse(res.text || '{}').inventory_item?.cost;
  const cost = raw == null || raw === '' ? NaN : Number(raw);
  return Number.isFinite(cost) ? cost : null;
}

async function pushVariantCost(creds, opts = {}) {
  const ready = await ensureShopifyCreds(creds, { request: opts.tokenRequest, now: opts.now });
  const { shop, token } = requireShop(ready);
  const request = gatedRequest(ready, opts.request, httpCall, { allowSandbox: true });
  const itemId = await inventoryItemId(shop, token, opts.variantId, request);
  const cost = Number(opts.cost);
  const res = await request('PUT', `https://${shop}/admin/api/2024-10/inventory_items/${encodeURIComponent(itemId)}.json`, {
    headers: shopifyHeaders(token),
    body: { inventory_item: { id: itemId, cost: cost.toFixed(2) } },
  });
  if (res.status < 200 || res.status >= 300) {
    const err = new Error(`Shopify inventory item returned ${res.status}. Cost was not saved to Shopify.`);
    err.statusCode = res.status === 401 || res.status === 403 || res.status === 404 || res.status === 422 ? 400 : 502;
    throw err;
  }
  return { cost };
}

/** Writes HSN (harmonized_system_code) onto the Shopify inventory item for a variant. */
async function pushVariantHsn(creds, opts = {}) {
  const ready = await ensureShopifyCreds(creds, { request: opts.tokenRequest, now: opts.now });
  const { shop, token } = requireShop(ready);
  const request = gatedRequest(ready, opts.request, httpCall, { allowSandbox: true });
  const itemId = await inventoryItemId(shop, token, opts.variantId, request);
  const hsn = String(opts.hsn || '').trim();
  const res = await request('PUT', `https://${shop}/admin/api/2024-10/inventory_items/${encodeURIComponent(itemId)}.json`, {
    headers: shopifyHeaders(token),
    body: { inventory_item: { id: itemId, harmonized_system_code: hsn || null } },
  });
  if (res.status < 200 || res.status >= 300) {
    const err = new Error(`Shopify inventory item returned ${res.status}. HSN was not saved to Shopify.`);
    err.statusCode = res.status === 401 || res.status === 403 || res.status === 404 || res.status === 422 ? 400 : 502;
    throw err;
  }
  return { hsn, inventoryItemId: itemId };
}

async function readLocationAvailable(creds, opts = {}) {
  const { variantId, locationId } = opts;
  const ready = await ensureShopifyCreds(creds, { request: opts.tokenRequest, now: opts.now });
  const { shop, token } = requireShop(ready);
  const request = gatedRequest(ready, opts.request, httpCall, { allowSandbox: true });
  if (!locationId || String(locationId).startsWith('shopify-location-')) {
    const err = new Error('Shopify location qty was not read. Location A is still a placeholder.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  const itemId = await inventoryItemId(shop, token, variantId, request);
  const qs = new URLSearchParams({
    inventory_item_ids: String(itemId),
    location_ids: String(locationId),
  });
  const res = await request('GET', `https://${shop}/admin/api/2024-10/inventory_levels.json?${qs}`, {
    headers: shopifyHeaders(token),
  });
  if (res.status < 200 || res.status >= 300) {
    const err = new Error(`Shopify inventory level returned ${res.status}. WH-001 was not updated.`);
    err.statusCode = res.status === 401 || res.status === 403 ? 400 : 502;
    err.terminal = err.statusCode === 400;
    throw err;
  }
  const level = (JSON.parse(res.text || '{}').inventory_levels || [])[0];
  if (level?.available == null || !Number.isFinite(Number(level.available))) {
    const err = new Error('Shopify sent no stock level for this item at Location A. WH-001 was not updated.');
    err.statusCode = 502;
    err.terminal = true;
    throw err;
  }
  return Math.max(0, Math.floor(Number(level.available)));
}

/** REST Admin order id from a numeric id, gid://shopify/Order/…, or SHP-… orderNo. */
function restOrderId(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const gid = raw.match(/gid:\/\/shopify\/Order\/(\d+)/i);
  if (gid) return gid[1];
  const shp = raw.match(/^SHP-(\d+)$/i);
  if (shp) return shp[1];
  if (/^\d+$/.test(raw)) return raw;
  return raw.replace(/^#/, '').trim();
}

function foStatus(fo) {
  return String(fo?.status || 'open').toLowerCase();
}

function isOpenFo(fo) {
  const status = foStatus(fo);
  // incomplete / unsubmitted still accept a merchant fulfillment with tracking on many draft-origin orders.
  return status === 'open' || status === 'in_progress' || status === 'scheduled'
    || status === 'incomplete' || status === 'unsubmitted';
}

/** Public courier tracking page (no seller login). Prefer www over track.* API hosts. */
function trackingUrlFor(company, trackingNumber) {
  const awb = encodeURIComponent(String(trackingNumber || '').trim());
  if (!awb) return '';
  const who = String(company || '');
  if (/delhivery/i.test(who)) return `https://www.delhivery.com/track/package/${awb}`;
  if (/blue\s*dart|bluedart/i.test(who)) return `https://www.bluedart.com/tracking/${awb}`;
  if (/shree\s*maruti|maruti/i.test(who)) return `https://www.shreemaruticourier.com/track-shipment/?awb=${awb}`;
  if (/amazon/i.test(who)) return `https://www.amazon.in/progress-tracker/package?trackingId=${awb}`;
  return '';
}

function trackingInfo(trackingNumber, company) {
  const number = String(trackingNumber || '').trim();
  const info = { number, company: company || 'Delhivery' };
  const url = trackingUrlFor(info.company, number);
  if (url) info.url = url;
  return info;
}

function isForeignFulfillment(status, text) {
  if (Number(status) !== 422 && Number(status) !== 403) return false;
  return /does not have access to the fulfillment/i.test(shopifyErrorText(text, status));
}

function shopifyErrorText(text, status) {
  try {
    const json = JSON.parse(text || '{}');
    const errors = json.errors || json.error || json.message || json.title;
    if (typeof errors === 'string' && errors.trim()) return errors.trim();
    if (Array.isArray(errors) && errors[0]) return String(errors[0].message || errors[0]).trim();
    if (errors && typeof errors === 'object') return JSON.stringify(errors).slice(0, 200);
  } catch { /* plain text */ }
  const plain = String(text || '').replace(/\s+/g, ' ').trim();
  return plain.slice(0, 200) || String(status || '');
}

async function listFulfillmentOrders(request, shop, orderId, headers) {
  const listed = await request(
    'GET',
    `https://${shop}/admin/api/2024-10/orders/${encodeURIComponent(orderId)}/fulfillment_orders.json`,
    { headers },
  );
  if (listed.status < 200 || listed.status >= 300) {
    const err = new Error(
      `Shopify fulfillments returned ${listed.status}. ${shopifyErrorText(listed.text, listed.status)} The AWB was booked, but Shopify was not marked fulfilled.`,
    );
    err.statusCode = 502;
    throw err;
  }
  return JSON.parse(listed.text || '{}').fulfillment_orders || [];
}

/** GraphQL FO list — catches draft-origin / location cases where REST returns an empty array despite scopes. */
async function listFulfillmentOrdersGraphql(request, shop, orderId, headers) {
  try {
    const gid = `gid://shopify/Order/${orderId}`;
    const res = await request('POST', `https://${shop}/admin/api/2024-10/graphql.json`, {
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: `query ($id: ID!) {
          order(id: $id) {
            fulfillmentOrders(first: 20) {
              nodes {
                id
                status
                requestStatus
                assignedLocation { name location { id name } }
                supportedActions { action }
              }
            }
          }
        }`,
        variables: { id: gid },
      }),
    });
    if (res.status < 200 || res.status >= 300) return [];
    const body = JSON.parse(res.text || '{}');
    const nodes = body?.data?.order?.fulfillmentOrders?.nodes || [];
    return nodes.map((node) => {
      const numericId = String(node.id || '').match(/FulfillmentOrder\/(\d+)/)?.[1] || '';
      return {
        id: numericId || node.id,
        status: String(node.status || '').toLowerCase(),
        request_status: String(node.requestStatus || '').toLowerCase(),
        assigned_location: {
          name: node.assignedLocation?.name || node.assignedLocation?.location?.name || '',
          location_id: String(node.assignedLocation?.location?.id || '').match(/Location\/(\d+)/)?.[1] || '',
        },
        supported_actions: (node.supportedActions || []).map((row) => String(row.action || row || '').toLowerCase()),
      };
    }).filter((fo) => fo.id);
  } catch {
    return [];
  }
}

async function tryReleaseHold(request, shop, fo, headers) {
  if (!fo?.id || foStatus(fo) !== 'on_hold') return false;
  const released = await request(
    'POST',
    `https://${shop}/admin/api/2024-10/fulfillment_orders/${encodeURIComponent(fo.id)}/release_hold.json`,
    { headers },
  );
  return released.status >= 200 && released.status < 300;
}

async function tryOpenFo(request, shop, fo, headers) {
  // Some draft→order / payment-pending FOs stay closed or incomplete until opened.
  const status = foStatus(fo);
  if (!fo?.id || (status !== 'closed' && status !== 'incomplete')) return false;
  const actions = (fo.supported_actions || []).map((a) => String(a?.action || a || '').toLowerCase());
  if (actions.length && !actions.includes('create_fulfillment') && !actions.includes('request_fulfillment')) {
    return false;
  }
  const opened = await request(
    'POST',
    `https://${shop}/admin/api/2024-10/fulfillment_orders/${encodeURIComponent(fo.id)}/open.json`,
    { headers },
  );
  return opened.status >= 200 && opened.status < 300;
}

async function listAccessScopes(request, shop, headers) {
  const res = await request('GET', `https://${shop}/admin/oauth/access_scopes.json`, { headers });
  if (res.status < 200 || res.status >= 300) return [];
  const rows = JSON.parse(res.text || '{}').access_scopes || [];
  return rows.map((row) => String(row.handle || row || '').toLowerCase()).filter(Boolean);
}

/** Merchant-managed (manual) FOs need these; assigned_* alone returns an empty FO list and blocks tracking. */
function hasMerchantManagedFulfillmentScopes(scopes = []) {
  const set = new Set((scopes || []).map((s) => String(s || '').toLowerCase()));
  return set.has('read_merchant_managed_fulfillment_orders')
    && set.has('write_merchant_managed_fulfillment_orders');
}

const MERCHANT_FO_SCOPE_HINT = 'Add read_merchant_managed_fulfillment_orders and write_merchant_managed_fulfillment_orders on the Shopify app (Dev Dashboard → Configuration → Admin API scopes), save, then Settings → Channel Connections → Test connection so OMSKing gets a new token.';

/** Returns { ok, scopes } for Test connection — false when label tracking cannot create a fulfillment. */
async function checkFulfillmentScopes(creds, opts = {}) {
  const ready = await ensureShopifyCreds(creds, { request: opts.tokenRequest, now: opts.now });
  const { shop, token } = requireShop(ready);
  const request = gatedRequest(ready, opts.request, httpCall, { allowSandbox: true });
  const scopes = await listAccessScopes(request, shop, shopifyHeaders(token));
  return {
    ok: hasMerchantManagedFulfillmentScopes(scopes),
    scopes,
    hint: MERCHANT_FO_SCOPE_HINT,
  };
}

function isLiveFulfillment(row) {
  const status = String(row?.status || '').toLowerCase();
  return status !== 'cancelled' && status !== 'error' && status !== 'failure';
}

async function listOrderFulfillments(request, shop, orderId, headers) {
  const res = await request(
    'GET',
    `https://${shop}/admin/api/2024-10/orders/${encodeURIComponent(orderId)}/fulfillments.json`,
    { headers },
  );
  if (res.status < 200 || res.status >= 300) {
    const err = new Error(
      `Shopify fulfillments list returned ${res.status}. ${shopifyErrorText(res.text, res.status)}`,
    );
    err.statusCode = 502;
    throw err;
  }
  return (JSON.parse(res.text || '{}').fulfillments || []).filter(isLiveFulfillment);
}

async function updateFulfillmentTracking(request, shop, fulfillmentId, tracking, company, headers) {
  const res = await request(
    'POST',
    `https://${shop}/admin/api/2024-10/fulfillments/${encodeURIComponent(fulfillmentId)}/update_tracking.json`,
    {
      headers,
      body: {
        fulfillment: {
          notify_customer: false,
          tracking_info: trackingInfo(tracking, company),
        },
      },
    },
  );
  if (res.status < 200 || res.status >= 300) {
    const err = new Error(
      `Shopify tracking update returned ${res.status}. ${shopifyErrorText(res.text, res.status)}`,
    );
    err.statusCode = 502;
    throw err;
  }
  return { fulfillmentId: String(fulfillmentId) };
}

async function fulfillOrder(creds, opts = {}) {
  const orderId = restOrderId(opts.orderId);
  const trackingNumber = String(opts.trackingNumber || '').trim();
  const company = opts.company || 'Delhivery';
  if (!orderId) {
    const err = new Error('Shopify order id is missing on this OMS order, so it was not marked fulfilled. Sync the order from Shopify and try again.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  if (!trackingNumber) {
    const err = new Error('Shopify fulfill needs the courier AWB. Nothing was marked fulfilled.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  const ready = await ensureShopifyCreds(creds, { request: opts.tokenRequest, now: opts.now });
  const { shop, token } = requireShop(ready);
  const request = gatedRequest(ready, opts.request, httpCall, { allowSandbox: true });
  const headers = shopifyHeaders(token);

  let fos = await listFulfillmentOrders(request, shop, orderId, headers);
  // REST empty on draft-origin / Offline Shop location — try GraphQL before giving up.
  if (!fos.length) {
    const viaGql = await listFulfillmentOrdersGraphql(request, shop, orderId, headers);
    if (viaGql.length) fos = viaGql;
  }
  let openFo = fos.find(isOpenFo);

  // Payment-pending / draft-completed orders often sit on_hold until the hold is released.
  if (!openFo) {
    const held = fos.find((fo) => foStatus(fo) === 'on_hold');
    if (held?.id) {
      const ok = await tryReleaseHold(request, shop, held, headers);
      if (!ok) {
        const err = new Error(
          'Shopify fulfillment is on hold and could not be released. Open the order in Shopify, release the hold, then Generate Label again.',
        );
        err.statusCode = 400;
        err.terminal = true;
        throw err;
      }
      fos = await listFulfillmentOrders(request, shop, orderId, headers);
      if (!fos.length) fos = await listFulfillmentOrdersGraphql(request, shop, orderId, headers);
      openFo = fos.find(isOpenFo) || fos.find((fo) => String(fo?.id) === String(held.id) && isOpenFo(fo));
    }
  }

  // Already fulfilled in Shopify (closed FO) — push / refresh tracking on the live fulfillment first.
  if (!openFo?.id) {
    const live = await listOrderFulfillments(request, shop, orderId, headers);
    if (live[0]?.id) {
      return updateFulfillmentTracking(request, shop, live[0].id, trackingNumber, company, headers);
    }
  }

  // Closed/incomplete FO with no live fulfillment (draft / payment-pending) — try open, then re-list.
  if (!openFo?.id) {
    const candidate = fos.find((fo) => ['closed', 'incomplete'].includes(foStatus(fo)));
    if (candidate?.id) {
      let opened = false;
      try {
        opened = await tryOpenFo(request, shop, candidate, headers);
      } catch { opened = false; }
      if (opened) {
        fos = await listFulfillmentOrders(request, shop, orderId, headers);
        if (!fos.length) fos = await listFulfillmentOrdersGraphql(request, shop, orderId, headers);
        openFo = fos.find(isOpenFo);
      }
    }
  }

  if (!openFo?.id) {
    const statuses = fos.map((fo) => foStatus(fo)).filter(Boolean).join(', ') || 'none';
    const locations = [...new Set(fos.map((fo) => fo.assigned_location?.name || fo.assigned_location_name).filter(Boolean))];
    // Empty FO list on an unfulfilled order is almost always missing merchant_managed scopes
    // (assigned_* alone is not enough for manual / merchant-managed locations).
    if (!fos.length) {
      const scopes = await listAccessScopes(request, shop, headers);
      if (!hasMerchantManagedFulfillmentScopes(scopes)) {
        const err = new Error(
          `Shopify tracking was not sent: this app cannot read merchant fulfillment orders. ${MERCHANT_FO_SCOPE_HINT}`,
        );
        err.statusCode = 400;
        err.terminal = true;
        throw err;
      }
    }
    const locHint = locations.length
      ? ` Shopify location: ${locations.join(', ')} (OMS packs from WH-001 / Offline).`
      : ' If Shopify shows location Offline Shop, confirm WH-001 maps to that location and the app has merchant_managed fulfillment scopes.';
    const err = new Error(
      `Shopify has no open fulfillment order (status: ${statuses}). Tracking was not sent.${locHint} Open the order in Shopify or Sync, then Generate Label again.`,
    );
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }

  const created = await request('POST', `https://${shop}/admin/api/2024-10/fulfillments.json`, {
    headers,
    body: {
      fulfillment: {
        notify_customer: false,
        tracking_info: trackingInfo(trackingNumber, company),
        line_items_by_fulfillment_order: [{ fulfillment_order_id: openFo.id }],
      },
    },
  });
  if (created.status < 200 || created.status >= 300) {
    const err = new Error(
      `Shopify fulfillment create returned ${created.status}. ${shopifyErrorText(created.text, created.status)}`,
    );
    err.statusCode = 502;
    throw err;
  }
  const id = JSON.parse(created.text || '{}').fulfillment?.id;
  if (!id) {
    const err = new Error('Shopify did not return a fulfillment id. The order may still be Unfulfilled — try Generate Label again.');
    err.statusCode = 502;
    throw err;
  }
  return { fulfillmentId: String(id) };
}

async function cancelFulfillment(creds, opts = {}) {
  const fulfillmentId = String(opts.fulfillmentId || '').trim();
  if (!fulfillmentId) {
    const err = new Error('Shopify cancel needs a fulfillment id.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  const ready = await ensureShopifyCreds(creds, { request: opts.tokenRequest, now: opts.now });
  const { shop, token } = requireShop(ready);
  const request = gatedRequest(ready, opts.request, httpCall, { allowSandbox: true });
  const res = await request('POST', `https://${shop}/admin/api/2024-10/fulfillments/${encodeURIComponent(fulfillmentId)}/cancel.json`, {
    headers: shopifyHeaders(token),
  });
  if (res.status < 200 || res.status >= 300) {
    const err = new Error(
      `Shopify did not mark the order unfulfilled (${res.status}). ${shopifyErrorText(res.text, res.status)}`,
    );
    err.statusCode = isForeignFulfillment(res.status, res.text) ? 422 : 502;
    err.foreignFulfillment = isForeignFulfillment(res.status, res.text);
    err.terminal = Boolean(err.foreignFulfillment);
    throw err;
  }
  return { fulfillmentId };
}

/** Cancel every live Shopify fulfillment for an order (by id, or by looking up the order). */
async function cancelOrderFulfillments(creds, opts = {}) {
  const ready = await ensureShopifyCreds(creds, { request: opts.tokenRequest, now: opts.now });
  const { shop, token } = requireShop(ready);
  const request = gatedRequest(ready, opts.request, httpCall, { allowSandbox: true });
  const headers = shopifyHeaders(token);
  const known = String(opts.fulfillmentId || '').trim();
  let ids = known ? [known] : [];
  if (!ids.length) {
    const orderId = restOrderId(opts.orderId);
    if (!orderId) return { canceled: [] };
    const live = await listOrderFulfillments(request, shop, orderId, headers);
    ids = live.map((row) => String(row.id)).filter(Boolean);
  }
  const canceled = [];
  const skipped = [];
  for (const fulfillmentId of ids) {
    try {
      await cancelFulfillment(ready, { fulfillmentId, request: opts.request, tokenRequest: opts.tokenRequest, now: opts.now });
      canceled.push(fulfillmentId);
    } catch (err) {
      if (err.foreignFulfillment) {
        skipped.push({ fulfillmentId, message: err.message });
        continue;
      }
      throw err;
    }
  }
  return { canceled, skipped };
}

async function updateOrderAddress(creds, opts = {}) {
  const { orderId, changes = {} } = opts;
  const ready = await ensureShopifyCreds(creds, { request: opts.tokenRequest, now: opts.now });
  const { shop, token } = requireShop(ready);
  const request = gatedRequest(ready, opts.request, httpCall, { allowSandbox: true });
  const [firstName, ...rest] = String(changes.customer || '').trim().split(/\s+/);
  const cityLine = String(changes.city || '').trim();
  const zip = (cityLine.match(/\b\d{6}\b/) || [''])[0];
  const city = zip ? cityLine.replace(zip, '').replace(/[\s,]+$/, '').trim() : cityLine;
  const res = await request('PUT', `https://${shop}/admin/api/2024-10/orders/${encodeURIComponent(orderId)}.json`, {
    headers: shopifyHeaders(token),
    body: {
      order: {
        id: String(orderId),
        email: String(changes.email || ''),
        shipping_address: {
          first_name: firstName || '',
          last_name: rest.join(' '),
          address1: String(changes.address || ''),
          address2: '',
          city,
          zip,
          province: String(changes.shipState || ''),
          phone: String(changes.phone || ''),
        },
      },
    },
  });
  if (res.status < 200 || res.status >= 300) {
    const err = new Error(`Shopify did not accept the order edit (${res.status}). Nothing was changed.`);
    err.statusCode = 502;
    throw err;
  }
  return { orderId: String(orderId) };
}

function codGateways(creds) {
  return String(creds?.codGateways || 'COD, Cash on Delivery, cash_on_delivery, Cash on Delivery (COD)')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
}

/** Shopify "Payment terms: Due on receipt" (common on draft → order COD) is not a gateway name. */
function shopifyDueOnReceipt(order) {
  const terms = order?.payment_terms;
  if (!terms || typeof terms !== 'object') return false;
  const type = String(terms.payment_terms_type || '').toLowerCase();
  const name = String(terms.payment_terms_name || '').toLowerCase();
  return type === 'receipt' || /due on receipt|cash on delivery|\bcod\b/.test(name);
}

function shopifyPayment(order, creds) {
  const financial = String(order?.financial_status || '').toLowerCase();
  if (financial === 'partially_paid') return 'Partially paid';
  const names = [...(order?.payment_gateway_names || []), order?.gateway]
    .filter(Boolean)
    .map((name) => String(name).toLowerCase());
  const gates = codGateways(creds);
  const gatewayCod = names.some((name) => gates.some((gate) => name.includes(gate)));
  const termsCod = shopifyDueOnReceipt(order);
  // Draft orders often have empty payment_gateway_names; unpaid / due-on-receipt = COD.
  const unpaidEmpty = !names.length && (financial === 'pending' || financial === '');
  const draftUnpaid = String(order?.source_name || '').toLowerCase() === 'shopify_draft_order'
    && (financial === 'pending' || financial === '' || financial === 'voided')
    && !names.length;
  const isCod = gatewayCod || termsCod || unpaidEmpty || draftUnpaid;
  // Cancelled COD still shows as COD (not Prepaid). Void only when a prepaid capture was voided.
  if (financial === 'voided') return isCod ? 'COD' : 'Void';
  if (isCod) return 'COD';
  return 'Prepaid';
}

function shippingDestination(address) {
  const street = [address?.address1, address?.address2].map((part) => String(part || '').trim()).filter(Boolean).join(', ');
  const city = String(address?.city || '').trim();
  const zip = String(address?.zip || '').replace(/\s+/g, '');
  const pin = /^\d{6}$/.test(zip) ? zip : '';
  const already = new RegExp(`\\b${pin}\\b`).test(`${street} ${city}`);
  return {
    address: street,
    city: pin && !already ? `${city} ${pin}`.trim() : city,
    shipState: String(address?.province || '').trim(),
  };
}

function shopifyTracking(order) {
  const live = (order?.fulfillments || []).filter((row) => {
    const status = String(row?.status || '').toLowerCase();
    return status !== 'cancelled' && status !== 'error' && status !== 'failure';
  });
  for (let i = live.length - 1; i >= 0; i -= 1) {
    const awb = String(live[i].tracking_number || live[i].tracking_numbers?.[0] || '').trim();
    if (awb) return { courier: String(live[i].tracking_company || '').trim(), awb };
  }
  return { courier: '', awb: '' };
}

const paise = (value) => Math.round((Number(value) || 0) * 100) / 100;
const amountSum = (rows, key) => (rows || []).reduce((sum, row) => sum + (Number(row?.[key]) || 0), 0);

/**
 * Per-unit Shopify selling price (catalogue / line price). Coupons and discount_allocations
 * are kept separate on `discount` so OMS can show Price / Discount / Final.
 * GST is still added when the shop prices exclude tax.
 */
function shopifyUnitPrice(line, taxesIncluded) {
  const ordered = Math.max(1, Number(line.quantity) || 1);
  const tax = taxesIncluded === false ? amountSum(line.tax_lines, 'price') : 0;
  return paise((Number(line.price) * ordered + tax) / ordered);
}

/** Per-unit coupon share from Shopify discount_allocations or line total_discount. */
function shopifyLineDiscount(line) {
  const ordered = Math.max(1, Number(line.quantity) || 1);
  const allocated = amountSum(line.discount_allocations, 'amount');
  const totalDiscount = Number(line.total_discount) || 0;
  return paise((allocated || totalDiscount) / ordered);
}

function shopifyShipping(order) {
  return paise((order.shipping_lines || []).reduce((sum, row) => (
    sum
    + Number(row.discounted_price ?? row.price ?? 0)
    + (order.taxes_included === false ? amountSum(row.tax_lines, 'price') : 0)
  ), 0));
}

const { customSkuFromTitle } = require('../../services/skuIdentity.service');

/**
 * Keep a stable code when Shopify variant has no SKU — never drop the line (blank items table).
 * Prefer real SKU → VAR-{variant} → PROD-{product} → CUSTOM-{title} → LINE-{id} last.
 * LINE-* is per line-item id and does not persist mapping to the next order.
 */
function shopifyLineSku(line) {
  const sku = String(line?.sku || '').trim();
  if (sku) return sku;
  if (line?.variant_id) return `VAR-${line.variant_id}`;
  if (line?.product_id) return `PROD-${line.product_id}`;
  const custom = customSkuFromTitle(line?.title || line?.name);
  if (custom) return custom;
  if (line?.id) return `LINE-${line.id}`;
  return 'NO-SKU';
}

function shopifyTagsOf(order) {
  const raw = order?.tags;
  const list = Array.isArray(raw) ? raw : String(raw || '').split(',');
  const out = [];
  const seen = new Set();
  list.forEach((tag) => {
    const name = String(tag || '').trim();
    if (!name) return;
    const key = name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(name);
  });
  return out;
}

function mapShopifyOrder(order, creds) {
  const externalOrderId = String(order?.id || '').trim();
  if (!externalOrderId || !Array.isArray(order?.line_items)) return null;
  const cancelled = Boolean(order.cancelled_at);
  const items = order.line_items.map((line) => {
    const orderedQty = Math.max(0, Number(line.quantity) || 0);
    let qty = line.current_quantity == null ? Math.max(1, orderedQty || 1) : Number(line.current_quantity) || 0;
    // Cancelled / restocked lines come back with current_quantity 0 — keep ordered qty so OMS does not blank the items table.
    if (qty === 0 && cancelled && orderedQty > 0) qty = orderedQty;
    const price = shopifyUnitPrice(line, order.taxes_included);
    const discount = shopifyLineDiscount(line);
    return {
      name: String(line.title || line.name || line.sku || '').trim(),
      sku: shopifyLineSku(line),
      imageUrl: String(line.image?.src || line.image_url || '').trim(),
      vendor: String(line.vendor || '').trim(),
      channelVariantId: line.variant_id ? String(line.variant_id) : '',
      channelProductId: line.product_id ? String(line.product_id) : '',
      qty,
      price,
      discount,
      finalPrice: paise(Math.max(0, price - discount)),
      locationId: String(line.origin_location?.id || order.location_id || ''),
    };
  }).filter((line) => line.qty > 0);
  const partial = String(order.financial_status || '').toLowerCase() === 'partially_paid';
  return {
    externalOrderId,
    channelOrderNo: String(order.name || order.order_number || '').trim(),
    status: cancelled ? 'Cancelled' : (order.fulfillment_status === 'fulfilled' ? 'Dispatched' : 'New'),
    paymentMode: shopifyPayment(order, creds),
    total: Number(order.current_total_price ?? order.total_price) || 0,
    codAmount: partial && order.total_outstanding != null ? paise(order.total_outstanding) : null,
    shippingCharge: shopifyShipping(order),
    currency: String(order.currency || 'INR'),
    orderDate: order.created_at ? new Date(order.created_at) : new Date(),
    customer: String(order.shipping_address?.name || ''),
    email: String(order.email || order.contact_email || order.customer?.email || '').trim(),
    phone: String(order.shipping_address?.phone || order.phone || ''),
    ...shippingDestination(order.shipping_address),
    ...shopifyTracking(order),
    tags: shopifyTagsOf(order),
    items,
    sourceOrderData: {
      id: externalOrderId,
      financial_status: order.financial_status || '',
      fulfillment_status: order.fulfillment_status || '',
      cancelled_at: order.cancelled_at || '',
      location_id: String(order.location_id || ''),
      gateways: order.payment_gateway_names || [],
      source_name: String(order.source_name || ''),
      payment_terms_name: order.payment_terms?.payment_terms_name || '',
      payment_terms_type: order.payment_terms?.payment_terms_type || '',
    },
  };
}

/** Lifetime order count from Shopify customer search (matches Admin "40 orders"). */
async function customerOrderCount(creds, { email, phone } = {}, opts = {}) {
  const ready = await ensureShopifyCreds(creds, { request: opts.tokenRequest, now: opts.now });
  const shop = shopOf(ready);
  const token = String(ready?.adminToken || '').trim();
  if (!shop || !token) return { ordersCount: 0 };
  const queries = [];
  if (String(email || '').trim()) queries.push(`email:${String(email).trim()}`);
  const digits = String(phone || '').replace(/\D/g, '').slice(-10);
  if (digits.length === 10) queries.push(`phone:${digits}`);
  if (!queries.length) return { ordersCount: 0 };
  const request = gatedRequest(ready, opts.request, httpGet, { allowSandbox: true });
  const headers = { 'X-Shopify-Access-Token': token, Accept: 'application/json' };
  // One query at a time — combined OR searches often return empty / hit rate limits harder.
  for (const q of queries) {
    const res = await request(`https://${shop}/admin/api/2024-10/customers/search.json?query=${encodeURIComponent(q)}&limit=1`, headers);
    if (res.status === 429) return { ordersCount: 0, throttled: true };
    if (res.status < 200 || res.status >= 300) continue;
    const customer = JSON.parse(res.text || '{}').customers?.[0];
    const n = Math.max(0, Number(customer?.orders_count) || 0);
    if (n > 0) return { ordersCount: n };
  }
  return { ordersCount: 0 };
}

/** One Shopify Admin order by id — used by Single Order Sync on the order page. */
async function pullOneOrder(creds, externalOrderId, opts = {}) {
  const ready = await ensureShopifyCreds(creds, { request: opts.tokenRequest, now: opts.now });
  const shop = shopOf(ready);
  const token = String(ready?.adminToken || '').trim();
  const id = String(externalOrderId || '').trim();
  if (!shop || !token) {
    const err = new Error('Shopify order was not synced. Shop URL and Admin API token are missing.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  if (!id) {
    const err = new Error('Shopify order was not synced. This OMS order has no Shopify order id.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  const request = gatedRequest(ready, opts.request, httpGet, { allowSandbox: true });
  const headers = { 'X-Shopify-Access-Token': token, Accept: 'application/json' };
  const res = await request(`https://${shop}/admin/api/2024-10/orders/${encodeURIComponent(id)}.json`, headers);
  if (res.status === 401 || res.status === 403) {
    const err = new Error('Shopify rejected the Admin API token. This order was not synced.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  if (res.status === 404) {
    const err = new Error('Shopify has no order with this id. This order was not synced.');
    err.statusCode = 404;
    err.terminal = true;
    throw err;
  }
  if (res.status < 200 || res.status >= 300) {
    const err = new Error(`Shopify order API returned ${res.status}. This order was not synced.`);
    err.statusCode = res.status === 429 ? 429 : 502;
    throw err;
  }
  const mapped = mapShopifyOrder(JSON.parse(res.text || '{}').order, ready);
  if (!mapped) {
    const err = new Error('Shopify returned this order without line items. Nothing was updated.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  return withLineProductPhotos(mapped, ready, request, headers);
}

/** Fill missing line photos from the Shopify product (custom / blank-SKU lines often have no line.image). */
async function withLineProductPhotos(mapped, creds, request, headers) {
  const shop = shopOf(creds);
  if (!shop || !mapped?.items?.length) return mapped;
  const need = [...new Set(mapped.items
    .filter((item) => !item.imageUrl && item.channelProductId)
    .map((item) => item.channelProductId))];
  if (!need.length) return mapped;
  const photos = new Map();
  for (const productId of need.slice(0, 10)) {
    try {
      const res = await request(
        `https://${shop}/admin/api/2024-10/products/${encodeURIComponent(productId)}.json?fields=id,image,images`,
        headers,
      );
      if (!res || res.status < 200 || res.status >= 300) continue;
      const product = JSON.parse(res.text || '{}').product || {};
      const src = String(product.image?.src || product.images?.[0]?.src || '').trim();
      if (src) photos.set(productId, src);
    } catch {
      /* keep going — photo is optional */
    }
  }
  if (!photos.size) return mapped;
  return {
    ...mapped,
    items: mapped.items.map((item) => (
      item.imageUrl || !item.channelProductId || !photos.has(item.channelProductId)
        ? item
        : { ...item, imageUrl: photos.get(item.channelProductId) }
    )),
  };
}

const ORDER_WEBHOOK_TOPICS = ['orders/create', 'orders/updated', 'orders/cancelled'];

/** Public HTTPS URL Shopify POSTs to — must be the API host, not the admin SPA. */
function shopifyWebhookAddress(opts = {}) {
  const base = String(
    opts.addressBase
    || process.env.PUBLIC_API_BASE_URL
    || process.env.SUPPORT_LIVE_API_URL
    || 'https://omskingapi.codersalpha.com/api/v1',
  ).trim().replace(/\/$/, '');
  return `${base}/integrations/shopify/webhook`;
}

/**
 * Register orders/create|updated|cancelled on the shop so OMSKing gets orders instantly
 * (Shipway-style). Polling remains a backup. Missing write_webhooks scope surfaces as created=[].
 */
async function ensureShopifyWebhooks(creds, opts = {}) {
  const ready = await ensureShopifyCreds(creds, { request: opts.tokenRequest, now: opts.now });
  const shop = shopOf(ready);
  const token = String(ready?.adminToken || '').trim();
  const address = shopifyWebhookAddress(opts);
  if (!shop || !token) {
    const err = new Error('Shopify webhooks were not registered. Shop URL and Admin API token are missing.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  if (!/^https:\/\//i.test(address) || /localhost|127\.0\.0\.1/i.test(address)) {
    const err = new Error('Shopify webhooks need a public https API URL (not localhost). Set PUBLIC_API_BASE_URL.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  const request = gatedRequest(ready, opts.request, httpCall, { allowSandbox: true });
  const headers = {
    'X-Shopify-Access-Token': token,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  const listed = await request('GET', `https://${shop}/admin/api/2024-10/webhooks.json?limit=250`, { headers });
  if (listed.status === 401 || listed.status === 403) {
    const err = new Error('Shopify rejected the Admin API token while listing webhooks. Orders stay on the pull schedule until webhooks are allowed.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  if (listed.status < 200 || listed.status >= 300) {
    const err = new Error(`Shopify webhooks list returned ${listed.status}.`);
    err.statusCode = listed.status === 429 ? 429 : 502;
    throw err;
  }
  const existing = JSON.parse(listed.text || '{}').webhooks || [];
  const have = new Set(
    existing
      .filter((row) => String(row.address || '').replace(/\/$/, '') === address.replace(/\/$/, ''))
      .map((row) => String(row.topic || '').toLowerCase()),
  );
  const created = [];
  const errors = [];
  for (const topic of ORDER_WEBHOOK_TOPICS) {
    if (have.has(topic)) continue;
    const res = await request('POST', `https://${shop}/admin/api/2024-10/webhooks.json`, {
      headers,
      body: { webhook: { topic, address, format: 'json' } },
    });
    if (res.status >= 200 && res.status < 300) {
      created.push(topic);
      continue;
    }
    errors.push(`${topic}:${res.status}`);
  }
  return {
    address,
    created,
    existing: ORDER_WEBHOOK_TOPICS.filter((topic) => have.has(topic)),
    errors,
  };
}

async function pullOrders(creds, opts = {}) {
  const ready = await ensureShopifyCreds(creds, { request: opts.tokenRequest, now: opts.now });
  const shop = shopOf(ready);
  const token = String(ready?.adminToken || '').trim();
  if (!shop || !token) {
    const err = new Error('Shopify orders were not pulled. Shop URL and Admin API token are missing, so the orders API was not called.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  const request = gatedRequest(ready, opts.request, httpGet, { allowSandbox: true });
  const sinceRaw = opts.from || ready?.importOrdersFrom;
  const since = sinceRaw ? new Date(sinceRaw) : new Date(Date.now() - 30 * 864e5);
  const created = Number.isNaN(since.getTime()) ? new Date(Date.now() - 30 * 864e5) : since;
  const headers = { 'X-Shopify-Access-Token': token, Accept: 'application/json' };
  const orders = [];
  // Prefer updated_at_min on Sync so new + recently changed orders arrive without paging 30 days.
  const useUpdated = Boolean(opts.from);
  const timeKey = useUpdated ? 'updated_at_min' : 'created_at_min';
  let url = `https://${shop}/admin/api/2024-10/orders.json?status=any&limit=250&${timeKey}=${encodeURIComponent(created.toISOString())}`;
  const maxPages = useUpdated ? 5 : 20;
  for (let page = 0; page < maxPages && url; page += 1) {
    const res = await request(url, headers);
    if (res.status === 401 || res.status === 403) {
      const err = new Error('Shopify rejected the Admin API token. Orders were not pulled.');
      err.statusCode = 400;
      err.terminal = true;
      throw err;
    }
    if (res.status < 200 || res.status >= 300) {
      const err = new Error(`Shopify orders API returned ${res.status}. Orders were not pulled.`);
      err.statusCode = res.status === 429 ? 429 : 502;
      // Stop the 1-minute scheduler from hammering Shopify after a throttle.
      if (res.status === 429) {
        const retryAfter = Number(res.headers?.['retry-after'] || res.headers?.['Retry-After'] || 0);
        err.delayMs = Math.max(15 * 60_000, (Number.isFinite(retryAfter) ? retryAfter : 0) * 1000);
        err.terminal = false;
      }
      throw err;
    }
    const body = JSON.parse(res.text || '{}');
    (body.orders || []).forEach((order) => {
      const mapped = mapShopifyOrder(order, ready);
      if (mapped) orders.push(mapped);
    });
    url = nextPage(res.headers?.link || res.headers?.Link);
  }
  return orders;
}

function returnRowsFromOrders(orders) {
  const rows = [];
  for (const order of orders || []) {
    const externalOrderId = String(order?.id || '').trim();
    if (!externalOrderId) continue;
    const orderNo = `SHP-${externalOrderId}`;
    const refunds = Array.isArray(order.refunds) && order.refunds.length ? order.refunds : [null];
    for (const refund of refunds) {
      if (refund && !refund.refund_line_items?.length) continue;
      const lines = refund?.refund_line_items?.length
        ? refund.refund_line_items
        : (order.line_items || []).map((item) => ({ quantity: item.quantity, line_item: item }));
      rows.push({
        returnNo: `SHP-RET-${refund?.id || externalOrderId}`,
        orderNo,
        externalOrderId,
        channel: 'Shopify',
        reason: String(refund?.note || order.cancel_reason || 'Customer return'),
        items: lines.map((line) => ({
          sku: String(line.line_item?.sku || line.sku || ''),
          qty: Number(line.quantity) || 1,
          name: String(line.line_item?.title || line.title || ''),
        })).filter((item) => item.sku),
      });
    }
  }
  return rows;
}

async function pullReturns(creds, opts = {}) {
  const ready = await ensureShopifyCreds(creds, { request: opts.tokenRequest, now: opts.now });
  const shop = shopOf(ready);
  const token = String(ready?.adminToken || '').trim();
  if (!shop || !token) {
    const err = new Error('Shopify returns were not pulled. Shop URL and Admin API token are missing, so the orders API was not called.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  const request = gatedRequest(ready, opts.request, httpGet, { allowSandbox: true });
  const since = ready?.importOrdersFrom ? new Date(ready.importOrdersFrom) : new Date(Date.now() - 30 * 864e5);
  const updated = Number.isNaN(since.getTime()) ? new Date(Date.now() - 30 * 864e5) : since;
  const headers = { 'X-Shopify-Access-Token': token, Accept: 'application/json' };
  const orders = [];
  let url = `https://${shop}/admin/api/2024-10/orders.json?status=any&financial_status=refunded,partially_refunded&limit=50&updated_at_min=${encodeURIComponent(updated.toISOString())}`;
  for (let page = 0; page < 5 && url; page += 1) {
    const res = await request(url, headers);
    if (res.status === 401 || res.status === 403) {
      const err = new Error('Shopify rejected the Admin API token. Returns were not pulled.');
      err.statusCode = 400;
      err.terminal = true;
      throw err;
    }
    if (res.status < 200 || res.status >= 300) {
      const err = new Error(`Shopify returns API returned ${res.status}. Returns were not pulled.`);
      err.statusCode = 502;
      throw err;
    }
    const body = JSON.parse(res.text || '{}');
    orders.push(...(body.orders || []));
    url = nextPage(res.headers?.link || res.headers?.Link);
  }
  return returnRowsFromOrders(orders);
}

module.exports = {
  channel: 'shopify',
  secretOf,
  shopOf,
  hasShopifyAuth,
  ensureShopifyCreds,
  verify,
  eventId,
  shopHint,
  topicOf,
  listProductVendors,
  variantRows,
  pullCatalog,
  pullProducts: (creds, opts) => pullCatalog(creds, opts).then((result) => result.rows),
  mapShopifyOrder,
  shopifyLineSku,
  customSkuFromTitle,
  customerOrderCount,
  pullOneOrder,
  pullOrders,
  pullReturns,
  returnRowsFromOrders,
  pushInventory,
  adjustInventory,
  readLocationAvailable,
  readVariantCost,
  pushVariantCost,
  pushVariantHsn,
  pullLocationOnHand,
  fulfillOrder,
  restOrderId,
  cancelFulfillment,
  cancelOrderFulfillments,
  updateOrderAddress,
  shopifyWebhookAddress,
  ensureShopifyWebhooks,
  ORDER_WEBHOOK_TOPICS,
  listAccessScopes,
  hasMerchantManagedFulfillmentScopes,
  checkFulfillmentScopes,
  MERCHANT_FO_SCOPE_HINT,
};
