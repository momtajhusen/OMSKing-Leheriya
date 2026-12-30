process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { PDFDocument } = require('pdf-lib');

const sync = require('../src/services/myntraSync.service');
const realDocument = sync.myntraDocument;
const fetched = [];

async function onePagePdf(text) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  page.drawText(text, { x: 20, y: 100, size: 12 });
  return Buffer.from(await doc.save());
}

let labelPdf;
let invoicePdf;

sync.myntraDocument = async (tenantId, packetId, type) => {
  fetched.push({ tenantId: String(tenantId), packetId, type });
  const buffer = type === 'invoice' ? invoicePdf : labelPdf;
  return { buffer, contentType: 'application/pdf' };
};

const app = require('../src/app');
const { provisionMerchant } = require('../src/services/tenantOnboard.service');
const Order = require('../src/models/Order');

const PASSWORD = 'Password1';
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
  const buf = Buffer.from(await res.arrayBuffer());
  let body = null;
  try { body = JSON.parse(buf.toString('utf8')); } catch { body = null; }
  return { status: res.status, type: res.headers.get('content-type') || '', buf, body };
}

async function login(email) {
  const res = await api('POST', '/api/v1/auth/login', { json: { email, password: PASSWORD } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data.accessToken;
}

async function company(label) {
  const email = `owner-${label}-${Date.now()}@example.com`;
  const created = await provisionMerchant({
    name: `Myntra docs ${label}`,
    ownerEmail: email,
    ownerName: 'Owner',
    password: PASSWORD,
    status: 'active',
  });
  return { tenant: created.tenant, token: await login(email) };
}

async function myntraOrder(tenantId, orderNo, packetId) {
  return Order.create({
    tenantId,
    orderNo,
    channel: 'Myntra',
    source: 'channel_api',
    status: 'Ready to Ship',
    awb: `AWB-${orderNo}`,
    channelLines: [{ packetId, trackingNumber: `AWB-${orderNo}`, sku: 'LEHKCPC21309(1)' }],
    items: [{ sku: 'LEHKCPC21309(1)', qty: 1 }],
  });
}

test.before(async () => {
  labelPdf = await onePagePdf('MYNTRA-LABEL');
  invoicePdf = await onePagePdf('MYNTRA-INVOICE');
  memory = await MongoMemoryServer.create();
  await mongoose.connect(memory.getUri());
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  sync.myntraDocument = realDocument;
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (memory) await memory.stop();
});

function portalPdfFromHtml(html) {
  const match = String(html || '').match(/data:application\/pdf;base64,([A-Za-z0-9+/=]+)/);
  assert.ok(match, 'print HTML must embed the Myntra portal PDF');
  return Buffer.from(match[1], 'base64');
}

test('Myntra label-invoice prints the portal label and invoice, not an OMSKing redraw', async () => {
  const { tenant, token } = await company('refuse');
  await myntraOrder(tenant._id, 'MYN-PORTAL-1', 'PKT-PORTAL-1');
  fetched.length = 0;
  const res = await api('POST', '/api/v1/orders/MYN-PORTAL-1/label-invoice', { token, json: { withInvoice: true } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const html = res.body?.data?.labelHtml || '';
  assert.doesNotMatch(html, /Ship From|07AAQCP4784P1ZB/);
  const pdf = await PDFDocument.load(portalPdfFromHtml(html));
  assert.equal(pdf.getPageCount(), 2);
  assert.deepEqual(fetched.map((row) => row.type), ['label', 'invoice']);
  assert.equal(fetched.every((row) => row.packetId === 'PKT-PORTAL-1'), true);
});

test('a second Myntra order label-invoice also returns that packet portal PDF', async () => {
  const { tenant, token } = await company('second');
  await myntraOrder(tenant._id, 'MYN-PORTAL-1B', 'PKT-PORTAL-1B');
  fetched.length = 0;
  const res = await api('POST', '/api/v1/orders/MYN-PORTAL-1B/label-invoice', { token, json: { withInvoice: true } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const pdf = await PDFDocument.load(portalPdfFromHtml(res.body?.data?.labelHtml));
  assert.equal(pdf.getPageCount(), 2);
  assert.deepEqual(fetched.map((row) => row.packetId), ['PKT-PORTAL-1B', 'PKT-PORTAL-1B']);
});

test('Myntra label-invoice without a packet does not invent an OMSKing label', async () => {
  const { tenant, token } = await company('nopacket');
  await Order.create({
    tenantId: tenant._id,
    orderNo: 'MYN-PORTAL-NOPKT',
    channel: 'Myntra',
    source: 'channel_api',
    status: 'New',
    channelLines: [{ sku: 'LEHKCPC21309(1)' }],
    items: [{ sku: 'LEHKCPC21309(1)', qty: 1 }],
  });
  fetched.length = 0;
  const res = await api('POST', '/api/v1/orders/MYN-PORTAL-NOPKT/label-invoice', { token, json: { withInvoice: true } });
  assert.equal(res.status, 400, JSON.stringify(res.body));
  assert.match(res.body.message, /packet/i);
  assert.equal(res.body?.data?.labelHtml, undefined);
  assert.equal(fetched.length, 0);
});

test('Amazon label-invoice is refused so OMSKing does not generate that label', async () => {
  const { tenant, token } = await company('amazon');
  await Order.create({
    tenantId: tenant._id,
    orderNo: 'AMZ-PORTAL-1',
    channel: 'Amazon',
    source: 'channel_api',
    status: 'Ready to Ship',
    items: [{ sku: 'X', qty: 1 }],
  });
  const res = await api('POST', '/api/v1/orders/AMZ-PORTAL-1/label-invoice', { token, json: { withInvoice: true } });
  assert.equal(res.status, 400, JSON.stringify(res.body));
  assert.match(res.body.message, /marketplace/);
  assert.equal(res.body?.data?.labelHtml, undefined);
});

test('Myntra print pack returns the portal label and portal invoice, not an OMSKing redraw', async () => {
  const { tenant, token } = await company('pack');
  await myntraOrder(tenant._id, 'MYN-PORTAL-2', 'PKT-PORTAL-2');
  fetched.length = 0;
  const res = await api('GET', '/api/v1/integrations/myntra/packets/PKT-PORTAL-2/print-pack?withInvoice=1', { token });
  assert.equal(res.status, 200, res.body ? JSON.stringify(res.body) : res.buf.toString('utf8').slice(0, 200));
  assert.match(res.type, /application\/pdf/);
  assert.equal(res.buf.subarray(0, 5).toString(), '%PDF-');
  const merged = await PDFDocument.load(res.buf);
  assert.equal(merged.getPageCount(), 2);
  assert.deepEqual(fetched.map((row) => row.type), ['label', 'invoice']);
  assert.equal(fetched.every((row) => row.packetId === 'PKT-PORTAL-2'), true);
});

test('a second Myntra packet uses the same portal documents, and another tenant cannot open it', async () => {
  const owner = await company('owner');
  const other = await company('other');
  await myntraOrder(owner.tenant._id, 'MYN-PORTAL-3', 'PKT-PORTAL-3');
  const own = await api('GET', '/api/v1/integrations/myntra/packets/PKT-PORTAL-3/label', { token: owner.token });
  assert.equal(own.status, 200);
  assert.equal(own.buf.subarray(0, 5).toString(), '%PDF-');
  const stolen = await api('GET', '/api/v1/integrations/myntra/packets/PKT-PORTAL-3/print-pack?withInvoice=1', { token: other.token });
  assert.equal(stolen.status, 404);
});

test('Myntra tax invoice is the portal PDF; OMSKing does not issue one', async () => {
  const { tenant, token } = await company('invoice');
  await myntraOrder(tenant._id, 'MYN-PORTAL-4', 'PKT-PORTAL-4');
  const oms = await api('POST', '/api/v1/orders/MYN-PORTAL-4/invoice', { token, json: {} });
  assert.equal(oms.status, 400, JSON.stringify(oms.body));
  assert.match(oms.body.message, /Myntra issues the tax invoice/);
  const portal = await api('GET', '/api/v1/integrations/myntra/packets/PKT-PORTAL-4/invoice', { token });
  assert.equal(portal.status, 200);
  assert.equal(portal.buf.subarray(0, 5).toString(), '%PDF-');
});
