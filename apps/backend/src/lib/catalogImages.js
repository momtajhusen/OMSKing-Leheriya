const Product = require('../models/Product');
const MasterSku = require('../models/MasterSku');
const SkuMapping = require('../models/SkuMapping');

function isPlaceholder(url) {
  return /example\.com|picsum\.photos|via\.placeholder\.com|placehold\.co|placeholder\.com|dummyimage\.com|placekitten\.com|loremflickr\.com/i.test(url);
}

function firstImage(images) {
  if (!Array.isArray(images)) return '';
  for (const item of images) {
    if (typeof item !== 'string') continue;
    const url = item.trim();
    if (!url || isPlaceholder(url)) continue;
    if (/^https?:\/\//i.test(url) || url.startsWith('/uploads/')) return url;
  }
  return '';
}

function remember(bySku, key, url) {
  const norm = String(key || '').trim().toLowerCase();
  if (norm && url && !bySku.has(norm)) bySku.set(norm, url);
}

/** Exact SKU, then the same code without a leading M or A (Myntra/Amazon seller prefix). */
function imageForSku(bySku, sku) {
  const key = String(sku || '').trim().toLowerCase();
  if (!key || !bySku) return '';
  if (bySku.has(key)) return bySku.get(key) || '';
  if (key.length > 4 && /^[ma]/.test(key) && bySku.has(key.slice(1))) return bySku.get(key.slice(1)) || '';
  return '';
}

function expandKeys(keys) {
  const out = new Set();
  (keys || []).forEach((raw) => {
    const key = String(raw || '').trim();
    if (!key || key.startsWith('id:')) return;
    out.add(key);
    if (key.length > 4 && /^[ma]/i.test(key)) out.add(key.slice(1));
  });
  return [...out];
}

function titleKey(value) {
  return String(value || '').split(' / ')[0].trim();
}

function indexImages(products, masters, mappings) {
  const byProduct = new Map();
  const bySku = new Map();
  products.forEach((product) => {
    const url = firstImage(product.images);
    if (url) byProduct.set(String(product._id), url);
  });
  const variantPhoto = new Map();
  const sorted = [...mappings]
    .sort((a, b) => Number(b.channel === 'shopify') - Number(a.channel === 'shopify'));
  sorted.forEach((mapping) => {
    const url = firstImage([mapping.imageUrl]);
    if (!url) return;
    remember(bySku, mapping.channelSkuCode, url);
    remember(bySku, mapping.channelVariantId, url);
    remember(bySku, mapping.channelTitle, url);
    remember(bySku, titleKey(mapping.channelTitle), url);
    const sku = String(mapping.channelSkuCode || '').trim().toLowerCase();
    const title = titleKey(mapping.channelTitle).toLowerCase();
    if (sku && title) remember(bySku, `share:${sku}:${title}`, url);
    const master = String(mapping.masterSkuId || '');
    if (master && !variantPhoto.has(master)) variantPhoto.set(master, url);
  });
  // Product photo is only a fallback. Many saved product images belong to another
  // listing, and writing them first made a shared title paint the wrong order photo.
  products.forEach((product) => {
    const url = firstImage(product.images);
    if (url && product.name) remember(bySku, product.name, url);
  });
  const urlForMaster = new Map();
  masters.forEach((master) => {
    const url = variantPhoto.get(String(master._id)) || byProduct.get(String(master.productId));
    if (!url) return;
    urlForMaster.set(String(master._id), url);
    remember(bySku, master.code, url);
    remember(bySku, master.name, url);
    bySku.set(`id:${master._id}`, url);
  });
  mappings.forEach((mapping) => {
    const url = urlForMaster.get(String(mapping.masterSkuId));
    if (!url) return;
    remember(bySku, mapping.channelSkuCode, url);
    remember(bySku, mapping.channelVariantId, url);
    remember(bySku, mapping.channelTitle, url);
    remember(bySku, titleKey(mapping.channelTitle), url);
    const sku = String(mapping.channelSkuCode || '').trim().toLowerCase();
    const title = titleKey(mapping.channelTitle).toLowerCase();
    if (sku && title) remember(bySku, `share:${sku}:${title}`, url);
  });
  // Same SKU on Shopify and Amazon is one product with two channel photos.
  // It is ambiguous only when that SKU is mapped to more than one master.
  const mastersBySku = new Map();
  mappings.forEach((mapping) => {
    const sku = String(mapping.channelSkuCode || '').trim().toLowerCase();
    const master = String(mapping.masterSkuId || '');
    if (!sku || !master) return;
    if (!mastersBySku.has(sku)) mastersBySku.set(sku, new Set());
    mastersBySku.get(sku).add(master);
  });
  mastersBySku.forEach((ids, sku) => {
    if (ids.size > 1) bySku.set(`ambiguous:${sku}`, '1');
  });
  return bySku;
}

async function imagesForCatalog(tenantId) {
  const [products, masters, mappings] = await Promise.all([
    Product.find({ tenantId }).select('images name').setOptions({ skipTenantFilter: true }).lean(),
    MasterSku.find({ tenantId }).select('code name productId').setOptions({ skipTenantFilter: true }).lean(),
    SkuMapping.find({ tenantId, masterSkuId: { $ne: null } })
      .select('channel channelSkuCode channelVariantId channelTitle masterSkuId imageUrl')
      .setOptions({ skipTenantFilter: true })
      .lean(),
  ]);
  return indexImages(products, masters, mappings);
}

async function imagesForKeys(tenantId, keys) {
  const wanted = expandKeys(keys);
  if (!wanted.length) return new Map();
  const codes = [...new Set(wanted.map((key) => key.toUpperCase()))];
  const norms = [...new Set(wanted.map((key) => key.toUpperCase().replace(/\s+/g, '')))];
  const titles = [...new Set(wanted.map((key) => String(key || '').trim()).filter((key) => key.length >= 4))];
  const mappings = await SkuMapping.find({
    tenantId,
    masterSkuId: { $ne: null },
    $or: [
      { channelSkuCodeNorm: { $in: norms } },
      { channelVariantId: { $in: wanted } },
      ...(titles.length ? [{ channelTitle: { $in: titles } }] : []),
    ],
  }).select('channel channelSkuCode channelVariantId channelTitle masterSkuId imageUrl').setOptions({ skipTenantFilter: true }).lean();
  const masterIds = mappings.map((row) => row.masterSkuId).filter(Boolean);
  const masters = await MasterSku.find({
    tenantId,
    $or: [
      { code: { $in: codes } },
      ...(titles.length ? [{ name: { $in: titles } }] : []),
      ...(masterIds.length ? [{ _id: { $in: masterIds } }] : []),
    ],
  }).select('code name productId').setOptions({ skipTenantFilter: true }).lean();
  const productIds = [...new Set(masters.map((row) => String(row.productId || '')).filter(Boolean))];
  const productOr = [
    ...(productIds.length ? [{ _id: { $in: productIds } }] : []),
    ...(titles.length ? [{ name: { $in: titles } }] : []),
  ];
  const products = productOr.length
    ? await Product.find({ tenantId, $or: productOr }).select('images name').setOptions({ skipTenantFilter: true }).lean()
    : [];
  return indexImages(products, masters, mappings);
}

async function imagesBySku(tenantId, keys) {
  if (Array.isArray(keys)) return imagesForKeys(tenantId, keys);
  return imagesForCatalog(tenantId);
}

function withImage(row, bySku) {
  if (!row) return row;
  // Catalog SKU / master photo wins over a stamped line photo so a shared parent
  // image does not stick. Never look up by product title when the line has a real SKU —
  // that overwrites Lehslub17 / leh6linen with the first variant of the same name.
  const sku = row.sku || row.code;
  const skuKey = String(sku || '').trim().toLowerCase();
  const lineTitle = titleKey(row.name || row.title || row.channelTitle);
  if (skuKey && bySku.get(`ambiguous:${skuKey}`)) {
    const byVariant = row.channelVariantId ? imageForSku(bySku, row.channelVariantId) : '';
    if (byVariant) return { ...row, imageUrl: byVariant };
    const byMaster = row.masterSkuId ? (bySku.get(`id:${row.masterSkuId}`) || '') : '';
    if (byMaster) return { ...row, imageUrl: byMaster };
    const byShare = lineTitle ? (bySku.get(`share:${skuKey}:${lineTitle.toLowerCase()}`) || '') : '';
    if (byShare) return { ...row, imageUrl: byShare };
    const byTitle = imageForSku(bySku, lineTitle);
    if (byTitle) return { ...row, imageUrl: byTitle };
  }
  const byVariant = row.channelVariantId ? imageForSku(bySku, row.channelVariantId) : '';
  if (byVariant) return { ...row, imageUrl: byVariant };
  const byCode = imageForSku(bySku, sku);
  const byMaster = row.masterSkuId ? (bySku.get(`id:${row.masterSkuId}`) || '') : '';
  if (byCode || byMaster) return { ...row, imageUrl: firstImage([byCode, byMaster]) };
  const stamped = firstImage([row.imageUrl]);
  if (stamped) return row;
  const looseSku = !sku || /^(LINE-|CUSTOM-|NO-SKU)/i.test(String(sku));
  if (looseSku) {
    const byTitle = imageForSku(bySku, row.name || row.title || row.channelTitle);
    if (byTitle) return { ...row, imageUrl: byTitle };
  }
  if (row.imageUrl) return { ...row, imageUrl: '' };
  return row;
}

function paintOrder(order, bySku) {
  if (!order || !bySku?.size) return order;
  return {
    ...order,
    items: (order.items || []).map((item) => withImage(item, bySku)),
    subOrders: (order.subOrders || []).map((sub) => withImage(sub, bySku)),
    channelLines: (order.channelLines || []).map((line) => withImage(line, bySku)),
  };
}

module.exports = { firstImage, imageForSku, imagesBySku, withImage, paintOrder };
