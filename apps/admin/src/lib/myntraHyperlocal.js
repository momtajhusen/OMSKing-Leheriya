/** MNOW pack/ship SLA is typically 30–90 minutes, never next-day. */
const TIGHT_SLA_MS = 4 * 60 * 60 * 1000;

function asTime(value) {
  if (!value) return NaN;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : NaN;
}

function tightMyntraSla(order) {
  const created = asTime(order.createdAt || order.orderDate);
  if (!Number.isFinite(created)) return false;
  const times = [
    order.slaDate,
    ...(order.channelLines || []).flatMap((line) => [line.packByTime, line.shipByTime]),
  ].map(asTime).filter(Number.isFinite);
  if (!times.length) return false;
  const delta = Math.min(...times) - created;
  return delta >= -60 * 60 * 1000 && delta <= TIGHT_SLA_MS;
}

/** Myntra MNOW / immediate dispatch (SFX_HL AWB, or a same-hour pack SLA). */
export function isMyntraHyperlocal(order) {
  if (!order || !/^Myntra/i.test(String(order.channel || ''))) return false;
  if (order.hyperlocal) return true;
  const blob = [
    order.awb,
    order.courier,
    ...(order.channelLines || []).flatMap((line) => [line.trackingNumber, line.courierCode]),
  ].filter(Boolean).join(' ');
  if (/SFX_?HL|HYPERLOCAL|MNOW/i.test(blob)) return true;
  return tightMyntraSla(order);
}
