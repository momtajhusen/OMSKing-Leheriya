process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../src/app');
const { provisionMerchant } = require('../src/services/tenantOnboard.service');
const { ensureStaffRoles } = require('../src/services/permissionRollout.service');
const { hashPassword } = require('../src/lib/password');
const Role = require('../src/models/Role');
const User = require('../src/models/User');
const Tenant = require('../src/models/Tenant');

const PASSWORD = 'Password1';
const BLOCKED = ['dashboard.view', 'settings.manage', 'users.manage'];

let memory;
let server;
let base;

async function api(method, path, { token, json } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(json !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: json !== undefined ? JSON.stringify(json) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function login(email) {
  const res = await api('POST', '/api/v1/auth/login', { json: { email, password: PASSWORD } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
}

async function merchant(name) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const created = await provisionMerchant({
    name: `${name} ${stamp}`,
    ownerEmail: `owner-${stamp}@example.com`,
    ownerName: 'Owner',
    password: PASSWORD,
    status: 'active',
  });
  return { ...created, stamp };
}

test.before(async () => {
  memory = await MongoMemoryServer.create();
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

test('new company has a Staff role without dashboard, settings or user control', async () => {
  const { roles } = await merchant('Staff Defaults');
  const staff = roles.find((row) => row.code === 'staff');
  assert.ok(staff, 'staff role');
  for (const key of BLOCKED) {
    assert.equal(staff.permissions.includes(key), false, key);
  }
  assert.equal(staff.permissions.includes('orders.view'), true);
});

test('an older company gets the Staff role when roles are opened', async () => {
  const shop = await merchant('Staff Backfill');
  await Role.deleteOne({ tenantId: shop.tenant._id, code: 'staff' }).setOptions({ skipTenantFilter: true });
  const owner = await login(shop.owner.email);
  const listed = await api('GET', '/api/v1/roles', { token: owner.accessToken });
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  const staff = (listed.body.data || []).find((row) => row.code === 'staff');
  assert.ok(staff, 'backfilled staff role');
  for (const key of BLOCKED) {
    assert.equal(staff.permissions.includes(key), false, key);
  }
});

test('Staff can open orders and is refused dashboard, settings and users', async () => {
  const shop = await merchant('Staff Gate');
  const staffRole = shop.roles.find((row) => row.code === 'staff');
  assert.ok(staffRole, 'staff role');
  const email = `staff-${shop.stamp}@example.com`;
  await User.create({
    tenantId: shop.tenant._id,
    fullName: 'Shop Staff',
    email,
    passwordHash: await hashPassword(PASSWORD),
    roleId: staffRole._id,
    status: 'active',
    emailVerified: true,
  });
  const session = await login(email);
  for (const key of BLOCKED) {
    assert.equal(session.user.permissions.includes(key), false, key);
  }
  assert.equal((await api('GET', '/api/v1/orders', { token: session.accessToken })).status, 200);
  assert.equal((await api('GET', '/api/v1/orders/summary', { token: session.accessToken })).status, 403);
  assert.equal((await api('GET', '/api/v1/users', { token: session.accessToken })).status, 403);
  assert.equal((await api('GET', '/api/v1/settings/company', { token: session.accessToken })).status, 403);
  assert.equal((await api('GET', '/api/v1/channels', { token: session.accessToken })).status, 403);
  assert.equal((await api('GET', '/api/v1/integrations/jobs', { token: session.accessToken })).status, 403);
  assert.equal((await api('GET', '/api/v1/integrations/webhooks', { token: session.accessToken })).status, 403);
  assert.equal((await api('GET', '/api/v1/notifications', { token: session.accessToken })).status, 403);
  assert.equal((await api('GET', '/api/v1/pricing/mine', { token: session.accessToken })).status, 403);
  assert.equal((await api('GET', '/api/v1/setup/checklist', { token: session.accessToken })).status, 403);
  assert.equal((await api('GET', '/api/v1/roles', { token: session.accessToken })).status, 403);
  assert.equal((await api('GET', '/api/v1/audit-logs', { token: session.accessToken })).status, 403);
  assert.equal((await api('GET', '/api/v1/sessions', { token: session.accessToken })).status, 403);
});

test('owner cannot give Staff dashboard, settings or user access', async () => {
  const shop = await merchant('Staff Lock');
  const staff = shop.roles.find((row) => row.code === 'staff');
  assert.ok(staff, 'staff role');
  const owner = await login(shop.owner.email);
  const granted = await api('PATCH', `/api/v1/roles/${staff._id}`, {
    token: owner.accessToken,
    json: { permissions: [...staff.permissions, ...BLOCKED] },
  });
  assert.equal(granted.status, 400, JSON.stringify(granted.body));
  const kept = await Role.findById(staff._id).setOptions({ skipTenantFilter: true });
  for (const key of BLOCKED) {
    assert.equal(kept.permissions.includes(key), false, key);
  }
});

test('ensureStaffRoles does not rewrite an owner-edited Staff role', async () => {
  const shop = await merchant('Staff Keep');
  const staff = shop.roles.find((row) => row.code === 'staff');
  assert.ok(staff, 'staff role');
  await Role.updateOne(
    { _id: staff._id },
    { $set: { permissions: ['orders.view'] } },
  ).setOptions({ skipTenantFilter: true });
  await ensureStaffRoles();
  const kept = await Role.findById(staff._id).setOptions({ skipTenantFilter: true });
  assert.deepEqual(kept.permissions, ['orders.view']);
});

test('platform tenant does not get a merchant Staff role', async () => {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const platform = await Tenant.create({
    name: `Platform ${stamp}`,
    slug: `platform-${stamp}`,
    kind: 'platform',
    status: 'active',
  });
  await Role.create({
    tenantId: platform._id,
    code: 'staff',
    name: 'Staff',
    permissions: ['orders.view'],
    isSystem: true,
  });
  await ensureStaffRoles();
  const left = await Role.findOne({ tenantId: platform._id, code: 'staff' }).setOptions({ skipTenantFilter: true });
  assert.equal(left, null);
  const shop = await merchant('Staff Still');
  assert.ok(shop.roles.find((row) => row.code === 'staff'), 'merchant staff role');
});
