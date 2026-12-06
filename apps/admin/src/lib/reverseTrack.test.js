import test from 'node:test';
import assert from 'node:assert/strict';
import { reverseTrackUrl, courierTrackUrl } from './reverseTrack.js';

test('courier track URL opens public Delhivery / Bluedart / Maruti pages', () => {
  assert.match(reverseTrackUrl('Delhivery', 'AWB1'), /delhivery\.com\/track\/package\/AWB1/);
  assert.match(courierTrackUrl('Bluedart', 'BD1'), /bluedart\.com\/tracking\/BD1/);
  assert.match(courierTrackUrl('Shree Maruti', 'SM1'), /shreemaruticourier\.com.*SM1/);
  assert.equal(courierTrackUrl('Delhivery', ''), '');
});
