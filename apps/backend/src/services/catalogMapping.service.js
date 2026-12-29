const Product = require('../models/Product');
const MasterSku = require('../models/MasterSku');
const SkuMapping = require('../models/SkuMapping');
const { HttpError } = require('../utils/httpError');
const { firstImage } = require('../lib/catalogImages');
const {
  generateMasterCode,
  normalizeSkuCode,
  channelSkuMatchCodes,
  normalizeBarcode,
  normalizeChannel,
  isEphemeralChannelSku,
  stableChannelVariantId,
  stableChannelSkuCode,
} = require('./skuIdentity.service');

const IMPORT_ORDER = ['shopify', 'myntra', 'amazon'];

async function shopifyOwnsCatalog(tenantId) {
  const ChannelConnection = require('../models/ChannelConnection');
  const shopify = await ChannelConnection.findOne({ tenantId, channel: 'shopify' }).setOptions({ skipTenantFilter: true });
  if (shopify?.status === 'connected') return true;
  const listings = await SkuMapping.countDocuments({
    tenantId,
    channel: 'shopify',
    masterSkuId: { $ne: null },
  }).setOptions({ skipTenantFilter: true });
  return listings > 0;
}

function attrsObject(mapLike) {
  if (!mapLike) return {};
  if (mapLike instanceof Map) return Object.fromEntries(mapLike);
  if (typeof mapLike.toObject === 'function') return mapLike.toObject();
  return { ...mapLike };
}

function variantPhoto(mappings) {
  const ordered = [...mappings].sort((a, b) => Number(b.channel === 'shopify') - Number(a.channel === 'shopify'));
  return firstImage(ordered.map((m) => m.imageUrl));
}

function mapMaster(row, mappings = []) {
  return {
    id: String(row._id),
    productId: row.productId ? String(row.productId._id || row.productId) : null,
    productName: row.productId?.name || row.name,
    imageUrl: variantPhoto(mappings) || firstImage(row.productId?.images),
    code: row.code,
    name: row.name,
    variantAttributes: attrsObject(row.variantAttributes),
    barcode: row.barcode || '',
    costPrice: row.costPrice,
    mrp: row.mrp,
    sellingPrice: row.sellingPrice,
    weightKg: row.weightKg || 0,
    dimensionsCm: {
      l: row.dimensionsCm?.l || 0,
      w: row.dimensionsCm?.w || 0,
      h: row.dimensionsCm?.h || 0,
    },
    hsnCode: row.hsnCode || row.productId?.hsnCode || '',
    gstRatePercent: row.gstRatePercent ?? row.productId?.gstRatePercent ?? null,
    status: row.status,
    codeLocked: row.codeLocked,
    channelMappings: mappings.map((m) => ({
      id: String(m._id),
      channel: m.channel,
      channelSku: m.channelSkuCode,
      status: m.syncStatus,
    })),
    createdAt: row.createdAt,
  };
}

function mapProduct(row, variants = [], mappingsByMaster = {}) {
  return {
    id: String(row._id),
    name: row.name,
    description: row.description,
    brand: row.brand,
    category: row.category,
    hsnCode: row.hsnCode,
    gstRatePercent: row.gstRatePercent,
    images: row.images,
    status: row.status,
    tags: row.tags,
    variantCount: variants.length,
    variants: variants.map((v) => mapMaster(v, mappingsByMaster[String(v._id)] || [])),
    createdAt: row.createdAt,
  };
}

function mapMapping(row) {
  const master = row.masterSkuId && row.masterSkuId.code ? row.masterSkuId : null;
  return {
    id: String(row._id),
    masterSkuId: row.masterSkuId ? String(row.masterSkuId._id || row.masterSkuId) : null,
    masterSku: master?.code || null,
    masterBarcode: master?.barcode || row.barcode || '',
    productName: master?.name || row.channelTitle,
    imageUrl: firstImage([row.imageUrl]) || firstImage(master?.productId?.images),
    channel: row.channel,
    channelSku: row.channelSkuCode,
    channelProductId: row.channelProductId,
    channelVariantId: row.channelVariantId,
    channelTitle: row.channelTitle,
    barcode: row.barcode || '',
    status: row.syncStatus,
    lastSync: row.lastSyncedAt,
    error: row.lastSyncError || '',
    isActive: row.isActive,
  };
}

function productTitleOf(value) {
  return String(value || '').split(' / ')[0].replace(/\s+/g, ' ').trim().toLowerCase();
}

function titlesAgree(left, right) {
  const a = productTitleOf(left);
  const b = productTitleOf(right);
  if (!a || !b) return true;
  return a === b || a.startsWith(b) || b.startsWith(a);
}

function itemMatchesMapping(item, { match, title, variantKey, stableSku }) {
  const sku = String(item?.sku || '');
  const itemTitle = String(item?.name || item?.title || '').trim();
  if (match && match.test(sku) && titlesAgree(itemTitle, title)) return true;
  if (stableSku && normalizeSkuCode(sku) === normalizeSkuCode(stableSku) && titlesAgree(itemTitle, title)) return true;
  if (variantKey && String(item?.channelVariantId || '').trim() === variantKey) return true;
  if (title && itemTitle && itemTitle === title && isEphemeralChannelSku(sku)) return true;
  return false;
}

async function linkOpenOrders(tenantId, mapping) {
  if (!mapping?.masterSkuId) return;
  const sku = String(mapping.channelSkuCode || '').trim();
  const title = String(mapping.channelTitle || '').trim();
  const variantKey = String(mapping.channelVariantId || '').trim();
  if (!sku && !title && !variantKey) return;
  const Order = require('../models/Order');
  const match = sku ? new RegExp(`^${sku.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') : null;
  const or = [];
  if (match) {
    or.push({ 'items.sku': match }, { 'subOrders.sku': match }, { 'channelLines.sku': match });
  }
  if (variantKey) {
    or.push({ 'items.channelVariantId': variantKey });
  }
  if (title) {
    or.push(
      { 'items.name': title, 'items.sku': { $regex: /^(LINE|CUSTOM)-/i } },
      { 'subOrders.title': title, 'subOrders.sku': { $regex: /^(LINE|CUSTOM)-/i } },
    );
  }
  if (!or.length) return;
  const orders = await Order.find({ tenantId, $or: or }).setOptions({ skipTenantFilter: true });
  const channel = String(mapping.channel || '').toLowerCase();
  const stableSku = stableChannelSkuCode({ sku, name: title, channelTitle: title });
  const { syncOrderReservations } = require('./orderReserve.service');
  for (const order of orders) {
    if (channel && String(order.channel || '').toLowerCase() !== channel) continue;
    let changed = false;
    const keys = { match, title, variantKey, stableSku };
    (order.items || []).forEach((item) => {
      if (!itemMatchesMapping(item, keys)) return;
      if (!item.masterSkuId || String(item.masterSkuId) !== String(mapping.masterSkuId)) {
        item.masterSkuId = mapping.masterSkuId;
        changed = true;
      }
      if (!item.skuMappingId && mapping._id) {
        item.skuMappingId = mapping._id;
        changed = true;
      }
      if (stableSku && /^LINE-/i.test(item.sku || '')) {
        item.sku = stableSku;
        changed = true;
      }
      if (variantKey && !item.channelVariantId) {
        item.channelVariantId = variantKey;
        changed = true;
      }
    });
    (order.subOrders || []).forEach((sub) => {
      if (!itemMatchesMapping(sub, keys)) return;
      if (!sub.masterSkuId || String(sub.masterSkuId) !== String(mapping.masterSkuId)) {
        sub.masterSkuId = mapping.masterSkuId;
        changed = true;
      }
      if (stableSku && /^LINE-/i.test(sub.sku || '')) {
        sub.sku = stableSku;
        changed = true;
      }
    });
    if (!changed) continue;
    order.markModified('items');
    order.markModified('subOrders');
    await syncOrderReservations(tenantId, order);
    await order.save();
  }
}

async function rememberBarcode(master, barcode) {
  const bar = normalizeBarcode(barcode);
  if (!master || !bar || master.barcode) return master;
  master.barcode = bar;
  await master.save();
  return master;
}

async function masterFitsListing(tenantId, master, listing = {}) {
  if (!master) return false;
  const channel = listing.channel ? normalizeChannel(listing.channel) : '';
  if (!channel) return true;
  const siblings = await SkuMapping.find({
    tenantId,
    masterSkuId: master._id,
    channel,
    isActive: { $ne: false },
  }).select('channelProductId channelTitle').setOptions({ skipTenantFilter: true }).lean();
  if (!siblings.length) return true;
  const productId = String(listing.channelProductId || '').trim();
  const title = listing.channelTitle || listing.title || '';
  return siblings.some((row) => {
    const otherId = String(row.channelProductId || '').trim();
    if (productId && otherId) return productId === otherId;
    return titlesAgree(title, row.channelTitle);
  });
}

async function findAutoMaster(tenantId, listing = {}) {
  const { channelSkuCode, barcode } = listing;
  const codes = channelSkuMatchCodes(channelSkuCode);
  if (codes.length) {
    const hits = await SkuMapping.find({
      tenantId,
      channelSkuCodeNorm: { $in: codes },
      masterSkuId: { $ne: null },
      isActive: true,
    }).setOptions({ skipTenantFilter: true });
    for (const hit of hits) {
      const master = await MasterSku.findById(hit.masterSkuId).setOptions({ skipTenantFilter: true });
      if (master && await masterFitsListing(tenantId, master, listing)) return master;
    }
    if (!hits.length) {
      const byCode = await MasterSku.findOne({ tenantId, code: { $in: codes }, status: 'active' }).setOptions({ skipTenantFilter: true });
      if (byCode && await masterFitsListing(tenantId, byCode, listing)) return byCode;
    }
  }
  const bar = normalizeBarcode(barcode);
  if (bar) {
    const byBar = await MasterSku.findOne({ tenantId, barcode: bar, status: 'active' }).setOptions({ skipTenantFilter: true });
    if (byBar && await masterFitsListing(tenantId, byBar, listing)) return byBar;
  }
  return null;
}

async function uniqueMasterCode(tenantId, preferred) {
  const base = normalizeSkuCode(preferred).slice(0, 56) || 'SKU';
  const taken = (code) => MasterSku.findOne({ tenantId, code }).setOptions({ skipTenantFilter: true }).select('_id').lean();
  if (!(await taken(base))) return base;
  for (let n = 2; n < 200; n += 1) {
    const code = `${base}-${n}`;
    if (!(await taken(code))) return code;
  }
  throw new HttpError(409, `Master SKU ${base} already exists`);
}

function listingExtras(row) {
  return {
    name: row.productName || row.channelTitle || row.title || '',
    brand: row.vendor || row.brand || '',
    category: row.category || '',
    hsnCode: row.hsnCode || row.hsn || '',
    gstRatePercent: row.gstRatePercent != null && row.gstRatePercent !== '' ? Number(row.gstRatePercent) : undefined,
    variantAttributes: {
      ...(row.color ? { color: row.color } : {}),
      ...(row.size ? { size: row.size } : {}),
      ...(row.fabric ? { fabric: row.fabric } : {}),
    },
    barcode: row.barcode,
    image: row.image || row.imageUrl || '',
    productImage: row.productImage || '',
    sellingPrice: row.price != null && row.price !== '' ? Number(row.price) : undefined,
    mrp: row.mrp != null && row.mrp !== '' ? Number(row.mrp) : undefined,
  };
}

async function ingestListing(tenantId, userId, row, options = {}) {
  const channel = normalizeChannel(row.channel);
  const { isKnownChannel } = require('../channels/registry');
  if (channel !== 'custom' && !isKnownChannel(channel)) {
    throw new HttpError(400, `Unknown channel: ${row.channel}`);
  }
  const channelSkuCode = String(row.channelSkuCode || row.sku || '').trim();
  if (!channelSkuCode) throw new HttpError(400, 'channelSkuCode is required');
  const channelVariantId = String(row.channelVariantId || channelSkuCode).trim();
  const channelSkuCodeNorm = normalizeSkuCode(channelSkuCode);
  const createMaster = options.createMaster === true;

  const existing = await SkuMapping.findOne({ tenantId, channel, channelVariantId }).setOptions({ skipTenantFilter: true });
  if (existing) {
    if (row.channelTitle || row.title) existing.channelTitle = String(row.channelTitle || row.title);
    if (row.channelProductId) existing.channelProductId = String(row.channelProductId);
    if (row.price != null && row.price !== '') existing.channelSellingPrice = Number(row.price);
    if (row.barcode) existing.barcode = normalizeBarcode(row.barcode);
    if (!existing.channelSkuCodeNorm) existing.channelSkuCodeNorm = channelSkuCodeNorm;
    const photo = firstImage([row.image || row.imageUrl]);
    if (photo) existing.imageUrl = photo;
    let master = null;
    if (existing.masterSkuId) {
      master = await MasterSku.findById(existing.masterSkuId).setOptions({ skipTenantFilter: true });
      if (master) await rememberBarcode(master, row.barcode);
      if (master?.productId && channel === 'shopify') {
        const product = await Product.findOne({ _id: master.productId, tenantId }).setOptions({ skipTenantFilter: true });
        await rememberShopifyFields(product, listingExtras(row));
      }
      await existing.save();
      await linkOpenOrders(tenantId, existing);
      return { action: 'exists', mapping: existing, master };
    }
    // Listing arrived before Master SKU existed (or was unmapped by hand) —
    // rematch on every re-pull so same-code Amazon rows do not stay Unmapped.
    const auto = await findAutoMaster(tenantId, {
      channel,
      channelSkuCode: existing.channelSkuCode || channelSkuCode,
      channelProductId: existing.channelProductId || row.channelProductId,
      channelTitle: existing.channelTitle || row.channelTitle || row.title,
      barcode: existing.barcode || row.barcode,
    });
    if (auto) {
      existing.masterSkuId = auto._id;
      existing.syncStatus = 'synced';
      existing.lastSyncedAt = new Date();
      existing.lastSyncError = '';
      existing.updatedBy = userId;
      await existing.save();
      if (!auto.codeLocked) {
        auto.codeLocked = true;
        await auto.save();
      }
      await rememberBarcode(auto, row.barcode);
      await linkOpenOrders(tenantId, existing);
      return { action: 'auto-mapped', mapping: existing, master: auto };
    }
    await existing.save();
    return { action: 'exists', mapping: existing, master: null };
  }

  const auto = await findAutoMaster(tenantId, {
    channel,
    channelSkuCode,
    channelProductId: row.channelProductId,
    channelTitle: row.channelTitle || row.title,
    barcode: row.barcode,
  });
  const mapping = await SkuMapping.create({
    tenantId,
    masterSkuId: auto?._id || null,
    channel,
    channelProductId: String(row.channelProductId || ''),
    channelVariantId,
    channelSkuCode,
    channelSkuCodeNorm,
    channelTitle: String(row.channelTitle || row.title || ''),
    channelSellingPrice: row.price != null && row.price !== '' ? Number(row.price) : null,
    barcode: normalizeBarcode(row.barcode),
    imageUrl: firstImage([row.image || row.imageUrl]),
    syncStatus: auto ? 'synced' : 'unmapped',
    lastSyncedAt: auto ? new Date() : undefined,
    lastSyncError: '',
    createdBy: userId,
  });
  if (auto && !auto.codeLocked) {
    auto.codeLocked = true;
    await auto.save();
  }
  if (auto) await rememberBarcode(auto, row.barcode);
  if (!auto && createMaster) {
    const created = await createMasterForListing(tenantId, userId, mapping, listingExtras(row));
    await linkOpenOrders(tenantId, created.mapping);
    return { action: 'created', mapping: created.mapping, master: created.master };
  }
  if (mapping.masterSkuId) await linkOpenOrders(tenantId, mapping);
  return { action: auto ? 'auto-mapped' : 'unmapped', mapping, master: auto || null };
}

async function findOrCreateProduct(tenantId, userId, mapping, extras = {}) {
  const refresh = (product) => (mapping.channel === 'shopify' ? rememberShopifyFields(product, extras) : product);
  if (mapping.channelProductId) {
    const sibling = await SkuMapping.findOne({
      tenantId,
      channel: mapping.channel,
      channelProductId: mapping.channelProductId,
      masterSkuId: { $ne: null },
      _id: { $ne: mapping._id },
    }).setOptions({ skipTenantFilter: true });
    if (sibling?.masterSkuId) {
      const siblingMaster = await MasterSku.findById(sibling.masterSkuId).setOptions({ skipTenantFilter: true });
      if (siblingMaster?.productId) {
        const shared = await Product.findById(siblingMaster.productId).setOptions({ skipTenantFilter: true });
        if (shared) return rememberImage(await refresh(shared), extras.image);
      }
    }
  }
  // Never reuse a Product by title alone — many Banarasi / dupatta listings share
  // the same title, and that stuck one photo (often the wrong one) on every SKU.
  // Sibling Shopify variants still share via channelProductId above.
  const name = extras.name || mapping.channelTitle || mapping.channelSkuCode;
  const image = firstImage([extras.image]);
  return Product.create({
    tenantId,
    name,
    brand: extras.brand || '',
    category: extras.category || '',
    hsnCode: extras.hsnCode || '',
    gstRatePercent: extras.gstRatePercent ?? 5,
    images: image ? [image] : [],
    status: 'active',
    createdBy: userId,
  });
}

async function rememberShopifyFields(product, extras = {}) {
  if (!product) return product;
  let changed = false;
  [['brand', extras.brand], ['category', extras.category], ['hsnCode', extras.hsnCode]].forEach(([field, value]) => {
    const next = String(value || '').trim();
    if (next && product[field] !== next) {
      product[field] = next;
      changed = true;
    }
  });
  const photo = firstImage([extras.productImage]);
  const current = firstImage(product.images);
  if (photo && current !== photo && !current.startsWith('/uploads/')) {
    product.images = [photo, ...(product.images || []).filter((url) => url !== current && url !== photo)];
    changed = true;
  }
  if (changed) await product.save();
  return product;
}

async function rememberImage(product, image) {
  const url = firstImage([image]);
  if (!product || !url || firstImage(product.images)) return product;
  product.images = [url];
  await product.save();
  return product;
}

async function createMasterForListing(tenantId, userId, mapping, extras = {}) {
  if (mapping.masterSkuId) throw new HttpError(400, 'Listing is already mapped');
  const product = await findOrCreateProduct(tenantId, userId, mapping, extras);
  const attrs = extras.variantAttributes || {};
  const requested = extras.code === null ? undefined : (extras.code || mapping.channelSkuCode);
  let code = await generateMasterCode(tenantId, {
    productName: product.name,
    variantAttributes: attrs,
    requested,
  }).catch(async (err) => {
    if (err.statusCode !== 409 || !requested) throw err;
    return uniqueMasterCode(tenantId, requested);
  });
  const master = await MasterSku.create({
    tenantId,
    productId: product._id,
    code,
    name: extras.variantName || `${product.name}`,
    variantAttributes: attrs,
    barcode: extras.barcode || mapping.barcode || '',
    sellingPrice: mapping.channelSellingPrice || extras.sellingPrice || 0,
    mrp: extras.mrp || mapping.channelSellingPrice || 0,
    hsnCode: extras.hsnCode || product.hsnCode || '',
    gstRatePercent: extras.gstRatePercent ?? product.gstRatePercent ?? null,
    status: 'active',
    codeLocked: true,
    createdBy: userId,
  });
  mapping.masterSkuId = master._id;
  mapping.syncStatus = 'synced';
  mapping.lastSyncedAt = new Date();
  mapping.lastSyncError = '';
  mapping.updatedBy = userId;
  await mapping.save();
  if (extras.linkOrders !== false) await linkOpenOrders(tenantId, mapping);
  return { product, master, mapping };
}

async function attachMappingToCode(tenantId, userId, mapping, masterCode) {
  const master = await MasterSku.findOne({ tenantId, code: normalizeSkuCode(masterCode) }).setOptions({ skipTenantFilter: true });
  if (!master) throw new HttpError(404, 'Master SKU not found');
  mapping.masterSkuId = master._id;
  mapping.syncStatus = 'synced';
  mapping.lastSyncedAt = new Date();
  mapping.lastSyncError = '';
  mapping.updatedBy = userId;
  await mapping.save();
  if (!master.codeLocked) {
    master.codeLocked = true;
    await master.save();
  }
  await linkOpenOrders(tenantId, mapping);
  return { master, mapping };
}

async function mapOrderItem(tenantId, userId, order, sku, masterCode, options = {}) {
  const createMaster = options.createMaster === true;
  const code = String(masterCode || '').trim();
  if (!createMaster && !code) throw new HttpError(400, 'Master SKU code is required');
  const want = normalizeSkuCode(sku);
  const item = want && (order.items || []).find((row) => normalizeSkuCode(row.sku) === want);
  if (!item) throw new HttpError(404, `${sku || 'That SKU'} is not on this order`);
  const channel = normalizeChannel(order.channel);
  const channelSkuCode = stableChannelSkuCode(item);
  const channelVariantId = stableChannelVariantId(item);
  // Prefer stable variant/title key so LINE-* custom lines share one listing across orders.
  let mapping = await SkuMapping.findOne({ tenantId, channel, channelVariantId }).setOptions({ skipTenantFilter: true });
  if (!mapping && want) {
    mapping = await SkuMapping.findOne({ tenantId, channel, channelSkuCodeNorm: want }).setOptions({ skipTenantFilter: true });
  }
  if (!mapping && channelSkuCode && normalizeSkuCode(channelSkuCode) !== want) {
    mapping = await SkuMapping.findOne({
      tenantId, channel, channelSkuCodeNorm: normalizeSkuCode(channelSkuCode),
    }).setOptions({ skipTenantFilter: true });
  }
  if (!mapping) {
    const out = await ingestListing(tenantId, userId, {
      channel,
      channelSkuCode,
      channelVariantId,
      channelProductId: item.channelProductId || '',
      title: item.name || item.title || '',
      imageUrl: item.imageUrl,
      price: item.price,
      channelSellingPrice: item.price,
    });
    mapping = out.mapping;
  } else {
    if (channelSkuCode && /^LINE-/i.test(mapping.channelSkuCode || '')) {
      mapping.channelSkuCode = channelSkuCode;
      mapping.channelSkuCodeNorm = normalizeSkuCode(channelSkuCode);
    }
    const have = String(mapping.channelVariantId || '');
    const incomingPlaceholder = /^(title:|prod:)/i.test(channelVariantId);
    if (!have && channelVariantId) {
      mapping.channelVariantId = channelVariantId;
    } else if (have && /^(title:|prod:)/i.test(have) && channelVariantId && !incomingPlaceholder) {
      mapping.channelVariantId = channelVariantId; // upgrade placeholder → real variant id
    }
    if (item.name && !mapping.channelTitle) mapping.channelTitle = String(item.name);
    if (item.imageUrl && !mapping.imageUrl) mapping.imageUrl = String(item.imageUrl);
    await mapping.save();
  }
  if (mapping.masterSkuId) {
    const linked = await MasterSku.findById(mapping.masterSkuId).setOptions({ skipTenantFilter: true });
    if (linked) {
      await linkOpenOrders(tenantId, mapping);
      return { master: linked, mapping };
    }
  }
  const existing = code
    ? await MasterSku.findOne({ tenantId, code: normalizeSkuCode(code) }).setOptions({ skipTenantFilter: true })
    : null;
  if (existing) return attachMappingToCode(tenantId, userId, mapping, existing.code);
  if (!createMaster) throw new HttpError(404, 'Master SKU not found');
  return createMasterForListing(tenantId, userId, mapping, {
    code: code || null,
    variantName: item.name || item.title || mapping.channelTitle || item.sku,
    sellingPrice: Number(item.price) || 0,
    mrp: Number(item.price) || 0,
    barcode: item.barcode || (!isEphemeralChannelSku(item.sku) ? item.sku : '') || '',
    hsnCode: item.hsn || item.hsnCode || '',
  });
}

function splitCsvLine(line) {
  const cols = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      cols.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

function parseCsv(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const headers = splitCsvLine(lines[0]).map((h) => h.trim());
  return lines.slice(1).map((line) => {
    const cols = splitCsvLine(line);
    const row = {};
    headers.forEach((h, i) => { row[h] = cols[i] || ''; });
    return {
      channelSkuCode: row.channelSkuCode || row.sku,
      channelProductId: row.channelProductId,
      channelVariantId: row.channelVariantId,
      channelTitle: row.title || row.channelTitle,
      barcode: row.barcode,
      price: row.price,
      mrp: row.mrp,
      hsnCode: row.hsn || row.hsnCode,
      category: row.category,
      color: row.color,
      size: row.size,
      fabric: row.fabric,
      image: row.image || row.imageUrl || '',
    };
  }).filter((row) => row.channelSkuCode);
}

async function importChannel(tenantId, userId, channel, rows) {
  const ch = normalizeChannel(channel);
  const shopifyFirst = await shopifyOwnsCatalog(tenantId);
  const createMaster = ch === 'shopify' || (ch === 'myntra' && !shopifyFirst);
  const results = [];
  for (const raw of rows) {
    try {
      const out = await ingestListing(tenantId, userId, { ...raw, channel: ch }, { createMaster });
      results.push({
        sku: raw.channelSkuCode || raw.sku,
        title: raw.channelTitle || raw.title,
        image: raw.image || raw.imageUrl || '',
        channel: ch,
        result: out.action,
        masterSku: out.master?.code || undefined,
      });
    } catch (err) {
      results.push({
        sku: raw.channelSkuCode || raw.sku,
        title: raw.channelTitle || raw.title,
        image: raw.image || raw.imageUrl || '',
        channel: ch,
        result: 'failed',
        error: err.message,
      });
    }
  }
  return {
    channel: ch,
    created: results.filter((r) => r.result === 'created').length,
    autoMapped: results.filter((r) => r.result === 'auto-mapped').length,
    unmapped: results.filter((r) => r.result === 'unmapped').length,
    exists: results.filter((r) => r.result === 'exists').length,
    failed: results.filter((r) => r.result === 'failed').length,
    rows: results,
    split: ch === 'shopify' ? (await splitSharedSkuListings(tenantId, userId)).split : 0,
  };
}

function listingProductKey(row) {
  const id = String(row.channelProductId || '').trim();
  if (id) return `id:${id}`;
  return `title:${productTitleOf(row.channelTitle)}`;
}

/** Two Shopify products can reuse one SKU with different capital letters. Keep them on separate masters. */
async function splitSharedSkuListings(tenantId, userId, options = {}) {
  const norms = [...new Set((options.norms || []).map((code) => normalizeSkuCode(code)).filter(Boolean))];
  const maps = await SkuMapping.find({
    tenantId,
    channel: 'shopify',
    masterSkuId: { $ne: null },
    isActive: { $ne: false },
    ...(norms.length ? { channelSkuCodeNorm: { $in: norms } } : {}),
  }).setOptions({ skipTenantFilter: true });
  const groups = new Map();
  maps.forEach((row) => {
    const key = `${row.channelSkuCodeNorm}|${row.masterSkuId}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  });
  let split = 0;
  for (const rows of groups.values()) {
    const productKeys = [...new Set(rows.map(listingProductKey))];
    if (productKeys.length < 2) continue;
    const master = await MasterSku.findById(rows[0].masterSkuId).setOptions({ skipTenantFilter: true });
    const keeper = productKeys.find((key) => rows.some((row) => listingProductKey(row) === key && titlesAgree(row.channelTitle, master?.name)))
      || productKeys[0];
    for (const row of rows) {
      if (listingProductKey(row) === keeper) continue;
      row.masterSkuId = null;
      row.syncStatus = 'unmapped';
      await row.save();
      await createMasterForListing(tenantId, userId, row, {
        name: row.channelTitle,
        variantName: row.channelTitle,
        barcode: row.barcode,
        sellingPrice: row.channelSellingPrice,
        image: row.imageUrl,
        linkOrders: options.linkOrders !== false,
      });
      split += 1;
    }
  }
  return { split };
}

async function unmapListing(tenantId, userId, mapping) {
  if (!mapping.masterSkuId) throw new HttpError(400, 'Listing is not mapped');
  mapping.masterSkuId = null;
  mapping.syncStatus = 'unmapped';
  mapping.lastSyncError = '';
  mapping.updatedBy = userId;
  await mapping.save();
  return { mapping };
}

async function retryFailedMapping(tenantId, userId, mapping) {
  if (mapping.syncStatus !== 'error') throw new HttpError(400, 'Only failed rows can be retried');
  if (mapping.masterSkuId) {
    mapping.syncStatus = 'synced';
    mapping.lastSyncError = '';
    mapping.lastSyncedAt = new Date();
    mapping.updatedBy = userId;
    await mapping.save();
    return { action: 'restored', mapping };
  }
  const auto = await findAutoMaster(tenantId, {
    channel: mapping.channel,
    channelSkuCode: mapping.channelSkuCode,
    channelProductId: mapping.channelProductId,
    channelTitle: mapping.channelTitle,
    barcode: mapping.barcode,
  });
  if (auto) {
    mapping.masterSkuId = auto._id;
    mapping.syncStatus = 'synced';
    mapping.lastSyncError = '';
    mapping.lastSyncedAt = new Date();
    mapping.updatedBy = userId;
    await mapping.save();
    if (!auto.codeLocked) {
      auto.codeLocked = true;
      await auto.save();
    }
    return { action: 'auto-mapped', mapping, master: auto };
  }
  mapping.syncStatus = 'unmapped';
  mapping.lastSyncError = '';
  mapping.updatedBy = userId;
  await mapping.save();
  return { action: 'unmapped', mapping };
}

async function autoLinkSuggestedUnmapped(tenantId, userId) {
  const rows = await SkuMapping.find({
    tenantId,
    syncStatus: 'unmapped',
    masterSkuId: null,
    isActive: { $ne: false },
  }).setOptions({ skipTenantFilter: true });
  if (!rows.length) return { scanned: 0, linked: 0 };
  const why = await explainUnmapped(tenantId, rows);
  let linked = 0;
  for (const row of rows) {
    const hit = why.get(String(row._id));
    const code = hit?.suggestedMasterSku;
    if (!code) continue;
    await attachMappingToCode(tenantId, userId, row, code);
    linked += 1;
  }
  return { scanned: rows.length, linked };
}

async function explainUnmapped(tenantId, rows) {
  const out = new Map();
  const list = rows.filter((row) => row.syncStatus === 'unmapped' && !row.masterSkuId);
  if (!list.length) return out;
  const norms = [...new Set(list.flatMap((row) => channelSkuMatchCodes(row.channelSkuCodeNorm || row.channelSkuCode)))];
  const bars = [...new Set(list.map((row) => normalizeBarcode(row.barcode)).filter(Boolean))];
  const [siblings, byCode, byBar] = await Promise.all([
    SkuMapping.find({ tenantId, channelSkuCodeNorm: { $in: norms }, masterSkuId: { $ne: null }, isActive: true })
      .select('channelSkuCodeNorm masterSkuId').setOptions({ skipTenantFilter: true }).lean(),
    MasterSku.find({ tenantId, code: { $in: norms } })
      .select('code status').setOptions({ skipTenantFilter: true }).lean(),
    bars.length
      ? MasterSku.find({ tenantId, barcode: { $in: bars }, status: 'active' })
        .select('code barcode').setOptions({ skipTenantFilter: true }).lean()
      : [],
  ]);
  const siblingMasters = siblings.length
    ? await MasterSku.find({ tenantId, _id: { $in: siblings.map((row) => row.masterSkuId) }, status: 'active' })
      .select('code').setOptions({ skipTenantFilter: true }).lean()
    : [];
  const codeOfId = new Map(siblingMasters.map((row) => [String(row._id), row.code]));
  const siblingByNorm = new Map();
  siblings.forEach((row) => {
    const code = codeOfId.get(String(row.masterSkuId));
    if (code && !siblingByNorm.has(row.channelSkuCodeNorm)) siblingByNorm.set(row.channelSkuCodeNorm, code);
  });
  const masterByCode = new Map(byCode.map((row) => [row.code, row]));
  const masterByBar = new Map(byBar.map((row) => [row.barcode, row.code]));

  list.forEach((row) => {
    const codes = channelSkuMatchCodes(row.channelSkuCodeNorm || row.channelSkuCode);
    const norm = codes[0] || normalizeSkuCode(row.channelSkuCode);
    const bar = normalizeBarcode(row.barcode);
    const sameCode = codes.map((c) => masterByCode.get(c)).find(Boolean);
    const siblingCode = codes.map((c) => siblingByNorm.get(c)).find(Boolean);
    let reason;
    let suggestedMasterSku = null;
    if (sameCode && sameCode.status === 'active') {
      suggestedMasterSku = sameCode.code;
      reason = sameCode.code === norm
        ? `Master SKU ${sameCode.code} has the same code but is not linked to this listing. Press Map to link it.`
        : `Master SKU ${sameCode.code} matches after dropping the channel prefix on ${norm}. Press Map to link it.`;
    } else if (siblingCode) {
      suggestedMasterSku = siblingCode;
      reason = `Another listing with SKU ${row.channelSkuCode} is mapped to Master SKU ${suggestedMasterSku}. Press Map to link this one too.`;
    } else if (bar && masterByBar.has(bar)) {
      suggestedMasterSku = masterByBar.get(bar);
      reason = `Master SKU ${suggestedMasterSku} has the same barcode ${bar}. Press Map to link it.`;
    } else if (sameCode) {
      reason = `Master SKU ${sameCode.code} is discontinued, so it is not auto-matched. Reactivate it or map to another code.`;
    } else {
      reason = `No Master SKU has code ${norm}${bar ? ` or barcode ${bar}` : `, and ${row.channel} sent no barcode`}. Type an existing Master SKU code or Create as new.`;
    }
    out.set(String(row._id), { reason, suggestedMasterSku });
  });
  return out;
}

module.exports = {
  linkOpenOrders,
  IMPORT_ORDER,
  shopifyOwnsCatalog,
  mapMaster,
  mapProduct,
  mapMapping,
  findAutoMaster,
  ingestListing,
  createMasterForListing,
  attachMappingToCode,
  mapOrderItem,
  unmapListing,
  retryFailedMapping,
  explainUnmapped,
  autoLinkSuggestedUnmapped,
  parseCsv,
  importChannel,
  splitSharedSkuListings,
};
