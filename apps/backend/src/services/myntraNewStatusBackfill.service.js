const Order = require('../models/Order');
const { orderStatus } = require('./myntraSync.service');

const STUCK = 'Processing';
const SKIP = new Set(['Packed', 'Ready to Ship', 'Dispatched', 'Delivered', 'Cancelled', 'Unfulfillable']);

/**
 * Stuck Myntra rows saved as Processing while lines are still pre-pack (WP/Q/RFR).
 * Dry-run lists them; apply sets order (+ Processing sub-orders) to New.
 * Never touches Packed / shipped / cancelled.
 */
async function backfillMyntraNewStatus(tenantId, { dryRun = true } = {}) {
  const rows = await Order.find({
    tenantId,
    channel: 'Myntra',
    status: STUCK,
  }).setOptions({ skipTenantFilter: true });

  const affected = [];
  for (const order of rows) {
    if (SKIP.has(order.status)) continue;
    const lines = (order.channelLines || []).map((line) => (line.toObject ? line.toObject() : line));
    if (!lines.length) continue;
    const next = orderStatus(lines);
    if (next !== 'New') continue;

    affected.push({
      orderNo: order.orderNo,
      externalOrderId: order.externalOrderId || '',
      channelStatus: order.channelStatus || '',
      from: order.status,
      to: next,
      lineCodes: [...new Set(lines.map((line) => String(line.status || '').toUpperCase()).filter(Boolean))],
    });
    if (dryRun) continue;

    order.status = next;
    (order.subOrders || []).forEach((sub) => {
      if (sub.status === STUCK) sub.status = next;
    });
    await order.save();
  }

  return { dryRun: Boolean(dryRun), scanned: rows.length, updated: dryRun ? 0 : affected.length, orders: affected };
}

module.exports = { backfillMyntraNewStatus };
