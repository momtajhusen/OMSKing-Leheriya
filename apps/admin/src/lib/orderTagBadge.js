/** Shopify / channel order-tag badge colors (list + detail). */
const TAG_CLASS = {
  'Order Verified': 'border-transparent bg-emerald-600 text-white hover:bg-emerald-600',
  'Staff Needs to Call': 'border-transparent bg-orange-500 text-white hover:bg-orange-500',
};

export function orderTagBadgeClass(tag) {
  return TAG_CLASS[String(tag || '').trim()] || '';
}
