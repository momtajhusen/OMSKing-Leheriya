process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const Tenant = require('../src/models/Tenant');
const Order = require('../src/models/Order');
const Shipment = require('../src/models/Shipment');
const { backfillReadyWithoutAwb } = require('../src/services/readyWithoutAwbBackfill.service');

let memory;

test.before(async () => {
  memory = await MongoMemoryServer.create();
  await mongoose.connect(memory.getUri());
});

test.after(async () => {
  await mongoose.disconnect();
  await memory.stop();
});

test.beforeEach(async () => {
  await Promise.all([Tenant.deleteMany({}), Order.deleteMany({}), Shipment.deleteMany({})]);
});

test('dry-run lists Ready to Ship without AWB; apply sets New; booked AWB is skipped', async () => {
  const tenant = await Tenant.create({ name: 'Leheriya', slug: 'leheriya-backfill' });
  await Order.create({
    tenantId: tenant._id, orderNo: 'SHP-NO-AWB', channel: 'Shopify', status: 'Ready to Ship',
    awb: '', items: [{ sku: 'K', qty: 1 }],
  });
  await Order.create({
    tenantId: tenant._id, orderNo: 'SHP-HAS-SHIP', channel: 'Shopify', status: 'Ready to Ship',
    awb: '', items: [{ sku: 'K', qty: 1 }],
  });
  await Shipment.create({
    tenantId: tenant._id, orderNo: 'SHP-HAS-SHIP', channel: 'shopify', courier: 'delhivery',
    awb: 'AWB-KEEP', status: 'booked', bookedAt: new Date(),
  });
  await Order.create({
    tenantId: tenant._id, orderNo: 'SHP-OK', channel: 'Shopify', status: 'Ready to Ship',
    awb: 'AWB-OK', items: [{ sku: 'K', qty: 1 }],
  });

  const dry = await backfillReadyWithoutAwb(tenant._id, { dryRun: true });
  assert.equal(dry.updated, 0);
  assert.deepEqual(dry.orders.map((row) => row.orderNo), ['SHP-NO-AWB']);
  assert.equal((await Order.findOne({ orderNo: 'SHP-NO-AWB' })).status, 'Ready to Ship');

  const applied = await backfillReadyWithoutAwb(tenant._id, { dryRun: false });
  assert.equal(applied.updated, 1);
  assert.equal((await Order.findOne({ orderNo: 'SHP-NO-AWB' })).status, 'New');
  assert.equal((await Order.findOne({ orderNo: 'SHP-HAS-SHIP' })).status, 'Ready to Ship');
  assert.equal((await Order.findOne({ orderNo: 'SHP-OK' })).status, 'Ready to Ship');
});
