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
  assert.match(lib, /export function openBlankTab\(name/);
  assert.match(lib, /createObjectURL\(new Blob\(\[loadingHtml\(loadingText\)\]/);
  assert.match(lib, /window\.open\(url, name\)/);
  assert.match(lib, /export function setTabStatus/);
  assert.match(lib, /target\.location = url/);
  assert.doesNotMatch(lib, /noopener,noreferrer/);
  assert.doesNotMatch(lib, /window\.open\('about:blank'/);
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

test('Myntra and Amazon channel orders are channel-managed — no Delhivery courier pick', () => {
  assert.match(lib, /function isMyntraChannel\(order\)/);
  assert.match(lib, /function isAmazonChannel\(order\)/);
  assert.match(lib, /function isChannelManaged\(order\)/);
  assert.match(lib, /return isMyntraChannel\(order\) \|\| isAmazonChannel\(order\)/);
  assert.doesNotMatch(lib, /\/myntra\/i\.test\(String\(order\?\.courier \|\| ''\)\)/);
});

test('openAmazonLabel auto-prints by default like Myntra Print Label', () => {
  assert.match(lib, /opts\.print != null \? Boolean\(opts\.print\) : true/);
  assert.match(lib, /openPdfBlob\(data, `amazon-label-\$\{orderId\}`, win, \{ print \}\)/);
});

test('Myntra label PDF navigates the click tab to the blob then prints — not a blank embed page', () => {
  assert.match(lib, /opts\.print != null \? Boolean\(opts\.print\) : type === 'label'/);
  assert.match(lib, /target\.location = url/);
  assert.match(lib, /target\.print\(\)/);
});

test('Myntra Print Label fetches label + invoice and prints both with the barcode sheet centered', () => {
  assert.match(lib, /async function openMyntraLabelAndInvoice/);
  assert.match(lib, /const packetPath = `\/integrations\/myntra\/packets\/\$\{encodeURIComponent\(packetId\)\}`/);
  assert.match(lib, /api\.get\(`\$\{packetPath\}\/label`/);
  assert.match(lib, /api\.get\(`\$\{packetPath\}\/invoice`/);
  assert.match(lib, /class="sheet"/);
  assert.match(lib, /justify-content: center/);
  assert.match(lib, /align-items: center/);
  assert.match(lib, /type="application\/pdf"/);
  assert.match(lib, /window\.print\(\)/);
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
