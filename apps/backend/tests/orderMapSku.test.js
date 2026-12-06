process.env.NODE_ENV = 'test';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { als } = require('../src/lib/tenantContext');
const Tenant = require('../src/models/Tenant');
const MasterSku = require('../src/models/MasterSku');
const SkuMapping = require('../src/models/SkuMapping');
const Order = require('../src/models/Order');
const orders = require('../src/controllers/orders.controller');

let memory;

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

async function call(tenant, handler, req = {}) {
  const res = fakeRes();
  await als.run({ tenantId: String(tenant._id), skipTenantFilter: false }, () => handler({
    tenantId: String(tenant._id),
    user: { id: null, role: 'super_admin' },
    params: {},
    query: {},
    body: {},
    ...req,
  }, res));
  return res.body;
}

function unmappedOrder(tenant, orderNo, sku) {
  return Order.create({
    tenantId: tenant._id,
    orderNo,
    channel: 'Myntra',
    source: 'manual',
    customer: 'Rubi',
    status: 'New',
    paymentMode: 'COD',
    total: 2218,
    items: [{ name: 'Kurta', sku, qty: 1, price: 2218 }],
    subOrders: [{ id: `${orderNo}-1`, index: 1, sku, title: 'Kurta', qty: 1, price: 2218 }],
  });
}

test.before(async () => {
  memory = await MongoMemoryServer.create();
  await mongoose.connect(memory.getUri());
  await Promise.all([MasterSku.syncIndexes(), SkuMapping.syncIndexes(), Order.syncIndexes()]);
});

test.after(async () => {
  await mongoose.disconnect();
  if (memory) await memory.stop();
});

test('an unmapped line is mapped to a Master SKU from inside the order', async () => {
  const tenant = await Tenant.create({ name: 'Map in order', slug: `mio-${Date.now()}`, kind: 'merchant' });
  const master = await MasterSku.create({ tenantId: tenant._id, code: 'LEH-KDG205', name: 'Kurta' });
  await unmappedOrder(tenant, 'MYN-100464330372', 'MLEH-KDG205');

  const before = await call(tenant, orders.getOrder, { params: { orderId: 'MYN-100464330372' } });
  assert.equal(before.data.mappingFailed, true);

  const out = await call(tenant, orders.mapItemSku, {
    params: { orderId: 'MYN-100464330372' },
    body: { sku: 'MLEH-KDG205', masterSkuCode: 'leh-kdg205' },
  });
  assert.equal(out.data.mappingFailed, false);
  assert.notEqual(out.data.status, 'Unfulfillable');
  assert.equal(out.data.items[0].mappingFailed, false);

  const saved = await Order.findOne({ tenantId: tenant._id, orderNo: 'MYN-100464330372' });
  assert.equal(String(saved.items[0].masterSkuId), String(master._id));
  assert.equal(String(saved.subOrders[0].masterSkuId), String(master._id));
  const listing = await SkuMapping.findOne({ tenantId: tenant._id, channel: 'myntra', channelSkuCode: 'MLEH-KDG205' });
  assert.equal(String(listing.masterSkuId), String(master._id));
  assert.equal(listing.syncStatus, 'synced');
});

test('an existing unmapped listing for that SKU is reused, not duplicated', async () => {
  const tenant = await Tenant.create({ name: 'Reuse listing', slug: `reuse-${Date.now()}`, kind: 'merchant' });
  const master = await MasterSku.create({ tenantId: tenant._id, code: 'LEH-BB48', name: 'Saree' });
  await SkuMapping.create({
    tenantId: tenant._id,
    channel: 'myntra',
    channelVariantId: 'myn-style-777',
    channelSkuCode: 'MLEHBB48',
    channelSkuCodeNorm: 'MLEHBB48',
    syncStatus: 'unmapped',
  });
  await unmappedOrder(tenant, 'MYN-100464952344', 'MLEHBB48');

  await call(tenant, orders.mapItemSku, {
    params: { orderId: 'MYN-100464952344' },
    body: { sku: 'MLEHBB48', masterSkuCode: 'LEH-BB48' },
  });
  const rows = await SkuMapping.find({ tenantId: tenant._id, channel: 'myntra' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].channelVariantId, 'myn-style-777');
  assert.equal(String(rows[0].masterSkuId), String(master._id));
});

test('a wrong Master SKU or a SKU that is not on the order is refused and nothing changes', async () => {
  const tenant = await Tenant.create({ name: 'Map refuse', slug: `refuse-${Date.now()}`, kind: 'merchant' });
  await MasterSku.create({ tenantId: tenant._id, code: 'LEH-REAL', name: 'Real' });
  await unmappedOrder(tenant, 'MYN-REF-1', 'MLEH-REF');

  await assert.rejects(
    () => call(tenant, orders.mapItemSku, { params: { orderId: 'MYN-REF-1' }, body: { sku: 'MLEH-REF', masterSkuCode: 'NOPE' } }),
    /Master SKU not found/,
  );
  await assert.rejects(
    () => call(tenant, orders.mapItemSku, { params: { orderId: 'MYN-REF-1' }, body: { sku: 'OTHER', masterSkuCode: 'LEH-REAL' } }),
    /not on this order/,
  );
  await assert.rejects(
    () => call(tenant, orders.mapItemSku, { params: { orderId: 'MYN-REF-1' }, body: { sku: 'MLEH-REF', masterSkuCode: '' } }),
    /Master SKU code is required/,
  );
  const saved = await Order.findOne({ tenantId: tenant._id, orderNo: 'MYN-REF-1' });
  assert.equal(saved.items[0].masterSkuId, null);
});

test('another company cannot map a line on this order, and vendors cannot map at all', async () => {
  const owner = await Tenant.create({ name: 'Owner', slug: `own-${Date.now()}`, kind: 'merchant' });
  const other = await Tenant.create({ name: 'Other', slug: `oth-${Date.now()}`, kind: 'merchant' });
  await MasterSku.create({ tenantId: other._id, code: 'LEH-X', name: 'X' });
  await unmappedOrder(owner, 'MYN-ISO-1', 'MLEH-X');

  await assert.rejects(
    () => call(other, orders.mapItemSku, { params: { orderId: 'MYN-ISO-1' }, body: { sku: 'MLEH-X', masterSkuCode: 'LEH-X' } }),
    /Order not found/,
  );
  await assert.rejects(
    () => call(owner, orders.mapItemSku, {
      params: { orderId: 'MYN-ISO-1' },
      body: { sku: 'MLEH-X', masterSkuCode: 'LEH-X' },
      vendorScope: { active: true, assignedVendorIds: [] },
    }),
    /Vendors cannot change this/,
  );
});

test('the order map-SKU route needs order edit and catalog edit permission', () => {
  const routes = fs.readFileSync(path.join(__dirname, '../src/routes/v1/orders.routes.js'), 'utf8');
  assert.match(routes, /router\.post\('\/:orderId\/map-sku', \.\.\.edit, requirePermission\('catalog\.edit'\), asyncHandler\(orders\.mapItemSku\)\)/);
});

test('mapping a LINE-/custom Shopify title links later open orders with the same title', async () => {
  const tenant = await Tenant.create({ name: 'Title map', slug: `tmap-${Date.now()}`, kind: 'merchant' });
  const title = 'Premium Modal Silk Dupatta - Hand Dyed';
  await Order.create({
    tenantId: tenant._id,
    orderNo: 'SHP-19180359745629',
    channel: 'Shopify',
    status: 'New',
    paymentMode: 'COD',
    total: 49980,
    customer: 'B2B Buyer',
    items: [{ name: title, sku: 'LINE-51799922802781', qty: 20, price: 2499 }],
    subOrders: Array.from({ length: 20 }, (_, i) => ({
      id: `SHP-19180359745629-${i + 1}`, index: i + 1, sku: 'LINE-51799922802781', title, qty: 1, price: 2499,
    })),
  });
  await Order.create({
    tenantId: tenant._id,
    orderNo: 'SHP-NEXT-CUSTOM',
    channel: 'Shopify',
    status: 'New',
    paymentMode: 'COD',
    total: 2499,
    customer: 'Next Buyer',
    items: [{ name: title, sku: 'LINE-99900011122233', qty: 1, price: 2499 }],
    subOrders: [{ id: 'SHP-NEXT-CUSTOM-1', index: 1, sku: 'LINE-99900011122233', title, qty: 1, price: 2499 }],
  });

  const out = await call(tenant, orders.mapItemSku, {
    params: { orderId: 'SHP-19180359745629' },
    body: { sku: 'LINE-51799922802781', masterSkuCode: 'LEH-DUP-MODAL', createMaster: true },
  });
  assert.equal(out.data.mappingFailed, false);
  assert.notEqual(out.data.status, 'Unfulfillable');

  const master = await MasterSku.findOne({ tenantId: tenant._id, code: 'LEH-DUP-MODAL' });
  assert.ok(master);
  assert.match(master.name, /Premium Modal Silk Dupatta/i);

  const listing = await SkuMapping.findOne({ tenantId: tenant._id, channel: 'shopify', masterSkuId: master._id });
  assert.ok(listing);
  assert.match(String(listing.channelSkuCode), /CUSTOM-PREMIUM-MODAL-SILK-DUPATTA-HAND-DYED|LINE-51799922802781/);
  assert.match(String(listing.channelVariantId), /title:PREMIUM-MODAL|51799922802781/);

  const first = await Order.findOne({ tenantId: tenant._id, orderNo: 'SHP-19180359745629' });
  assert.equal(String(first.items[0].masterSkuId), String(master._id));
  assert.equal(first.items[0].sku, 'CUSTOM-PREMIUM-MODAL-SILK-DUPATTA-HAND-DYED');

  const next = await call(tenant, orders.getOrder, { params: { orderId: 'SHP-NEXT-CUSTOM' } });
  assert.equal(next.data.mappingFailed, false, 'same-title open order must leave Unfulfillable after map');
  assert.notEqual(next.data.status, 'Unfulfillable');
  assert.equal(String(next.data.items[0].masterSkuId), String(master._id));
});

test('createMaster makes a new Master SKU from the order line when none exists yet', async () => {
  const tenant = await Tenant.create({ name: 'Create map', slug: `cmap-${Date.now()}`, kind: 'merchant' });
  await unmappedOrder(tenant, 'SHP-CREATE-1', 'VAR-44496839588061');
  // Shopify-style line: channel SKU is a variant id, not a master code.
  const order = await Order.findOneAndUpdate(
    { tenantId: tenant._id, orderNo: 'SHP-CREATE-1' },
    {
      $set: {
        channel: 'Shopify',
        'items.0.name': 'Pure Kota Cotton Shibori Bandej Work Suit Material',
        'items.0.price': 3499,
        'subOrders.0.title': 'Pure Kota Cotton Shibori Bandej Work Suit Material',
        'subOrders.0.price': 3499,
      },
    },
    { new: true },
  );
  assert.equal(order.items[0].masterSkuId, null);

  await assert.rejects(
    () => call(tenant, orders.mapItemSku, {
      params: { orderId: 'SHP-CREATE-1' },
      body: { sku: 'VAR-44496839588061', masterSkuCode: 'LEH-KDS-NEW' },
    }),
    /Master SKU not found/,
  );

  const out = await call(tenant, orders.mapItemSku, {
    params: { orderId: 'SHP-CREATE-1' },
    body: { sku: 'VAR-44496839588061', masterSkuCode: 'LEH-KDS-NEW', createMaster: true },
  });
  assert.equal(out.data.mappingFailed, false);
  assert.notEqual(out.data.status, 'Unfulfillable');
  assert.equal(out.data.items[0].mappingFailed, false);

  const master = await MasterSku.findOne({ tenantId: tenant._id, code: 'LEH-KDS-NEW' });
  assert.ok(master);
  assert.match(master.name, /Kota Cotton|Bandej|Suit Material/i);
  const saved = await Order.findOne({ tenantId: tenant._id, orderNo: 'SHP-CREATE-1' });
  assert.equal(String(saved.items[0].masterSkuId), String(master._id));
  const listing = await SkuMapping.findOne({
    tenantId: tenant._id,
    channel: 'shopify',
    channelSkuCodeNorm: 'VAR-44496839588061',
  });
  assert.equal(String(listing.masterSkuId), String(master._id));
  assert.equal(listing.syncStatus, 'synced');
});
