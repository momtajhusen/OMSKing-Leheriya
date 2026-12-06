/** Public courier track page for an AWB (forward or reverse). Opens in the browser — no seller login. */
export function reverseTrackUrl(courier, awb) {
  const code = String(awb || '').trim();
  if (!code) return '';
  const name = String(courier || '').toLowerCase();
  if (name.includes('blue')) {
    return `https://www.bluedart.com/tracking/${encodeURIComponent(code)}`;
  }
  if (name.includes('delhivery')) {
    return `https://www.delhivery.com/track/package/${encodeURIComponent(code)}`;
  }
  if (name.includes('maruti')) {
    return `https://www.shreemaruticourier.com/track-shipment/?awb=${encodeURIComponent(code)}`;
  }
  if (name.includes('amazon')) {
    return `https://www.amazon.in/progress-tracker/package?trackingId=${encodeURIComponent(code)}`;
  }
  if (name.includes('xpress')) {
    return `https://www.xpressbees.com/track?awb=${encodeURIComponent(code)}`;
  }
  if (name.includes('ecom')) {
    return `https://ecomexpress.in/tracking/?awb_field=${encodeURIComponent(code)}`;
  }
  return '';
}

/** Alias used on the order Shipment box / status click. */
export const courierTrackUrl = reverseTrackUrl;
