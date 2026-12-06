import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const page = fs.readFileSync(new URL('./SettingsPage.jsx', import.meta.url), 'utf8');
const inventory = page.slice(
  page.indexOf("activeTab === 'inventory'"),
  page.indexOf('Save inventory source') + 80,
);

test('Inventory source offers OMS, Shopify, and Inventory sync off', () => {
  assert.match(page, /id: 'inventory', label: 'Inventory source'/);
  assert.match(inventory, /Who owns sellable stock/);
  assert.match(inventory, /id: 'oms', title: 'OMS is master'/);
  assert.match(inventory, /id: 'shopify', title: 'Shopify is master'/);
  assert.match(inventory, /id: 'off', title: 'Inventory sync off'/);
  assert.match(inventory, /No push to Amazon\/Myntra and no pull from Shopify/);
  assert.match(inventory, /api\.patch\('\/warehouses\/config', \{ inventoryAuthority \}\)/);
  assert.match(inventory, /Inventory sync is off — channels will not be updated/);
});
