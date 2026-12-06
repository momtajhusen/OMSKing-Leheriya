const Tenant = require('../models/Tenant');
const MasterSku = require('../models/MasterSku');
const { HttpError } = require('../utils/httpError');

function slugPart(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 12)
    .replace(/-+$/g, '');
}

/** Long title slug for stable CUSTOM-* channel codes (Shopify draft/custom lines). */
function titleSlug(value, max = 48) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
}

function customSkuFromTitle(title) {
  const slug = titleSlug(title);
  return slug ? `CUSTOM-${slug}` : '';
}

function isEphemeralChannelSku(sku) {
  return /^(LINE|CUSTOM|VAR|PROD)-/i.test(String(sku || '').trim());
}

/** Prefer real variant/product id; else title key so LINE-* orders share one mapping. */
function stableChannelVariantId(item = {}) {
  const variant = String(item.channelVariantId || '').trim();
  if (variant) return variant;
  const product = String(item.channelProductId || '').trim();
  if (product) return `prod:${product}`;
  const slug = titleSlug(item.name || item.title || item.channelTitle);
  if (slug) return `title:${slug}`;
  return String(item.sku || '').trim();
}

function stableChannelSkuCode(item = {}) {
  const sku = String(item.sku || '').trim();
  if (sku && !/^LINE-/i.test(sku)) return sku;
  const custom = customSkuFromTitle(item.name || item.title || item.channelTitle);
  return custom || sku;
}

function attrsToParts(attrs = {}) {
  const obj = attrs instanceof Map ? Object.fromEntries(attrs) : attrs;
  return ['color', 'size', 'design', 'fabric']
    .map((key) => slugPart(obj[key]))
    .filter(Boolean);
}

async function skuPrefix(tenantId) {
  const tenant = await Tenant.findById(tenantId);
  const raw = tenant?.settings?.skuPrefix || tenant?.slug || 'OMS';
  return slugPart(raw).slice(0, 4) || 'OMS';
}

async function generateMasterCode(tenantId, { productName, variantAttributes, requested } = {}) {
  if (requested) {
    const code = normalizeSkuCode(requested).slice(0, 64);
    if (!code) throw new HttpError(400, 'Master SKU code is empty');
    const clash = await MasterSku.findOne({ tenantId, code }).setOptions({ skipTenantFilter: true });
    if (clash) throw new HttpError(409, `Master SKU ${code} already exists`);
    return code;
  }
  const prefix = await skuPrefix(tenantId);
  const namePart = slugPart(productName).slice(0, 10) || 'SKU';
  const extra = attrsToParts(variantAttributes).join('-');
  let base = [prefix, namePart, extra].filter(Boolean).join('-');
  let code = base;
  let n = 2;
  while (await MasterSku.findOne({ tenantId, code }).setOptions({ skipTenantFilter: true })) {
    code = `${base}-${n}`;
    n += 1;
  }
  return code;
}

function normalizeSkuCode(value) {
  return String(value || '').trim().toUpperCase().replace(/\s+/g, '');
}

/** Exact normalized code, then without a leading M/A (Myntra/Amazon seller prefix). */
function channelSkuMatchCodes(value) {
  const norm = normalizeSkuCode(value);
  if (!norm) return [];
  const codes = [norm];
  if (norm.length > 4 && /^[MA]/.test(norm)) {
    const stripped = norm.slice(1);
    if (stripped) codes.push(stripped);
  }
  return codes;
}

function normalizeBarcode(value) {
  return String(value || '').trim();
}

function normalizeChannel(value) {
  return String(value || '').trim().toLowerCase();
}

function assertHsnCode(value) {
  const hsn = String(value == null ? '' : value).trim();
  if (!hsn) return '';
  if (!/^\d{4,8}$/.test(hsn)) throw new HttpError(400, 'HSN must be 4–8 digits');
  return hsn;
}

module.exports = {
  generateMasterCode,
  normalizeSkuCode,
  channelSkuMatchCodes,
  normalizeBarcode,
  normalizeChannel,
  slugPart,
  titleSlug,
  customSkuFromTitle,
  isEphemeralChannelSku,
  stableChannelVariantId,
  stableChannelSkuCode,
  assertHsnCode,
};
