/** True only for real Myntra MNOW / SFX_HL — never from pack/ship SLA alone. */
export function isMyntraHyperlocal(order) {
  if (!order || !/^Myntra/i.test(String(order.channel || ''))) return false;
  const blob = [
    order.awb,
    order.courier,
    ...(order.channelLines || []).flatMap((line) => [line.trackingNumber, line.courierCode]),
  ].filter(Boolean).join(' ');
  if (/SFX_?HL|HYPERLOCAL|MNOW/i.test(blob)) return true;
  // Stored flag only before an AWB exists (MNOW waiting for SFX_HL label).
  // A normal MYEC / non-HL AWB must clear a stale hyperlocal stamp.
  if (order.hyperlocal && !String(order.awb || '').trim()) return true;
  return false;
}
