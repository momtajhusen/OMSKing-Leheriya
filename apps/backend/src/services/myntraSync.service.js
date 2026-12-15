const Order = require('../models/Order');
const MasterSku = require('../models/MasterSku');
const Product = require('../models/Product');
const SkuMapping = require('../models/SkuMapping');
const { firstImage, imagesBySku, imageForSku } = require('../lib/catalogImages');
const { createMyntraClient } = require('../adapters/myntra/client');
const { getConnection, credsOf, patchCreds } = require('./channelConnection.service');
const { ingestListing, createMasterForListing } = require('./catalogMapping.service');
const { withSubOrders, deliveryStatusFor } = require('../lib/orderSubOrders');
const { HttpError } = require('../utils/httpError');
const DEFAULT_LOOKBACK_DAYS = 30;

// Release codes (getOrderList) and the line codes order detail returns (S = shipped, C = complete).
const STATUS_MAP = {
  Q: 'New',
  RFR: 'New',
  // WP = waiting to pack — same desk tab as Shopify unfulfilled (New), not Processing.
  WP: 'New',
  PK: 'Ready to Ship',
  SH: 'Dispatched',
  S: 'Dispatched',
  L: 'Dispatched',
  DL: 'Delivered',
  C: 'Delivered',
  IC: 'Cancelled',
  F: 'Cancelled',
  RTO: 'Cancelled',
};
const STATUS_RANK = ['New', 'Processing', 'Packed', 'Ready to Ship', 'Dispatched', 'Delivered'];

function omsStatus(code) {
  return STATUS_MAP[String(code || '').toUpperCase()] || 'Processing';
}

function paymentModeOf(method) {
  const text = String(method || '').toLowerCase();
  if (text.includes('partial')) return 'Partially Paid';
  if (text === 'cod' || text.includes('cash')) return 'COD';
  return 'Prepaid';
}

/** Least-advanced live line wins; an order is Cancelled only when every line is. */
function orderStatus(lines) {
  const live = lines.map((l) => omsStatus(l.status)).filter((s) => s !== 'Cancelled');
  if (!live.length) return 'Cancelled';
  return live.sort((a, b) => STATUS_RANK.indexOf(a) - STATUS_RANK.indexOf(b))[0];
}

/** Myntra dates arrive as "DD-MM-YYYY HH:mm:ss" (IST). */
function parseMyntraDate(value) {
  if (!value) return undefined;
  const m = String(value).match(/^(\d{2})-(\d{2})-(\d{4})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? undefined : d;
  }
  const [, dd, mm, yyyy, hh = '00', mi = '00', ss = '00'] = m;
  return new Date(`${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}+05:30`);
}

/**
 * price x qty over lines Myntra has not cancelled (a fully cancelled order keeps its full value).
 * Lines saved without price fall back to the item.
 */
function linesTotal(lines, items = []) {
  const bySku = new Map(items.map((item) => [item.sku, item]));
  const live = lines.some((l) => omsStatus(l.status) !== 'Cancelled');
  const sum = lines.reduce((acc, l) => {
    if (live && omsStatus(l.status) === 'Cancelled') return acc;
    const item = bySku.get(l.sku);
    return acc + (Number(l.price ?? item?.price) || 0) * (Number(l.qty ?? item?.qty) || 1);
  }, 0);
  return Math.round(sum * 100) / 100;
}

/** A unit cannot sell above MRP, so an amount above MRP on a multi-unit line is the line total. */
function myntraUnitPrice(line) {
  const qty = Number(line.quantity) || 1;
  const mrp = Number(line.mrp) || 0;
  const sold = line.lineFinalAmount ?? line.sellingPrice;
  if (sold == null || sold === '') return { price: mrp, priceFromMrp: true };
  const amount = Number(sold) || 0;
  const unit = qty > 1 && mrp > 0 && amount > mrp + 0.5 ? amount / qty : amount;
  return { price: Math.round(unit * 100) / 100, priceFromMrp: false };
}

function lineGstRate(line) {
  return (line.taxEntries || []).reduce((sum, tax) => sum + (Number(tax.taxRate) || 0), 0);
}

async function connectedClient(tenantId) {
  const row = await getConnection(tenantId, 'myntra');
  if (!row) throw new HttpError(400, 'Myntra is not connected for this workspace');
  const creds = credsOf(row);
  if (!String(creds.merchantId || '').trim() || !String(creds.secretKey || '').trim()) {
    const err = new HttpError(400, 'Myntra Merchant Id and Secret Key are required');
    err.terminal = true;
    throw err;
  }
  const client = createMyntraClient(creds, {
    saveTokens: (tokens) => patchCreds(row, tokens),
    retryDelayMs: process.env.NODE_ENV === 'test' ? 0 : 1000,
  });
  return { row, creds, client };
}

async function masterNamesFor(tenantId, skus) {
  const maps = await SkuMapping.find({
    tenantId,
    channel: 'myntra',
    $or: [
      { channelVariantId: { $in: skus } },
      { channelSkuCode: { $in: skus } },
    ],
  }).setOptions({ skipTenantFilter: true }).lean();
  const ids = maps.map((m) => m.masterSkuId).filter(Boolean);
  const masters = ids.length
    ? await MasterSku.find({ _id: { $in: ids } }).setOptions({ skipTenantFilter: true }).lean()
    : [];
  const productIds = masters.map((master) => master.productId).filter(Boolean);
  const products = productIds.length
    ? await Product.find({ _id: { $in: productIds } }).select('images').setOptions({ skipTenantFilter: true }).lean()
    : [];
  const imageByProduct = new Map(products.map((product) => [String(product._id), firstImage(product.images)]));
  const byId = new Map(masters.map((m) => [String(m._id), m]));
  const bySku = await imagesBySku(tenantId, [
    ...skus,
    ...maps.flatMap((m) => [m.channelSkuCode, m.channelVariantId]),
    ...masters.map((m) => m.code),
  ].filter(Boolean));
  const out = new Map();
  maps.forEach((m) => {
    const master = m.masterSkuId ? byId.get(String(m.masterSkuId)) : null;
    if (master) {
      const info = {
        id: String(master._id),
        mappingId: String(m._id),
        name: master.name,
        code: master.code,
        // Prefer channel / Shopify listing photo over the shared parent product image.
        imageUrl: firstImage([
          m.imageUrl,
          imageForSku(bySku, m.channelSkuCode),
          imageForSku(bySku, m.channelVariantId),
          imageForSku(bySku, master.code),
          imageByProduct.get(String(master.productId)),
        ]),
      };
      if (m.channelVariantId) out.set(m.channelVariantId, info);
      if (m.channelSkuCode) out.set(m.channelSkuCode, info);
    }
  });
  return out;
}

/**
 * Builds the OMS order shape from one or more Myntra seller-order payloads
 * (GET /partner/v4/order/:sellerOrderId or the create-order push) that share a Myntra orderId.
 */
const MYNTRA_MANAGED_TAGS = Object.freeze(['Hyperlocal Order', 'Tag Loop Required']);

function expressTagBlob(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'object') {
    return [...Object.keys(value), ...Object.values(value)].filter(Boolean).join(' ');
  }
  return String(value);
}

function hyperlocalHints(details = []) {
  return details.flatMap((detail) => [
    detail.courierCode,
    detail.courierPartner,
    detail.logisticsPartner,
    detail.deliveryType,
    detail.shippingMethod,
    detail.fulfillmentType,
    detail.orderType,
    detail.promiseType,
    detail.serviceType,
    expressTagBlob(detail.preferredExpressTag),
    ...(detail.orderLineEntries || []).flatMap((line) => [
      line.courierCode,
      line.deliveryType,
      line.shippingMethod,
      line.fulfillmentType,
      expressTagBlob(line.preferredExpressTag),
    ]),
  ]);
}

/** True when any Myntra line asks for a physical tag loop (API `tagloopRequired`). */
function hasMyntraTagLoopRequired(details = []) {
  return details.some((detail) => (
    detail.tagloopRequired === true
    || (detail.orderLineEntries || []).some((line) => line.tagloopRequired === true)
  ));
}

/** Myntra MNOW / hyperlocal only from explicit courier / preferredExpressTag signals — never SLA alone. */
function isMyntraHyperlocal({ awb, courier, channelLines, details } = {}) {
  const blob = [
    awb,
    courier,
    ...hyperlocalHints(details),
    ...(channelLines || []).flatMap((line) => [
      line.trackingNumber,
      line.courierCode,
      expressTagBlob(line.preferredExpressTag),
    ]),
  ].filter(Boolean).join(' ');
  return /SFX_?HL|HYPERLOCAL|MNOW/i.test(blob);
}

/** Channel badges taken only from Myntra getOrder fields — not stamped on every OMS order. */
function myntraChannelTags({ hyperlocal, details } = {}) {
  const tags = [];
  if (hyperlocal) tags.push('Hyperlocal Order');
  if (hasMyntraTagLoopRequired(details)) tags.push('Tag Loop Required');
  return tags;
}

function mergeMyntraManagedTags(existingTags = [], nextManaged = []) {
  const kept = (existingTags || []).filter((tag) => !MYNTRA_MANAGED_TAGS.includes(String(tag)));
  return [...kept, ...nextManaged];
}

function mapMyntraOrder(orderId, details, masters = new Map()) {
  const head = details[0] || {};
  const lines = [];
  details.forEach((detail) => {
    (detail.orderLineEntries || []).forEach((line) => {
      lines.push({ detail, line });
    });
  });

  const items = lines.map(({ line }) => {
    const master = masters.get(String(line.sku));
    return {
      name: master?.name || String(line.sku || ''),
      sku: String(line.sku || ''),
      masterSkuId: master?.id || null,
      skuMappingId: master?.mappingId || null,
      qty: Number(line.quantity) || 1,
      ...myntraUnitPrice(line),
      hsn: String(line.hsnCode || ''),
      gst: lineGstRate(line),
      imageUrl: master?.imageUrl || '',
      fulfilmentSource: 'Offline',
    };
  });

  const channelLines = lines.map(({ detail, line }, i) => ({
    sellerOrderId: String(detail.sellerOrderId || line.sellerOrderId || ''),
    orderLineId: String(line.orderLineId || ''),
    sku: String(line.sku || ''),
    price: items[i].price,
    qty: items[i].qty,
    imageUrl: masters.get(String(line.sku))?.imageUrl || '',
    status: String(line.status_code || line.status || '').toUpperCase(),
    packetId: String(line.packetId || detail.packetId || ''),
    invoiceNumber: String(line.invoiceNumber || ''),
    trackingNumber: String(detail.trackingNumber || line.trackingNumber || ''),
    courierCode: String(detail.courierCode || line.courierCode || ''),
    cancellationReason: String(line.cancellationReason || ''),
    packByTime: parseMyntraDate(line.packByTime),
    shipByTime: parseMyntraDate(line.shipByTime),
    tagloopRequired: line.tagloopRequired === true || detail.tagloopRequired === true,
    preferredExpressTag: expressTagBlob(line.preferredExpressTag || detail.preferredExpressTag),
  }));

  const firstWith = (key) => channelLines.find((l) => l[key])?.[key] || '';
  const createdOn = lines.map(({ line }) => parseMyntraDate(line.createdOn)).filter(Boolean).sort((a, b) => a - b)[0];
  const tracking = firstWith('trackingNumber');
  const courierCode = firstWith('courierCode');
  const address = [head.address, head.locality].filter(Boolean).join(', ');
  const city = [head.city, head.stateName || head.state, head.zipcode].filter(Boolean).join(', ');
  const status = orderStatus(channelLines);
  const courier = tracking ? (courierCode || 'Myntra Logistics') : '';
  const hyperlocal = isMyntraHyperlocal({
    awb: tracking,
    courier: courierCode || courier,
    channelLines,
    orderDate: createdOn,
    details,
  });
  const tags = myntraChannelTags({ hyperlocal, details });

  return {
    orderNo: `MYN-${orderId}`,
    externalOrderId: String(orderId),
    channel: 'Myntra',
    source: 'channel_api',
    customer: String(head.receiverName || head.customerName || ''),
    email: String(head.email || ''),
    phone: String(head.mobile || head.phone || ''),
    address,
    city,
    paymentMode: paymentModeOf(head.paymentMethod),
    status,
    channelStatus: [...new Set(channelLines.map((l) => l.status).filter(Boolean))].join(', '),
    warehouseCode: String(lines[0]?.line?.warehouse || head.warehouse || ''),
    items,
    total: linesTotal(channelLines),
    courier,
    awb: tracking,
    hyperlocal,
    tags,
    invoiceNo: firstWith('invoiceNumber'),
    orderDate: createdOn || new Date(),
    channelLines,
  };
}

/**
 * Upserts a mapped Myntra order. Channel-owned fields (status, AWB, invoice, lines) are refreshed;
 * OMS-owned fields (vendor assignment, labels, reverse pickup) are kept.
 */
async function upsertMappedOrder(tenantId, mapped) {
  const sellerIds = [...new Set(mapped.channelLines.map((l) => l.sellerOrderId).filter(Boolean))];
  let existing = await Order.findOne({
    tenantId,
    $or: [
      { orderNo: mapped.orderNo },
      ...(sellerIds.length ? [{ channel: 'Myntra', 'channelLines.sellerOrderId': { $in: sellerIds } }] : []),
    ],
  }).setOptions({ skipTenantFilter: true });
  const now = new Date();
  if (!existing) {
    const doc = withSubOrders({ ...mapped, id: mapped.orderNo, createdAt: mapped.orderDate });
    delete doc.id;
    delete doc.createdAt;
    delete doc.subOrderIndexMap;
    const { claimChannelOrder } = require('./channelOrder.service');
    const claimed = await claimChannelOrder(
      { tenantId, channel: 'Myntra', externalOrderId: String(mapped.externalOrderId || '') },
      { ...doc, tenantId, lastChannelSyncAt: now },
    );
    if (claimed.created) {
      const { syncOrderReservations } = require('./orderReserve.service');
      await syncOrderReservations(tenantId, claimed.doc);
      await claimed.doc.save();
      const { notifyEventEmail } = require('./notify.service');
      await notifyEventEmail(tenantId, 'NOT-001', {
        dedupeKey: `order.new:${mapped.orderNo}`,
        subject: `New order ${mapped.orderNo}`,
        text: `Order: ${mapped.orderNo}\nChannel: Myntra`,
      });
      return 'created';
    }
    existing = claimed.doc;
  }
  const before = JSON.stringify([existing.status, existing.channelStatus, existing.awb, existing.invoiceNo]);
  // A re-pulled line keeps its place, so stock holds and sub-orders stay matched to the same order item.
  const lineId = (l) => (l.orderLineId ? `L${l.orderLineId}` : `${l.sellerOrderId}:${l.sku}`);
  const fresh = new Map();
  mapped.channelLines.forEach((l) => fresh.set(lineId(l), [...(fresh.get(lineId(l)) || []), l]));
  const lines = existing.channelLines.map((l) => (l.toObject ? l.toObject() : l)).flatMap((l) => {
    if (!sellerIds.includes(l.sellerOrderId)) return [l];
    const next = fresh.get(lineId(l))?.shift();
    return next ? [next] : [];
  });
  fresh.forEach((rest) => lines.push(...rest));
  const { mergeChannelStatus, restockRtoOnce } = require('./orderReserve.service');
  const { cancelledAfterDispatch } = mergeChannelStatus(existing, orderStatus(lines));
  if (cancelledAfterDispatch && lines.some((l) => String(l.status || '').toUpperCase() === 'RTO')) {
    await restockRtoOnce(tenantId, existing);
  }
  existing.channelStatus = [...new Set(lines.map((l) => l.status).filter(Boolean))].join(', ');
  existing.channelLines = lines;
  require('./channelOrder.service').applyChannelTotal(existing, linesTotal(lines, [...existing.items, ...mapped.items]));
  existing.awb = mapped.awb || existing.awb;
  existing.courier = mapped.courier || existing.courier;
  // Recompute each sync from Myntra API fields only (preferredExpressTag / SFX_HL / tagloopRequired).
  existing.hyperlocal = Boolean(mapped.hyperlocal) || isMyntraHyperlocal({
    awb: existing.awb,
    courier: existing.courier,
    channelLines: existing.channelLines,
  });
  existing.tags = mergeMyntraManagedTags(
    existing.tags,
    Array.isArray(mapped.tags)
      ? mapped.tags
      : myntraChannelTags({
        hyperlocal: existing.hyperlocal,
        details: [{
          orderLineEntries: (existing.channelLines || []).map((l) => ({
            tagloopRequired: l.tagloopRequired,
            preferredExpressTag: l.preferredExpressTag,
          })),
        }],
      }),
  );
  existing.invoiceNo = mapped.invoiceNo || existing.invoiceNo;
  existing.warehouseCode = mapped.warehouseCode || existing.warehouseCode;
  const bySku = new Map(mapped.items.map((item) => [item.sku, item]));
  existing.items.forEach((item) => {
    const next = bySku.get(item.sku);
    if (!next) return;
    if (next.name && next.name !== next.sku) item.name = next.name;
    if (next.masterSkuId) item.masterSkuId = next.masterSkuId;
    if (next.skuMappingId) item.skuMappingId = next.skuMappingId;
    if (next.imageUrl) item.imageUrl = next.imageUrl;
  });
  const aligned = lines.length === existing.items.length && existing.items.every((item, i) => lines[i].sku === item.sku);
  const lineByUnit = aligned
    ? existing.items.flatMap((item, i) => Array(Math.max(1, Number(item.qty) || 1)).fill(lines[i]))
    : [];
  existing.subOrders.forEach((sub) => {
    const next = bySku.get(sub.sku);
    if (next?.name && next.name !== next.sku) sub.title = next.name;
    if (next?.masterSkuId) sub.masterSkuId = next.masterSkuId;
    if (next?.imageUrl) sub.imageUrl = next.imageUrl;
    const own = lineByUnit[sub.index - 1];
    const line = own?.sku === sub.sku ? own : lines.find((l) => l.sku === sub.sku);
    if (!line) return;
    sub.status = omsStatus(line.status);
    sub.deliveryStatus = deliveryStatusFor(sub.status);
  });
  const { syncOrderReservations } = require('./orderReserve.service');
  await syncOrderReservations(tenantId, existing);
  existing.lastChannelSyncAt = now;
  await existing.save();
  const after = JSON.stringify([existing.status, existing.channelStatus, existing.awb, existing.invoiceNo]);
  return before === after ? 'unchanged' : 'updated';
}

/** Shopify is the master catalog once connected; until then Myntra SKUs become Master SKUs themselves. */
async function myntraCreatesMasters(tenantId) {
  const shopify = await getConnection(tenantId, 'shopify');
  return !(shopify && shopify.status === 'connected');
}

async function createMasterFromMyntra(tenantId, userId, mapping, line = {}) {
  const extras = {
    code: mapping.channelSkuCode,
    mrp: Number(line.mrp) || undefined,
    gstRatePercent: line.taxEntries ? lineGstRate(line) : undefined,
  };
  try {
    return await createMasterForListing(tenantId, userId, mapping, extras);
  } catch (err) {
    if (err.statusCode !== 409) throw err;
    return createMasterForListing(tenantId, userId, mapping, { ...extras, code: null });
  }
}

/** One-off: turns every unmapped Myntra listing into a Product + Master SKU named by its SKU code. */
async function createMastersForUnmapped(tenantId, userId) {
  const rows = await SkuMapping.find({ tenantId, channel: 'myntra', masterSkuId: null })
    .setOptions({ skipTenantFilter: true });
  const out = { created: 0, failed: 0, errors: [] };
  for (const mapping of rows) {
    try {
      await createMasterFromMyntra(tenantId, userId, mapping);
      out.created += 1;
    } catch (err) {
      out.failed += 1;
      if (out.errors.length < 5) out.errors.push(`${mapping.channelSkuCode}: ${err.message}`);
    }
  }
  return out;
}

async function ingestOrderSkus(tenantId, userId, details) {
  const seen = new Map();
  details.forEach((detail) => (detail.orderLineEntries || []).forEach((line) => {
    if (line.sku && !seen.has(line.sku)) seen.set(String(line.sku), line);
  }));
  const counts = { mapped: 0, unmapped: 0 };
  let autoMaster = null;
  for (const [sku, line] of seen) {
    const res = await ingestListing(tenantId, userId, {
      channel: 'myntra',
      channelSkuCode: sku,
      channelVariantId: sku,
      barcode: line.barcode || line.ean || line.eanCode || line.gtin || line.upc || '',
      price: line.lineFinalAmount ?? line.mrp,
      mrp: line.mrp,
    });
    let mapped = Boolean(res.mapping?.masterSkuId);
    if (!mapped && res.mapping) {
      if (autoMaster === null) autoMaster = await myntraCreatesMasters(tenantId);
      if (autoMaster) {
        await createMasterFromMyntra(tenantId, userId, res.mapping, line);
        mapped = true;
      }
    }
    if (mapped) counts.mapped += 1;
    else counts.unmapped += 1;
  }
  return { skus: [...seen.keys()], ...counts };
}

/**
 * Pulls Myntra orders for [from, to] and upserts them. Safe to re-run: orders are keyed by MYN-<orderId>.
 */
async function pullMyntraOrders(tenantId, { from, to, userId, client: injected, skipExternalIds = [], afterEach } = {}) {
  let client = injected;
  let row = null;
  if (!client) ({ client, row } = await connectedClient(tenantId));
  const end = to ? new Date(to) : new Date();
  const start = from
    ? new Date(from)
    : (row?.importOrdersFrom ? new Date(row.importOrdersFrom) : new Date(end.getTime() - DEFAULT_LOOKBACK_DAYS * 864e5));

  const listErrors = [];
  const refs = await client.listOrderRefs({ from: start, to: end, errors: listErrors });
  if (!refs.length && listErrors.length) throw new Error(`Myntra order list failed: ${listErrors[0]}`);
  const byOrder = new Map();
  refs.forEach((ref) => {
    if (!byOrder.has(ref.orderId)) byOrder.set(ref.orderId, new Set());
    if (ref.sellerOrderId) byOrder.get(ref.orderId).add(ref.sellerOrderId);
  });

  const skip = new Set((skipExternalIds || []).map((id) => String(id)));
  const result = {
    fetched: byOrder.size,
    created: 0,
    updated: 0,
    unchanged: 0,
    failed: 0,
    errors: listErrors.slice(0, 5),
    skus: 0,
    unmappedSkus: 0,
  };
  for (const [orderId, sellerIds] of byOrder) {
    if (skip.has(String(orderId))) {
      result.unchanged += 1;
      continue;
    }
    try {
      const details = [];
      for (const sellerOrderId of sellerIds) details.push(await client.getOrder(sellerOrderId));
      const skuInfo = await ingestOrderSkus(tenantId, userId, details);
      result.skus += skuInfo.skus.length;
      result.unmappedSkus += skuInfo.unmapped;
      const masters = await masterNamesFor(tenantId, skuInfo.skus);
      const action = await upsertMappedOrder(tenantId, mapMyntraOrder(orderId, details, masters));
      result[action] += 1;
      if (afterEach) await afterEach(String(orderId));
    } catch (err) {
      if (err.delayMs) throw err;
      result.failed += 1;
      if (result.errors.length < 5) result.errors.push(`${orderId}: ${err.message}`);
    }
  }
  return { ...result, from: start, to: end };
}

async function myntraStock(tenantId, skus) {
  const { client } = await connectedClient(tenantId);
  const { rows, failed } = await client.searchInventory(skus);
  return {
    rows: rows.map((row) => ({
      sku: row.sku,
      stores: (row.stores || []).map((s) => ({ storeCode: s.stores_code || s.store_code, quantity: Number(s.inventoryCount) || 0 })),
      total: (row.stores || []).reduce((sum, s) => sum + (Number(s.inventoryCount) || 0), 0),
    })),
    failed,
  };
}

/** Live side effect on the seller account: Myntra stock becomes exactly `quantity`. */
async function pushMyntraInventory(tenantId, items) {
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'items[] is required');
  const { client, creds, row } = await connectedClient(tenantId);
  const storeCode = creds.warehouseCode || creds.storeId || row.warehouseCode;
  if (!storeCode) throw new HttpError(400, 'Myntra warehouse / store code is missing on the connection');
  return client.updateInventory(items, { storeCode });
}

async function myntraDocument(tenantId, packetId, type) {
  const { client } = await connectedClient(tenantId);
  return type === 'invoice' ? client.invoice(packetId) : client.shippingLabel(packetId);
}

module.exports = {
  STATUS_MAP,
  MYNTRA_MANAGED_TAGS,
  omsStatus,
  orderStatus,
  parseMyntraDate,
  isMyntraHyperlocal,
  hasMyntraTagLoopRequired,
  myntraChannelTags,
  mergeMyntraManagedTags,
  mapMyntraOrder,
  upsertMappedOrder,
  ingestOrderSkus,
  createMastersForUnmapped,
  masterNamesFor,
  pullMyntraOrders,
  myntraStock,
  pushMyntraInventory,
  myntraDocument,
  connectedClient,
};
