process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const { hashPassword } = require('../src/lib/password');
const { als } = require('../src/lib/tenantContext');
const Tenant = require('../src/models/Tenant');
const User = require('../src/models/User');
const Role = require('../src/models/Role');
const Inventory = require('../src/models/Inventory');
const MasterSku = require('../src/models/MasterSku');
const Warehouse = require('../src/models/Warehouse');
const { ingestPulledCatalog } = require('../src/services/catalogPull.service');
const { setInventoryAuthority } = require('../src/services/warehouse.service');
const app = require('../src/app');

const OFFLINE_LOCATION = '76829392989';
const VIRTUAL_LOCATION = '62567448669';

let memory;
let server;
let base;

async function login(email) {
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'Password1' }),
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  return body.data.accessToken;
}

test.before(async () => {
  memory = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(memory.getUri());
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (memory) await memory.stop();
});

async function shop(label) {
  const tenant = await Tenant.create({ name: label, slug: `${label}-${Date.now()}`, kind: 'merchant', status: 'active' });
  const role = await Role.create({ tenantId: tenant._id, code: 'catalog_viewer', name: 'Catalog viewer', permissions: ['catalog.view'] });
  const email = `${label}-${Date.now()}@example.com`;
  await User.create({
    tenantId: tenant._id,
    fullName: 'Catalog Viewer',
    email,
    passwordHash: await hashPassword('Password1'),
    roleId: role._id,
    status: 'active',
    emailVerified: true,
  });
  return { tenant, email };
}

function listing(code, variantId) {
  return {
    channelSkuCode: code,
    channelVariantId: variantId,
    channelProductId: `prod-${variantId}`,
    channelTitle: code,
    price: 1499,
  };
}

test('Shopify catalog pull writes Offline and Virtual stock onto Products for new SKUs', async () => {
  const { tenant, email } = await shop('stock-pull');
  await setInventoryAuthority(tenant._id, 'shopify');
  const onHand = {
    [OFFLINE_LOCATION]: [{ variantId: '501', onHand: 4 }, { variantId: '502', onHand: 0 }],
    [VIRTUAL_LOCATION]: [{ variantId: '501', onHand: 11 }, { variantId: '502', onHand: 7 }],
  };
  const summary = await als.run({ tenantId: String(tenant._id), skipTenantFilter: false }, () => ingestPulledCatalog(
    tenant._id,
    null,
    'shopify',
    {
      rows: [listing('LEHE3099', '501'), listing('LEHE3098', '502')],
      locations: [
        { id: OFFLINE_LOCATION, name: 'Offline Shop', active: true },
        { id: VIRTUAL_LOCATION, name: 'Virtual Warehouse', active: true },
      ],
      creds: {},
      pull: async (_creds, { locationId }) => onHand[locationId] || [],
    },
  ));
  assert.equal(summary.created, 2);

  const token = await login(email);
  const res = await fetch(`${base}/api/v1/products?page=1&limit=25`, { headers: { authorization: `Bearer ${token}` } });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  const byCode = {};
  body.data.forEach((product) => (product.variants || []).forEach((variant) => { byCode[variant.code] = variant.stock; }));
  assert.deepEqual(byCode.LEHE3099, { offline: 4, virtual: 11 });
  assert.deepEqual(byCode.LEHE3098, { offline: 0, virtual: 7 });

  const again = await als.run({ tenantId: String(tenant._id), skipTenantFilter: false }, () => ingestPulledCatalog(
    tenant._id,
    null,
    'shopify',
    {
      rows: [listing('LEHE3099', '501'), listing('LEHE3098', '502')],
      locations: [
        { id: OFFLINE_LOCATION, name: 'Offline Shop', active: true },
        { id: VIRTUAL_LOCATION, name: 'Virtual Warehouse', active: true },
      ],
      creds: {},
      pull: async (_creds, { locationId }) => onHand[locationId] || [],
    },
  ));
  assert.equal(again.created, 0);
  const masters = await MasterSku.find({ tenantId: tenant._id, code: { $in: ['LEHE3099', 'LEHE3098'] } }).lean();
  const warehouses = await Warehouse.find({ tenantId: tenant._id }).lean();
  const offline = warehouses.find((row) => row.type === 'physical');
  const red = masters.find((row) => row.code === 'LEHE3099');
  const row = await Inventory.findOne({ tenantId: tenant._id, masterSkuId: red._id, warehouseId: offline._id }).lean();
  assert.equal(row.physicalQty, 4, 'a second catalog pull does not add Shopify stock twice');
});
