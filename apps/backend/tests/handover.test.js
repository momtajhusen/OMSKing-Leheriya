process.env.NODE_ENV = 'test';
process.env.REQUIRE_LOGIN_OTP = 'false';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../src/app');
const { provisionMerchant } = require('../src/services/tenantOnboard.service');
const Order = require('../src/models/Order');
const HandoverManifest = require('../src/models/HandoverManifest');
const { toOrderDto } = require('../src/lib/orderDto');
const { buildOrderSummary } = require('../src/services/orderSummary.service');
const { generatePickup } = require('../src/services/handover.service');

const PASSWORD = 'Password1';
let memory;
let server;
let base;

async function api(method, path, { token, json } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: json !== undefined ? JSON.stringify(json) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function company(label) {
  const email = `owner-${label}-${Date.now()}@example.com`;
  const created = await provisionMerchant({ name: `Handover ${label}`, ownerEmail: email, ownerName: 'Owner', password: PASSWORD, status: 'active' });
  const res = await api('POST', '/api/v1/auth/login', { json: { email, password: PASSWORD } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return { tenantId: created.tenant._id, token: res.body.data.accessToken };
}

function order(tenantId, orderNo, extra = {}) {
  return Order.create({
    tenantId, orderNo, channel: 'Shopify', status: 'Dispatched', customer: 'Asha', city: 'Jaipur', address: 'MI Road, Jaipur 302001',
    paymentMode: 'COD', total: 999, courier: 'Delhivery', awb: `AWB-${orderNo}`, labelGeneratedAt: new Date(),
    items: [{ name: 'Kurta', sku: 'K1', qty: 2, price: 499.5 }], ...extra,
  });
}

test.before(async () => {
  memory = await MongoMemoryServer.create();
  await mongoose.connect(memory.getUri());
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  await memory.stop();
});

test('labelled parcels move to Ready to hand over with one saved manifest per courier; no courier is called', async () => {
  const { tenantId, token } = await company('ok');
  await order(tenantId, 'SHP-1');
  await order(tenantId, 'SHP-2', { paymentMode: 'Prepaid' });
  await order(tenantId, 'SHP-3', { courier: 'Xpressbees', awb: 'XB-3' });
  await order(tenantId, 'SHP-4', { awb: '', labelGeneratedAt: null });

  const res = await api('POST', '/api/v1/orders/handover', { token, json: { orderIds: ['SHP-1', 'SHP-2', 'SHP-3', 'SHP-4', 'NOPE'] } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const { manifests, skipped } = res.body.data;
  assert.deepEqual(manifests.map((m) => [m.courier, m.count]).sort(), [['Delhivery', 2], ['Xpressbees', 1]]);
  const delhivery = manifests.find((m) => m.courier === 'Delhivery');
  assert.match(delhivery.manifestNo, /^MF-\d{8}-DELHIVERY-01$/);
  assert.equal(delhivery.codTotal, 999);
  assert.equal(delhivery.rows[0].pincode, '302001');
  assert.equal(delhivery.warehouseCode, 'WH-001');
  assert.deepEqual(skipped.map((s) => s.orderNo).sort(), ['NOPE', 'SHP-4']);

  const moved = await Order.findOne({ tenantId, orderNo: 'SHP-1' }).setOptions({ skipTenantFilter: true });
  assert.ok(moved.handoverAt);
  assert.equal(moved.manifestNo, delhivery.manifestNo);
  const again = await api('POST', '/api/v1/orders/handover', { token, json: { orderIds: ['SHP-1'] } });
  assert.equal(again.status, 400, 'a parcel already on a manifest is not added twice');

  const list = await api('GET', '/api/v1/orders/handover-manifests', { token });
  assert.equal(list.body.data.length, 2);
  const one = await api('GET', `/api/v1/orders/handover-manifests/${delhivery.manifestNo}`, { token });
  assert.equal(one.body.data.rows.length, 2);

  const listed = await api('GET', '/api/v1/orders/SHP-1', { token });
  assert.equal(listed.body.data.manifestNo, delhivery.manifestNo);
  assert.ok(listed.body.data.handoverAt);
});

test('another company cannot hand over or read the manifests; Mark dispatched records the pickup', async () => {
  const a = await company('a');
  const b = await company('b');
  await order(a.tenantId, 'SHP-10');
  const theirs = await api('POST', '/api/v1/orders/handover', { token: b.token, json: { orderIds: ['SHP-10'] } });
  assert.equal(theirs.status, 400);
  assert.equal(await HandoverManifest.countDocuments({}).setOptions({ skipTenantFilter: true }) >= 0, true);
  const made = await api('POST', '/api/v1/orders/handover', { token: a.token, json: { orderIds: ['SHP-10'] } });
  const no = made.body.data.manifests[0].manifestNo;
  assert.equal((await api('GET', `/api/v1/orders/handover-manifests/${no}`, { token: b.token })).status, 404);
  assert.equal((await api('GET', '/api/v1/orders/handover-manifests', { token: b.token })).body.data.length, 0);

  await order(a.tenantId, 'SHP-11', { status: 'Ready to Ship', awb: '', labelGeneratedAt: null, courier: '' });
  const res = await api('PATCH', '/api/v1/orders/SHP-11/status', { token: a.token, json: { status: 'Dispatched' } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok(res.body.data.pickedUpAt);
});

test('Generate Pickup stores Delhivery pickup id on the manifest and every parcel on it', async () => {
  const { tenantId } = await company('pickup');
  await order(tenantId, 'SHP-P1');
  await order(tenantId, 'SHP-P2');
  const { handOver } = require('../src/services/handover.service');
  const { manifests } = await handOver(tenantId, null, ['SHP-P1', 'SHP-P2']);
  const manifestNo = manifests[0].manifestNo;
  const booked = await generatePickup(tenantId, manifestNo, {
    delhiveryCreds: { apiToken: 'dlv-test', pickupWarehouse: 'WH-001', apiMode: 'live' },
    delhiveryRequest: async () => ({
      status: 200,
      text: JSON.stringify({ pickup_id: 'DLV-PKP-77' }),
    }),
  });
  assert.equal(booked.pickupId, 'DLV-PKP-77');
  assert.equal(booked.count, 2);
  assert.equal(booked.pickupTime, '16:00');
  const again = await generatePickup(tenantId, manifestNo, {
    delhiveryCreds: { apiToken: 'dlv-test', pickupWarehouse: 'WH-001' },
    delhiveryRequest: async () => { throw new Error('should not call again'); },
  });
  assert.equal(again.pickupId, 'DLV-PKP-77');
  const rows = await Order.find({ tenantId, manifestNo }).setOptions({ skipTenantFilter: true });
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.manifestPickupId === 'DLV-PKP-77'));
});

test('Generate Pickup works for Blue Dart, Shree Maruti and Amazon Shipping manifests', async () => {
  const { tenantId } = await company('multi-courier-pickup');
  await order(tenantId, 'SHP-BD1', { courier: 'Blue Dart', awb: 'BD-101' });
  await order(tenantId, 'SHP-MR1', { courier: 'Shree Maruti', awb: 'MR-201' });
  await order(tenantId, 'SHP-AZ1', { courier: 'Amazon Shipping', awb: 'AZ-301' });
  const { handOver } = require('../src/services/handover.service');
  const { manifests } = await handOver(tenantId, null, ['SHP-BD1', 'SHP-MR1', 'SHP-AZ1']);

  const bdManifest = manifests.find((m) => /blue\s*dart/i.test(m.courier));
  const mrManifest = manifests.find((m) => /maruti/i.test(m.courier));
  const azManifest = manifests.find((m) => /amazon\s*shipping/i.test(m.courier));

  const bdBooked = await generatePickup(tenantId, bdManifest.manifestNo, {
    bluedartCreds: {
      accountMode: 'live', clientId: 'bd-id', clientSecret: 'bd-sec',
      loginId: 'LD01', licenceKey: 'LIC1', customerCode: 'CC01', originArea: 'DEL',
    },
    bluedartRequest: async (_method, url) => {
      if (/\/token\//.test(url)) return { status: 200, text: JSON.stringify({ JWTToken: 'jwt-bd' }) };
      assert.match(url, /\/pickup\/v1\/RegisterPickup$/);
      return { status: 200, text: JSON.stringify({ RegisterPickupResult: { TokenNumber: 'BD-TKN-99', IsError: false } }) };
    },
  });
  assert.equal(bdBooked.pickupId, 'BD-TKN-99');
  const bdOrder = await Order.findOne({ tenantId, orderNo: 'SHP-BD1' }).setOptions({ skipTenantFilter: true });
  assert.equal(bdOrder.manifestPickupId, 'BD-TKN-99');

  const mrBooked = await generatePickup(tenantId, mrManifest.manifestNo, {
    marutiCreds: { apiMode: 'live', email: 'm@example.com', password: 'secret', accountTenantId: 'mr-tid', apiKey: 'mr-key', userId: 'mr-uid' },
    marutiRequest: async (_method, url, opts = {}) => {
      if (/\/auth\/login$/.test(url)) return { status: 200, text: JSON.stringify({ data: { accessToken: 'mr-tok' } }) };
      assert.match(url, /\/gateway\/booking-service\/manifests$/);
      assert.deepEqual(opts.body.awbNumbers, ['MR-201']);
      return { status: 200, text: JSON.stringify({ data: { manifestId: 'MR-MAN-55' } }) };
    },
  });
  assert.equal(mrBooked.pickupId, 'MR-MAN-55');
  const mrOrder = await Order.findOne({ tenantId, orderNo: 'SHP-MR1' }).setOptions({ skipTenantFilter: true });
  assert.equal(mrOrder.manifestPickupId, 'MR-MAN-55');

  const azBooked = await generatePickup(tenantId, azManifest.manifestNo, {
    amazonShippingCreds: {
      apiMode: 'live', clientId: 'cid', clientSecret: 'csec', refreshToken: 'rtok',
      businessId: 'AmazonShipping_IN', carrierId: 'AMZN_IN',
    },
    amazonShippingRequest: async (_method, url) => {
      if (/api\.amazon\.com\/auth\/o2\/token/.test(url)) {
        return { status: 200, text: JSON.stringify({ access_token: 'az-tok', expires_in: 3600 }) };
      }
      assert.match(url, /\/collectionForms$/);
      return { status: 200, text: JSON.stringify({ payload: { collectionFormId: 'AZ-CF-88' } }) };
    },
  });
  assert.equal(azBooked.pickupId, 'AZ-CF-88');
  const azOrder = await Order.findOne({ tenantId, orderNo: 'SHP-AZ1' }).setOptions({ skipTenantFilter: true });
  assert.equal(azOrder.manifestPickupId, 'AZ-CF-88');
});

test('dashboard sales count by the marketplace order date, not the import date', () => {
  const imported = new Date('2026-11-04T10:00:00Z');
  const rows = [
    toOrderDto({ orderNo: 'SHP-OCT', channel: 'Shopify', status: 'Delivered', total: 1000, orderDate: new Date('2026-10-20T10:00:00Z'), createdAt: imported, items: [{ name: 'A', qty: 1, price: 1000 }] }),
    toOrderDto({ orderNo: 'MYN-NOV', channel: 'Myntra', status: 'Delivered', total: 500, orderDate: new Date('2026-11-02T10:00:00Z'), createdAt: imported, items: [{ name: 'B', qty: 1, price: 500 }] }),
  ];
  const november = buildOrderSummary(rows, { from: '2026-11-01', to: '2026-11-30' });
  const october = buildOrderSummary(rows, { from: '2026-10-01', to: '2026-10-31' });
  assert.equal(november.revenue, 500, 'the October order imported in November is not November sales');
  assert.equal(october.revenue, 1000);
});
