process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const shopify = require('../src/adapters/shopify');

const creds = {
  shopUrl: 'leheriya-com.myshopify.com',
  adminToken: 'shpat_test',
  webhookSecret: 'whsec_test',
  apiMode: 'live',
};

test('shopifyWebhookAddress points at the public API integrations webhook path', () => {
  assert.equal(
    shopify.shopifyWebhookAddress({ addressBase: 'https://omskingapi.codersalpha.com/api/v1' }),
    'https://omskingapi.codersalpha.com/api/v1/integrations/shopify/webhook',
  );
  assert.match(shopify.shopifyWebhookAddress(), /\/integrations\/shopify\/webhook$/);
});

test('ensureShopifyWebhooks creates missing orders/create, updated and cancelled hooks', async () => {
  const calls = [];
  const request = async (method, url, opts = {}) => {
    calls.push({ method, url, body: opts.body });
    if (method === 'GET' && url.includes('/webhooks.json')) {
      return { status: 200, text: JSON.stringify({ webhooks: [{ id: 1, topic: 'orders/cancelled', address: shopify.shopifyWebhookAddress({ addressBase: 'https://omskingapi.codersalpha.com/api/v1' }) }] }) };
    }
    if (method === 'POST' && url.includes('/webhooks.json')) {
      return { status: 201, text: JSON.stringify({ webhook: { id: 9, topic: opts.body?.webhook?.topic } }) };
    }
    throw new Error(`unexpected ${method} ${url}`);
  };
  const result = await shopify.ensureShopifyWebhooks(creds, {
    request,
    addressBase: 'https://omskingapi.codersalpha.com/api/v1',
  });
  assert.equal(result.address, 'https://omskingapi.codersalpha.com/api/v1/integrations/shopify/webhook');
  assert.deepEqual(result.created.sort(), ['orders/create', 'orders/updated']);
  assert.deepEqual(result.existing, ['orders/cancelled']);
  assert.equal(calls.filter((c) => c.method === 'POST').length, 2);
});

test('ensureShopifyWebhooks is a no-op when all order webhooks already point at OMSKing', async () => {
  const address = shopify.shopifyWebhookAddress({ addressBase: 'https://omskingapi.codersalpha.com/api/v1' });
  const request = async (method, url) => {
    if (method === 'GET' && url.includes('/webhooks.json')) {
      return {
        status: 200,
        text: JSON.stringify({
          webhooks: [
            { id: 1, topic: 'orders/create', address },
            { id: 2, topic: 'orders/updated', address },
            { id: 3, topic: 'orders/cancelled', address },
          ],
        }),
      };
    }
    throw new Error(`unexpected ${method} ${url}`);
  };
  const result = await shopify.ensureShopifyWebhooks(creds, {
    request,
    addressBase: 'https://omskingapi.codersalpha.com/api/v1',
  });
  assert.deepEqual(result.created, []);
  assert.equal(result.existing.length, 3);
});
