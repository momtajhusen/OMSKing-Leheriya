import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { vendorPick, mappedVendor, pendingAssigns } from '../../lib/vendorLines.js';

const page = fs.readFileSync(new URL('./OrderDetailPage.jsx', import.meta.url), 'utf8');

test('an unassigned sub-order shows the vendor its Shopify vendor is mapped to, ready to Assign', () => {
  const vendors = [
    { name: 'Jaipur Prints', shopifyVendors: ['Leheriya Jaipur', 'JP Studio'] },
    { name: 'Surat Weaves', shopifyVendors: [] },
  ];
  assert.equal(mappedVendor(vendors, 'jp studio'), 'Jaipur Prints');
  assert.equal(mappedVendor(vendors, 'Surat Weaves'), 'Surat Weaves', 'a vendor with the same name counts as mapped');
  assert.equal(mappedVendor(vendors, 'Unknown'), '');
  assert.equal(mappedVendor(vendors, ''), '');

  const sub = { id: 'SHP-9-1', assignedVendor: '' };
  assert.deepEqual(vendorPick({}, sub, 'Jaipur Prints'), { value: 'Jaipur Prints', changed: true });
  assert.deepEqual(vendorPick({ 'SHP-9-1': 'Surat Weaves' }, sub, 'Jaipur Prints'), { value: 'Surat Weaves', changed: true });
  const saved = { id: 'SHP-9-2', assignedVendor: 'Surat Weaves' };
  assert.deepEqual(vendorPick({}, saved, 'Jaipur Prints'), { value: 'Surat Weaves', changed: false }, 'a saved vendor wins over the mapping');

  const table = page.slice(page.indexOf('Fulfilment & vendor tracking'));
  assert.match(table, /vendorPick\(picks, sub, mappedOf\(sub\)\)\.value/);
  assert.match(table, /disabled=\{!vendorPick\(picks, sub, mappedOf\(sub\)\)\.changed/);
  assert.match(page, /const mappedOf = \(sub\) => mappedVendor\(vendors, shopifyVendorOf\(sub\)\)/);
  assert.match(page, /vendorPick\(picks, sub, mappedOf\(sub\)\);/, 'Assign saves the mapped vendor');
});

test('Vendors form edits the Shopify vendor names mapped to a vendor', () => {
  const vendorsPage = fs.readFileSync(new URL('./VendorsPage.jsx', import.meta.url), 'utf8');
  assert.match(vendorsPage, /Shopify vendor names/);
  assert.match(vendorsPage, /shopifyVendors: \(vendor\.shopifyVendors \|\| \[\]\)\.join\(', '\)/);
  const store = fs.readFileSync(new URL('../../stores/vendorStore.js', import.meta.url), 'utf8');
  assert.match(store, /shopifyVendors: String\(payload\.shopifyVendors \|\| ''\)\.split\(','\)/);
});

test('picking a vendor only selects it; Assign is ready once the pick differs from the saved vendor', () => {
  const sub = { id: 'SHP-1-1', assignedVendor: '' };
  assert.deepEqual(vendorPick({}, sub), { value: '', changed: false });
  assert.deepEqual(vendorPick({ 'SHP-1-1': 'ABL' }, sub), { value: 'ABL', changed: true });
  const saved = { id: 'SHP-1-2', assignedVendor: 'ABL' };
  assert.deepEqual(vendorPick({ 'SHP-1-2': 'ABL' }, saved), { value: 'ABL', changed: false });
  assert.deepEqual(vendorPick({ 'SHP-1-2': '' }, saved), { value: '', changed: true });
});

test('the sub-order vendor dropdown waits for the Assign button at the far right of the row', () => {
  const table = page.slice(page.indexOf('Fulfilment & vendor tracking'));
  const select = table.slice(table.indexOf('<Select'), table.indexOf('</Select>'));
  assert.doesNotMatch(select, /assignSubOrder/, 'choosing a vendor does not assign it straight away');
  assert.match(select, /setPicks/);
  const lastCell = table.slice(table.lastIndexOf('<TableCell'));
  assert.match(lastCell, />\s*Assign\s*</, 'Assign sits in the last column');
  assert.match(lastCell, /assignPicked\(sub\)/);
  assert.match(lastCell, /disabled=\{!vendorPick\(picks, sub, mappedOf\(sub\)\)\.changed/);
});

test('Assign all saves every shown vendor (Shopify-mapped or picked) of the order in one go', () => {
  const subs = [
    { id: 'SHP-7-1', assignedVendor: '' },
    { id: 'SHP-7-2', assignedVendor: '' },
    { id: 'SHP-7-3', assignedVendor: 'Surat Weaves' },
    { id: 'SHP-7-4', assignedVendor: '' },
  ];
  const mapped = { 'SHP-7-1': 'Jaipur Prints', 'SHP-7-2': '', 'SHP-7-3': 'Jaipur Prints', 'SHP-7-4': 'Jaipur Prints' };
  assert.deepEqual(
    pendingAssigns(subs, { 'SHP-7-2': 'Surat Weaves', 'SHP-7-4': '' }, (sub) => mapped[sub.id]),
    [{ sub: subs[0], name: 'Jaipur Prints' }, { sub: subs[1], name: 'Surat Weaves' }],
    'unchanged rows and rows left Unassigned are skipped',
  );

  const card = page.slice(page.indexOf('Fulfilment & vendor tracking'), page.indexOf('<Table>', page.indexOf('Fulfilment & vendor tracking')));
  assert.match(card, />\s*Assign all\s*</, 'Assign all sits on the vendor tracking card');
  assert.match(card, /onClick=\{assignAll\}/);
  assert.match(card, /disabled=\{!pendingAssigns\(order\.subOrders, picks, mappedOf\)\.length/);
  assert.match(page, /const pending = pendingAssigns\(order\.subOrders, picks, mappedOf\);/);
  assert.match(page, /await assignSubOrder\(order\.id, sub\.id, \{ assignedVendor: name \}\)/);
});

test('Order items has a Barcode column right after SKU', () => {
  const table = page.slice(page.indexOf('<CardTitle>Order items</CardTitle>'), page.indexOf('</Table>', page.indexOf('<CardTitle>Order items</CardTitle>')));
  assert.match(table, /<TableHead>SKU<\/TableHead>\s*<TableHead>Barcode<\/TableHead>\s*<TableHead>Qty<\/TableHead>/);
  assert.match(table, /\{item\.sku\}<\/TableCell>\s*<TableCell[^>]*>(?:(?!<\/TableCell>)[\s\S])*<BarcodeImage value=\{item\.barcode \|\| item\.sku\} \/>/);
});

test('each order item has a Print barcode button in its Barcode cell', () => {
  assert.match(page, /import \{ barcodeBars, printBarcodeLabel \} from '\.\.\/\.\.\/lib\/barcodeLabel'/);
  const table = page.slice(page.indexOf('<CardTitle>Order items</CardTitle>'), page.indexOf('</Table>', page.indexOf('<CardTitle>Order items</CardTitle>')));
  const cell = table.slice(table.indexOf('{item.sku}</TableCell>') + '{item.sku}</TableCell>'.length);
  const barcodeCell = cell.slice(0, cell.indexOf('</TableCell>'));
  assert.match(barcodeCell, /printBarcodeLabel\(\{[\s\S]*value: item\.barcode \|\| item\.sku,[\s\S]*price: item\.price/);
  assert.match(barcodeCell, /aria-label=\{`Print barcode for \$\{item\.sku\}`\}/);
});

test('Edit order is shown to editors and a Shopify order asks before pushing the edit to Shopify', () => {
  assert.match(page, /can\(PERMISSIONS\.ORDERS_EDIT\) && canEditOrder\(order\)/);
  assert.match(page, />\s*Edit order\s*</);
  assert.match(page, /Push this change to Shopify\?/);
  assert.match(page, /saveEdit\(false\)/, 'No keeps the edit in OMS only');
  assert.match(page, /saveEdit\(true\)/, 'Yes pushes it to Shopify');
  assert.match(page, /asksShopifyPush\(order\)/);
  assert.match(page, /editOrder\(order\.id, \{ \.\.\.editForm, pushToShopify \}\)/);
});

test('Shopify order tags show next to the channel badge', () => {
  assert.match(page, /\(order\.tags \|\| \[\]\)\.map\(\(tag\)/);
  assert.match(page, /\{tag\}/);
  assert.match(page, /orderTagBadgeClass\(tag\)/, 'Order Verified green / Staff Needs to Call orange');
});

test('an unmapped order line can be mapped to a Master SKU right inside the order', () => {
  const items = page.slice(page.indexOf('Order items'), page.indexOf('Fulfilment & vendor tracking'));
  assert.match(items, /item\.mappingFailed/, 'the items table knows which line is unmapped');
  assert.match(items, /can\(PERMISSIONS\.CATALOG_EDIT\)/, 'only catalog editors see the map option');
  assert.match(items, />\s*Map SKU\s*</);
  assert.match(page, /mapItemSku\(order\.id, \{\s*sku: mapItem\.sku,\s*masterSkuCode: mapCode,\s*createMaster,/);
  assert.match(page, /api\.get\('\/master-skus', \{ params: \{ q, page: 1, limit: 20 \} \}\)/, 'Map modal searches this company catalog');
  assert.match(page, /masterHits\.map/, 'clickable Master SKU results, not a browser datalist');
  assert.equal(page.includes('map-master-sku-list'), false, 'no native datalist');
  const store = fs.readFileSync(new URL('../../stores/orderStore.js', import.meta.url), 'utf8');
  assert.match(store, /\/map-sku`/);
});

test('Map SKU modal can create a new Master SKU when the catalog has none yet', () => {
  assert.match(page, /Create new Master SKU/);
  assert.match(page, /createMaster:\s*true/);
  assert.match(page, /suggestMasterCode\(item\)/, 'create path prefills a code from the order line title');
  assert.match(page, /mapItem\.price/);
  const store = fs.readFileSync(new URL('../../stores/orderStore.js', import.meta.url), 'utf8');
  assert.match(store, /createMaster/);
});

test('vendors are assigned only in Fulfilment & vendor tracking, not again on top in Order items', () => {
  const items = page.slice(page.indexOf('Order items'), page.indexOf('Fulfilment & vendor tracking'));
  assert.doesNotMatch(items, /<Select/, 'no vendor dropdown in Order items');
  assert.doesNotMatch(items, /Assign vendor/);
  assert.doesNotMatch(items, /assignItem/);
  assert.match(items, /Shopify vendor: <span className="font-medium text-foreground">\{item\.vendor \|\| '—'\}<\/span>/, 'the Shopify vendor name stays under the product');
});

test('Fulfilment & vendor tracking shows the Shopify vendor in its own column right before Vendor', () => {
  const table = page.slice(page.indexOf('Fulfilment & vendor tracking'));
  assert.match(table, /<TableHead>Item<\/TableHead>\s*<TableHead>Shopify vendor<\/TableHead>\s*<TableHead>Vendor<\/TableHead>/);
  const row = table.slice(table.indexOf('order.subOrders.map'));
  const itemCellEnd = row.indexOf('</TableCell>', row.indexOf('{sub.sku} · qty {sub.qty}'));
  const nextCell = row.slice(itemCellEnd + '</TableCell>'.length, row.indexOf('</TableCell>', itemCellEnd + 1));
  assert.match(nextCell, /shopifyVendorOf\(sub\)/, 'the cell after Item shows the Shopify vendor');
  assert.match(page, /const shopifyVendorOf = \(sub\) => order\.items\.find\(\(item\) => item\.sku === sub\.sku\)\?\.vendor \|\| order\.shopifyVendor \|\| ''/);
});

test('Generate Invoice is one click for B2C; Generate B2B Invoice asks for GSTIN only when needed', () => {
  assert.match(page, /onClick=\{\(\) => runInvoice\(''\)\}/, 'B2C invoice skips the GSTIN modal');
  assert.match(page, /onClick=\{openB2bInvoice\}/);
  assert.match(page, />\s*Generate B2B Invoice\s*</);
  assert.match(page, /Customer GSTIN \(B2B\)/);
  assert.match(page, /generateInvoice\(order\.id, \{ customerGstin: gstin \}\)/);
  assert.match(page, /onClick=\{\(\) => runInvoice\(customerGstin\)\}/);
  const store = fs.readFileSync(new URL('../../stores/orderStore.js', import.meta.url), 'utf8');
  assert.match(store, /\{ kind, email, \.\.\.\(customerGstin === undefined \? \{\} : \{ customerGstin \}\) \}/);
});

test('the order shows the customer history and a High / Medium / Low risk tag from the customer-history API', () => {
  assert.match(page, /\/customer-history`/);
  const head = page.slice(page.indexOf('<h1'), page.indexOf('Customer & address'));
  assert.match(head, /Last order status/);
  assert.match(head, /Past orders/);
  assert.match(head, /Delivered orders/);
  assert.match(head, /Cancelled orders/);
  const customer = page.slice(page.indexOf('Customer & address'), page.indexOf('Shipping address'));
  assert.match(customer, /history\.risk/);
  assert.match(page, /High: 'text-red-600'/);
  assert.match(page, /Medium: 'text-orange-500'/);
  assert.match(page, /Low: 'text-green-600'/);
});

test('when the company has no active vendors the row says so and links to the Vendors page', () => {
  assert.match(page, /No vendors yet/);
  assert.match(page, /to="\/vendors"/);
});

test('order items show the barcode itself in the Barcode column, next to the print button', () => {
  const src = fs.readFileSync(new URL('./OrderDetailPage.jsx', import.meta.url), 'utf8');
  assert.match(src, /<BarcodeImage value=\{item\.barcode \|\| item\.sku\}/);
  assert.match(src, /barcodeBars\(/);
});

test('Customer & address shows Shopify order tags next to parcel size', () => {
  const customer = page.slice(page.indexOf('<CardTitle>Customer & address</CardTitle>'), page.indexOf('<CardTitle>Shipment</CardTitle>'));
  assert.match(customer, /Order tags/);
  assert.match(customer, /\(order\.tags \|\| \[\]\)\.map\(\(tag\)/);
  assert.match(customer, /\{tag\}/);
});

test('Customer & address has an Order notes field that editors can save', () => {
  const customer = page.slice(page.indexOf('<CardTitle>Customer & address</CardTitle>'), page.indexOf('<CardTitle>Shipment</CardTitle>'));
  assert.match(customer, /Order notes/);
  assert.match(customer, /<textarea/);
  assert.match(customer, /Dispatch after 10 Nov/, 'the placeholder shows an example note');
  assert.match(customer, /can\(PERMISSIONS\.ORDERS_EDIT\)/, 'only editors can change the notes');
  assert.match(customer, /order\.notes/);
  assert.match(page, /saveOrderNotes\(order\.id, notesDraft\)/);
  const store = fs.readFileSync(new URL('../../stores/orderStore.js', import.meta.url), 'utf8');
  assert.match(store, /saveOrderNotes: async \(id, notes\) =>/);
  assert.match(store, /api\.patch\(`\/orders\/\$\{encodeURIComponent\(orderId\)\}\/notes`, \{ notes \}\)/);
});

test('status badge and Shipment AWB open the courier track page in a new browser tab', () => {
  assert.match(page, /courierTrackUrl\(order\.courier, order\.awb\)/);
  assert.match(page, /Open courier tracking in a new tab/);
  assert.match(page, /target="_blank"/);
  const shipment = page.slice(page.indexOf('<CardTitle>Shipment</CardTitle>'), page.indexOf('Myntra lines') > 0 ? page.indexOf('Myntra lines') : page.indexOf('Order items'));
  assert.match(shipment, /courierTrackUrl\(order\.courier, order\.awb\)/);
  assert.match(shipment, /grid-cols-\[7rem_1fr\]/, 'label and value sit side by side');
  assert.match(shipment, /font-medium text-foreground/);
});

test('Order details shows editable whole-parcel weight and size (not per line item)', async () => {
  const { packageWeight, packageSize, PACKAGE_SOURCE, packageForm } = await import('../../lib/itemPackage.js');
  assert.equal(packageWeight({ weightKg: 0.5 }), '500 g');
  assert.equal(packageWeight({ weightKg: 0.45 }), '450 g');
  assert.equal(packageWeight({ weightKg: 0 }), '—');
  assert.equal(packageSize({ lengthCm: 30, breadthCm: 25, heightCm: 5 }), '30 × 25 × 5 cm');
  assert.equal(packageSize(null), '—');
  assert.equal(PACKAGE_SOURCE.default, 'Company default');
  assert.deepEqual(packageForm({ weightKg: 0.5, lengthCm: 30, breadthCm: 25, heightCm: 5, source: 'default' }), { weightG: '500', lengthCm: '30', breadthCm: '25', heightCm: '5' });
  const customer = page.slice(page.indexOf('<CardTitle>Customer & address</CardTitle>'), page.indexOf('<CardTitle>Shipment</CardTitle>'));
  assert.match(customer, /Parcel weight/);
  assert.match(customer, /packageWeight\(order\.package\)/);
  assert.match(customer, /packageSize\(order\.package\)/);
  assert.match(customer, /Whole box for the courier label/);
  const items = page.slice(page.indexOf('<CardTitle>Order items</CardTitle>'), page.indexOf('Fulfilment & vendor tracking'));
  assert.match(items, /<TableHead>HSN<\/TableHead>/);
  assert.doesNotMatch(items, /<TableHead>Weight<\/TableHead>/);
  assert.doesNotMatch(items, /<TableHead>Size \(L × B × H\)<\/TableHead>/);
});

test('editors change parcel weight and L/B/H from order details until the label is generated', () => {
  assert.match(page, /const openPack = \(\) =>/);
  assert.match(page, /onClick=\{openPack\}/);
  assert.match(page, /saveOrderPackage\(order\.id, packagePayload\(packForm\)\)/);
  assert.match(page, /Parcel weight & size/);
  const customer = page.slice(page.indexOf('<CardTitle>Customer & address</CardTitle>'), page.indexOf('<CardTitle>Shipment</CardTitle>'));
  assert.match(customer, /packageWeight\(order\.package\)/);
  assert.match(customer, /packageSize\(order\.package\)/);
  assert.match(customer, /can\(PERMISSIONS\.ORDERS_EDIT\) && \(/);
  assert.match(customer, /disabled=\{Boolean\(order\.pickedUpAt\)\}/);
  assert.match(customer, />\s*Edit\s*</);
  for (const label of ['Weight \\(g\\)', 'Length \\(cm\\)', 'Breadth \\(cm\\)', 'Height \\(cm\\)']) {
    assert.match(page, new RegExp(label));
  }
  assert.doesNotMatch(page, /Weight \(kg\)/);
  assert.match(page, /fetchOrder\(orderId\)\.finally/, 'detail page always fetches the full order before paint');
  const store = fs.readFileSync(new URL('../../stores/orderStore.js', import.meta.url), 'utf8');
  assert.match(store, /saveOrderPackage: async \(id, body\) =>/);
  assert.match(store, /api\.patch\(`\/orders\/\$\{encodeURIComponent\(orderId\)\}\/package`, body\)/);
});

test('editors change HSN on an order line before invoice, and the store patches /items/:index/hsn', () => {
  const items = page.slice(page.indexOf('<CardTitle>Order items</CardTitle>'), page.indexOf('Fulfilment & vendor tracking'));
  assert.match(items, /openHsn\(item, index\)/);
  assert.match(items, /can\(PERMISSIONS\.ORDERS_EDIT\) && !order\.invoiceGeneratedAt/);
  assert.match(page, /saveItemHsn\(order\.id, hsnItem\.index, hsnDraft\)/);
  assert.match(page, /title=\{`HSN · \$\{hsnItem\?\.sku/);
  const store = fs.readFileSync(new URL('../../stores/orderStore.js', import.meta.url), 'utf8');
  assert.match(store, /saveItemHsn: async \(id, index, hsn\) =>/);
  assert.match(store, /api\.patch\(`\/orders\/\$\{encodeURIComponent\(orderId\)\}\/items\/\$\{index\}\/hsn`, \{ hsn \}\)/);
});

test('order detail waits for a full fetch before paint so list stubs do not flash', () => {
  const store = fs.readFileSync(new URL('../../stores/orderStore.js', import.meta.url), 'utf8');
  assert.match(store, /fetchOrder: async \(id\) =>/);
  assert.match(store, /api\.get\(`\/orders\/\$\{encodeURIComponent\(id\)\}`\)/);
  assert.match(store, /preferRicherOrder/, 'list hydrate must not wipe barcode/package from a detail fetch');
  assert.match(store, /mergeDetailItems/, 'list hydrate merges package/hsn/barcode onto list rows');
  assert.match(store, /item\.package && Number\(item\.package\.weightKg\) > 0/);
  assert.match(page, /const fetchOrder = useOrderStore\(\(s\) => s\.fetchOrder\)/);
  assert.match(page, /setDetailReady\(false\)/);
  assert.match(page, /fetchOrder\(orderId\)\.finally/);
  assert.match(page, /\{!detailReady \? \(\s*<PageLoader label="Loading order\.\.\." \/>/);
});

test('order detail shows PageLoader while fetching an uncached order instead of flashing Order not found', () => {
  const loaderBeforeNotFound = page.indexOf('if (!order && !detailReady)');
  const notFound = page.indexOf('title="Order not found"');
  assert.ok(loaderBeforeNotFound > -1, 'must guard !order && !detailReady with PageLoader');
  assert.ok(loaderBeforeNotFound < notFound, 'PageLoader guard must run before Order not found EmptyState');
});

test('vendor tracking shows assignment message status, offline stock, and takes a tracking ID and delivery date', () => {
  assert.match(page, /sub\.assignNotice === 'sent' \? 'Assigned' : 'Message failed'/);
  assert.match(page, /Offline stock: \{sub\.offlineQty \?\? 0\}/);
  assert.match(page, /order\.orderReady && <Badge[^>]*>Order ready<\/Badge>/);
  assert.match(page, /deliveryDate: sub\.deliveredDate \|\| todayIso\(\)/);
  assert.match(page, /vendorSaveAction\(\{ status: tracking\.status, trackingNumber: tracking\.trackingNumber, courier: tracking\.courier, deliveryDate: tracking\.deliveryDate \}\)/);
  assert.match(page, /vendorUpdate\(order\.id, tracking\.subId, \{/);
  assert.match(page, /deliveredDate: tracking\.deliveryDate/);
  assert.match(page, /title="Tracking & delivery"/);
});

test('the vendor tracking table has a Date of delivery column that opens the tracking box (today by default) to edit it', () => {
  const page = fs.readFileSync(new URL('./OrderDetailPage.jsx', import.meta.url), 'utf8');
  assert.match(page, /<TableHead>Dispatch<\/TableHead>\s*<TableHead>Date of delivery<\/TableHead>/);
  assert.match(page, /sub\.deliveredDate \? formatDate\(sub\.deliveredDate\) : '—'/);
  assert.match(page, /aria-label=\{`Edit date of delivery for \$\{shortSubOrderId\(order, sub\)\}`\}/);
});

test('an Amazon order shows one Print Label button that books Easy Ship if needed then opens the PDF', () => {
  assert.match(page, /const amazonStep = amazonLabelStep\(order\)/);
  assert.match(page, /!channelManaged && !amazonOrder && \(/, 'Generate Label (Delhivery) stays for non-Amazon orders only');
  assert.match(page, /!channelManaged && !amazonOrder && \(\s*<Button variant="ghost" size="sm" disabled=\{busy === sub\.id\} onClick=\{\(\) => runLabel\(sub\.id\)\}/, 'no Delhivery Label per Amazon sub-order');
  assert.match(page, /amazonLabels\(\[order\.id\]\)/);
  assert.match(page, /Print Label/);
  assert.match(page, /amazonStep && \([\s\S]*?printAmazonLabel/, 'header Print Label for Amazon make or reprint');
  assert.match(page, /openAmazonLabel\(snap, \{ window: labelWin, print: true \}\)/);
  assert.match(page, /books Easy Ship if needed and opens the Amazon label PDF here/);
  assert.match(page, /to="\/shipping"/);
  assert.match(page, /canMakeLabel/, 'Amazon/Myntra label uses same staff gate as Shopify Generate Label');
  assert.doesNotMatch(page, /Make Easy Ship label/);
});

test('a Myntra order shows one Print Label button for RTD + packet PDF, not Delhivery Generate Label', () => {
  assert.match(page, /printMyntraLabel/);
  assert.match(page, /Print Label/);
  assert.match(page, /shipOnMarketplace/);
  assert.match(page, /prints the Myntra label/);
  assert.doesNotMatch(page, /prints OMSKing Label/);
  assert.match(page, /Fetching Myntra label/);
  assert.doesNotMatch(page, /Building OMSKing label/);
  assert.match(page, /aria-label="Include tax invoice"/);
  assert.match(page, /useState\(true\)/);
  assert.match(page, /role="switch"/);
  assert.match(page, /Include tax invoice/);
  assert.match(page, /!channelManaged && !amazonOrder/, 'own-courier Generate Label stays off for Myntra');
  assert.match(page, /openBlankTab\(/);
  assert.match(page, /setTabStatus\(labelWin/);
  assert.match(page, /openMyntraLabelAndInvoice\(snap, \{ window: labelWin, withInvoice: labelWithInvoice \}\)/);
  assert.doesNotMatch(page, /Ship on Myntra/);
  assert.doesNotMatch(page, /Myntra Label/);
});

test('Cancel Label stays in Actions until a real courier scan, not Mark Dispatched pickedUpAt', () => {
  assert.match(page, /canCancelLabel\(order\)/);
  assert.match(page, /Cancel Label/);
  assert.doesNotMatch(page, /Boolean\(String\(order\.awb \|\| ''\)\.trim\(\)\) && !order\.pickedUpAt/);
  assert.doesNotMatch(page, /order\.awb \|\| \['Dispatched', 'Ready to Ship'\]/);
});

test('after label, order detail offers Ready to hand over and Schedule Pickup so courier is notified', () => {
  assert.match(page, /Ready to hand over/);
  assert.match(page, /Schedule Pickup/);
  assert.match(page, /api\.post\('\/orders\/handover'/);
  assert.match(page, /handover-manifests\/\$\{encodeURIComponent\(/);
  assert.match(page, /Courier pickup is not booked by the label alone/);
  assert.match(page, /runHandOver|sendToReady|handOverParcel/);
  assert.match(page, /schedulePickup|runSchedulePickup/);
});

test('Generate Label asks which courier first: Delhivery by default, any enabled courier with its AWB', () => {
  assert.match(page, /api\.get\(`\/orders\/\$\{encodeURIComponent\(order\.id\)\}\/courier-rates`\)/);
  assert.match(page, /courierOptionText\(courier\)/);
  assert.match(page, /rateNote\(picked, labelPackage\)/);
  assert.match(page, /courierChoice\(labelCouriers, courierCode\)/);
  assert.match(page, /setCourierCode\(''\)/);
  assert.match(page, /Select courier/);
  assert.match(page, /labelRequest\(picked, labelAwb\)/);
  assert.match(page, /generateLabel\(order\.id, undefined, request\.body\)/);
  assert.match(page, /onClick=\{\(\) => openLabel\(\)\}/);
  assert.match(page, /Generate Label & Invoice/);
  assert.match(page, /generateLabelInvoice/);
  // Label and Label+Invoice share the same courier dialog (no silent reprint skip).
  assert.doesNotMatch(page, /withInvoice && order\.awb/);
  assert.match(page, /Same booking dialog as Generate Label|Pick a courier/);
  assert.match(page, /Choose a courier/);
  assert.match(page, /aria-checked=\{labelWithInvoice\}/);
});

test('order header keeps All orders, Sync, and Label & Invoice on the front; rest in Actions', () => {
  assert.match(page, /DropdownMenu/);
  assert.match(page, />\s*Actions\s*</);
  assert.match(page, /DropdownMenuLabel>Label & invoice/);
  assert.match(page, /flex shrink-0 flex-wrap items-start justify-end gap-2 self-start/);
  assert.match(page, /onClick=\{\(\) => navigate\('\/orders'\)\}/);
  assert.match(page, />\s*All orders\s*</);
  assert.match(page, /\{busy === 'sync' \? 'Syncing…' : 'Sync'\}/);
  assert.match(page, /title="Pull the latest copy of this order from the channel"/);
  assert.match(page, /onClick=\{\(\) => openLabel\(true\)\}/);
  assert.match(page, /\{busy === 'label-invoice' \? 'Opening…' : 'Generate Label & Invoice'\}/);
  assert.doesNotMatch(page, /DropdownMenuItem onClick=\{\(\) => navigate\('\/orders'\)\}/);
  assert.doesNotMatch(page, /DropdownMenuItem[\s\S]{0,180}openLabel\(true\)/);
  assert.doesNotMatch(page, /DropdownMenuSub/);
  const store = fs.readFileSync(new URL('../../stores/orderStore.js', import.meta.url), 'utf8');
  assert.match(store, /\/orders\/\$\{encodeURIComponent\(orderId\)\}\/sync/);
});
