process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const delhivery = require('../src/adapters/couriers/delhivery');

function indiaDay(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

test('FM pickup uses India calendar date and clientName when pickup warehouse is blank', async () => {
  let body;
  await delhivery.requestPickup(
    { apiToken: 'tok', apiMode: 'live', clientName: 'PRDOSCO GLOBAL B2C' },
    {
      count: 3,
      pickupTime: '16:00:00',
      request: async (method, url, opts = {}) => {
        assert.equal(method, 'POST');
        assert.match(url, /\/fm\/request\/new\/$/);
        body = opts.body;
        return { status: 200, text: JSON.stringify({ pickup_id: 'PKP-1' }) };
      },
    },
  );
  assert.equal(body.pickup_location, 'PRDOSCO GLOBAL B2C');
  assert.equal(body.pickup_date, indiaDay());
  assert.notEqual(body.pickup_date, '1970-01-01');
  assert.equal(body.expected_package_count, 3);
  assert.equal(body.pickup_time, '16:00:00');
});

test('FM pickup prefers pickupWarehouse over clientName', async () => {
  let body;
  await delhivery.requestPickup(
    { apiToken: 'tok', apiMode: 'live', pickupWarehouse: 'LEHERIYA DWARKA', clientName: 'PRDOSCO GLOBAL B2C' },
    {
      count: 1,
      request: async (_m, _u, opts = {}) => {
        body = opts.body;
        return { status: 200, text: JSON.stringify({ pickup_id: 'PKP-2' }) };
      },
    },
  );
  assert.equal(body.pickup_location, 'LEHERIYA DWARKA');
});

test('FM pickup refuses when neither warehouse nor client name is set', async () => {
  await assert.rejects(
    () => delhivery.requestPickup(
      { apiToken: 'tok', apiMode: 'live' },
      { count: 1, request: async () => ({ status: 200, text: '{}' }) },
    ),
    /Pickup warehouse|client name/i,
  );
});

test('FM pickup 400 surfaces Delhivery body, not only the status code', async () => {
  await assert.rejects(
    () => delhivery.requestPickup(
      { apiToken: 'tok', apiMode: 'live', pickupWarehouse: 'WH-001' },
      {
        count: 1,
        request: async () => ({
          status: 400,
          text: JSON.stringify({ error: { message: 'Pickup location does not exist' } }),
        }),
      },
    ),
    /Pickup location does not exist/,
  );
});
