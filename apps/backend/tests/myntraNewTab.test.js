process.env.NODE_ENV = 'test';
process.env.CHANNEL_ENCRYPTION_KEY = 'myntra-new-tab-key';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const Tenant = require('../src/models/Tenant');
const Order = require('../src/models/Order');
const MasterSku = require('../src/models/MasterSku');
const Product = require('../src/models/Product');
const { mapMyntraOrder, orderStatus } = require('../src/services/myntraSync.service');
const { applyDeskRules } = require('../src/services/orderDesk.service');
const { backfillMyntraNewStatus } = require('../src/services/myntraNewStatusBackfill.service');
const { listOrders } = require('../src/controllers/orders.controller');
const { als } = require('../src/lib/tenantContext');

let memory;

function detail(sellerOrderId, lines) {
  return {
    statusCode: 1005,
    statusType: 'SUCCESS',
    receiverName: 'Kavita',
    address: 'Street 1',
    city: 'Delhi',
    stateName: 'Delhi',
    zipcode: '110001',
    mobile: '9873384751',
    paymentMethod: 'cod',
    sellerOrderId,
    orderLineEntries: lines.map((line, i) => ({
      orderLineId: `${sellerOrderId}-L${i}`,
      sku: line.sku,
      quantity: 1,
      mrp: 2000,
      lineFinalAmount: 999,
      status_code: line.status_code || 'WP',
      warehouse: 'WH-001',
    })),
  };
}

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

async function list(tenant, query) {
  const res = fakeRes();
  await als.run({ tenantId: String(tenant._id), skipTenantFilter: false }, () => listOrders({
    tenantId: tenant._id,
    skipTenantFilter: false,
    query,
  }, res));
  return res.body;
}

describe('Myntra New tab (WP → New)', () => {
  before(async () => {
    memory = await MongoMemoryServer.create();
    await mongoose.connect(memory.getUri());
  });

  after(async () => {
    await mongoose.disconnect();
    if (memory) await memory.stop();
  });

  it('maps a WP Offline Myntra order to New and keeps WH-001 pack', () => {
    const mapped = mapMyntraOrder('100544376141', [
      detail('S-OFF', [{ sku: 'LEH-OFF', status_code: 'WP' }]),
    ]);
    assert.equal(mapped.status, 'New');
    assert.equal(orderStatus(mapped.channelLines), 'New');

    const [row] = applyDeskRules([{
      id: mapped.orderNo,
      orderNo: mapped.orderNo,
      status: mapped.status,
      channel: 'Myntra',
      paymentMode: mapped.paymentMode,
      createdAt: '2026-12-09',
      items: [{ sku: 'LEH-OFF', qty: 1, masterSkuId: 'm1' }],
      subOrders: [{ id: `${mapped.orderNo}-1`, sku: 'LEH-OFF', qty: 1 }],
    }], { physical: new Map([['m1', 5]]), virtual: new Map() });

    assert.equal(row.status, 'New');
    assert.equal(row.fulfilmentSource, 'Offline');
    assert.equal(row.routeNote, 'WH-001 pack');
  });

  it('maps a WP Myntra order to New and keeps Offline pack even when WH-001 ATS is 0', () => {
    const mapped = mapMyntraOrder('100544376139', [
      detail('S-VIR', [{ sku: 'LEH-VIR', status_code: 'WP' }]),
    ]);
    assert.equal(mapped.status, 'New');

    const [row] = applyDeskRules([{
      id: mapped.orderNo,
      orderNo: mapped.orderNo,
      status: mapped.status,
      channel: 'Myntra',
      paymentMode: mapped.paymentMode,
      createdAt: '2026-12-09',
      items: [{ sku: 'LEH-VIR', qty: 1, masterSkuId: 'm2' }],
      subOrders: [{ id: `${mapped.orderNo}-1`, sku: 'LEH-VIR', qty: 1 }],
    }], { physical: new Map([['m2', 0]]), virtual: new Map([['m2', 50]]) });

    assert.equal(row.status, 'New');
    assert.equal(row.fulfilmentSource, 'Offline');
    assert.match(row.routeNote, /Out of stock at WH-001\. Pack at WH-001/);
    assert.doesNotMatch(row.routeNote, /Vendor/);
  });

  it('New tab count matches New list for Myntra and All channels', async () => {
    const tenant = await Tenant.create({ name: 'New tab', slug: `newtab-${Date.now()}`, kind: 'merchant' });
    const product = await Product.create({ tenantId: tenant._id, name: 'Saree' });
    const sku = await MasterSku.create({
      tenantId: tenant._id, productId: product._id, code: 'SAREE-NT', name: 'Saree',
    });

    await Order.create([
      {
        tenantId: tenant._id, orderNo: 'MYN-NT-1', externalOrderId: 'NT1', channel: 'Myntra',
        status: 'New', paymentMode: 'COD', total: 999, source: 'channel_api',
        items: [{ sku: 'SAREE-NT', name: 'Saree', qty: 1, masterSkuId: sku._id }],
        channelLines: [{ sellerOrderId: 'S-NT1', sku: 'SAREE-NT', status: 'WP', qty: 1 }],
        createdAt: new Date('2026-12-09T10:00:00+05:30'),
      },
      {
        tenantId: tenant._id, orderNo: 'MYN-NT-2', externalOrderId: 'NT2', channel: 'Myntra',
        status: 'New', paymentMode: 'COD', total: 999, source: 'channel_api',
        items: [{ sku: 'SAREE-NT', name: 'Saree', qty: 1, masterSkuId: sku._id }],
        channelLines: [{ sellerOrderId: 'S-NT2', sku: 'SAREE-NT', status: 'WP', qty: 1 }],
        createdAt: new Date('2026-12-09T11:00:00+05:30'),
      },
      {
        tenantId: tenant._id, orderNo: 'MYN-NT-PK', externalOrderId: 'NTPK', channel: 'Myntra',
        status: 'Ready to Ship', paymentMode: 'COD', total: 999, source: 'channel_api',
        items: [{ sku: 'SAREE-NT', name: 'Saree', qty: 1, masterSkuId: sku._id }],
        channelLines: [{ sellerOrderId: 'S-NTPK', sku: 'SAREE-NT', status: 'PK', qty: 1 }],
        createdAt: new Date('2026-12-09T12:00:00+05:30'),
      },
      {
        tenantId: tenant._id, orderNo: 'SHP-NT-1', externalOrderId: 'SH1', channel: 'Shopify',
        status: 'New', paymentMode: 'COD', total: 500, source: 'channel_api',
        items: [{ sku: 'SAREE-NT', name: 'Saree', qty: 1, masterSkuId: sku._id }],
        createdAt: new Date('2026-12-09T09:00:00+05:30'),
      },
    ]);

    const myntraAll = await list(tenant, { channel: 'Myntra', status: 'all', page: 1, limit: 50 });
    const myntraNew = await list(tenant, { channel: 'Myntra', status: 'New', page: 1, limit: 50 });
    assert.equal(myntraAll.meta.counts.New, myntraNew.data.length);
    assert.equal(myntraAll.meta.counts.New, 2);
    assert.deepEqual(myntraNew.data.map((row) => row.id).sort(), ['MYN-NT-1', 'MYN-NT-2']);

    const allChannels = await list(tenant, { channel: 'all', status: 'all', page: 1, limit: 50 });
    const allNew = await list(tenant, { channel: 'all', status: 'New', page: 1, limit: 50 });
    assert.equal(allChannels.meta.counts.New, allNew.data.length);
    assert.equal(allChannels.meta.counts.New, 3);
  });

  it('backfill dry-run lists stuck Processing WP orders and apply moves only those to New', async () => {
    const tenant = await Tenant.create({ name: 'Backfill', slug: `bf-${Date.now()}`, kind: 'merchant' });
    await Order.create([
      {
        tenantId: tenant._id, orderNo: 'MYN-BF-1', externalOrderId: 'BF1', channel: 'Myntra',
        status: 'Processing', channelStatus: 'WP',
        items: [{ sku: 'A', qty: 1 }],
        channelLines: [{ sellerOrderId: 'S-BF1', sku: 'A', status: 'WP' }],
        subOrders: [{ id: 'MYN-BF-1-1', index: 1, sku: 'A', qty: 1, status: 'Processing' }],
      },
      {
        tenantId: tenant._id, orderNo: 'MYN-BF-PK', externalOrderId: 'BFPK', channel: 'Myntra',
        status: 'Ready to Ship', channelStatus: 'PK',
        items: [{ sku: 'A', qty: 1 }],
        channelLines: [{ sellerOrderId: 'S-BFPK', sku: 'A', status: 'PK' }],
      },
      {
        tenantId: tenant._id, orderNo: 'MYN-BF-SHIP', externalOrderId: 'BFSH', channel: 'Myntra',
        status: 'Dispatched', channelStatus: 'SH',
        items: [{ sku: 'A', qty: 1 }],
        channelLines: [{ sellerOrderId: 'S-BFSH', sku: 'A', status: 'SH' }],
      },
      {
        tenantId: tenant._id, orderNo: 'SHP-BF', externalOrderId: 'SHBF', channel: 'Shopify',
        status: 'Processing',
        items: [{ sku: 'A', qty: 1 }],
      },
    ]);

    const dry = await backfillMyntraNewStatus(tenant._id, { dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.updated, 0);
    assert.deepEqual(dry.orders.map((row) => row.orderNo), ['MYN-BF-1']);
    assert.equal((await Order.findOne({ orderNo: 'MYN-BF-1' }).setOptions({ skipTenantFilter: true })).status, 'Processing');

    const applied = await backfillMyntraNewStatus(tenant._id, { dryRun: false });
    assert.equal(applied.dryRun, false);
    assert.equal(applied.updated, 1);
    const fixed = await Order.findOne({ orderNo: 'MYN-BF-1' }).setOptions({ skipTenantFilter: true });
    assert.equal(fixed.status, 'New');
    assert.equal(fixed.subOrders[0].status, 'New');
    assert.equal((await Order.findOne({ orderNo: 'MYN-BF-PK' }).setOptions({ skipTenantFilter: true })).status, 'Ready to Ship');
    assert.equal((await Order.findOne({ orderNo: 'MYN-BF-SHIP' }).setOptions({ skipTenantFilter: true })).status, 'Dispatched');
    assert.equal((await Order.findOne({ orderNo: 'SHP-BF' }).setOptions({ skipTenantFilter: true })).status, 'Processing');
  });
});
