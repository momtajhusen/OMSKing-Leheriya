const Order = require('../models/Order');
const Shipment = require('../models/Shipment');
const { deliveryStatusFor } = require('../lib/orderSubOrders');

/**
 * Ready to Ship with no AWB (and no booked shipment) — Pack & Ship / cancel leftovers.
 * Dry-run lists them; apply sets order (+ non-cancelled sub-orders) to New.
 */
async function backfillReadyWithoutAwb(tenantId, { dryRun = true } = {}) {
  const rows = await Order.find({
    tenantId,
    status: 'Ready to Ship',
    $or: [{ awb: { $exists: false } }, { awb: null }, { awb: '' }],
  }).setOptions({ skipTenantFilter: true });

  const affected = [];
  for (const order of rows) {
    const booked = await Shipment.findOne({
      tenantId,
      orderNo: order.orderNo,
      status: 'booked',
    }).setOptions({ skipTenantFilter: true }).lean();
    if (booked?.awb) continue;

    affected.push({
      orderNo: order.orderNo,
      channelOrderNo: order.channelOrderNo || '',
      channel: order.channel || '',
      from: order.status,
      to: 'New',
    });
    if (dryRun) continue;

    order.status = 'New';
    (order.subOrders || []).forEach((sub) => {
      if (sub.status === 'Cancelled') return;
      sub.status = 'New';
      sub.deliveryStatus = deliveryStatusFor('New');
    });
    await order.save();
  }

  return {
    dryRun: Boolean(dryRun),
    scanned: rows.length,
    updated: dryRun ? 0 : affected.length,
    orders: affected,
  };
}

module.exports = { backfillReadyWithoutAwb };
