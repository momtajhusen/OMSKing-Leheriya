const Inventory = require('../models/Inventory');
const SkuMapping = require('../models/SkuMapping');
const Warehouse = require('../models/Warehouse');
const WarehouseLocationMap = require('../models/WarehouseLocationMap');
const IntegrationJob = require('../models/IntegrationJob');
const MasterSku = require('../models/MasterSku');
const InventoryLedger = require('../models/InventoryLedger');
const { HttpError } = require('../utils/httpError');
const { getConnection, credsOf } = require('./channelConnection.service');
const { getInventoryAuthority, ensureDefaultWarehouses, sellsOn } = require('./warehouse.service');
const { channelIds } = require('../channels/registry');
const { adapterFor } = require('../adapters');
const { availableOf, channelSellable } = require('./inventory.service');
const { enqueue } = require('./jobQueue.service');
const shopify = require('../adapters/shopify');
const amazon = require('../adapters/amazon');
const myntra = require('../adapters/myntra');

function skipTenant(query) {
  return query.setOptions({ skipTenantFilter: true });
}

async function channelQty(tenantId, masterSkuId) {
  await ensureDefaultWarehouses(tenantId);
  const [warehouses, balances, locations, maps, recorded] = await Promise.all([
    skipTenant(Warehouse.find({ tenantId, status: 'active' })),
    skipTenant(Inventory.find({ tenantId, masterSkuId })),
    skipTenant(WarehouseLocationMap.find({ tenantId, channel: 'shopify' }).sort({ isPrimaryForChannel: -1, externalLocationId: 1 })),
    skipTenant(SkuMapping.find({ tenantId, masterSkuId, isActive: true, syncStatus: 'synced' })),
    skipTenant(InventoryLedger.distinct('warehouseId', { tenantId, masterSkuId, movementType: { $in: require('./orderReserve.service').BASELINE_TYPES } })),
  ]);
  const known = new Set(recorded.map(String));
  const balanceByWarehouse = new Map(balances.map((row) => [String(row.warehouseId), row]));
  const warehouseById = new Map(warehouses.map((row) => [String(row._id), row]));
  const sum = (flag, channel) => warehouses
    .filter((row) => row[flag])
    .reduce((total, row) => total + channelSellable(balanceByWarehouse.get(String(row._id)), channel), 0);
  return {
    shopify: locations.map((loc) => {
      const warehouse = warehouseById.get(String(loc.warehouseId));
      const balance = balanceByWarehouse.get(String(loc.warehouseId));
      return {
        locationId: loc.externalLocationId,
        warehouseCode: warehouse?.code || '',
        warehouseId: loc.warehouseId,
        available: warehouse?.sellOnShopify ? channelSellable(balance, 'shopify') : (balance ? availableOf(balance) : 0),
        primary: Boolean(loc.isPrimaryForChannel),
        known: Boolean(warehouse?.sellOnShopify) && known.has(String(loc.warehouseId)),
      };
    }),
    known: known.size > 0,
    amazon: sum('sellOnAmazon', 'amazon'),
    myntra: sum('sellOnMyntra', 'myntra'),
    byChannel: Object.fromEntries(channelIds().map((id) => [
      id,
      warehouses
        .filter((row) => sellsOn(row, id))
        .reduce((total, row) => total + channelSellable(balanceByWarehouse.get(String(row._id)), id), 0),
    ])),
    mappings: maps,
  };
}

async function enqueueChannel(tenantId, userId, channel, masterSkuId) {
  const open = await skipTenant(IntegrationJob.findOne({
    tenantId,
    channel,
    jobType: 'inventory_push',
    status: 'queued',
    'payload.masterSkuId': String(masterSkuId),
  }));
  if (open) return open;
  // Cap backlog so inventory floods cannot bury order pulls / trip Shopify 429.
  const backlog = await skipTenant(IntegrationJob.countDocuments({
    tenantId,
    channel,
    jobType: 'inventory_push',
    status: { $in: ['queued', 'running'] },
  }));
  if (backlog >= 50) return null;
  return enqueue({
    tenantId,
    channel,
    jobType: 'inventory_push',
    triggeredBy: 'manual',
    triggeredByUserId: userId,
    payload: { masterSkuId: String(masterSkuId) },
  });
}

async function queueInventoryPushes(tenantId, userId, masterSkuId, onlyChannels) {
  // Inventory sync off: no channel push or Shopify pull jobs.
  if ((await getInventoryAuthority(tenantId)) === 'off') return [];
  const maps = await skipTenant(SkuMapping.find({
    tenantId,
    masterSkuId,
    isActive: true,
    syncStatus: 'synced',
    channel: { $in: channelIds() },
  }));
  const allow = Array.isArray(onlyChannels) ? new Set(onlyChannels) : null;
  // Never write sellable qty to Shopify from OMS — Shopify inventory stays as Shopify has it.
  // Amazon / Myntra still receive OMS stock when OMS is master.
  const channels = [...new Set(maps.map((row) => row.channel))]
    .filter((channel) => channel !== 'shopify')
    .filter((channel) => !allow || allow.has(channel));
  const jobs = [];
  for (const channel of channels) {
    jobs.push(await enqueueChannel(tenantId, userId, channel, masterSkuId));
  }
  return jobs;
}

async function pushShopify() {
  // OMS must not overwrite Shopify location qty (wrong stock + API floods).
  return 'Shopify stock was not pushed. OMS does not overwrite Shopify inventory.';
}

async function pullShopifyMaster(tenantId, userId, masterSkuId, qty, deps) {
  const creds = await require('./shopifyAuth.service').shopifyCreds(tenantId);
  const mapping = qty.mappings.find((row) => row.channel === 'shopify');
  const locations = (qty.shopify || []).filter((row) => /^\d+$/.test(String(row.locationId || '')) && row.warehouseId);
  if (!mapping || !locations.length) {
    const err = new Error('Shopify location qty was not read. A synced listing and Location A are required.');
    err.terminal = true;
    throw err;
  }
  const { setChannelAvailable } = require('./inventory.service');
  const written = [];
  for (const location of locations) {
    const available = await shopify.readLocationAvailable(creds, {
      variantId: mapping.channelVariantId,
      locationId: location.locationId,
      request: deps.shopifyRequest,
    });
    await setChannelAvailable(tenantId, userId, {
      masterSkuId,
      warehouseId: location.warehouseId,
      available,
      reason: `Shopify is inventory master. Location wrote ${location.warehouseCode || 'warehouse'}.`,
    });
    written.push(`${location.warehouseCode || 'warehouse'} ${available}`);
  }
  return `Shopify stock wrote ${written.join(', ')}. Amazon and Myntra follow that qty. Shopify was not pushed.`;
}

const SHOPIFY_DECREMENT_CHANNELS = ['amazon', 'myntra'];

/** Shopify master only: an Amazon or Myntra sale is taken off Shopify Location A, which Shopify does not know about. */
async function queueShopifyDecrement(tenantId, { channel, masterSkuId, qty, orderRef }) {
  if (!SHOPIFY_DECREMENT_CHANNELS.includes(channel) || !masterSkuId || !(qty > 0)) return null;
  if ((await getInventoryAuthority(tenantId)) !== 'shopify') return null;
  const mapped = await skipTenant(SkuMapping.exists({ tenantId, masterSkuId, channel: 'shopify', isActive: true, syncStatus: 'synced' }));
  if (!mapped) return null;
  const backlog = await skipTenant(IntegrationJob.countDocuments({
    tenantId,
    channel: 'shopify',
    jobType: 'inventory_push',
    status: { $in: ['queued', 'running'] },
  }));
  if (backlog >= 50) return null;
  return enqueue({
    tenantId,
    channel: 'shopify',
    jobType: 'inventory_push',
    payload: { adjust: { masterSkuId: String(masterSkuId), qty, orderRef: orderRef || '', channel } },
  });
}

async function adjustShopifyMaster(job, deps) {
  const { masterSkuId, qty, orderRef, channel } = job.payload.adjust;
  let summary;
  if ((await getInventoryAuthority(job.tenantId)) !== 'shopify') {
    summary = `Shopify stock was not reduced for ${orderRef}. OMS is inventory master now.`;
  } else {
    const stock = await channelQty(job.tenantId, masterSkuId);
    const mapping = stock.mappings.find((row) => row.channel === 'shopify');
    const location = stock.shopify.find((row) => row.primary) || stock.shopify[0];
    if (!mapping || !location) {
      const err = new Error('Shopify stock was not reduced. A synced listing and Location A are required.');
      err.terminal = true;
      throw err;
    }
    const creds = await require('./shopifyAuth.service').shopifyCreds(job.tenantId);
    await shopify.adjustInventory(creds, {
      variantId: mapping.channelVariantId,
      locationId: location.locationId,
      delta: -qty,
      request: deps.shopifyRequest,
    });
    summary = `Shopify Location A reduced by ${qty} for ${channel} order ${orderRef}.`;
  }
  await IntegrationJob.updateOne(
    { _id: job._id },
    { $set: { shortSummary: summary, recordsTotal: 1, recordsProcessed: 1, effectApplied: true } },
  ).setOptions({ skipTenantFilter: true });
  return { summary };
}

async function pushAmazon(tenantId, masterSkuId, qty, deps) {
  const creds = credsOf(await getConnection(tenantId, 'amazon'));
  const mapping = qty.mappings.find((row) => row.channel === 'amazon');
  if (!mapping) {
    const err = new Error('Amazon stock was not pushed. This Master SKU has no synced Amazon listing.');
    err.terminal = true;
    throw err;
  }
  const result = await amazon.pushInventory(creds, {
    sku: mapping.channelSkuCode,
    quantity: qty.amazon,
    request: deps.amazonRequest,
  });
  return `Amazon ${result.sku} quantity ${result.quantity}.`;
}

async function pushMyntra(tenantId, masterSkuId, qty, deps) {
  const creds = credsOf(await getConnection(tenantId, 'myntra'));
  const mapping = qty.mappings.find((row) => row.channel === 'myntra');
  if (!mapping) {
    const err = new Error('Myntra stock was not pushed. This Master SKU has no synced Myntra listing.');
    err.terminal = true;
    throw err;
  }
  await myntra.pushInventory(creds, {
    items: [{ sku: mapping.channelSkuCode, quantity: qty.myntra }],
    client: deps.myntraClient,
  });
  return `Myntra ${mapping.channelSkuCode} quantity ${qty.myntra}.`;
}

function pushedValue(channel, qty) {
  if (channel === 'shopify') return JSON.stringify(qty.shopify.filter((loc) => loc.known).map((loc) => [loc.locationId, loc.available]));
  if (channel === 'amazon') return String(qty.amazon);
  if (channel === 'myntra') return String(qty.myntra);
  return String(qty.byChannel?.[channel] || 0);
}

async function pushOnce(job, sku, qty, deps) {
  if (job.channel === 'shopify') return pushShopify(job.tenantId, sku._id, qty, deps);
  if (job.channel === 'amazon') return pushAmazon(job.tenantId, sku._id, qty, deps);
  if (job.channel === 'myntra') return pushMyntra(job.tenantId, sku._id, qty, deps);
  const adapter = adapterFor(job.channel);
  const mapping = qty.mappings.find((row) => row.channel === job.channel);
  if (!adapter?.pushInventory || !mapping) {
    const err = new Error(`${job.channel} stock was not pushed. This Master SKU has no synced listing.`);
    err.terminal = true;
    throw err;
  }
  const creds = credsOf(await getConnection(job.tenantId, job.channel));
  const summary = await adapter.pushInventory(creds, {
    sku: mapping.channelSkuCode,
    quantity: qty.byChannel?.[job.channel] || 0,
    request: deps.partnerRequest,
  });
  return `${job.channel} ${summary}`;
}

async function runInventoryJob(job, deps = {}) {
  if (job.payload?.adjust) return adjustShopifyMaster(job, deps);
  const masterSkuId = job.payload?.masterSkuId;
  if (!masterSkuId) {
    const maps = await skipTenant(SkuMapping.find({
      tenantId: job.tenantId,
      channel: job.channel,
      isActive: true,
      syncStatus: 'synced',
      masterSkuId: { $ne: null },
    }));
    const ids = [...new Set(maps.map((row) => String(row.masterSkuId)))];
    for (const id of ids) await enqueueChannel(job.tenantId, job.triggeredByUserId, job.channel, id);
    const summary = ids.length
      ? `Queued ${ids.length} ${job.channel} inventory pushes.`
      : `${job.channel} stock was not pushed. No synced listing is mapped.`;
    await IntegrationJob.updateOne({ _id: job._id }, { $set: { shortSummary: summary, recordsTotal: ids.length } })
      .setOptions({ skipTenantFilter: true });
    if (!ids.length) {
      const err = new Error(summary);
      err.terminal = true;
      throw err;
    }
    return { queued: ids.length };
  }
  const sku = await skipTenant(MasterSku.findOne({ _id: masterSkuId, tenantId: job.tenantId }));
  if (!sku) {
    const err = new HttpError(400, 'Master SKU was not found. Stock was not pushed.');
    err.terminal = true;
    throw err;
  }
  let qty = await channelQty(job.tenantId, sku._id);
  const authority = await getInventoryAuthority(job.tenantId);
  if (authority === 'off') {
    const summary = 'Inventory sync is off. Channel stock was left unchanged.';
    await IntegrationJob.updateOne({ _id: job._id }, { $set: { shortSummary: summary, recordsTotal: 1, recordsProcessed: 0 } })
      .setOptions({ skipTenantFilter: true });
    return { skipped: true, summary };
  }
  if (!qty.known && !(job.channel === 'shopify' && authority === 'shopify')) {
    const summary = `${job.channel} stock was not pushed. OMSKing has no stock record for ${sku.code} yet, so the channel's stock was left as it is.`;
    await IntegrationJob.updateOne({ _id: job._id }, { $set: { shortSummary: summary, recordsTotal: 1, recordsProcessed: 0 } })
      .setOptions({ skipTenantFilter: true });
    return { skipped: true, summary };
  }
  let summary;
  if (job.channel === 'shopify' && authority === 'shopify') {
    summary = await pullShopifyMaster(job.tenantId, job.triggeredByUserId, sku._id, qty, deps);
  } else {
    // Another push for the same SKU may land after ours with an older qty; re-read and resend until it holds.
    for (let round = 0; round < 3; round += 1) {
      summary = await pushOnce(job, sku, qty, deps);
      const latest = await channelQty(job.tenantId, sku._id);
      if (pushedValue(job.channel, latest) === pushedValue(job.channel, qty)) break;
      qty = latest;
    }
  }
  await IntegrationJob.updateOne(
    { _id: job._id },
    { $set: { shortSummary: summary, recordsTotal: 1, recordsProcessed: 1 } },
  ).setOptions({ skipTenantFilter: true });
  return { summary, qty };
}

module.exports = {
  channelQty,
  queueInventoryPushes,
  queueShopifyDecrement,
  runInventoryJob,
};
