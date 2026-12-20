import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const page = fs.readFileSync(new URL('./VendorOrdersPage.jsx', import.meta.url), 'utf8');

test('Vendor Orders ORDER ID column shows only orderId without product name, SKU, or city', () => {
  const match = page.match(/<TableCell className="p-2 font-medium whitespace-nowrap">([\s\S]*?)<\/TableCell>/);
  assert.ok(match, 'ORDER ID cell should exist');
  const cell = match[1];
  assert.match(cell, /\{row\.orderId\}/);
  assert.doesNotMatch(cell, /row\.product/);
  assert.doesNotMatch(cell, /row\.sku/);
  assert.doesNotMatch(cell, /row\.customerCity/);
});

test('Vendor Orders has no Accept button, only Reject', () => {
  assert.doesNotMatch(page, /respond\(row, 'accept'\)/);
  assert.doesNotMatch(page, />\s*Accept\s*</);
  assert.match(page, /Reject/);
});

test('Vendor Orders shows editable Cost input instead of selling Price', () => {
  assert.match(page, /<TableHead[^>]*>Cost<\/TableHead>/);
  assert.doesNotMatch(page, /<TableHead[^>]*>Price<\/TableHead>/);
  assert.doesNotMatch(page, /row\.assignPrice/);
  assert.match(page, /updateCell\(row\.id,\s*'cost'/);
});

test('Vendor Orders bulk tracking bar aligns courier pick with tracking input by hiding inline hint', () => {
  const bulk = page.match(/<VendorBulkBar>([\s\S]*?)<\/VendorBulkBar>/);
  assert.ok(bulk, 'VendorBulkBar should exist');
  assert.match(bulk[1], /<VendorCourierPick[\s\S]*showHint=\{false\}/);
});

test('Vendor Orders bulk bar offers a Return option that opens a modal with tracking and dispatch date', () => {
  const bulk = page.match(/<VendorBulkBar>([\s\S]*?)<\/VendorBulkBar>/);
  assert.ok(bulk, 'VendorBulkBar should exist');
  assert.match(bulk[1], /Return/);
  assert.match(page, /Create Return/);
  assert.match(page, /action:\s*'return'/);
});

test('Vendor Orders date filter uses orderDate (Shopify order date)', () => {
  assert.match(page, /String\(r\.orderDate\b/);
});

test('Vendor Orders first column shows Order Date instead of Assigned date', () => {
  assert.match(page, /<TableHead[^>]*>Order Date<\/TableHead>/);
  assert.doesNotMatch(page, /<TableHead[^>]*>Assigned<\/TableHead>/);
  assert.match(page, /row\.orderDate\s*\?\s*formatDate\(row\.orderDate\)/);
});
