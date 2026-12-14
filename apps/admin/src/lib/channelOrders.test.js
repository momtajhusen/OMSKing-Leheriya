import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const lib = fs.readFileSync(fileURLToPath(new URL('./channelOrders.js', import.meta.url)), 'utf8');

/** Mirror of isAmazonLabelOrder for behaviour checks without importing axios. */
function isAmazonLabelOrder(order) {
  const channel = String(order?.channel || '');
  if (channel === 'Myntra') return false;
  if (channel === 'Amazon') return true;
  const courier = String(order?.courier || '');
  return /amazon\s*shipping/i.test(courier)
    || /^amazon-shipping$/i.test(courier)
    || /^blue\s*dart$/i.test(courier)
    || /shree[-\s]?maruti|^maruti$/i.test(courier);
}

test('channelOrders opens PDF after fetch and never routes Myntra through /amazon-label', () => {
  assert.match(lib, /function openBlankTab\(name\)/);
  assert.match(lib, /window\.open\('about:blank', name\)/);
  assert.match(lib, /win\.location = url/);
  assert.doesNotMatch(lib, /noopener,noreferrer/);
  assert.match(lib, /isAmazonLabelOrder/);
  assert.match(lib, /Myntra documents are only for Myntra orders/);
  assert.match(lib, /not Myntra/);
  assert.match(lib, /\/orders\/\$\{encodeURIComponent\(orderId\)\}\/amazon-label/);
});

test('Myntra Print Label keeps the click gesture by opening a blank tab before the PDF fetch', () => {
  assert.match(lib, /openBlankTab\(`omsking-myntra-\$\{type\}-\$\{packetId\}`\)/);
  assert.match(lib, /opts\.window \|\| openBlankTab/);
  assert.match(lib, /if \(win && !win\.closed\) win\.close\(\)/);
});

test('Myntra without a packet uses own-courier Generate Label, not Myntra Print Label', () => {
  assert.match(lib, /function isMyntraChannel\(order\)/);
  assert.match(lib, /if \(!isMyntraChannel\(order\)\) return false/);
  assert.match(lib, /packetIdOf\(order\)/);
  assert.match(lib, /\/myntra\/i\.test\(String\(order\?\.courier \|\| ''\)\)/);
});

test('Amazon label path rejects Myntra and accepts Easy Ship / Amazon Shipping / Blue Dart / Maruti', () => {
  assert.match(lib, /if \(channel === 'Myntra'\) return false/);
  assert.equal(isAmazonLabelOrder({ channel: 'Myntra', courier: 'Myntra Logistics' }), false);
  assert.equal(isAmazonLabelOrder({ channel: 'Amazon' }), true);
  assert.equal(isAmazonLabelOrder({ channel: 'Shopify', courier: 'Amazon Shipping' }), true);
  assert.equal(isAmazonLabelOrder({ channel: 'Shopify', courier: 'amazon-shipping' }), true);
  assert.equal(isAmazonLabelOrder({ channel: 'Shopify', courier: 'Bluedart' }), true);
  assert.equal(isAmazonLabelOrder({ channel: 'Shopify', courier: 'Blue Dart' }), true);
  assert.equal(isAmazonLabelOrder({ channel: 'Shopify', courier: 'Shree Maruti' }), true);
  assert.equal(isAmazonLabelOrder({ channel: 'Shopify', courier: 'Delhivery' }), false);
});
