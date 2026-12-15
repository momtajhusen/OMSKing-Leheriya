process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '../src/controllers/channels.controller.js'), 'utf8');
const block = src.match(/async function testConnection[\s\S]*?\nasync function /)[0];

test('Shopify Test connection stays ok when merchant_managed FO scopes are missing', () => {
  assert.match(block, /checkFulfillmentScopes/);
  assert.match(block, /Connected\. Warning: tracking cannot be pushed yet/);
  assert.doesNotMatch(block, /result\.ok = false/);
  assert.doesNotMatch(block, /Shopify API reachable, but tracking cannot be pushed/);
});
