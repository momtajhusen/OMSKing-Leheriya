process.env.NODE_ENV = 'test';
process.env.CHANNEL_ENCRYPTION_KEY = 'vendor-order-link-test-key';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../src/app');
const { provisionMerchant } = require('../src/services/tenantOnboard.service');
const Vendor = require('../src/models/Vendor');
const User = require('../src/models/User');
const { signVendorOrderLink, verifyVendorOrderLink } = require('../src/lib/vendorOrderLink');
const { vendorOrderUrl } = require('../src/services/notify.service');

let memory;
let server;
let base;
let merchant;

async function api(method, path, { json } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: json !== undefined ? { 'content-type': 'application/json' } : {},
    body: json !== undefined ? JSON.stringify(json) : undefined,
  });
  const text = await res.text();
  let body = null;
  if (text) {
    try { body = JSON.parse(text); } catch { body = { raw: text }; }
  }
  return { status: res.status, body };
}

test.before(async () => {
  memory = await MongoMemoryServer.create();
  await mongoose.connect(memory.getUri());
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  merchant = await provisionMerchant({
    name: 'Link Shop',
    slug: `link-shop-${Date.now()}`,
    ownerName: 'Owner',
    ownerEmail: `owner-link-${Date.now()}@example.com`,
    password: 'Password1!abc',
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  await memory.stop();
});

test('signed vendor order link round-trips tenant, vendor and order', () => {
  const tenantId = merchant.tenant._id;
  const vendorId = new mongoose.Types.ObjectId();
  const token = signVendorOrderLink({ tenantId, vendorId, orderNo: 'SHP-LINK-1' });
  const got = verifyVendorOrderLink(token);
  assert.equal(got.tenantId, String(tenantId));
  assert.equal(got.vendorId, String(vendorId));
  assert.equal(got.orderNo, 'SHP-LINK-1');
  assert.throws(() => verifyVendorOrderLink('not-a-jwt'), /invalid or has expired/i);
});

test('vendorOrderUrl uses /auth/vendor-link when vendor id is known', () => {
  const url = vendorOrderUrl(
    { orderNo: 'SHP-LINK-2' },
    { tenantId: merchant.tenant._id, vendorId: new mongoose.Types.ObjectId() },
  );
  assert.match(url, /\/auth\/vendor-link\?t=/);
  const token = decodeURIComponent(url.split('t=')[1]);
  assert.equal(verifyVendorOrderLink(token).orderNo, 'SHP-LINK-2');
});

test('POST /auth/vendor-link creates vendor login and returns a session', async () => {
  const vendor = await Vendor.create({
    tenantId: merchant.tenant._id,
    name: 'WA Vendor',
    nameNorm: 'wa vendor',
    email: `wa.vendor.${Date.now()}@example.com`,
    phone: '919888877700',
  });
  const token = signVendorOrderLink({
    tenantId: merchant.tenant._id,
    vendorId: vendor._id,
    orderNo: 'SHP-LINK-3',
  });
  const before = await User.countDocuments({ tenantId: merchant.tenant._id, email: vendor.email });
  assert.equal(before, 0);

  const res = await api('POST', '/api/v1/auth/vendor-link', { json: { token } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok(res.body.data.accessToken);
  assert.equal(res.body.data.user.role, 'vendor');
  assert.equal(res.body.data.redirectTo, '/vendor/orders');
  assert.equal(res.body.data.orderNo, 'SHP-LINK-3');

  const user = await User.findOne({ tenantId: merchant.tenant._id, email: vendor.email })
    .setOptions({ skipTenantFilter: true });
  assert.ok(user);
  assert.ok(user.assignedVendorIds.some((id) => String(id) === String(vendor._id)));

  const again = await api('POST', '/api/v1/auth/vendor-link', { json: { token } });
  assert.equal(again.status, 200);
  assert.equal(again.body.data.user.email, vendor.email);
});
