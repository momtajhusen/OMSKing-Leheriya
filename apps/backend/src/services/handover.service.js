const Order = require('../models/Order');
const HandoverManifest = require('../models/HandoverManifest');
const { HttpError } = require('../utils/httpError');
const { warehouseResolver } = require('./channelWarehouse.service');
const { codCollectAmount } = require('../utils/payment');

const skip = (query) => query.setOptions({ skipTenantFilter: true });
const CLOSED = ['Delivered', 'Cancelled', 'Returned'];

function istDay(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function trackingOf(order) {
  return order.awb || (order.channelLines || []).find((line) => line.trackingNumber)?.trackingNumber || '';
}

function whyNot(order) {
  if (!order.labelGeneratedAt || !trackingOf(order)) return 'No label yet';
  if (order.handoverAt) return `Already on ${order.manifestNo || 'a manifest'}`;
  if (order.pickedUpAt) return 'Already picked up';
  if (CLOSED.includes(order.status)) return `Order is ${order.status}`;
  return '';
}

function manifestRow(order) {
  const pincode = (String(order.address || '').match(/\b\d{6}\b/g) || []).pop() || '';
  return {
    orderNo: order.orderNo,
    channelOrderNo: order.channelOrderNo || '',
    channel: order.channel || '',
    awb: trackingOf(order),
    customer: order.customer || '',
    city: order.city || '',
    pincode,
    paymentMode: order.paymentMode || '',
    codAmount: codCollectAmount(order),
    qty: (order.items || []).reduce((sum, item) => sum + (Number(item.qty) || 0), 0),
    weightKg: (order.items || []).reduce((sum, item) => sum + (Number(item.weightKg) || 0) * (Number(item.qty) || 1), 0),
  };
}

function view(doc) {
  const rows = doc.rows || [];
  return {
    manifestNo: doc.manifestNo,
    courier: doc.courier,
    warehouseCode: doc.warehouseCode,
    day: doc.day,
    createdAt: doc.createdAt,
    pickupId: doc.pickupId || '',
    pickupAt: doc.pickupAt || null,
    pickupTime: doc.pickupTime || '',
    count: rows.length,
    codTotal: rows.reduce((sum, row) => sum + Math.round((Number(row.codAmount) || 0) * 100), 0) / 100,
    rows,
  };
}

async function nextNumber(tenantId, day, courier) {
  const prefix = `MF-${day.replace(/-/g, '')}-${courier.toUpperCase().replace(/[^A-Z0-9]+/g, '') || 'OTHER'}`;
  const taken = await skip(HandoverManifest.countDocuments({ tenantId, manifestNo: { $regex: `^${prefix}-` } }));
  return `${prefix}-${String(taken + 1).padStart(2, '0')}`;
}

/**
 * Moves labelled parcels to Ready to hand over and saves one manifest per courier and warehouse.
 * No courier is called: the pickup request stays a separate step.
 */
async function handOver(tenantId, userId, orderIds = []) {
  const ids = [...new Set((orderIds || []).map((id) => String(id || '').trim()).filter(Boolean))];
  if (!ids.length) throw new HttpError(400, 'Select the parcels to hand over');
  const orders = await skip(Order.find({ tenantId, orderNo: { $in: ids } }));
  const shipFrom = await warehouseResolver(tenantId);
  const skipped = ids.filter((id) => !orders.some((o) => o.orderNo === id)).map((orderNo) => ({ orderNo, reason: 'Order not found' }));
  const groups = new Map();
  for (const order of orders) {
    const reason = whyNot(order);
    if (reason) {
      skipped.push({ orderNo: order.orderNo, reason });
      continue;
    }
    const courier = String(order.courier || '').trim() || 'Other';
    const warehouseCode = shipFrom(order)?.code || '';
    const key = `${courier}|${warehouseCode}`;
    if (!groups.has(key)) groups.set(key, { courier, warehouseCode, orders: [] });
    groups.get(key).orders.push(order);
  }
  if (!groups.size) {
    throw new HttpError(400, `Nothing to hand over. ${skipped.map((row) => `${row.orderNo}: ${row.reason}`).join('; ')}`, skipped);
  }
  const day = istDay();
  const now = new Date();
  const manifests = [];
  for (const group of groups.values()) {
    const manifestNo = await nextNumber(tenantId, day, group.courier);
    const doc = await HandoverManifest.create({
      tenantId, manifestNo, courier: group.courier, warehouseCode: group.warehouseCode, day, rows: group.orders.map(manifestRow), createdBy: userId || null,
    });
    await skip(Order.updateMany(
      { tenantId, _id: { $in: group.orders.map((o) => o._id) } },
      { $set: { handoverAt: now, manifestNo } },
    ));
    manifests.push(view(doc.toObject()));
  }
  return { manifests, skipped };
}

async function listManifests(tenantId, { limit = 20 } = {}) {
  const rows = await skip(HandoverManifest.find({ tenantId }).sort({ createdAt: -1 }).limit(Math.min(Math.max(Number(limit) || 20, 1), 100))).lean();
  return rows.map(view);
}

async function getManifest(tenantId, manifestNo) {
  const doc = await skip(HandoverManifest.findOne({ tenantId, manifestNo: String(manifestNo || '') })).lean();
  if (!doc) throw new HttpError(404, 'Manifest not found');
  return view(doc);
}

/**
 * Request courier pickup for a Ready-to-hand-over manifest via the courier's API
 * (Delhivery, Blue Dart, Shree Maruti, Amazon Shipping).
 * Does not mark parcels In Transit — that stays Mark dispatched / courier scan.
 */
async function generatePickup(tenantId, manifestNo, deps = {}) {
  const key = String(manifestNo || '').trim();
  const doc = await skip(HandoverManifest.findOne({ tenantId, manifestNo: key }));
  if (!doc) throw new HttpError(404, 'Manifest not found');
  if (doc.pickupId) return view(doc.toObject());
  const rows = doc.rows || [];
  const count = rows.length;
  if (!count) throw new HttpError(400, 'This manifest has no parcels.');
  const courier = String(doc.courier || '').trim();
  const awbs = rows.map((r) => String(r.awb || '').trim()).filter(Boolean);
  const weightKg = rows.reduce((sum, r) => sum + (Number(r.weightKg) || 0), 0);
  const { activeCourierCreds } = require('./courierAccount.service');
  const { warehouseResolver } = require('./channelWarehouse.service');
  const pickupWh = async () => {
    const resolve = await warehouseResolver(tenantId);
    return resolve({ warehouseCode: doc.warehouseCode }) || {};
  };

  let booked;
  if (/delhivery/i.test(courier)) {
    const creds = deps.delhiveryCreds || await activeCourierCreds(tenantId, 'delhivery');
    const delhivery = require('../adapters/couriers/delhivery');
    booked = await delhivery.requestPickup(creds, {
      count,
      pickupTime: '16:00:00',
      request: deps.delhiveryRequest,
    });
  } else if (/blue\s*dart/i.test(courier)) {
    const creds = deps.bluedartCreds || await activeCourierCreds(tenantId, 'bluedart');
    const bluedart = require('../adapters/couriers/bluedart');
    booked = await bluedart.requestPickup(creds, {
      count,
      weightKg,
      referenceNo: doc.manifestNo,
      pickup: deps.pickup || await pickupWh(),
      pickupTime: '16:00',
      request: deps.bluedartRequest,
    });
  } else if (/maruti/i.test(courier)) {
    const creds = deps.marutiCreds || await activeCourierCreds(tenantId, 'maruti');
    const maruti = require('../adapters/couriers/maruti');
    booked = await maruti.requestPickup(creds, {
      awbs,
      count,
      pickupTime: '16:00',
      request: deps.marutiRequest,
    });
  } else if (/amazon\s*shipping/i.test(courier)) {
    const creds = deps.amazonShippingCreds || await activeCourierCreds(tenantId, 'amazon-shipping');
    const amazonShipping = require('../adapters/couriers/amazonShipping');
    booked = await amazonShipping.requestPickup(creds, {
      awbs,
      count,
      pickup: deps.pickup || await pickupWh(),
      pickupTime: '16:00',
      request: deps.amazonShippingRequest,
    });
  } else {
    throw new HttpError(400, `Generate pickup by API is not available for ${courier || 'this courier'}. Schedule it on the courier portal.`);
  }

  const pickupId = String(booked.pickupId || '').trim() || `PKP-${doc.day.replace(/-/g, '')}-${count}`;
  const pickupTime = String(booked.pickupTime || '16:00').trim();
  const pickupAt = new Date();
  doc.pickupId = pickupId;
  doc.pickupAt = pickupAt;
  doc.pickupTime = pickupTime;
  await doc.save();
  await skip(Order.updateMany(
    { tenantId, manifestNo: doc.manifestNo },
    { $set: { manifestPickupId: pickupId } },
  ));
  return view(doc.toObject());
}

module.exports = {
  handOver, listManifests, getManifest, generatePickup, manifestRow,
};
