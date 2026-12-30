const Inventory = require('../models/Inventory');
const WarehouseLocationMap = require('../models/WarehouseLocationMap');
const { HttpError } = require('../utils/httpError');
const { getConnection, credsOf } = require('./channelConnection.service');
const { importChannel } = require('./catalogMapping.service');
const { ensureDefaultWarehouses, getInventoryAuthority } = require('./warehouse.service');
const shopify = require('../adapters/shopify');
const amazon = require('../adapters/amazon');
const myntra = require('../adapters/myntra');
const { adapterFor } = require('../adapters');
const { channelById } = require('../channels/registry');
const partner = require('../adapters/partner');

const MYNTRA_CATALOG_MESSAGE = 'Myntra catalog was not pulled. Merchant Id and Secret Key are missing, so the product list API was not called.';

function blockMessage(channel, creds = {}) {
  if (channel === 'shopify' && !shopify.hasShopifyAuth(creds)) {
    return 'Shopify catalog was not pulled. Shop URL and Admin API token are missing, so the products API was not called.';
  }
  if (channel === 'amazon' && !(creds.sellerId && creds.refreshToken && creds.lwaClientId && creds.lwaClientSecret)) {
    return 'Amazon catalog was not pulled. Seller ID, refresh token, and LWA client id + secret are required before the listings API is called.';
  }
  if (channel === 'myntra' && !(creds.merchantId && creds.secretKey)) return MYNTRA_CATALOG_MESSAGE;
  const meta = channelById(channel);
  if (meta?.kind === 'partner' && !(partner.baseOf(creds) && partner.tokenOf(creds))) {
    return `${meta.name} catalog was not pulled. API host and token are required before the products API is called.`;
  }
  if (!meta) return 'Unknown channel';
  return '';
}

async function catalogPullBlock(tenantId, channel) {
  const row = await getConnection(tenantId, channel);
  return blockMessage(channel, row ? credsOf(row) : {});
}

async function bindShopifyLocations(tenantId, locations) {
  const { physical, virtual } = await ensureDefaultWarehouses(tenantId);
  const active = (locations || []).filter((loc) => loc && loc.id && loc.active !== false);
  const slots = [
    [physical?._id, active[0], 'shopify-location-a', 'Shopify Location A (Offline)', true],
    [virtual?._id, active[1], 'shopify-location-b', 'Shopify Location B (Virtual)', false],
  ];
  let bound = 0;
  for (const [warehouseId, loc, placeholder, label, primary] of slots) {
    if (!loc || !warehouseId) continue;
    const externalLocationId = String(loc.id);
    const named = loc.name ? `${label} — ${loc.name}` : label;
    const current = await WarehouseLocationMap.findOne({
      tenantId, channel: 'shopify', externalLocationId,
    }).setOptions({ skipTenantFilter: true });
    if (current) {
      current.warehouseId = warehouseId;
      current.label = named;
      current.isPrimaryForChannel = primary;
      await current.save();
      bound += 1;
      continue;
    }
    const slot = await WarehouseLocationMap.findOne({
      tenantId, channel: 'shopify', warehouseId, externalLocationId: placeholder,
    }).setOptions({ skipTenantFilter: true });
    if (slot) {
      slot.externalLocationId = externalLocationId;
      slot.label = named;
      slot.isPrimaryForChannel = primary;
      await slot.save();
      bound += 1;
      continue;
    }
    await WarehouseLocationMap.create({
      tenantId,
      warehouseId,
      channel: 'shopify',
      externalLocationId,
      label: named,
      isPrimaryForChannel: primary,
    });
    bound += 1;
  }
  return bound;
}

async function pullShopifyMasterStock(tenantId, userId, { creds, pull } = {}) {
  const maps = (await WarehouseLocationMap.find({ tenantId, channel: 'shopify' }).setOptions({ skipTenantFilter: true }).lean())
    .filter((row) => /^\d+$/.test(String(row.externalLocationId || '')));
  if (!maps.length) return { written: 0 };
  const SkuMapping = require('../models/SkuMapping');
  const mappings = await SkuMapping.find({ tenantId, channel: 'shopify', masterSkuId: { $ne: null }, isActive: { $ne: false } })
    .select('channelVariantId masterSkuId')
    .setOptions({ skipTenantFilter: true })
    .lean();
  const mappingByVariant = new Map(mappings.map((row) => [String(row.channelVariantId), row]));
  const readyCreds = creds || await require('./shopifyAuth.service').shopifyCreds(tenantId);
  const readLocation = pull || shopify.pullLocationOnHand;
  const { setChannelAvailable } = require('./inventory.service');
  let written = 0;
  for (const map of maps) {
    const rows = await readLocation(readyCreds, { locationId: String(map.externalLocationId) });
    const best = new Map();
    rows.forEach((row) => {
      const mapping = mappingByVariant.get(String(row.variantId));
      if (!mapping) return;
      const key = String(mapping.masterSkuId);
      const qty = Math.max(0, Math.floor(Number(row.onHand) || 0));
      best.set(key, Math.max(best.has(key) ? best.get(key) : 0, qty));
    });
    for (const [masterSkuId, available] of best) {
      await setChannelAvailable(tenantId, userId, {
        masterSkuId,
        warehouseId: map.warehouseId,
        available,
        reason: 'Shopify is inventory master. Location stock wrote the warehouse.',
      });
      written += 1;
    }
  }
  return { written };
}

async function importShopifyStockAfterPull(tenantId, userId, { creds, pull } = {}) {
  const maps = (await WarehouseLocationMap.find({ tenantId, channel: 'shopify' }).setOptions({ skipTenantFilter: true }).lean())
    .filter((row) => /^\d+$/.test(String(row.externalLocationId || '')));
  if (!maps.length) return null;
  const { importShopifyOpeningStock } = require('./shopifyOpeningStock.service');
  return importShopifyOpeningStock(tenantId, userId, { creds, pull });
}

async function ingestPulledCatalog(tenantId, userId, channel, { rows = [], locations = [], creds, pull } = {}) {
  const before = await Inventory.countDocuments({ tenantId }).setOptions({ skipTenantFilter: true });
  const summary = await importChannel(tenantId, userId, channel, rows);
  const locationsBound = channel === 'shopify' ? await bindShopifyLocations(tenantId, locations) : 0;
  // Catalog pull used to stop after mapping, so new SKUs stayed Offline 0 / Virtual 0.
  if (channel === 'shopify') {
    const authority = await getInventoryAuthority(tenantId);
    if (authority === 'shopify') await pullShopifyMasterStock(tenantId, userId, { creds, pull });
    else if (authority === 'oms') await importShopifyStockAfterPull(tenantId, userId, { creds, pull });
  }
  const after = await Inventory.countDocuments({ tenantId }).setOptions({ skipTenantFilter: true });
  return { ...summary, locationsBound, stockCreated: after - before };
}

async function pullChannel(tenantId, userId, channel, deps = {}) {
  const name = String(channel || '').toLowerCase();
  const row = await getConnection(tenantId, name);
  const creds = name === 'shopify' && row
    ? await require('./shopifyAuth.service').shopifyCreds(tenantId)
    : (row ? credsOf(row) : {});
  const blocked = blockMessage(name, creds);
  if (blocked) throw new HttpError(400, blocked);
  if (name === 'shopify') {
    const fetched = await (deps.shopifyPull || shopify.pullCatalog)(creds);
    return ingestPulledCatalog(tenantId, userId, name, { ...fetched, creds, pull: deps.stockPull });
  }
  if (name === 'amazon') {
    const fetched = await (deps.amazonPull || amazon.pullCatalog)(creds);
    return ingestPulledCatalog(tenantId, userId, name, fetched);
  }
  if (channelById(name)?.kind === 'partner') {
    const adapter = adapterFor(name);
    const fetched = await (deps.partnerPull || adapter.pullCatalog)(creds);
    return ingestPulledCatalog(tenantId, userId, name, fetched);
  }
  try {
    const fetched = await (deps.myntraPull || myntra.pullCatalog)(creds);
    return ingestPulledCatalog(tenantId, userId, name, fetched);
  } catch (err) {
    if (err.channelStatus === 403 || err.statusCode === 400) throw new HttpError(400, err.message);
    throw err;
  }
}

module.exports = {
  MYNTRA_CATALOG_MESSAGE,
  catalogPullBlock,
  bindShopifyLocations,
  ingestPulledCatalog,
  pullShopifyMasterStock,
  pullChannel,
  myntraPull: myntra.pullProducts,
};
