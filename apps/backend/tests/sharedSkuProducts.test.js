process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { als } = require('../src/lib/tenantContext');
const Tenant = require('../src/models/Tenant');
const MasterSku = require('../src/models/MasterSku');
const SkuMapping = require('../src/models/SkuMapping');
const Order = require('../src/models/Order');
const { importChannel, splitSharedSkuListings } = require('../src/services/catalogMapping.service');
const { prepareChannelItems } = require('../src/services/orderReserve.service');
const { imagesBySku, paintOrder } = require('../src/lib/catalogImages');

let memory;
let tenant;

function run(work) {
  return als.run({ tenantId: String(tenant._id), skipTenantFilter: false }, work);
}

test.before(async () => {
  memory = await MongoMemoryServer.create();
  await mongoose.connect(memory.getUri());
  await Promise.all([MasterSku.syncIndexes(), SkuMapping.syncIndexes()]);
  tenant = await Tenant.create({ name: 'Shared SKU shop', slug: `sku-${Date.now()}`, kind: 'merchant' });
});

test.after(async () => {
  await mongoose.disconnect();
  if (memory) await memory.stop();
});

const banarasi = {
  channelSkuCode: 'LEH-BAN1',
  channelVariantId: '43622840008797',
  channelProductId: 'banarasi-product',
  channelTitle: 'Exclusive Banarasi Chanderi Silk 3PC Unstitched Salwar Suit / Design- 1',
  barcode: '40008797',
  price: 3499,
  image: 'https://cdn.shopify.com/s/files/banarasi-hanger.jpg',
};

const gaji = {
  channelSkuCode: 'LEH-Ban1',
  channelVariantId: '44872411021405',
  channelProductId: 'gaji-product',
  channelTitle: 'Premium Gaji Silk Chokada Hand Bandhej 3 pc Salwar Suits / Design1',
  barcode: '11021405',
  price: 5999,
  image: 'https://cdn.shopify.com/s/files/gaji-pink.jpg',
};

test('two Shopify products that share a SKU keep separate masters, photos, and barcodes', async () => {
  await run(() => importChannel(tenant._id, null, 'shopify', [banarasi, gaji]));
  const maps = await run(() => SkuMapping.find({ tenantId: tenant._id, channel: 'shopify' }).lean());
  const banMap = maps.find((row) => row.channelVariantId === banarasi.channelVariantId);
  const gajiMap = maps.find((row) => row.channelVariantId === gaji.channelVariantId);
  assert.ok(banMap?.masterSkuId);
  assert.ok(gajiMap?.masterSkuId);
  assert.notEqual(String(banMap.masterSkuId), String(gajiMap.masterSkuId));

  const banMaster = await run(() => MasterSku.findById(banMap.masterSkuId).lean());
  const gajiMaster = await run(() => MasterSku.findById(gajiMap.masterSkuId).lean());
  assert.equal(banMaster.barcode, '40008797');
  assert.equal(gajiMaster.barcode, '11021405');
  assert.match(gajiMaster.name, /Gaji Silk Chokada/);

  const [prepared] = await run(() => prepareChannelItems(tenant._id, 'shopify', [{
    sku: 'LEH-Ban1',
    name: 'Premium Gaji Silk Chokada Hand Bandhej 3 pc Salwar Suits',
    channelVariantId: gaji.channelVariantId,
    qty: 1,
    price: 5999,
  }]));
  assert.equal(String(prepared.masterSkuId), String(gajiMap.masterSkuId));

  const bySku = await run(() => imagesBySku(tenant._id, ['LEH-Ban1', 'Premium Gaji Silk Chokada Hand Bandhej 3 pc Salwar Suits']));
  const painted = paintOrder({
    items: [{
      sku: 'LEH-Ban1',
      name: 'Premium Gaji Silk Chokada Hand Bandhej 3 pc Salwar Suits',
      masterSkuId: String(gajiMap.masterSkuId),
      imageUrl: '',
    }],
    subOrders: [{
      sku: 'LEH-Ban1',
      title: 'Premium Gaji Silk Chokada Hand Bandhej 3 pc Salwar Suits',
      imageUrl: '',
    }],
    channelLines: [],
  }, bySku);
  assert.equal(painted.items[0].imageUrl, gaji.image);
  assert.equal(painted.subOrders[0].imageUrl, gaji.image);
});

test('an already merged shared SKU is split and the Gaji order keeps the Gaji barcode', async () => {
  const other = await Tenant.create({ name: 'Merged shop', slug: `merged-${Date.now()}`, kind: 'merchant' });
  const work = (fn) => als.run({ tenantId: String(other._id), skipTenantFilter: false }, fn);
  const master = await work(() => MasterSku.create({
    tenantId: other._id,
    code: 'LEH-BAN1',
    name: banarasi.channelTitle,
    barcode: '40008797',
  }));
  await work(() => SkuMapping.create({
    tenantId: other._id,
    masterSkuId: master._id,
    channel: 'shopify',
    channelProductId: banarasi.channelProductId,
    channelVariantId: banarasi.channelVariantId,
    channelSkuCode: banarasi.channelSkuCode,
    channelSkuCodeNorm: 'LEH-BAN1',
    channelTitle: banarasi.channelTitle,
    barcode: banarasi.barcode,
    imageUrl: banarasi.image,
    syncStatus: 'synced',
  }));
  await work(() => SkuMapping.create({
    tenantId: other._id,
    masterSkuId: master._id,
    channel: 'shopify',
    channelProductId: gaji.channelProductId,
    channelVariantId: gaji.channelVariantId,
    channelSkuCode: gaji.channelSkuCode,
    channelSkuCodeNorm: 'LEH-BAN1',
    channelTitle: gaji.channelTitle,
    barcode: gaji.barcode,
    imageUrl: gaji.image,
    channelSellingPrice: 5999,
    syncStatus: 'synced',
  }));
  const order = await work(() => Order.create({
    tenantId: other._id,
    orderNo: 'SHP-71871',
    channel: 'Shopify',
    channelOrderNo: '71871-LEH',
    status: 'New',
    items: [{
      name: 'Premium Gaji Silk Chokada Hand Bandhej 3 pc Salwar Suits',
      sku: 'LEH-Ban1',
      qty: 1,
      price: 5999,
      masterSkuId: master._id,
    }],
  }));

  await work(() => splitSharedSkuListings(other._id));
  const gajiMap = await work(() => SkuMapping.findOne({ tenantId: other._id, channelVariantId: gaji.channelVariantId }));
  assert.notEqual(String(gajiMap.masterSkuId), String(master._id));
  const gajiMaster = await work(() => MasterSku.findById(gajiMap.masterSkuId).lean());
  assert.equal(gajiMaster.barcode, '11021405');
  const saved = await work(() => Order.findById(order._id).lean());
  assert.equal(String(saved.items[0].masterSkuId), String(gajiMap.masterSkuId));
});
