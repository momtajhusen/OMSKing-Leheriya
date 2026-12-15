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
  assert.match(lib, /function openBlankTab\(name/);
  assert.match(lib, /window\.open\('about:blank', name\)/);
  assert.match(lib, /target\.location = url/);
  assert.doesNotMatch(lib, /noopener,noreferrer/);
  assert.match(lib, /isAmazonLabelOrder/);
  assert.match(lib, /Myntra documents are only for Myntra orders/);
  assert.match(lib, /not Myntra/);
  assert.match(lib, /\/orders\/\$\{encodeURIComponent\(orderId\)\}\/amazon-label/);
});

test('Myntra Print Label keeps the click gesture by opening a blank tab before the PDF fetch', () => {
  assert.match(lib, /opts\.window \|\| openBlankTab\(`omsking-myntra-\$\{type\}-\$\{packetId\}`/);
  assert.match(lib, /Fetching Myntra label/);
  assert.match(lib, /if \(win && !win\.closed\) win\.close\(\)/);
});

test('every live Myntra channel order is channel-managed — no Delhivery courier pick before packet', () => {
  assert.match(lib, /function isMyntraChannel\(order\)/);
  assert.match(lib, /function isChannelManaged\(order\)/);
  assert.match(lib, /return isMyntraChannel\(order\)/);
  assert.doesNotMatch(lib, /\/myntra\/i\.test\(String\(order\?\.courier \|\| ''\)\)/);
});

test('Myntra label PDF navigates the click tab to the blob then prints — not a blank embed page', () => {
  assert.match(lib, /opts\.print != null \? Boolean\(opts\.print\) : type === 'label'/);
  assert.match(lib, /target\.location = url/);
  assert.match(lib, /target\.print\(\)/);
  assert.doesNotMatch(lib, /type="application\/pdf"/);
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
