import test from 'node:test';
import assert from 'node:assert/strict';
import { isMyntraHyperlocal, myntraAlertTags, isMyntraManagedTag } from './myntraHyperlocal.js';

test('Myntra MNOW / SFX_HL AWB is Hyperlocal Order', () => {
  assert.equal(isMyntraHyperlocal({
    channel: 'Myntra',
    awb: 'MYSFXHL1000929078',
    courier: 'Myntra Logistics',
  }), true);
  assert.equal(isMyntraHyperlocal({
    channel: 'Myntra',
    hyperlocal: true,
    awb: '',
  }), true);
  assert.equal(isMyntraHyperlocal({
    channel: 'Myntra',
    channelLines: [{ courierCode: 'SFX_HL', trackingNumber: 'X' }],
  }), true);
  assert.equal(isMyntraHyperlocal({
    channel: 'Myntra',
    awb: 'MYEC123',
    courier: 'Myntra Logistics',
  }), false);
  assert.equal(isMyntraHyperlocal({ channel: 'Shopify', awb: 'MYSFXHL1' }), false);
});

test('pack SLA alone is not Hyperlocal — needs SFX_HL / MNOW / hyperlocal flag', () => {
  assert.equal(isMyntraHyperlocal({
    channel: 'Myntra',
    createdAt: '2026-12-12T04:45:00.000Z',
    channelLines: [{ packByTime: '2026-12-12T05:15:00.000Z', shipByTime: '2026-12-12T05:30:00.000Z' }],
  }), false);
  assert.equal(isMyntraHyperlocal({
    channel: 'Myntra',
    hyperlocal: true,
    awb: 'MYEC1132328892',
  }), false, 'stale hyperlocal flag with MYEC AWB must not keep the badge');
  assert.equal(isMyntraHyperlocal({
    channel: 'Myntra',
    orderNo: 'MYN-100555332887',
    awb: 'MYEC1132328892',
    courier: 'Myntra Logistics',
    createdAt: '2026-12-13T14:49:59.000Z',
    channelLines: [{
      trackingNumber: 'MYEC1132328892',
      packByTime: '2026-12-14T08:30:00.000Z',
      shipByTime: '2026-12-13T14:49:59.000Z',
    }],
  }), false);
});

test('myntraAlertTags shows Hyperlocal and Tag Loop only from API tags', () => {
  assert.deepEqual(myntraAlertTags({
    channel: 'Myntra',
    tags: ['Hyperlocal Order', 'Tag Loop Required', 'VIP'],
  }), ['Hyperlocal Order', 'Tag Loop Required']);
  assert.deepEqual(myntraAlertTags({
    channel: 'Myntra',
    tags: ['Tag Loop Required'],
    awb: 'MYEC1',
  }), ['Tag Loop Required']);
  assert.deepEqual(myntraAlertTags({ channel: 'Myntra', tags: [], awb: 'MYEC1' }), []);
  assert.deepEqual(myntraAlertTags({ channel: 'Shopify', tags: ['Hyperlocal Order'] }), []);
  assert.equal(isMyntraManagedTag('Tag Loop Required'), true);
  assert.equal(isMyntraManagedTag('VIP'), false);
});
