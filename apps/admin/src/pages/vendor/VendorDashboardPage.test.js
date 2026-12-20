import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const page = fs.readFileSync(new URL('./VendorDashboardPage.jsx', import.meta.url), 'utf8');

test('Vendor Dashboard has no Accept step: no To accept card, no Accept button', () => {
  assert.doesNotMatch(page, /To accept/);
  assert.doesNotMatch(page, /action: 'accept'/);
  assert.doesNotMatch(page, /Needs your Yes \/ No/);
});

test('Vendor Dashboard has no Assigned value card', () => {
  assert.doesNotMatch(page, /Assigned value/);
  assert.doesNotMatch(page, /IndianRupee/);
});
