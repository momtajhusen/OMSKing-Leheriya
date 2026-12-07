process.env.NODE_ENV = 'test';
process.env.REQUIRE_LOGIN_OTP = 'false';

const test = require('node:test');
const assert = require('node:assert/strict');
const delhivery = require('../src/adapters/couriers/delhivery');

test('labelPdf follows Delhivery packing_slip pdf_download_link JSON (live API shape)', async () => {
  const calls = [];
  const pdfBytes = Buffer.from('%PDF-1.4 live-label');
  const request = async (method, url) => {
    calls.push({ method, url: String(url) });
    if (String(url).includes('packing_slip')) {
      return {
        status: 200,
        text: JSON.stringify({
          packages: [{ pdf_download_link: 'https://express-hq-prod.s3.amazonaws.com/labels/demo.pdf' }],
        }),
        body: Buffer.from(JSON.stringify({
          packages: [{ pdf_download_link: 'https://express-hq-prod.s3.amazonaws.com/labels/demo.pdf' }],
        })),
      };
    }
    if (String(url).includes('labels/demo.pdf')) {
      return { status: 200, text: pdfBytes.toString('utf8'), body: pdfBytes };
    }
    throw new Error(`unexpected ${method} ${url}`);
  };

  const out = await delhivery.labelPdf(
    { apiToken: 'tok', apiMode: 'live', pickupWarehouse: 'WH' },
    'AWB123',
    { request },
  );
  assert.equal(out.slice(0, 4).toString(), '%PDF');
  assert.ok(calls.some((c) => c.url.includes('packing_slip')));
  assert.ok(calls.some((c) => c.url.includes('labels/demo.pdf')), 'must download pdf_download_link');
});

test('labelPdf still accepts a raw PDF packing_slip body', async () => {
  const pdfBytes = Buffer.from('%PDF-1.4 raw');
  const out = await delhivery.labelPdf(
    { apiToken: 'tok', apiMode: 'live', pickupWarehouse: 'WH' },
    'AWB9',
    {
      request: async () => ({ status: 200, text: pdfBytes.toString('utf8'), body: pdfBytes }),
    },
  );
  assert.equal(out.toString(), '%PDF-1.4 raw');
});
