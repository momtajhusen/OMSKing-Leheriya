const test = require('node:test');
const assert = require('node:assert/strict');
const { labelHtml, labelInvoiceHtml } = require('../src/lib/orderSubOrders');

const sample = {
  id: 'SHP-19115831230557',
  orderNo: 'SHP-19115831230557',
  channelOrderNo: '69945-LEH',
  channel: 'Shopify',
  customer: 'Indu Nagpal',
  phone: '+919873384751',
  address: 'Tulip Ivory Villa No 16 sector 70',
  city: 'Gurugram 122004',
  shipState: 'Haryana',
  courier: 'Delhivery',
  awb: '64747510091545',
  paymentMode: 'Prepaid',
  labelPaymentMode: '',
  total: 1499,
  brandName: 'Leheriya',
  gstin: '07AAQCP4784P1ZB',
  warehouseLine1: 'Plot no 24, Basement, AU Small Finance Bank Building, Sector 12-A Road, Sector 12, Dwarka',
  warehouseCity: 'South West Delhi',
  warehouseState: 'DL',
  warehousePincode: '110078',
  createdAt: '2026-11-17T15:06:00.000Z',
  items: [{
    name: 'Bandhani Silk Dollar Buti Banarasi Bandhej Dupatta',
    sku: 'LEHKCPC905',
    qty: 1,
    price: 1499,
    gst: 5,
    pack: { weightKg: 0.45, lengthCm: 10, breadthCm: 10, heightCm: 10 },
  }],
};

test('all-order packing slip: brand, ship-to, courier barcode, PREPAID, items, return GSTIN', () => {
  const html = labelHtml(sample);
  assert.match(html, /Leheriya/);
  assert.match(html, /Ship to:/);
  assert.match(html, /Indu Nagpal/);
  assert.match(html, /Gurugram|122004/);
  assert.match(html, /Delhivery:\s*64747510091545/);
  assert.match(html, /rect /);
  assert.match(html, /PREPAID/);
  assert.match(html, /Order Date:/);
  assert.match(html, /Invoice No:/);
  assert.match(html, /69945-LEH/);
  assert.match(html, /Pieces:/);
  assert.match(html, /Channel:/);
  assert.match(html, /Shopify/);
  assert.match(html, /10x10x10 cm/);
  assert.match(html, /0\.45 Kg/);
  assert.match(html, /Order Id:\s*69945-LEH/);
  assert.match(html, /Product Name/);
  assert.match(html, /LEHKCPC905/);
  assert.match(html, /Return Address:/);
  assert.match(html, /Dwarka/);
  assert.match(html, /GSTIN No\.:/);
  assert.match(html, /07AAQCP4784P1ZB/);
  assert.doesNotMatch(html, /OMSKing shipping label/);
  assert.doesNotMatch(html, /Fashion Street/);
});

test('COD orders show COD on the same packing-slip layout', () => {
  const html = labelHtml({ ...sample, paymentMode: 'COD', labelPaymentMode: 'COD', courier: 'Shree Maruti', awb: 'PRDO0000000073' });
  assert.match(html, /\bCOD\b/);
  assert.match(html, /Shree Maruti:\s*PRDO0000000073/);
  assert.match(html, /Ship to:/);
  assert.match(html, /Return Address:/);
});

test('COD packing slip shows the amount the delivery boy must collect', () => {
  const html = labelHtml({
    ...sample,
    paymentMode: 'COD',
    labelPaymentMode: 'COD',
    total: 1979.10,
    items: [{ ...sample.items[0], price: 1979.10 }],
  });
  assert.match(html, /Amount to be collected/);
  assert.match(html, /\bCOD\b/);
  assert.match(html, /Rs\s*1979\.10/);
  assert.match(html, /One Thousand Nine Hundred And Seventy Nine Rupees And Ten Paise Only/);
  assert.doesNotMatch(labelHtml(sample), /Amount to be collected/);
});

test('packing slip matches the old COD label columns, order total, and logo image', () => {
  const logoSrc = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const html = labelHtml({
    ...sample,
    paymentMode: 'COD',
    labelPaymentMode: 'COD',
    shipState: 'Gujarat',
    warehouseState: 'Delhi',
    total: 1979.10,
    logoSrc,
    items: [{
      name: 'Leheriya Exclusive Premium Quality Kota',
      sku: 'LH-KD-8422',
      qty: 1,
      price: 1979.10,
      gst: 5,
    }],
  });
  assert.match(html, /class="brand-logo"/);
  assert.doesNotMatch(html, /class="brand-mark"/);
  assert.match(html, /<th class="r">Price<\/th>/);
  assert.match(html, /<th class="c">Qty<\/th>/);
  assert.match(html, /<th class="r">IGST<\/th>/);
  assert.match(html, /<th class="r">Amount<\/th>/);
  assert.match(html, /Order Total/);
  assert.match(html, /Route Code:/);
  assert.match(html, /Rs\s*1979\.10/);
  assert.match(html, /LH-KD-8422/);
});

test('partial COD prints the remaining collectable amount, not the full order total', () => {
  const html = labelHtml({
    ...sample,
    paymentMode: 'COD',
    labelPaymentMode: 'COD',
    total: 1499,
    codAmount: 500,
  });
  assert.match(html, /pay-amt">Rs 500\.00/);
  assert.doesNotMatch(html, /pay-amt">Rs 1499\.00/);
  assert.match(html, /Order Total<\/span><b>Rs 1499\.00<\/b>/);
});

test('Blue Dart uses the same packing-slip format', () => {
  const html = labelHtml({ ...sample, courier: 'Bluedart', awb: '80200589770' });
  assert.match(html, /Bluedart:\s*80200589770/);
  assert.match(html, /PREPAID/);
  assert.match(html, /Order Id:/);
});

test('Label + Invoice is two 4×6 pages with tax invoice on page 2', () => {
  const html = labelInvoiceHtml(sample);
  assert.match(html, /size:\s*4in 6in/);
  // Break before page 2 only — never page-break-after (Chrome blank page).
  assert.match(html, /\.page \+ \.page\s*\{[^}]*page-break-before:\s*always/);
  assert.doesNotMatch(html, /page-break-after:\s*always/);
  assert.doesNotMatch(html, /break-after:\s*page\b/);
  assert.equal((html.match(/class="page"/g) || []).length, 2);
  assert.match(html, /Ship to:/);
  assert.match(html, /Tax Invoice/);
  assert.match(html, /Grand Total/);
  assert.match(html, /07AAQCP4784P1ZB/);
  assert.match(html, /LEHKCPC905/);
});

test('Generate Label alone is one page — no trailing blank sheet', () => {
  const html = labelHtml(sample);
  assert.equal((html.match(/class="page"/g) || []).length, 1);
  assert.doesNotMatch(html, /page-break-after:\s*always/);
  // Clip sheet inside a fixed 4×6 box so Chrome cannot paginate overflow onto a blank page 2.
  assert.match(html, /@media print[\s\S]*?\.page:last-child\s*\{[^}]*page-break-after:\s*avoid/);
  assert.match(html, /@media print[\s\S]*?\.sheet\s*\{[^}]*position:\s*absolute/);
  assert.match(html, /@media print[\s\S]*?\.page\s*\{[^}]*height:\s*6in/);
  assert.match(html, /@media print[\s\S]*?\.page\s*\{[^}]*overflow:\s*hidden/);
});

test('label Price is without GST and Amount equals Price plus GST', () => {
  const html = labelHtml({
    ...sample,
    paymentMode: 'COD',
    labelPaymentMode: 'COD',
    shipState: 'Kerala',
    warehouseState: 'Delhi',
    total: 2199,
    items: [{ name: 'Exclusive Banarasi Unstitched Salwar Suit', sku: 'LEH12463', qty: 1, price: 2199, gst: 5 }],
  });
  assert.match(html, /<td class="r">2094\.29<\/td>\s*<td class="c">1<\/td>\s*<td class="r">104\.71<\/td>\s*<td class="r">2199\.00<\/td>/);
  assert.doesNotMatch(html, /<td class="r">2199\.00<\/td>\s*<td class="c">1<\/td>/);
});

test('Label + Invoice print keeps the two sheets one above the other, not side by side', () => {
  const html = labelInvoiceHtml(sample);
  assert.doesNotMatch(html, /@media print[\s\S]*html,\s*body\s*\{[^}]*display:\s*flex/);
  assert.match(html, /@media print[\s\S]*?\.page\s*\{[^}]*width:\s*4in/);
  assert.match(html, /@media print[\s\S]*?\.page\s*\{[^}]*margin:\s*0 auto/);
  assert.match(html, /\.page \+ \.page\s*\{[^}]*page-break-before:\s*always/);
});

test('print label fills the paper and stays centered', () => {
  const html = labelHtml(sample);
  assert.match(html, /@media print[\s\S]*html,\s*body\s*\{[^}]*width:\s*100%/);
  assert.match(html, /@media print[\s\S]*\.page\s*\{[^}]*margin:\s*0 auto/);
  assert.match(html, /@media print[\s\S]*\.page\s*\{[^}]*width:\s*4in/);
  assert.match(html, /@media print[\s\S]*\.page\s*\{[^}]*height:\s*6in/);
});

test('Label + Invoice keeps exactly two sheets and never breaks after the last one', () => {
  const html = labelInvoiceHtml(sample);
  assert.equal((html.match(/class="page"/g) || []).length, 2);
  assert.match(html, /@media print[\s\S]*?\.page:last-child\s*\{[^}]*break-after:\s*avoid/);
  assert.match(html, /@media print[\s\S]*?\.sheet\s*\{[^}]*position:\s*absolute/);
  assert.doesNotMatch(html, /page-break-after:\s*always/);
});

test('company logo replaces brand text on packing slip and tax invoice page', () => {
  const logoSrc = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const html = labelInvoiceHtml({ ...sample, logoSrc });
  assert.match(html, /class="brand-logo"/);
  assert.match(html, /data:image\/png;base64,/);
  assert.equal((html.match(/class="brand-logo"/g) || []).length, 2);
  assert.doesNotMatch(html, /class="brand-mark"/);
});

test('without logo the packing slip still shows brand text', () => {
  const html = labelHtml(sample);
  assert.match(html, /class="brand-mark"/);
  assert.doesNotMatch(html, /class="brand-logo"/);
});

test('label dates render in Asia/Kolkata (IST), not UTC wall clock', () => {
  // 2026-11-17T05:17:00.000Z → 10:47 IST
  const html = labelHtml({ ...sample, createdAt: '2026-11-17T05:17:00.000Z' });
  assert.match(html, /10:47/);
  assert.doesNotMatch(html, /05:17/);
});

test('Dim|Wt uses order.pack / weightKg when item.pack is missing (package defaults)', () => {
  const html = labelHtml({
    ...sample,
    weightKg: 0.45,
    pack: { lengthCm: 10, breadthCm: 10, heightCm: 10, weightKg: 0.45 },
    items: [{ name: 'Dupatta', sku: 'X1', qty: 1, price: 500, gst: 5 }],
  });
  assert.match(html, /10x10x10 cm/);
  assert.match(html, /0\.45 Kg/);
});

test('Dim|Wt uses package defaults when the order line stored a zero-size pack', () => {
  const html = labelHtml({
    ...sample,
    weightKg: 0.45,
    pack: { lengthCm: 10, breadthCm: 10, heightCm: 10, weightKg: 0.45 },
    items: [{ ...sample.items[0], pack: { lengthCm: 0, breadthCm: 0, heightCm: 0, weightKg: 0 } }],
  });
  assert.match(html, /Dim \| Wt:<\/b> 10x10x10 cm \| 0\.45 Kg/);
});

test('packing slip date matches the old label format and meta values sit on the right', () => {
  const html = labelHtml({ ...sample, createdAt: '2026-12-10T13:29:00.000Z' });
  assert.match(html, /Order Date:<\/b> Dec 10, 2026, 18:59/);
  assert.match(html, /\.meta div \{[^}]*justify-content:\s*space-between/);
  assert.match(html, /table\.items th, table\.items td \{[^}]*border:\s*1px solid #111/);
});

test('Delhi seller to Delhi buyer shows CGST+SGST on label GST column, not blank IGST', () => {
  const html = labelInvoiceHtml({
    ...sample,
    shipState: 'Delhi',
    warehouseState: 'Delhi',
    items: [{ ...sample.items[0], gst: 5 }],
  });
  assert.match(html, />\s*GST\s*</);
  assert.doesNotMatch(html, /<th class="r">IGST<\/th>/);
  assert.match(html, /CGST: ₹/);
  assert.match(html, /SGST: ₹/);
  // One Grand Total on the compact invoice sheet (no duplicate footer).
  assert.equal((html.match(/Grand Total:/g) || []).length, 1);
});

test('print title is channel-order based for Save as PDF filename', () => {
  const html = labelInvoiceHtml(sample);
  assert.match(html, /<title>69945-LEH-label-invoice<\/title>/);
  const one = labelHtml(sample);
  assert.match(one, /<title>69945-LEH-label<\/title>/);
});

test('Myntra Label + Invoice uses the same 4×6 packing-slip + Tax Invoice design as Shopify', () => {
  const html = labelInvoiceHtml({
    ...sample,
    channel: 'Myntra',
    channelOrderNo: '100559981274',
    courier: 'Myntra',
    awb: 'MYEC1132593629',
    invoiceNo: 'I0727TI000000869',
    paymentMode: 'COD',
  });
  assert.equal((html.match(/class="page"/g) || []).length, 2);
  assert.match(html, /Ship to:/);
  assert.match(html, /Myntra:\s*MYEC1132593629/);
  assert.match(html, /Tax Invoice · I0727TI000000869/);
  assert.match(html, /Bill to:/);
  assert.match(html, /Grand Total:/);
  assert.match(html, /Channel:<\/b> Myntra/);
});
