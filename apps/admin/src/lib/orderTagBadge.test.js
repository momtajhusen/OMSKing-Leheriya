import test from 'node:test';
import assert from 'node:assert/strict';
import { orderTagBadgeClass } from './orderTagBadge.js';

test('Order Verified is green and Staff Needs to Call is orange', () => {
  assert.match(orderTagBadgeClass('Order Verified'), /bg-emerald-600/);
  assert.match(orderTagBadgeClass('Staff Needs to Call'), /bg-orange-500/);
  assert.equal(orderTagBadgeClass('Other Tag'), '');
});
