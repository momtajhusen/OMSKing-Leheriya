process.env.NODE_ENV = 'test';
process.env.REQUIRE_LOGIN_OTP = 'false';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const IntegrationJob = require('../src/models/IntegrationJob');
const { claimNext } = require('../src/services/jobQueue.service');

let memory;

test.before(async () => {
  memory = await MongoMemoryServer.create();
  await mongoose.connect(memory.getUri());
});

test.after(async () => {
  await mongoose.disconnect();
  if (memory) await memory.stop();
});

test('webhook_dispatch is claimed before orders_pull so Shopify orders land like Shipway', async () => {
  const tenantId = new mongoose.Types.ObjectId();
  await IntegrationJob.deleteMany({});
  await IntegrationJob.create([
    {
      tenantId, channel: 'shopify', jobType: 'orders_pull', status: 'queued',
      triggeredBy: 'scheduler', createdAt: new Date(Date.now() - 60_000),
    },
    {
      tenantId, channel: 'shopify', jobType: 'inventory_push', status: 'queued',
      triggeredBy: 'manual', createdAt: new Date(Date.now() - 30_000),
    },
    {
      tenantId, channel: 'shopify', jobType: 'webhook_dispatch', status: 'queued',
      triggeredBy: 'webhook', createdAt: new Date(),
    },
  ]);

  const first = await claimNext();
  assert.ok(first, 'a job should be claimed');
  assert.equal(first.jobType, 'webhook_dispatch', 'realtime Shopify webhooks must not wait behind pulls/inventory');
  assert.equal(first.status, 'running');
});

test('BullMQ priority puts webhook_dispatch ahead of pulls and inventory (live uses BullMQ, not Mongo claimNext)', () => {
  const { bullPriority } = require('../src/services/bullTransport');
  assert.ok(bullPriority('webhook_dispatch') < bullPriority('orders_pull'), 'webhook must beat order pull');
  assert.ok(bullPriority('webhook_dispatch') < bullPriority('products_pull'), 'webhook must beat products pull');
  assert.ok(bullPriority('webhook_dispatch') < bullPriority('inventory_push'), 'webhook must beat inventory');
  assert.ok(bullPriority('orders_pull') < bullPriority('inventory_push'), 'order pull still beats inventory flood');
});
