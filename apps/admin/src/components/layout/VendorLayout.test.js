import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const layout = fs.readFileSync(new URL('./VendorLayout.jsx', import.meta.url), 'utf8');

test('Vendor Portal sidebar does not include Products / Stock', () => {
  assert.doesNotMatch(layout, /\/vendor\/products/);
});
