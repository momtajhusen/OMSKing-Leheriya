process.env.NODE_ENV = 'test';
process.env.CHANNEL_ENCRYPTION_KEY = 'notification-events-test-key';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const Tenant = require('../src/models/Tenant');
const Vendor = require('../src/models/Vendor');
const Order = require('../src/models/Order');
const NotificationDelivery = require('../src/models/NotificationDelivery');
const { decryptObject } = require('../src/lib/secretBox');
const {
  saveNotificationSettings,
  notifyVendorAssigned,
  notifyEventEmail,
  recentAlerts,
  scanOverdueDispatches,
  loadTenant,
} = require('../src/services/notify.service');
const { applyTracking } = require('../src/services/tracking.service');
const { vendorUpdate } = require('../src/controllers/orders.controller');
const notifications = require('../src/controllers/notifications.controller');
const settings = require('../src/controllers/settings.controller');

const BOT = 'bot-test-token';
const GMAIL_PASS = 'app-pass-word';
const WA_TOKEN = 'wa-secret-token';
const COMPANY_MAIL = 'ops@company.test';
const CUSTOMER_MAIL = 'buyer@customer.test';
const CUSTOMER_PHONE = '9999911111';
const COMPANY_WA = '919000000000';
const OWNER_CHAT = '-100222';
const VENDOR_CHAT = '-100111';

let memory;

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

function capture() {
  const mails = [];
  const telegrams = [];
  const whatsapps = [];
  return {
    mails,
    telegrams,
    whatsapps,
    deps: {
      mailer: async (payload) => {
        mails.push(payload);
        return { messageId: `mail-${mails.length}` };
      },
      telegram: async (payload) => {
        telegrams.push(payload);
        return `tg-${telegrams.length}`;
      },
      whatsapp: async (payload) => {
        whatsapps.push(payload);
        return `wa-${whatsapps.length}`;
      },
    },
  };
}

function daysAgo(n) {
  return new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

test.before(async () => {
  memory = await MongoMemoryServer.create();
  await mongoose.connect(memory.getUri());
  await NotificationDelivery.syncIndexes();
});

test.after(async () => {
  await mongoose.disconnect();
  if (memory) await memory.stop();
});

test('NOT-003 on and NOT-004 off sends one dispatch message and nothing on the shipping update', async () => {
  const tenant = await Tenant.create({
    name: 'Dispatch shop',
    slug: `dispatch-${Date.now()}`,
    kind: 'merchant',
    legalEntity: { email: COMPANY_MAIL },
  });
  await Vendor.create({ tenantId: tenant._id, name: 'Raj Prints', nameNorm: 'raj prints', phone: '919111111111' });
  const order = await Order.create({
    tenantId: tenant._id,
    orderNo: 'SHP-D1',
    channel: 'Shopify',
    source: 'manual',
    customer: 'Buyer',
    email: CUSTOMER_MAIL,
    phone: CUSTOMER_PHONE,
    subOrders: [{
      id: 'SHP-D1-1',
      index: 1,
      sku: 'K1',
      qty: 1,
      assignedVendor: 'Raj Prints',
      vendorStatus: 'Accepted',
    }],
  });
  const saved = await saveNotificationSettings(tenant._id, {
    ownerChatId: OWNER_CHAT,
    gmailUser: COMPANY_MAIL,
    gmailAppPassword: GMAIL_PASS,
    whatsappPhoneNumberId: '555',
    whatsappToken: WA_TOKEN,
    whatsappTo: COMPANY_WA,
    events: {
      'NOT-003': { email: true, telegram: false, whatsapp: false, other: false },
      'NOT-004': { email: false, telegram: false, whatsapp: false, other: false },
    },
  });
  const not003 = saved.events.find((row) => row.id === 'NOT-003');
  const not004 = saved.events.find((row) => row.id === 'NOT-004');
  const not008 = saved.events.find((row) => row.id === 'NOT-008');
  const not010 = saved.events.find((row) => row.id === 'NOT-010');
  assert.equal(not003.email, true);
  assert.equal(not003.telegram, false);
  assert.equal(not003.whatsapp, false);
  assert.equal(not004.email, false);
  assert.equal(not004.telegram, false);
  assert.equal(not004.whatsapp, false);
  assert.equal(not004.other, false);
  assert.equal(not008.email, false);
  assert.equal(not010.whatsapp, false);

  const transport = capture();
  const res = fakeRes();
  await vendorUpdate({
    tenantId: tenant._id,
    skipTenantFilter: false,
    params: { orderId: order.orderNo, subOrderId: order.subOrders[0].id },
    body: { action: 'dispatch', trackingNumber: 'AWB-D1', courier: 'Delhivery' },
    notifyDeps: transport.deps,
  }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(transport.mails.length, 1);
  assert.equal(transport.mails[0].to, COMPANY_MAIL);
  assert.equal(transport.telegrams.length, 0);
  assert.equal(transport.whatsapps.length, 0);
  assert.equal(transport.mails[0].to === CUSTOMER_MAIL, false);

  const shipped = await applyTracking(tenant._id, {
    orderNo: order.orderNo,
    awb: 'AWB-D1',
    status: 'in_transit',
    detail: 'In transit',
    eventKey: 'evt-d1-transit',
  }, transport.deps);
  assert.equal(shipped.duplicate, false);
  assert.equal(transport.mails.length, 1);
  assert.equal(transport.telegrams.length, 0);
  assert.equal(transport.whatsapps.length, 0);
  assert.equal(await NotificationDelivery.countDocuments({ tenantId: tenant._id, eventKey: 'NOT-004' }).setOptions({ skipTenantFilter: true }), 0);
  assert.equal(await NotificationDelivery.countDocuments({ tenantId: tenant._id, eventKey: 'NOT-003', channel: 'email' }).setOptions({ skipTenantFilter: true }), 1);
});

test('vendor reject sends the company WhatsApp and email with the order id', async () => {
  const tenant = await Tenant.create({
    name: 'Reject shop',
    slug: `reject-${Date.now()}`,
    kind: 'merchant',
    legalEntity: { email: COMPANY_MAIL },
  });
  await Vendor.create({ tenantId: tenant._id, name: 'Raj Prints', nameNorm: 'raj prints', phone: '919111111111' });
  const order = await Order.create({
    tenantId: tenant._id,
    orderNo: 'SHP-R1',
    channel: 'Shopify',
    source: 'manual',
    customer: 'Buyer',
    subOrders: [{
      id: 'SHP-R1-1', index: 1, sku: 'K1', qty: 1, assignedVendor: 'Raj Prints', vendorStatus: 'Accepted', assignedDate: '2026-12-19',
    }],
  });
  await saveNotificationSettings(tenant._id, {
    gmailUser: COMPANY_MAIL,
    gmailAppPassword: GMAIL_PASS,
    whatsappPhoneNumberId: '555',
    whatsappToken: WA_TOKEN,
    whatsappTo: COMPANY_WA,
  });

  const transport = capture();
  const res = fakeRes();
  await vendorUpdate({
    tenantId: tenant._id,
    skipTenantFilter: false,
    params: { orderId: order.orderNo, subOrderId: 'SHP-R1-1' },
    body: { action: 'reject', reason: 'Out of stock' },
    notifyDeps: transport.deps,
  }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(transport.mails.length, 1);
  assert.equal(transport.mails[0].to, COMPANY_MAIL);
  assert.match(transport.mails[0].subject, /SHP-R1-1/);
  assert.match(transport.mails[0].text, /Raj Prints/);
  assert.match(transport.mails[0].text, /Out of stock/);
  assert.equal(transport.whatsapps.length, 1);
  assert.equal(transport.whatsapps[0].to, COMPANY_WA);
  assert.match(transport.whatsapps[0].text, /SHP-R1-1/);
  assert.match(transport.whatsapps[0].text, /rejected/i);
});

test('NOT-009 goes to the owner, the vendor group stays separate, and a retry does not send again', async () => {
  const tenant = await Tenant.create({
    name: 'Assign shop',
    slug: `assign-${Date.now()}`,
    kind: 'merchant',
    legalEntity: { email: COMPANY_MAIL },
  });
  await Vendor.create({
    tenantId: tenant._id,
    name: 'Raj Prints',
    nameNorm: 'raj prints',
    phone: '919111111111',
    email: 'raj@vendor.test',
    telegramGroup: VENDOR_CHAT,
  });
  await saveNotificationSettings(tenant._id, {
    botToken: BOT,
    ownerChatId: OWNER_CHAT,
    gmailUser: COMPANY_MAIL,
    gmailAppPassword: GMAIL_PASS,
    events: { 'NOT-002': { telegram: true, email: false, whatsapp: false, other: false } },
  });
  const order = await Order.create({
    tenantId: tenant._id,
    orderNo: 'SHP-A1',
    source: 'manual',
    customer: 'Buyer',
    email: CUSTOMER_MAIL,
    phone: CUSTOMER_PHONE,
    subOrders: [{ id: 'SHP-A1-1', index: 1, sku: 'K1', qty: 1, assignedVendor: 'Raj Prints' }],
  });
  const transport = capture();
  const first = await notifyVendorAssigned(tenant._id, order, order.subOrders[0], transport.deps);
  const second = await notifyVendorAssigned(tenant._id, order, order.subOrders[0], transport.deps);
  assert.equal(first.telegram, 'sent');
  assert.equal(first.ownerTelegram, 'sent');
  assert.equal(second.telegram, 'already_sent');
  assert.equal(second.ownerTelegram, 'already_sent');
  assert.equal(transport.telegrams.filter((row) => row.chatId === VENDOR_CHAT).length, 1);
  assert.equal(transport.telegrams.filter((row) => row.chatId === OWNER_CHAT).length, 1);
  assert.equal(transport.telegrams.length, 2);
  assert.equal(transport.mails.filter((row) => row.to === COMPANY_MAIL).length, 0);
  assert.equal(transport.mails.some((row) => row.to === CUSTOMER_MAIL || row.to === 'raj@vendor.test'), false);

  const vendorRows = await NotificationDelivery.find({ tenantId: tenant._id, eventKey: 'NOT-002', channel: 'telegram' }).setOptions({ skipTenantFilter: true });
  const ownerRows = await NotificationDelivery.find({ tenantId: tenant._id, eventKey: 'NOT-009', channel: 'telegram' }).setOptions({ skipTenantFilter: true });
  assert.equal(vendorRows.length, 1);
  assert.equal(ownerRows.length, 1);
});

test('NOT-010 off sends nothing, and on WhatsApp tells the vendor to dispatch urgently', async () => {
  const tenant = await Tenant.create({
    name: 'Late shop',
    slug: `late-${Date.now()}`,
    kind: 'merchant',
  });
  await saveNotificationSettings(tenant._id, {
    whatsappPhoneNumberId: '555',
    whatsappToken: WA_TOKEN,
    whatsappTo: COMPANY_WA,
    events: { 'NOT-010': { email: false, telegram: false, whatsapp: false, other: false } },
  });
  await Vendor.create({ tenantId: tenant._id, name: 'Raj Prints', nameNorm: 'raj prints', phone: '+91 91111 11111' });
  await Order.create({
    tenantId: tenant._id,
    orderNo: 'SHP-LATE',
    source: 'manual',
    email: CUSTOMER_MAIL,
    phone: CUSTOMER_PHONE,
    subOrders: [
      { id: 'LATE-1', index: 1, sku: 'K1', qty: 1, assignedVendor: 'Raj Prints', assignedDate: daysAgo(8), vendorStatus: 'Accepted' },
      { id: 'LATE-2', index: 2, sku: 'K2', qty: 1, assignedVendor: 'Raj Prints', assignedDate: daysAgo(1), vendorStatus: 'Accepted' },
    ],
  });
  const transport = capture();
  transport.deps.force = true;
  const quiet = await scanOverdueDispatches(transport.deps);
  assert.equal(quiet, 0);
  assert.equal(transport.whatsapps.length, 0);
  assert.equal(transport.mails.length, 0);
  assert.equal(transport.telegrams.length, 0);

  await saveNotificationSettings(tenant._id, {
    events: { 'NOT-010': { email: false, telegram: false, whatsapp: true, other: false } },
  });
  const sent = await scanOverdueDispatches(transport.deps);
  assert.equal(sent, 1);
  assert.equal(transport.whatsapps.length, 1);
  assert.equal(transport.whatsapps[0].to, '919111111111');
  assert.match(transport.whatsapps[0].text, /Please dispatch this item urgently/);
  assert.equal(transport.whatsapps[0].to === COMPANY_WA, false);
  assert.equal(transport.whatsapps[0].to === CUSTOMER_PHONE, false);
  assert.equal(transport.mails.length, 0);
  assert.equal(transport.telegrams.length, 0);

  const again = await scanOverdueDispatches(transport.deps);
  assert.equal(again, 0);
  assert.equal(transport.whatsapps.length, 1);
});

test('NOT-008 job failure is shown to the company and never sent to the customer', async () => {
  const tenant = await Tenant.create({
    name: 'Jobs shop',
    slug: `jobs-${Date.now()}`,
    kind: 'merchant',
    legalEntity: { email: 'legal@company.test' },
  });
  await saveNotificationSettings(tenant._id, {
    ownerChatId: OWNER_CHAT,
    botToken: BOT,
    gmailUser: COMPANY_MAIL,
    gmailAppPassword: GMAIL_PASS,
    whatsappPhoneNumberId: '555',
    whatsappToken: WA_TOKEN,
    whatsappTo: COMPANY_WA,
    events: { 'NOT-008': { email: true, telegram: true, whatsapp: true, other: true } },
  });
  await Order.create({
    tenantId: tenant._id,
    orderNo: 'SHP-JOB',
    source: 'manual',
    customer: 'Buyer',
    email: CUSTOMER_MAIL,
    phone: CUSTOMER_PHONE,
  });
  const transport = capture();
  const note = await notifyEventEmail(tenant._id, 'NOT-008', {
    dedupeKey: 'job.failed:job-1',
    subject: 'Job failed orders_pull',
    text: 'Job: orders_pull\nfailed',
  }, transport.deps);
  assert.equal(note.email, 'sent');
  assert.equal(note.telegram, 'sent');
  assert.equal(note.whatsapp, 'sent');
  assert.equal(note.inApp, 'sent');
  assert.equal(transport.mails.length, 1);
  assert.equal(transport.mails[0].to, COMPANY_MAIL);
  assert.equal(transport.telegrams[0].chatId, OWNER_CHAT);
  assert.equal(transport.whatsapps[0].to, COMPANY_WA);
  assert.equal(transport.mails.some((row) => row.to === CUSTOMER_MAIL), false);
  assert.equal(transport.whatsapps.some((row) => row.to === CUSTOMER_PHONE), false);
  const shown = await recentAlerts(tenant._id);
  assert.equal(shown.some((row) => row.eventKey === 'NOT-008' && row.channel === 'in_app' && row.status === 'sent'), true);
  assert.equal(JSON.stringify(shown).includes(CUSTOMER_MAIL), false);
  assert.equal(JSON.stringify(shown).includes(CUSTOMER_PHONE), false);

  const again = await notifyEventEmail(tenant._id, 'NOT-008', {
    dedupeKey: 'job.failed:job-1',
    subject: 'Job failed orders_pull',
    text: 'Job: orders_pull\nfailed',
  }, transport.deps);
  assert.equal(again.email, 'already_sent');
  assert.equal(transport.mails.length, 1);
});

test('saved bot token, Gmail password and WhatsApp token are not returned and a blank save keeps them', async () => {
  const tenant = await Tenant.create({
    name: 'Secret shop',
    slug: `secret-${Date.now()}`,
    kind: 'merchant',
  });
  const req = {
    tenantId: tenant._id,
    user: { id: null, role: 'super_admin' },
    headers: {},
    body: {
      botToken: BOT,
      ownerChatId: OWNER_CHAT,
      gmailUser: COMPANY_MAIL,
      gmailAppPassword: GMAIL_PASS,
      whatsappPhoneNumberId: '555',
      whatsappToken: WA_TOKEN,
      whatsappTo: COMPANY_WA,
      events: { 'NOT-003': { email: true, telegram: false, whatsapp: false, other: false } },
    },
  };
  const saved = fakeRes();
  await notifications.patchNotifications(req, saved);
  const body = JSON.stringify(saved.body);
  assert.equal(body.includes(BOT), false);
  assert.equal(body.includes(GMAIL_PASS), false);
  assert.equal(body.includes(WA_TOKEN), false);
  assert.equal(body.includes('botTokenEnc'), false);
  assert.equal(body.includes('gmailAppPasswordEnc'), false);
  assert.equal(body.includes('tokenEnc'), false);
  assert.equal(saved.body.data.botConfigured, true);
  assert.equal(saved.body.data.mailConfigured, true);
  assert.equal(saved.body.data.whatsappConfigured, true);
  assert.equal(saved.body.data.events.find((row) => row.id === 'NOT-004').email, false);

  const company = fakeRes();
  await settings.patchCompany({
    ...req,
    body: { gmailUser: COMPANY_MAIL, gmailAppPassword: GMAIL_PASS },
  }, company);
  const companyBody = JSON.stringify(company.body);
  assert.equal(companyBody.includes(GMAIL_PASS), false);
  assert.equal(company.body.data.gmailAppPassword, undefined);
  assert.equal(company.body.data.mailConfigured, true);

  const kept = fakeRes();
  await notifications.patchNotifications({
    ...req,
    body: {
      botToken: '',
      gmailAppPassword: '',
      whatsappToken: '',
      gmailUser: COMPANY_MAIL,
      whatsappPhoneNumberId: '555',
      whatsappTo: COMPANY_WA,
      ownerChatId: OWNER_CHAT,
    },
  }, kept);
  const keptBody = JSON.stringify(kept.body);
  assert.equal(keptBody.includes(BOT), false);
  assert.equal(keptBody.includes(GMAIL_PASS), false);
  assert.equal(keptBody.includes(WA_TOKEN), false);
  assert.equal(kept.body.data.botConfigured, true);
  assert.equal(kept.body.data.mailConfigured, true);
  assert.equal(kept.body.data.whatsappConfigured, true);

  const fresh = await loadTenant(tenant._id);
  assert.equal(decryptObject(fresh.settings.notifications.botTokenEnc).token, BOT);
  assert.equal(decryptObject(fresh.settings.mail.gmailAppPasswordEnc).pass, GMAIL_PASS);
  assert.equal(decryptObject(fresh.settings.notifications.whatsapp.tokenEnc).token, WA_TOKEN);

  const loaded = fakeRes();
  await notifications.getNotifications({ tenantId: tenant._id, headers: {} }, loaded);
  const loadedBody = JSON.stringify(loaded.body);
  assert.equal(loadedBody.includes(BOT), false);
  assert.equal(loadedBody.includes(GMAIL_PASS), false);
  assert.equal(loadedBody.includes(WA_TOKEN), false);
});

test('vendor assign WhatsApp uses Interakt and the vendor phone', async () => {
  const secret = 'aW50ZXJha3Qtc2VjcmV0';
  const tenant = await Tenant.create({
    name: 'Interakt shop',
    slug: `interakt-${Date.now()}`,
    kind: 'merchant',
  });
  await Vendor.create({
    tenantId: tenant._id,
    name: 'Raj Prints',
    nameNorm: 'raj prints',
    phone: '919111111111',
  });
  const saved = await saveNotificationSettings(tenant._id, {
    whatsappToken: secret,
    whatsappTo: COMPANY_WA,
    events: {
      'NOT-002': { telegram: false, email: false, whatsapp: true, other: false },
      'NOT-009': { telegram: false, email: false, whatsapp: false, other: false },
    },
  });
  assert.equal(saved.whatsappConfigured, true);
  assert.equal(JSON.stringify(saved).includes(secret), false);
  const order = await Order.create({
    tenantId: tenant._id,
    orderNo: 'SHP-IK',
    channelOrderNo: '70905-LEH',
    channel: 'Shopify',
    source: 'manual',
    createdAt: new Date('2026-12-05T10:00:00+05:30'),
    items: [{ name: 'Dupatta', sku: 'K1', qty: 1, imageUrl: 'https://cdn.shopify.com/s/files/dupatta.jpg' }],
    subOrders: [{
      id: 'SHP-IK-1', index: 1, sku: 'K1', qty: 1, assignedVendor: 'Raj Prints',
      imageUrl: 'https://cdn.shopify.com/s/files/dupatta.jpg',
    }],
  });
  const calls = [];
  const original = global.fetch;
  global.fetch = async (url, opts) => {
    calls.push({ url: String(url), body: opts.body, auth: opts.headers.Authorization });
    return { ok: true, status: 201, json: async () => ({ result: true, id: 'ik-1' }) };
  };
  try {
    const note = await notifyVendorAssigned(tenant._id, order, order.subOrders[0]);
    assert.equal(note.whatsapp, 'sent');
    const again = await notifyVendorAssigned(tenant._id, order, order.subOrders[0]);
    assert.equal(again.whatsapp, 'already_sent');
  } finally {
    global.fetch = original;
  }
  const messages = calls.filter((call) => call.url === 'https://api.interakt.ai/v1/public/message/');
  assert.equal(messages.length, 1, 'repeat assign must not send WhatsApp again');
  const message = messages[0];
  assert.ok(message);
  assert.equal(message.auth, `Basic ${secret}`);
  const body = JSON.parse(message.body);
  assert.equal(body.countryCode, '+91');
  assert.equal(body.phoneNumber, '9111111111');
  assert.equal(body.type, 'Image', 'product photo goes as Interakt Image like the vendor WhatsApp group');
  assert.equal(body.data.mediaUrl, 'https://cdn.shopify.com/s/files/dupatta.jpg');
  assert.match(body.data.message, /🛒 Order ID: #70905-1/);
  assert.match(body.data.message, /📅 Order Date: 05-12-2026/);
  assert.doesNotMatch(body.data.message, /View Order|https?:\/\//, 'WhatsApp shows only Order ID and Order Date');
  assert.equal(calls.some((call) => String(call.body || '').includes(COMPANY_WA)), false);
});

test('NOT-002 defaults to WhatsApp + email on; failed notify still leaves assignment usable', async () => {
  const tenant = await Tenant.create({
    name: 'Default NOT-002',
    slug: `not002-${Date.now()}`,
    kind: 'merchant',
  });
  const { publicSettings } = require('../src/services/notify.service');
  const settings = publicSettings(tenant);
  const not002 = settings.events.find((row) => row.id === 'NOT-002');
  assert.equal(not002.email, true);
  assert.equal(not002.whatsapp, true);
  assert.equal(not002.telegram, false);

  await Vendor.create({
    tenantId: tenant._id,
    name: 'LEH TEST',
    nameNorm: 'leh test',
    phone: '919876543210',
    email: 'leh.test@example.com',
  });
  await saveNotificationSettings(tenant._id, {
    whatsappToken: 'wa-token',
    whatsappTo: COMPANY_WA,
    gmailUser: COMPANY_MAIL,
    gmailAppPassword: GMAIL_PASS,
  });
  const order = await Order.create({
    tenantId: tenant._id,
    orderNo: 'SHP-LEHTEST',
    channelOrderNo: '71071-LEH',
    channel: 'Shopify',
    source: 'manual',
    items: [{ name: 'Ma2', sku: 'LEH-Ma2', qty: 1 }],
    subOrders: [{
      id: '71071-LEH-1', index: 1, sku: 'LEH-Ma2', qty: 1, assignedVendor: 'LEH TEST',
    }],
  });
  const transport = capture();
  transport.deps.whatsapp = async () => { throw new Error('Interakt 401'); };
  transport.deps.mailer = async () => { throw new Error('SMTP failed'); };

  const note = await notifyVendorAssigned(tenant._id, order, order.subOrders[0], transport.deps);
  assert.equal(note.whatsapp, 'failed');
  assert.equal(note.email, 'failed');
  assert.equal(order.subOrders[0].assignedVendor, 'LEH TEST', 'notify failure must not clear the assign');

  const failed = await NotificationDelivery.find({
    tenantId: tenant._id,
    eventKey: 'NOT-002',
    status: 'failed',
  }).setOptions({ skipTenantFilter: true }).lean();
  assert.ok(failed.length >= 1);
  assert.ok(failed.every((row) => String(row.error || '').length > 0));
});

test('vendor assign Gmail matches WhatsApp: product image plus Order ID and Order Date', async () => {
  const {
    vendorWhatsappCaption, vendorOrderImage, vendorOrderLabel, vendorOrderDate,
  } = require('../src/services/notify.service');
  const { vendorOrderEmail } = require('../src/lib/mailTemplates');
  const tenant = await Tenant.create({
    name: 'Vendor photo mail',
    slug: `vmail-${Date.now()}`,
    kind: 'merchant',
  });
  await Vendor.create({
    tenantId: tenant._id,
    name: 'Photo Vendor',
    nameNorm: 'photo vendor',
    email: 'photo.vendor@example.com',
    phone: '919111122233',
  });
  await saveNotificationSettings(tenant._id, {
    gmailUser: COMPANY_MAIL,
    gmailAppPassword: GMAIL_PASS,
    whatsappToken: WA_TOKEN,
    whatsappTo: COMPANY_WA,
    events: {
      'NOT-002': { telegram: false, email: true, whatsapp: false, other: false },
      'NOT-009': { telegram: false, email: false, whatsapp: false, other: false },
    },
  });
  const order = await Order.create({
    tenantId: tenant._id,
    orderNo: 'SHP-PHOTO',
    channelOrderNo: '70905-LEH',
    channel: 'Shopify',
    source: 'manual',
    createdAt: new Date('2026-12-05T10:00:00+05:30'),
    items: [{ name: 'Dupatta', sku: 'K1', qty: 1, imageUrl: 'https://cdn.shopify.com/s/files/dupatta.jpg' }],
    subOrders: [{
      id: 'SHP-PHOTO-1', index: 1, sku: 'K1', qty: 1, assignedVendor: 'Photo Vendor',
      imageUrl: 'https://cdn.shopify.com/s/files/dupatta.jpg',
    }],
  });
  const { vendorOrderUrl } = require('../src/services/notify.service');
  const vendorRow = await Vendor.findOne({ tenantId: tenant._id, nameNorm: 'photo vendor' });
  const linkCtx = { tenantId: tenant._id, vendorId: vendorRow._id };
  const orderUrl = vendorOrderUrl(order, linkCtx);
  const caption = vendorWhatsappCaption(order, order.subOrders[0], linkCtx);
  assert.equal(
    caption,
    '🛒 Order ID: #70905-1\n📅 Order Date: 05-12-2026',
  );
  assert.match(orderUrl, /\/auth\/vendor-link\?t=/);
  assert.equal(vendorOrderImage(order, order.subOrders[0]), 'https://cdn.shopify.com/s/files/dupatta.jpg');

  const tinyJpeg = Buffer.from(
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBEQCEAwA/AL+AAf/Z',
    'base64',
  );
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (String(url).includes('dupatta.jpg')) {
      return {
        ok: true,
        headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/jpeg' : null) },
        arrayBuffer: async () => tinyJpeg,
      };
    }
    return originalFetch(url);
  };
  let letter;
  try {
    letter = await vendorOrderEmail({
      orderLabel: vendorOrderLabel(order, order.subOrders[0]),
      orderDate: vendorOrderDate(order),
      imageUrl: vendorOrderImage(order, order.subOrders[0]),
      orderUrl,
    });
  } finally {
    global.fetch = originalFetch;
  }
  assert.match(letter.subject, /#70905-1/);
  assert.match(letter.text, /🛒 Order ID: #70905-1/);
  assert.match(letter.text, /📅 Order Date: 05-12-2026/);
  assert.match(letter.text, /View Order: https?:\/\/\S+\/auth\/vendor-link\?t=/);
  assert.match(letter.html, /href="https?:\/\/[^"]+\/auth\/vendor-link\?t=/);
  assert.match(letter.html, /cid:vendor-order-image/);
  assert.equal(letter.attachments?.length, 1);
  assert.equal(letter.attachments[0].cid, 'vendor-order-image');
  assert.match(letter.html, /Order ID/);
  assert.match(letter.html, /#70905-1/);
  assert.match(letter.html, /05-12-2026/);

  global.fetch = async (url) => {
    if (String(url).includes('dupatta.jpg')) {
      return {
        ok: true,
        headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/jpeg' : null) },
        arrayBuffer: async () => tinyJpeg,
      };
    }
    return originalFetch(url);
  };
  try {
    const transport = capture();
    const note = await notifyVendorAssigned(tenant._id, order, order.subOrders[0], transport.deps);
    assert.equal(note.email, 'sent');
    assert.equal(transport.mails.length, 1);
    assert.equal(transport.mails[0].to, 'photo.vendor@example.com');
    assert.match(transport.mails[0].html, /cid:vendor-order-image/);
    assert.equal(transport.mails[0].attachments?.length, 1);
    assert.match(transport.mails[0].html, /#70905-1/);
    assert.match(transport.mails[0].text, /🛒 Order ID: #70905-1/);
    assert.match(transport.mails[0].html, /View Order/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('vendor Gmail pulls product photo from catalog when the order line has no imageUrl', async () => {
  const Product = require('../src/models/Product');
  const MasterSku = require('../src/models/MasterSku');
  const tenant = await Tenant.create({
    name: 'Catalog photo mail',
    slug: `vcatalog-${Date.now()}`,
    kind: 'merchant',
  });
  await Vendor.create({
    tenantId: tenant._id,
    name: 'Catalog Vendor',
    nameNorm: 'catalog vendor',
    email: 'catalog.vendor@example.com',
    phone: '919222233344',
  });
  await saveNotificationSettings(tenant._id, {
    gmailUser: COMPANY_MAIL,
    gmailAppPassword: GMAIL_PASS,
    events: {
      'NOT-002': { telegram: false, email: true, whatsapp: false, other: false },
      'NOT-009': { telegram: false, email: false, whatsapp: false, other: false },
    },
  });
  const product = await Product.create({
    tenantId: tenant._id,
    name: 'Modal Silk Top',
    images: ['https://cdn.shopify.com/s/files/catalog-modal.jpg'],
  });
  const master = await MasterSku.create({
    tenantId: tenant._id,
    productId: product._id,
    code: 'LEHEABL32',
    name: 'Modal Silk Top',
  });
  const order = await Order.create({
    tenantId: tenant._id,
    orderNo: 'SHP-CATALOG-PHOTO',
    channelOrderNo: '81234-LEH',
    channel: 'Shopify',
    source: 'manual',
    createdAt: new Date('2026-12-16T10:00:00+05:30'),
    items: [{ name: 'Modal Silk Top', sku: 'LEHEABL32', qty: 1, imageUrl: '', masterSkuId: master._id }],
    subOrders: [{
      id: 'SHP-CATALOG-PHOTO-1', index: 1, sku: 'LEHEABL32', qty: 1,
      assignedVendor: 'Catalog Vendor', imageUrl: '', masterSkuId: master._id,
    }],
  });
  const transport = capture();
  const note = await notifyVendorAssigned(tenant._id, order, order.subOrders[0], transport.deps);
  assert.equal(note.email, 'sent');
  assert.match(transport.mails[0].html, /catalog-modal\.jpg/);
  assert.match(transport.mails[0].html, /#81234-1/);
  assert.match(transport.mails[0].html, /Order Date/);
});

test('Interakt session 24h error falls back to the saved vendor Template', async () => {
  const secret = 'aW50ZXJha3QtdGVtcGxhdGU=';
  const tenant = await Tenant.create({
    name: 'Template fallback',
    slug: `wa-tpl-${Date.now()}`,
    kind: 'merchant',
  });
  await Vendor.create({
    tenantId: tenant._id,
    name: 'Tpl Vendor',
    nameNorm: 'tpl vendor',
    phone: '919888877766',
  });
  await saveNotificationSettings(tenant._id, {
    whatsappToken: secret,
    whatsappTo: COMPANY_WA,
    whatsappVendorTemplate: 'vendor_order_alert',
    whatsappVendorTemplateLang: 'en',
    events: {
      'NOT-002': { telegram: false, email: false, whatsapp: true, other: false },
      'NOT-009': { telegram: false, email: false, whatsapp: false, other: false },
    },
  });
  const order = await Order.create({
    tenantId: tenant._id,
    orderNo: 'SHP-TPL',
    channelOrderNo: '80001-LEH',
    channel: 'Shopify',
    source: 'manual',
    createdAt: new Date('2026-12-05T10:00:00+05:30'),
    items: [{ name: 'Saree', sku: 'S1', qty: 1, imageUrl: 'https://cdn.shopify.com/s/files/saree.jpg' }],
    subOrders: [{
      id: 'SHP-TPL-1', index: 1, sku: 'S1', qty: 1, assignedVendor: 'Tpl Vendor',
      imageUrl: 'https://cdn.shopify.com/s/files/saree.jpg',
    }],
  });
  const calls = [];
  const original = global.fetch;
  global.fetch = async (url, opts) => {
    const body = opts?.body;
    calls.push({ url: String(url), body });
    if (String(url).includes('/track/users/')) {
      return { ok: true, status: 202, json: async () => ({ result: true }) };
    }
    const parsed = JSON.parse(body || '{}');
    if (parsed.type === 'Image' || parsed.type === 'Text') {
      return {
        ok: false,
        status: 400,
        json: async () => ({ result: false, message: 'Please correct the following error - Customer has not messaged within last 24 hours' }),
      };
    }
    if (parsed.type === 'Template') {
      return { ok: true, status: 201, json: async () => ({ result: true, id: 'tpl-1' }) };
    }
    throw new Error(`unexpected ${parsed.type}`);
  };
  try {
    const note = await notifyVendorAssigned(tenant._id, order, order.subOrders[0]);
    assert.equal(note.whatsapp, 'sent');
  } finally {
    global.fetch = original;
  }
  const messages = calls
    .filter((call) => call.url === 'https://api.interakt.ai/v1/public/message/')
    .map((call) => JSON.parse(call.body));
  // Session Image first (photo + caption); Template only after the 24h window error.
  assert.equal(messages[0].type, 'Image');
  assert.equal(messages[1].type, 'Template');
  assert.equal(messages[1].template.name, 'vendor_order_alert');
  assert.equal(messages[1].template.languageCode, 'en');
  assert.deepEqual(messages[1].template.headerValues, ['https://cdn.shopify.com/s/files/saree.jpg']);
  assert.equal(messages[1].template.bodyValues[0], '#80001-1');
  assert.equal(messages[1].template.bodyValues[1], '05-12-2026');
  assert.equal(messages[1].template.bodyValues.length, 2);
});

test('Interakt failure keeps the API message so ops know it is the 24h window', async () => {
  const secret = 'aW50ZXJha3QtZXJyb3I=';
  const tenant = await Tenant.create({
    name: 'WA error detail',
    slug: `wa-err-${Date.now()}`,
    kind: 'merchant',
  });
  await Vendor.create({
    tenantId: tenant._id,
    name: 'Err Vendor',
    nameNorm: 'err vendor',
    phone: '919777766655',
  });
  await saveNotificationSettings(tenant._id, {
    whatsappToken: secret,
    whatsappTo: COMPANY_WA,
    events: {
      'NOT-002': { telegram: false, email: false, whatsapp: true, other: false },
      'NOT-009': { telegram: false, email: false, whatsapp: false, other: false },
    },
  });
  const order = await Order.create({
    tenantId: tenant._id,
    orderNo: 'SHP-ERR',
    channelOrderNo: '80002-LEH',
    channel: 'Shopify',
    source: 'manual',
    items: [{ name: 'Dupatta', sku: 'D1', qty: 1 }],
    subOrders: [{ id: 'SHP-ERR-1', index: 1, sku: 'D1', qty: 1, assignedVendor: 'Err Vendor' }],
  });
  const original = global.fetch;
  global.fetch = async (url) => {
    if (String(url).includes('/track/users/')) {
      return { ok: true, status: 202, json: async () => ({ result: true }) };
    }
    return {
      ok: false,
      status: 400,
      json: async () => ({ result: false, message: 'Please correct the following error - Customer has not messaged within last 24 hours' }),
    };
  };
  try {
    const note = await notifyVendorAssigned(tenant._id, order, order.subOrders[0]);
    assert.equal(note.whatsapp, 'failed');
    assert.equal(note.whatsappReason, 'no_template');
  } finally {
    global.fetch = original;
  }
  const row = await NotificationDelivery.findOne({
    tenantId: tenant._id, eventKey: 'NOT-002', channel: 'whatsapp', status: 'failed',
  }).setOptions({ skipTenantFilter: true }).lean();
  assert.match(String(row?.error || ''), /24 hours|template/i);
});

test('Interakt template with View Order button passes buttonValues token and no raw URL in body', async () => {
  const tenant = await Tenant.create({
    name: 'Btn Tpl Shop',
    slug: `btn-tpl-${Date.now()}`,
    kind: 'merchant',
    legalEntity: { email: COMPANY_MAIL },
  });
  await Vendor.create({
    tenantId: tenant._id,
    name: 'Btn Vendor',
    nameNorm: 'btn vendor',
    phone: '9111111111',
  });
  await saveNotificationSettings(tenant._id, {
    whatsappToken: 'secret-btn',
    whatsappTo: COMPANY_WA,
    whatsappVendorTemplate: 'vendor_order_btn',
    whatsappVendorTemplateLang: 'en',
    events: {
      'NOT-002': { telegram: false, email: false, whatsapp: true, other: false },
      'NOT-009': { telegram: false, email: false, whatsapp: false, other: false },
    },
  });
  const order = await Order.create({
    tenantId: tenant._id,
    orderNo: 'SHP-BTN',
    channelOrderNo: '80003-LEH',
    channel: 'Shopify',
    source: 'manual',
    createdAt: new Date('2026-12-05T10:00:00+05:30'),
    items: [{ name: 'Suit', sku: 'S2', qty: 1, imageUrl: 'https://cdn.shopify.com/s/files/suit.jpg' }],
    subOrders: [{
      id: 'SHP-BTN-1', index: 1, sku: 'S2', qty: 1, assignedVendor: 'Btn Vendor',
      imageUrl: 'https://cdn.shopify.com/s/files/suit.jpg',
    }],
  });
  const calls = [];
  const original = global.fetch;
  global.fetch = async (url, opts) => {
    calls.push({ url: String(url), body: opts?.body });
    if (String(url).includes('/track/users/')) {
      return { ok: true, status: 202, json: async () => ({ result: true }) };
    }
    const parsed = JSON.parse(opts?.body || '{}');
    if (parsed.type === 'Image' || parsed.type === 'Text') {
      return { ok: false, status: 400, json: async () => ({ result: false, message: 'Customer has not messaged within last 24 hours' }) };
    }
    return { ok: true, status: 202, json: async () => ({ result: true, id: 'btn-1' }) };
  };
  try {
    const note = await notifyVendorAssigned(tenant._id, order, order.subOrders[0]);
    assert.equal(note.whatsapp, 'sent');
  } finally {
    global.fetch = original;
  }
  const tpl = calls
    .filter((c) => c.url === 'https://api.interakt.ai/v1/public/message/')
    .map((c) => JSON.parse(c.body))
    .find((m) => m.type === 'Template');
  assert.ok(tpl, 'template message sent');
  assert.equal(tpl.template.name, 'vendor_order_btn');
  assert.deepEqual(tpl.template.bodyValues, ['#80003-1', '05-12-2026']);
  assert.ok(tpl.template.buttonValues?.['0']?.[0], 'dynamic URL button token passed');
  assert.doesNotMatch(tpl.template.buttonValues['0'][0], /^https?:\/\//, 'button value is token suffix only');
});

test('vendor assign emails only the vendor and does not email the company owner address', async () => {
  const tenant = await Tenant.create({
    name: 'No Owner Assign Mail Co',
    slug: `no-owner-assign-${Date.now()}`,
    plan: 'growth',
    status: 'active',
    settings: {
      mail: { gmailUser: 'omsking19@gmail.com' },
    },
  });
  await Vendor.create({
    tenantId: tenant._id,
    name: 'Vendor Only Mail',
    nameNorm: 'vendor only mail',
    email: 'supplier@example.com',
  });
  await saveNotificationSettings(tenant._id, {
    emailTo: 'omsking19@gmail.com',
    events: {
      'NOT-002': { telegram: false, email: true, whatsapp: false, other: false },
      'NOT-009': { telegram: false, email: true, whatsapp: false, other: false },
    },
  });
  const order = await Order.create({
    tenantId: tenant._id,
    orderNo: 'SHP-NO-OWNER-MAIL',
    channelOrderNo: '80004-LEH',
    channel: 'Shopify',
    source: 'manual',
    items: [{ name: 'Suit', sku: 'BAN4', qty: 1 }],
    subOrders: [{ id: 'SHP-NO-OWNER-MAIL-1', index: 1, sku: 'BAN4', qty: 1, assignedVendor: 'Vendor Only Mail' }],
  });
  const sent = [];
  await notifyVendorAssigned(tenant._id, order, order.subOrders[0], {
    mailer: async (msg) => {
      sent.push(msg);
      return { ok: true };
    },
  });
  assert.equal(sent.length, 1, 'only vendor email should be sent');
  assert.equal(sent[0].to, 'supplier@example.com');
});
