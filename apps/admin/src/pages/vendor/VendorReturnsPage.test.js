import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const page = fs.readFileSync(new URL('./VendorReturnsPage.jsx', import.meta.url), 'utf8');

test('Vendor Returns page shows vendor returns only (no customer returns, cancelled, or selling Price)', () => {
  assert.doesNotMatch(page, /Customer return/i);
  assert.doesNotMatch(page, /Cancelled/);
  assert.doesNotMatch(page, /<TableHead[^>]*>Price<\/TableHead>/);
  assert.match(page, /Tracking ID/);
  assert.match(page, /Date of Dispatch/);
  assert.match(page, /Reason/);
});
