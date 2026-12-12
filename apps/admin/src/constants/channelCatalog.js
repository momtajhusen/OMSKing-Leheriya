const API_MODE_FIELD = {
  key: 'apiMode',
  label: 'API environment',
  type: 'select',
  required: true,
  options: [
    { value: 'live', label: 'Live' },
    { value: 'sandbox', label: 'Sandbox' },
  ],
  hint: 'Orders and products for this channel use this environment. Other pages do not choose a host.',
};

export const CHANNEL_CATALOG = [
  {
    id: 'shopify',
    name: 'Shopify',
    description: 'Custom app Admin API. Location A → WH-001, Location B → WH-002.',
    fields: [
      { ...API_MODE_FIELD, hint: 'Live uses the shop URL below. A development store URL is Shopify’s sandbox. There is no separate sandbox host.' },
      { key: 'shopUrl', label: 'Shop URL', placeholder: 'https://your-store.myshopify.com', type: 'text', required: true, hint: 'The .myshopify.com address. www.leheriya.com is not the API host.' },
      { key: 'clientId', label: 'Client ID', placeholder: 'Shopify app Client ID', type: 'text', hint: 'From the Dev Dashboard app. OMSKing uses this with the API secret to request the Admin token.' },
      { key: 'apiSecret', label: 'API secret', placeholder: 'shpss_…', type: 'password', hint: 'Leave blank if already saved. The secret stays on the server.' },
      { key: 'adminToken', label: 'Admin API token', placeholder: 'Leave blank. OMSKing requests this.', type: 'password', hint: 'Blank for a Dev Dashboard app. OMSKing requests the token and replaces it before the 24 hour expiry. A legacy custom app can still paste shpat_… once.' },
      { key: 'webhookSecret', label: 'Webhook secret', placeholder: 'whsec_…', type: 'password' },
      { key: 'locationA', label: 'Location A (physical / WH-001)', placeholder: 'gid://shopify/Location/…', type: 'text' },
      { key: 'locationB', label: 'Location B (virtual / WH-002)', placeholder: 'gid://shopify/Location/…', type: 'text' },
      { key: 'currency', label: 'Currency', placeholder: 'INR', type: 'text' },
      { key: 'codMethods', label: 'COD payment method names', placeholder: 'COD, Cash on Delivery', type: 'text', hint: 'Comma-separated Shopify gateway names treated as COD' },
      { key: 'importOrdersFrom', label: 'Import orders from', placeholder: 'YYYY-MM-DD', type: 'date' },
    ],
  },
  {
    id: 'amazon',
    name: 'Amazon',
    description: 'SP-API (not legacy MWS). Seller ID + refresh token from Seller Central. Live ping needs LWA Client ID + Secret. Easy Ship labels need the Easy Ship role on this app — then re-authorize and paste the new refresh token.',
    fields: [
      { ...API_MODE_FIELD, hint: 'Sandbox reads Amazon’s static sandbox. Live reads the India seller API with the seller id and marketplace below.' },
      { key: 'sellerId', label: 'Seller ID', placeholder: 'A1F9…', type: 'text', required: true, hint: 'Seller Central merchant token (not the Partner Account ID)' },
      { key: 'refreshToken', label: 'SP-API refresh token', placeholder: 'Leave blank to keep saved', type: 'password', required: true, hint: 'From Amazon app authorization. Leave blank if already saved.' },
      { key: 'lwaClientId', label: 'LWA Client ID', placeholder: 'amzn1.application-oa2-client…', type: 'text', required: true, hint: 'Client identifier from Developer Console' },
      { key: 'lwaClientSecret', label: 'LWA Client Secret', placeholder: 'Leave blank to keep saved', type: 'password', required: true, hint: 'Leave blank if already saved.' },
      { key: 'marketplaceId', label: 'Marketplace ID', placeholder: 'A21TJRUUN4KGV', type: 'text', hint: 'India = A21TJRUUN4KGV. Blank uses the India marketplace.' },
      { key: 'partnerAccountId', label: 'Partner Account ID', placeholder: 'amzn1.pa.o.…', type: 'text', hint: 'Amazon Developer Console account id' },
      { key: 'applicationId', label: 'App ID', placeholder: 'amzn1.sp.solution.…', type: 'text' },
      { key: 'mwsAuthToken', label: 'MWS auth token (legacy)', placeholder: 'Leave empty if using SP-API', type: 'password' },
      { key: 'processSelfFulfilled', label: 'Process self-fulfilled orders', placeholder: '1', type: 'text', hint: '1 = yes (Easy Ship / self ship)' },
      { key: 'sellerEmail', label: 'Seller email', placeholder: 'seller@…', type: 'text' },
      { key: 'sellerPhone', label: 'Seller phone (returns)', placeholder: '+91…', type: 'text' },
      { key: 'importOrdersFrom', label: 'Import orders from', placeholder: 'YYYY-MM-DD', type: 'date' },
    ],
  },
  {
    id: 'flipkart',
    name: 'Flipkart',
    description: 'Seller API. Orders, listings and stock use the API host saved here.',
    fields: [
      API_MODE_FIELD,
      { key: 'apiBaseUrl', label: 'API host', placeholder: 'https://api.flipkart.net', type: 'text', required: true, hint: 'HTTPS host for this seller account. Orders are read from /orders and listings from /products.' },
      { key: 'applicationId', label: 'Application Id', placeholder: 'Flipkart app id', type: 'text', required: true, hint: 'Seller dashboard → Create New Access' },
      { key: 'applicationSecret', label: 'Application Secret', placeholder: 'Leave blank to keep saved', type: 'password', required: true, hint: 'Leave blank if already saved.' },
      { key: 'locationId', label: 'Location ID', placeholder: 'Flipkart location id', type: 'text' },
      { key: 'sellerTier', label: 'Seller tier', placeholder: 'e.g. Standard', type: 'text' },
      { key: 'sellerEmail', label: 'Seller email', placeholder: 'seller@…', type: 'text' },
      { key: 'sellerPhone', label: 'Seller phone (returns)', placeholder: '+91…', type: 'text' },
      { key: 'importOrdersFrom', label: 'Import orders from', placeholder: 'YYYY-MM-DD', type: 'date' },
    ],
  },
  {
    id: 'meesho',
    name: 'Meesho',
    description: 'Supplier API. Orders, listings and stock use the API host saved here.',
    fields: [
      API_MODE_FIELD,
      { key: 'apiBaseUrl', label: 'API host', placeholder: 'https://api.meesho.com', type: 'text', required: true, hint: 'HTTPS host. Orders are read from /orders and listings from /products.' },
      { key: 'supplierId', label: 'Supplier ID', placeholder: 'MSH…', type: 'text', required: true },
      { key: 'apiToken', label: 'API token', placeholder: 'Leave blank to keep saved', type: 'password', required: true, hint: 'Leave blank if already saved.' },
      { key: 'importOrdersFrom', label: 'Import orders from', placeholder: 'YYYY-MM-DD', type: 'date' },
    ],
  },
  {
    id: 'myntra',
    name: 'Myntra PPMP',
    description: 'PPMP API: Merchant Id + Secret Key. Live ping calls generate_token on api-integration.myntra.com.',
    fields: [
      { ...API_MODE_FIELD, hint: 'Orders and products use the API host saved below.' },
      { key: 'merchantId', label: 'Merchant Id', placeholder: 'Merchant ID from Myntra PPMP', type: 'text', required: true },
      { key: 'secretKey', label: 'Secret Key', placeholder: 'Leave blank to keep saved', type: 'password', required: true, hint: 'From Myntra partner / PPMP team. Leave blank if already saved.' },
      { key: 'storeId', label: 'Store Id / warehouse code', placeholder: 'C55…W…', type: 'text' },
      { key: 'warehouseCode', label: 'Warehouse code', placeholder: 'Same as Store Id if Myntra gave one', type: 'text' },
      { key: 'apiBaseUrl', label: 'API host', placeholder: 'https://api-integration.myntra.com', type: 'text', hint: 'Token API host. Blank uses api-integration.myntra.com' },
      { key: 'sellerId', label: 'Seller ID', placeholder: 'Portal seller id', type: 'text', hint: 'Partner portal label. The token call uses Merchant Id.' },
      { key: 'portalWarehouseId', label: 'Warehouse ID (portal)', placeholder: 'Numeric id from the seller label', type: 'text', hint: 'Label warehouse id. API warehouse code is the C…W… value.' },
      { key: 'token', label: 'PPMP token', placeholder: 'Leave blank to keep saved', type: 'password', hint: 'Custom settings.token. Leave blank if already saved.' },
      { key: 'slaDaysInventory', label: 'SLA days — inventory update', placeholder: 'e.g. 2', type: 'text' },
      { key: 'vmsMode', label: 'VMS mode', placeholder: 'online', type: 'text' },
      { key: 'mnowAlertEmail', label: 'MNow order alert email', placeholder: 'ops@…', type: 'email' },
      { key: 'sellerEmail', label: 'Seller email', placeholder: 'seller@…', type: 'text' },
      { key: 'sellerPhone', label: 'Seller phone (returns)', placeholder: '+91…', type: 'text' },
      { key: 'importOrdersFrom', label: 'Import orders from', placeholder: 'YYYY-MM-DD', type: 'date' },
    ],
  },
  {
    id: 'ajio',
    name: 'AJIO',
    description: 'Vendor API. Orders, listings and stock use the API host saved here.',
    fields: [
      API_MODE_FIELD,
      { key: 'apiBaseUrl', label: 'API host', placeholder: 'https://api.ajio.com', type: 'text', required: true, hint: 'HTTPS host. Orders are read from /orders and listings from /products.' },
      { key: 'vendorCode', label: 'Vendor code', placeholder: 'AJ…', type: 'text', required: true },
      { key: 'apiToken', label: 'API token', placeholder: 'Leave blank to keep saved', type: 'password', required: true, hint: 'Leave blank if already saved.' },
      { key: 'importOrdersFrom', label: 'Import orders from', placeholder: 'YYYY-MM-DD', type: 'date' },
    ],
  },
  {
    id: 'nykaa',
    name: 'Nykaa',
    description: 'Partner API. Orders, listings and stock use the API host saved here.',
    fields: [
      API_MODE_FIELD,
      { key: 'apiBaseUrl', label: 'API host', placeholder: 'https://api.nykaa.com', type: 'text', required: true, hint: 'HTTPS host. Orders are read from /orders and listings from /products.' },
      { key: 'partnerId', label: 'Partner ID', placeholder: 'NYK…', type: 'text', required: true },
      { key: 'apiToken', label: 'API token', placeholder: 'Leave blank to keep saved', type: 'password', required: true, hint: 'Leave blank if already saved.' },
      { key: 'importOrdersFrom', label: 'Import orders from', placeholder: 'YYYY-MM-DD', type: 'date' },
    ],
  },
];

export function orderChannelLabel(channel) {
  if (channel.id === 'myntra') return 'Myntra';
  return channel.name;
}

export const SUBSCRIPTION_PLANS = [
  {
    id: 'starter',
    name: 'Starter',
    price: 'Billed per order',
    channelLimit: 1,
    features: ['1 of Shopify / Amazon / Myntra', 'Orders + inventory', 'GST invoice'],
  },
  {
    id: 'growth',
    name: 'Growth',
    price: 'Billed per order',
    channelLimit: 3,
    features: ['Shopify + Amazon + Myntra', 'Vendor portal', 'Settlement matching'],
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    price: 'Billed per order',
    channelLimit: null,
    features: ['Unlimited channels', 'All modules', 'Priority support'],
  },
];
