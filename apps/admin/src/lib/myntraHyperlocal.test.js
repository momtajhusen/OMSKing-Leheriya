import test from 'node:test';
import assert from 'node:assert/strict';
import { isMyntraHyperlocal } from './myntraHyperlocal.js';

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

test('Myntra MNOW pack-by SLA shows Hyperlocal before AWB', () => {
  assert.equal(isMyntraHyperlocal({
    channel: 'Myntra',
    createdAt: '2026-12-12T04:45:00.000Z',
    channelLines: [{ packByTime: '2026-12-12T05:15:00.000Z', shipByTime: '2026-12-12T05:30:00.000Z' }],
  }), true);
  assert.equal(isMyntraHyperlocal({
    channel: 'Myntra PPMP',
    createdAt: '2026-12-12T04:45:00.000Z',
    slaDate: '2026-12-12T05:30:00.000Z',
  }), true);
  assert.equal(isMyntraHyperlocal({
    channel: 'Myntra',
    createdAt: '2026-12-12T04:45:00.000Z',
    channelLines: [{ packByTime: '2026-12-13T12:00:00.000Z', shipByTime: '2026-12-13T12:00:00.000Z' }],
  }), false);
});
