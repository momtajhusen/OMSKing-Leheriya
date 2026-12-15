const MYNTRA_ALERT_TAGS = ['Hyperlocal Order', 'Tag Loop Required'];

/** True only for real Myntra MNOW / SFX_HL — never from pack/ship SLA alone. */
export function isMyntraHyperlocal(order) {
  if (!order || !/^Myntra/i.test(String(order.channel || ''))) return false;
  if ((order.tags || []).includes('Hyperlocal Order')) return true;
  const blob = [
    order.awb,
    order.courier,
    ...(order.channelLines || []).flatMap((line) => [
      line.trackingNumber,
      line.courierCode,
      line.preferredExpressTag,
    ]),
  ].filter(Boolean).join(' ');
  if (/SFX_?HL|HYPERLOCAL|MNOW/i.test(blob)) return true;
  // Stored flag only before an AWB exists (MNOW waiting for SFX_HL label).
  // A normal MYEC / non-HL AWB must clear a stale hyperlocal stamp.
  if (order.hyperlocal && !String(order.awb || '').trim()) return true;
  return false;
}

/** Red channel badges from Myntra API tags / hyperlocal signals — one each, never invent. */
export function myntraAlertTags(order) {
  if (!order || !/^Myntra/i.test(String(order.channel || ''))) return [];
  const tags = order.tags || [];
  const out = [];
  if (tags.includes('Hyperlocal Order') || isMyntraHyperlocal(order)) out.push('Hyperlocal Order');
  if (tags.includes('Tag Loop Required')) out.push('Tag Loop Required');
  return out;
}

export function isMyntraManagedTag(tag) {
  return MYNTRA_ALERT_TAGS.includes(String(tag || ''));
}
