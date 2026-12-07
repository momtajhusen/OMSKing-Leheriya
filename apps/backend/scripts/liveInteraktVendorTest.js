/**
 * Live one-shot: send Interakt Image+caption like vendor assign (no secrets printed).
 * Usage: node scripts/liveInteraktVendorTest.js
 */
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');

function loadEnv(p) {
  if (!fs.existsSync(p)) return;
  fs.readFileSync(p, 'utf8').split(/\n/).forEach((line) => {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m || process.env[m[1]]) return;
    process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
}

loadEnv(path.resolve(__dirname, '../../../.env'));
loadEnv(path.resolve(__dirname, '../.env'));

function maskPhone(n) {
  const d = String(n || '').replace(/\D/g, '');
  if (d.length < 4) return '(none)';
  return `***${d.slice(-4)}`;
}

async function main() {
  await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
  const Tenant = require('../src/models/Tenant');
  const Vendor = require('../src/models/Vendor');
  const {
    publicSettings,
    notifyVendorAssigned,
    vendorWhatsappCaption,
    vendorOrderImage,
  } = require('../src/services/notify.service');

  const tenant = await Tenant.findOne({ slug: 'leheriya' }).setOptions({ skipTenantFilter: true });
  if (!tenant) throw new Error('Leheriya tenant not found');
  const settings = publicSettings(tenant);
  const not002 = (settings.events || []).find((e) => e.id === 'NOT-002') || {};
  console.log(JSON.stringify({
    tenant: tenant.slug,
    whatsappConfigured: settings.whatsappConfigured,
    not002Whatsapp: Boolean(not002.whatsapp),
    companyWa: maskPhone(settings.whatsappTo),
  }));

  if (!settings.whatsappConfigured) {
    console.log('RESULT', 'FAIL', 'Interakt not configured (token/to missing)');
    process.exitCode = 2;
    await mongoose.disconnect();
    return;
  }
  if (!not002.whatsapp) {
    console.log('RESULT', 'FAIL', 'NOT-002 WhatsApp is off in Settings → Notifications');
    process.exitCode = 2;
    await mongoose.disconnect();
    return;
  }

  const Order = require('../src/models/Order');
  const sample = await Order.findOne({
    tenantId: tenant._id,
    channel: 'Shopify',
    'items.imageUrl': { $regex: /^https:\/\//i },
  }).sort({ createdAt: -1 }).setOptions({ skipTenantFilter: true })
    .select('orderNo channelOrderNo items createdAt').lean();
  const sampleImg = String(
    (sample?.items || []).find((row) => /^https:\/\//i.test(String(row.imageUrl || '')))?.imageUrl || '',
  ).trim()
    || 'https://cdn.shopify.com/s/files/1/0533/2089/files/placeholder-images-image_large.png';

  // Prefer company WhatsApp (ops phone) for the live test — do not spam a production vendor.
  const toPhone = String(settings.whatsappTo || '').replace(/\D/g, '');
  if (!toPhone) {
    console.log('RESULT', 'FAIL', 'Company WhatsApp To is empty — set it in Settings → Notifications');
    process.exitCode = 2;
    await mongoose.disconnect();
    return;
  }

  const stamp = Date.now();
  const vendorName = `Live Ik Test ${stamp}`;
  const created = await Vendor.create({
    tenantId: tenant._id,
    name: vendorName,
    nameNorm: vendorName.toLowerCase(),
    phone: toPhone,
    status: 'Active',
  });

  const order = {
    orderNo: `SHP-LIVE-IK-${stamp}`,
    channelOrderNo: '70905-LEH',
    channel: 'Shopify',
    createdAt: new Date('2026-12-05T10:00:00+05:30'),
    items: [{
      name: sample?.items?.[0]?.name || 'Premium Modal Silk Dupatta - Hand Dyed',
      sku: 'TEST-DUP',
      qty: 1,
      imageUrl: sampleImg,
    }],
    subOrders: [{
      id: `SHP-LIVE-IK-${stamp}-1`,
      index: 1,
      sku: 'TEST-DUP',
      qty: 1,
      assignedVendor: vendorName,
      imageUrl: sampleImg,
    }],
  };
  const sub = order.subOrders[0];

  console.log('TARGET', 'companyWhatsApp', maskPhone(toPhone));
  console.log('CAPTION', vendorWhatsappCaption(order, sub).replace(/\n/g, ' | '));
  console.log('IMAGE', vendorOrderImage(order, sub) ? 'yes-https' : 'no');

  let note;
  try {
    note = await notifyVendorAssigned(tenant._id, order, sub);
  } finally {
    await Vendor.deleteOne({ _id: created._id }).setOptions({ skipTenantFilter: true });
  }

  console.log('NOTE', JSON.stringify({
    telegram: note.telegram,
    reason: note.reason || '',
    whatsappOwner: note.whatsapp,
  }));

  // Vendor WA status is inside NOT-002 send — check latest delivery
  const NotificationDelivery = require('../src/models/NotificationDelivery');
  const row = await NotificationDelivery.findOne({
    tenantId: tenant._id,
    channel: 'whatsapp',
    dedupeKey: new RegExp(`SHP-LIVE-IK-${stamp}`),
  }).sort({ createdAt: -1 }).setOptions({ skipTenantFilter: true });

  console.log('DELIVERY', JSON.stringify(row ? {
    status: row.status,
    hasSendId: Boolean(row.sendId),
    eventKey: row.eventKey,
  } : null));

  if (row?.status === 'sent' && row.sendId) {
    console.log('RESULT', 'PASS', 'Interakt accepted Image+caption for vendor test');
  } else if (row?.status === 'failed') {
    console.log('RESULT', 'FAIL', 'Interakt send failed (check 24h session window / template)');
    process.exitCode = 1;
  } else {
    console.log('RESULT', 'FAIL', 'No whatsapp delivery row — NOT-002 may be off or phone missing');
    process.exitCode = 1;
  }

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error('ERR', err.message);
  process.exit(1);
});
