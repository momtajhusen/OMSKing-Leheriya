process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const Tenant = require('../src/models/Tenant');
const Order = require('../src/models/Order');
const Warehouse = require('../src/models/Warehouse');
const Shipment = require('../src/models/Shipment');
const NdrCase = require('../src/models/NdrCase');
const HandoverManifest = require('../src/models/HandoverManifest');
const CourierAccount = require('../src/models/CourierAccount');
const { mapScanStatus } = require('../src/adapters/couriers/delhivery');
const { bookShopify, bookOtherCourier, cancelShopifyLabel, assertStatusChange } = require('../src/services/ship.service');
const { applyTracking, convertNdrToRto } = require('../src/services/tracking.service');
const { handOver } = require('../src/services/handover.service');
const { cancelAmazonLabel } = require('../src/services/amazonLabel.service');

let replSet;

test.before(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replSet.getUri());
});

test.after(async () => {
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
});

const shopCreds = { shopUrl: 'shop.example', adminToken: 'shpat_test', apiMode: 'live' };
const delhiveryCreds = { apiToken: 'dlv-test', pickupWarehouse: 'WH-001', clientName: 'Leheriya' };

function delhiveryMock({ failLabelOnce = false } = {}) {
  const calls = [];
  let labelFailed = false;
  const request = async (method, url, opts = {}) => {
    calls.push({ method, url, body: opts.body });
    if (url.includes('pin-codes')) {
      return { status: 200, text: JSON.stringify({ delivery_codes: [{ postal_code: { pre_paid: 'Y', cash: 'Y' } }] }) };
    }
    if (url.includes('/api/cmu/create.json')) {
      await new Promise((resolve) => setTimeout(resolve, 30));
      const n = calls.filter((call) => call.url.includes('create.json')).length;
      return { status: 200, text: JSON.stringify({ packages: [{ waybill: `AWB-${n}`, status: 'Success' }] }) };
    }
    if (url.includes('packing_slip')) {
      if (failLabelOnce && !labelFailed) {
        labelFailed = true;
        throw new Error('label service down');
      }
      return { status: 200, text: '%PDF-1.4 label' };
    }
    if (url.includes('/api/p/edit')) return { status: 200, text: '{}' };
    throw new Error(`unexpected Delhivery call ${url}`);
  };
  return { calls, request };
}

function shopifyMock({ failCancelOnce = false } = {}) {
  const calls = [];
  let cancelFailed = false;
  const request = async (method, url, opts = {}) => {
    calls.push({ method, url, body: opts.body });
    if (url.includes('fulfillment_orders')) return { status: 200, text: JSON.stringify({ fulfillment_orders: [{ id: 77 }] }) };
    if (url.endsWith('/fulfillments.json')) return { status: 200, text: JSON.stringify({ fulfillment: { id: 88 } }) };
    if (url.includes('/cancel.json')) {
      if (failCancelOnce && !cancelFailed) {
        cancelFailed = true;
        throw new Error('shopify down');
      }
      return { status: 200, text: '{}' };
    }
    throw new Error(`unexpected Shopify call ${url}`);
  };
  return { calls, request };
}

async function seller() {
  const tenant = await Tenant.create({ name: 'Ship', slug: `ship-${Date.now()}-${Math.random().toString(16).slice(2)}`, kind: 'merchant' });
  await Warehouse.create({
    tenantId: tenant._id, code: 'WH-001', name: 'Pickup', type: 'physical', isPickup: true,
    address: { line1: 'Workshop lane', city: 'Jaipur', pincode: '302001' }, contactPhone: '9000000000',
  });
  return tenant;
}

async function shopifyOrder(tenantId, orderNo, extra = {}) {
  return Order.create({
    tenantId, orderNo, channel: 'Shopify', paymentMode: 'Prepaid', city: 'Jaipur 302001', externalOrderId: `gid-${orderNo}`,
    items: [{ name: 'Kurta', sku: 'KURTA', qty: 1 }], source: 'manual', ...extra,
  });
}

function deps(delhivery, shopify) {
  return { delhiveryCreds, delhiveryRequest: delhivery.request, shopifyCreds: shopCreds, shopifyRequest: shopify.request };
}

const createCalls = (mock) => mock.calls.filter((call) => call.url.includes('create.json')).length;
const fresh = (tenantId, orderNo) => Order.findOne({ tenantId, orderNo }).setOptions({ skipTenantFilter: true });

test('Delhivery scans before pickup (Manifested, Not Picked, Pickup Scheduled) are not treated as picked up', () => {
  assert.equal(mapScanStatus('Manifested'), '');
  assert.equal(mapScanStatus('Not Picked'), '');
  assert.equal(mapScanStatus('Pickup Scheduled'), '');
  assert.equal(mapScanStatus('Picked Up'), 'picked_up');
  assert.equal(mapScanStatus('In Transit'), 'in_transit');
});

test('Delhivery StatusType UD with Pickup scheduled is still pre-pickup, not NDR', () => {
  // Live packages often ship StatusType=UD before pickup; Instructions stay "Pickup scheduled".
  assert.equal(mapScanStatus('UD Pickup scheduled'), '');
  assert.equal(mapScanStatus('Pending UD Pickup Scheduled'), '');
  assert.equal(mapScanStatus('UD Manifested'), '');
  assert.equal(mapScanStatus('UD Consignee not available'), 'ndr');
});

test('a false NDR from Pickup scheduled does not block Cancel Label', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-NDR-FALSE', {
    status: 'Dispatched',
    awb: 'AWB-NDR-FALSE',
    courier: 'Delhivery',
    labelGeneratedAt: new Date(),
  });
  await Shipment.create({
    tenantId: tenant._id,
    orderNo: 'S-NDR-FALSE',
    channel: 'shopify',
    courier: 'delhivery',
    awb: 'AWB-NDR-FALSE',
    status: 'booked',
    deliveryStatus: 'ndr',
    trackingEvents: [{
      status: 'ndr',
      detail: 'Pickup scheduled',
      attempt: 0,
      eventKey: 'AWB-NDR-FALSE:ndr:current',
      at: new Date(),
    }],
    bookedAt: new Date(),
  });
  const delhivery = delhiveryMock();
  const shopify = shopifyMock();
  await cancelShopifyLabel(tenant._id, 'S-NDR-FALSE', { deps: deps(delhivery, shopify) });
  assert.equal((await fresh(tenant._id, 'S-NDR-FALSE')).status, 'New');
  assert.equal((await fresh(tenant._id, 'S-NDR-FALSE')).awb, '');
});

test('two label clicks at once book one AWB', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-1');
  const delhivery = delhiveryMock();
  const shopify = shopifyMock();
  const results = await Promise.allSettled([
    bookShopify(tenant._id, 'S-1', deps(delhivery, shopify)),
    bookShopify(tenant._id, 'S-1', deps(delhivery, shopify)),
  ]);
  assert.ok(results.some((row) => row.status === 'fulfilled'));
  assert.equal(createCalls(delhivery), 1);
  assert.equal(await Shipment.countDocuments({ tenantId: tenant._id, orderNo: 'S-1', status: 'booked' }), 1);
});

test('Delhivery create uses Shopify channel order id, never OMS SHP orderNo', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'SHP-19119416836189', {
    channelOrderNo: '#70084-LEH',
    externalOrderId: '19119416836189',
  });
  const delhivery = delhiveryMock();
  await bookShopify(tenant._id, 'SHP-19119416836189', deps(delhivery, shopifyMock()));
  const created = delhivery.calls.find((call) => call.url.includes('create.json'));
  assert.ok(created, 'Delhivery create was called');
  const raw = String(created.body || '');
  const encoded = raw.match(/data=([^&]+)/)?.[1] || '';
  const payload = decodeURIComponent(encoded);
  assert.match(payload, /"order":"70084-LEH"/);
  assert.doesNotMatch(payload, /SHP-19119416836189/);
  assert.equal(await Shipment.countDocuments({
    tenantId: tenant._id, orderNo: 'SHP-19119416836189', status: 'booked',
  }), 1, 'OMS shipment still keys on SHP orderNo');
});

test('an AWB booked at Delhivery is saved even if the label PDF fails, and a retry does not book again', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-2');
  const delhivery = delhiveryMock({ failLabelOnce: true });
  const shopify = shopifyMock();
  // Packing slip failure must not hide the AWB on the order.
  const first = await bookShopify(tenant._id, 'S-2', deps(delhivery, shopify));
  assert.equal(first.awb, 'AWB-1');
  assert.equal((await fresh(tenant._id, 'S-2')).awb, 'AWB-1');
  const shipment = await bookShopify(tenant._id, 'S-2', deps(delhivery, shopify));
  assert.equal(createCalls(delhivery), 1);
  assert.equal(shipment.awb, 'AWB-1');
  assert.ok(shipment.labelPdf);
  assert.equal((await fresh(tenant._id, 'S-2')).awb, 'AWB-1');
});

test('a retry after the order save failed puts the AWB on the order without calling the courier', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-3');
  await Shipment.create({
    tenantId: tenant._id, orderNo: 'S-3', channel: 'shopify', courier: 'delhivery', awb: 'AWB-X',
    status: 'booked', shopifyFulfillmentId: '88', labelPdf: '%PDF-1.4', bookedAt: new Date(),
  });
  const delhivery = delhiveryMock();
  await bookShopify(tenant._id, 'S-3', deps(delhivery, shopifyMock()));
  const order = await fresh(tenant._id, 'S-3');
  assert.equal(order.awb, 'AWB-X');
  assert.equal(order.status, 'Ready to Ship', 'label book is Ready to Ship until courier pickup — not Dispatched');
  assert.ok(order.labelGeneratedAt);
  assert.equal(delhivery.calls.length, 0);
});

test('successful Delhivery book stamps Ready to Ship, not Dispatched (Shopify sync alone must not Dispatch)', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-RTS');
  await bookShopify(tenant._id, 'S-RTS', deps(delhiveryMock(), shopifyMock()));
  const order = await fresh(tenant._id, 'S-RTS');
  assert.equal(order.awb, 'AWB-1');
  assert.equal(order.status, 'Ready to Ship');
});

test('booked Delhivery AWB with empty order.awb is stamped on retry even without Shopify fulfillment', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-3b');
  await Shipment.create({
    tenantId: tenant._id, orderNo: 'S-3b', channel: 'shopify', courier: 'delhivery',
    awb: 'AWB-ORPHAN', status: 'booked', bookedAt: new Date(),
  });
  const delhivery = delhiveryMock();
  await bookShopify(tenant._id, 'S-3b', deps(delhivery, shopifyMock()));
  const order = await fresh(tenant._id, 'S-3b');
  assert.equal(order.awb, 'AWB-ORPHAN');
  assert.equal(order.courier, 'Delhivery');
  assert.equal(createCalls(delhivery), 0);
});

test('Ready to hand over + Schedule Pickup still allows Cancel Label until courier scan picked up', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-HANDOVER-CXL');
  const delhivery = delhiveryMock();
  const shopify = shopifyMock();
  await bookShopify(tenant._id, 'S-HANDOVER-CXL', deps(delhivery, shopify));
  const { manifests } = await handOver(tenant._id, null, ['S-HANDOVER-CXL']);
  const manifestNo = manifests[0].manifestNo;
  await Order.updateOne(
    { tenantId: tenant._id, orderNo: 'S-HANDOVER-CXL' },
    { $set: { manifestPickupId: 'PKP-20261212-1' } },
  ).setOptions({ skipTenantFilter: true });
  const foreign = {
    request: async (method, url, opts = {}) => {
      if (url.includes('/cancel.json')) {
        return {
          status: 422,
          text: JSON.stringify({ errors: 'The api_client does not have access to the fulfillment.' }),
        };
      }
      return shopify.request(method, url, opts);
    },
  };
  await cancelShopifyLabel(tenant._id, 'S-HANDOVER-CXL', { deps: deps(delhivery, foreign) });
  const order = await fresh(tenant._id, 'S-HANDOVER-CXL');
  assert.equal(order.awb, '');
  assert.equal(order.status, 'New');
  assert.equal(order.handoverAt, null);
  assert.equal(order.manifestNo, '');
  assert.equal(order.manifestPickupId, '');
  const manifest = await HandoverManifest.findOne({ tenantId: tenant._id, manifestNo }).setOptions({ skipTenantFilter: true });
  assert.equal((manifest.rows || []).some((row) => row.orderNo === 'S-HANDOVER-CXL'), false);
});

test('Mark Dispatched (pickedUpAt) before a courier scan still allows Cancel Label', async () => {
  // Ready for pickup / Mark Dispatched stamps pickedUpAt; Cancel stays until the courier actually scans.
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-MARK-DISP-CXL');
  const delhivery = delhiveryMock();
  const shopify = shopifyMock();
  await bookShopify(tenant._id, 'S-MARK-DISP-CXL', deps(delhivery, shopify));
  await Order.updateOne(
    { tenantId: tenant._id, orderNo: 'S-MARK-DISP-CXL' },
    { $set: { status: 'Dispatched', pickedUpAt: new Date() } },
  ).setOptions({ skipTenantFilter: true });
  await cancelShopifyLabel(tenant._id, 'S-MARK-DISP-CXL', { deps: deps(delhivery, shopify) });
  const order = await fresh(tenant._id, 'S-MARK-DISP-CXL');
  assert.equal(order.awb, '');
  assert.equal(order.status, 'New');
  assert.equal(order.pickedUpAt, null);
});

test('a label cannot be cancelled once the courier picked the parcel up', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-4');
  const delhivery = delhiveryMock();
  const shopify = shopifyMock();
  await bookShopify(tenant._id, 'S-4', deps(delhivery, shopify));
  await applyTracking(tenant._id, { orderNo: 'S-4', awb: 'AWB-1', status: 'picked_up', eventKey: 'p' });
  await assert.rejects(cancelShopifyLabel(tenant._id, 'S-4', { deps: deps(delhivery, shopify) }), /picked/i);
  const order = await fresh(tenant._id, 'S-4');
  assert.equal(order.status, 'Dispatched');
  assert.equal(order.awb, 'AWB-1');
});

test('a cancel that fails at Shopify can be retried without cancelling the AWB twice', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-5');
  const delhivery = delhiveryMock();
  const shopify = shopifyMock({ failCancelOnce: true });
  await bookShopify(tenant._id, 'S-5', deps(delhivery, shopify));
  await assert.rejects(cancelShopifyLabel(tenant._id, 'S-5', { deps: deps(delhivery, shopify) }));
  await cancelShopifyLabel(tenant._id, 'S-5', { deps: deps(delhivery, shopify) });
  assert.equal(delhivery.calls.filter((call) => call.url.includes('/api/p/edit')).length, 1);
  assert.equal((await Shipment.findOne({ tenantId: tenant._id, orderNo: 'S-5' })).status, 'cancelled');
  assert.equal((await fresh(tenant._id, 'S-5')).status, 'New');
});

const bluedartCancelCreds = {
  apiMode: 'sandbox',
  clientId: 'bd-client',
  clientSecret: 'bd-secret',
  loginId: 'DEL79448',
  licenceKey: 'licence-secret',
  customerCode: '871102',
};

function bluedartCancelMock() {
  const calls = [];
  const request = async (method, url) => {
    calls.push({ method, url });
    if (url.includes('/token/v1/login') || url.includes('JWTToken')) {
      return { status: 200, text: JSON.stringify({ JWTToken: 'tok' }), headers: {} };
    }
    if (url.includes('CancelWaybill')) {
      return { status: 200, text: JSON.stringify({ CancelWaybillResult: { AWBNo: '80201425146' } }) };
    }
    return { status: 200, text: '{}' };
  };
  return { calls, request };
}

test('cancel finds Bluedart AWB on the order even when shipment courier is a display name', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-BD-ORPHAN', { status: 'Ready to Ship', awb: '80201425146', courier: 'Bluedart' });
  await Shipment.create({
    tenantId: tenant._id,
    orderNo: 'S-BD-ORPHAN',
    channel: 'shopify',
    courier: 'Bluedart', // display name — old rows; cancel must still match
    awb: '80201425146',
    status: 'booked',
    bookedAt: new Date(),
  });
  const blue = bluedartCancelMock();
  const shopify = shopifyMock();
  await cancelShopifyLabel(tenant._id, 'S-BD-ORPHAN', {
    deps: {
      bluedartCreds: bluedartCancelCreds,
      bluedartRequest: blue.request,
      shopifyCreds: shopCreds,
      shopifyRequest: shopify.request,
    },
  });
  assert.ok(blue.calls.some((c) => String(c.url).includes('CancelWaybill')));
  const order = await fresh(tenant._id, 'S-BD-ORPHAN');
  assert.equal(order.awb, '');
  assert.equal(order.courier, '');
  assert.equal(order.status, 'New');
  assert.equal((await Shipment.findOne({ tenantId: tenant._id, orderNo: 'S-BD-ORPHAN' })).status, 'cancelled');
});

test('cancel clears order AWB when shipment row is missing but order still shows Bluedart AWB', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-BD-ONLY', { status: 'Dispatched', awb: '80201425146', courier: 'Bluedart', labelGeneratedAt: new Date() });
  const blue = bluedartCancelMock();
  const shopify = shopifyMock();
  await cancelShopifyLabel(tenant._id, 'S-BD-ONLY', {
    deps: {
      bluedartCreds: bluedartCancelCreds,
      bluedartRequest: blue.request,
      shopifyCreds: shopCreds,
      shopifyRequest: shopify.request,
    },
  });
  assert.ok(blue.calls.some((c) => String(c.url).includes('CancelWaybill')));
  const order = await fresh(tenant._id, 'S-BD-ONLY');
  assert.equal(order.awb, '');
  assert.equal(order.courier, '');
  assert.equal(order.status, 'New');
});

test('cancel with no AWB anywhere says so clearly, not a false courier-list message alone', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-NO-AWB');
  await assert.rejects(
    () => cancelShopifyLabel(tenant._id, 'S-NO-AWB', { deps: deps(delhiveryMock(), shopifyMock()) }),
    /no.*AWB|nothing to cancel/i,
  );
});

test('a delivered or in-transit scan after RTO does not mark the order delivered', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-6', { status: 'Dispatched', awb: 'AWB-6', courier: 'Delhivery' });
  await applyTracking(tenant._id, { orderNo: 'S-6', awb: 'AWB-6', status: 'rto', eventKey: 'r' });
  await applyTracking(tenant._id, { orderNo: 'S-6', awb: 'AWB-6', status: 'delivered', eventKey: 'd' });
  const order = await fresh(tenant._id, 'S-6');
  assert.equal(order.status, 'Dispatched');
  assert.equal(order.channelStatus, 'RTO');
});

test('tracking never revives a cancelled order or moves a delivered one backwards', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-7', { status: 'Cancelled', awb: 'AWB-7' });
  await applyTracking(tenant._id, { orderNo: 'S-7', awb: 'AWB-7', status: 'in_transit', eventKey: 't' });
  assert.equal((await fresh(tenant._id, 'S-7')).status, 'Cancelled');
  await shopifyOrder(tenant._id, 'S-8', { status: 'Dispatched', awb: 'AWB-8' });
  await applyTracking(tenant._id, { orderNo: 'S-8', awb: 'AWB-8', status: 'delivered', eventKey: 'd' });
  await applyTracking(tenant._id, { orderNo: 'S-8', awb: 'AWB-8', status: 'in_transit', eventKey: 't' });
  assert.equal((await fresh(tenant._id, 'S-8')).status, 'Delivered');
});

test('a scan for a cancelled AWB creates no new shipment and changes nothing', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-9');
  await Shipment.create({ tenantId: tenant._id, orderNo: 'S-9', channel: 'shopify', courier: 'delhivery', awb: 'OLD-AWB', status: 'cancelled' });
  await applyTracking(tenant._id, { orderNo: 'S-9', awb: 'OLD-AWB', status: 'in_transit', eventKey: 't' });
  assert.equal(await Shipment.countDocuments({ tenantId: tenant._id, orderNo: 'S-9', status: 'booked' }), 0);
  assert.equal((await fresh(tenant._id, 'S-9')).status, 'New');
});

test('an AWB already on another order cannot be reused, and tracking stays on its own order', async () => {
  const tenant = await seller();
  await CourierAccount.create({ tenantId: tenant._id, code: 'bluedart', name: 'Blue Dart', status: 'active', source: 'own' });
  await shopifyOrder(tenant._id, 'S-10');
  await shopifyOrder(tenant._id, 'S-11');
  const shopify = shopifyMock();
  await bookOtherCourier(tenant._id, 'S-10', { courier: 'bluedart', awb: 'BD-1' }, { shopifyCreds: shopCreds, shopifyRequest: shopify.request });
  await assert.rejects(
    bookOtherCourier(tenant._id, 'S-11', { courier: 'bluedart', awb: 'BD-1' }, { shopifyCreds: shopCreds, shopifyRequest: shopify.request }),
    /already/i,
  );
  await Shipment.create({ tenantId: tenant._id, orderNo: 'S-11', channel: 'shopify', courier: 'bluedart', awb: 'BD-1', status: 'booked' });
  await applyTracking(tenant._id, { orderNo: 'S-11', awb: 'BD-1', status: 'in_transit', eventKey: 'x' });
  const mine = await Shipment.findOne({ tenantId: tenant._id, orderNo: 'S-11' });
  const other = await Shipment.findOne({ tenantId: tenant._id, orderNo: 'S-10' });
  assert.equal(mine.trackingEvents.length, 1);
  assert.equal(other.trackingEvents.length, 0);
});

test('no label is booked for a cancelled order', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-12', { status: 'Cancelled' });
  const delhivery = delhiveryMock();
  await assert.rejects(bookShopify(tenant._id, 'S-12', deps(delhivery, shopifyMock())), /Cancelled/);
  assert.equal(delhivery.calls.length, 0);
});

test('an order with a booked AWB cannot be cancelled or reopened by hand until the label is cancelled', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-13');
  await bookShopify(tenant._id, 'S-13', deps(delhiveryMock(), shopifyMock()));
  const order = await fresh(tenant._id, 'S-13');
  await assert.rejects(assertStatusChange(tenant._id, order, 'Cancelled'), /label/i);
  await assert.rejects(assertStatusChange(tenant._id, order, 'New'), /label/i);
  await shopifyOrder(tenant._id, 'S-14', { status: 'Delivered', pickedUpAt: new Date() });
  await assert.rejects(assertStatusChange(tenant._id, await fresh(tenant._id, 'S-14'), 'New'), /left the warehouse/i);
});

test('an Amazon label cannot be cancelled after pickup', async () => {
  const tenant = await seller();
  await Order.create({ tenantId: tenant._id, orderNo: 'AMZ-1', channel: 'Amazon', status: 'Ready to Ship', awb: 'TBA1', pickedUpAt: new Date(), items: [{ sku: 'K', qty: 1 }] });
  await Shipment.create({ tenantId: tenant._id, orderNo: 'AMZ-1', channel: 'amazon', courier: 'amazon', awb: 'TBA1', status: 'booked' });
  await assert.rejects(cancelAmazonLabel(tenant._id, 'AMZ-1'), /picked up/i);
  assert.equal((await Shipment.findOne({ tenantId: tenant._id, orderNo: 'AMZ-1' })).status, 'booked');
});

test('NDR cannot be turned into RTO for a delivered order', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-15', { status: 'Delivered', awb: 'AWB-15' });
  await NdrCase.create({ tenantId: tenant._id, orderNo: 'S-15', awb: 'AWB-15', status: 'open' });
  await assert.rejects(convertNdrToRto(tenant._id, 'S-15'), /delivered/i);
  assert.equal((await fresh(tenant._id, 'S-15')).channelStatus || '', '');
});

test('two hand-over clicks at once put an order on one manifest only', async () => {
  const tenant = await seller();
  await shopifyOrder(tenant._id, 'S-16', { status: 'Dispatched', awb: 'AWB-16', courier: 'Delhivery', labelGeneratedAt: new Date() });
  await Promise.allSettled([handOver(tenant._id, null, ['S-16']), handOver(tenant._id, null, ['S-16'])]);
  const manifests = await HandoverManifest.find({ tenantId: tenant._id }).lean();
  assert.equal(manifests.reduce((sum, row) => sum + row.rows.filter((r) => r.orderNo === 'S-16').length, 0), 1);
});
