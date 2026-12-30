import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

const page = fs.readFileSync(new URL('./OrdersPage.jsx', import.meta.url), 'utf8');

test('the order list shows the original channel order id with the OMS id under it', () => {
  assert.match(page, /order\.channelOrderNo \|\| order\.id/);
  assert.match(page, /order\.channelOrderNo && order\.channelOrderNo !== order\.id/);
});

test('Shopify order tags render under the OMS id on the list', () => {
  const cell = page.slice(page.indexOf('<TableCell className="font-medium">'), page.indexOf('</TableCell>', page.indexOf('<TableCell className="font-medium">')));
  assert.match(cell, /\(order\.tags \|\| \[\]\)\.filter\(\(tag\) => !isMyntraManagedTag\(tag\)\)\.length/);
  assert.match(cell, /order\.tags\.filter\(\(tag\) => !isMyntraManagedTag\(tag\)\)\.map\(\(tag\)/);
  assert.match(cell, /\{tag\}/);
  assert.match(cell, /orderTagBadgeClass\(tag\)/);
});

test('orders have Shipway-style Pickup & Manifest, In Transit, Delivered and RTO tabs with counts', () => {
  const tabs = page.slice(page.indexOf('const STATUS_TABS'), page.indexOf('];', page.indexOf('const STATUS_TABS')));
  const order = ['Ready to Ship', 'Pickup & Manifest', 'In Transit', 'Delivered', 'RTO', 'Cancelled', 'all']
    .map((id) => tabs.indexOf(`id: '${id}'`));
  order.forEach((index) => assert.ok(index >= 0));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(page, /counts\[tab\.id\]/);
});

test('Ready To Ship tab opens courier-wise manifests for the day, each with its own download', () => {
  assert.match(page, /api\.get\('\/orders\/manifests'/);
  assert.match(page, /activeTab === 'Ready to Ship' && can\(PERMISSIONS\.SHIPPING_GENERATE\)/);
  assert.match(page, /Courier manifests/);
  assert.match(page, /manifests\.map\(\(manifest\)/);
  assert.match(page, /downloadCsv\(`\$\{manifest\.manifestId\}\.csv`/);
  assert.match(page, /Download Manifest/);
});

test('Status, Payment and Date column headers have a filter option', () => {
  const header = page.slice(page.indexOf('<TableHeader>'), page.indexOf('</TableHeader>'));
  assert.match(header, /<StatusColumnFilter /);
  ['payment', 'date'].forEach((column) => {
    assert.match(header, new RegExp(`<ColumnFilter[^>]*column="${column}"`));
  });
  assert.match(page, /type="date"[^>]*value=\{dateFrom\}/);
  assert.match(page, /type="date"[^>]*value=\{dateTo\}/);
  const listCall = page.slice(page.indexOf('const loadOrders'), page.indexOf('const filteredOrders'));
  assert.match(listCall, /from: dateFrom \|\| undefined/);
  assert.match(listCall, /to: dateTo \|\| undefined/);
  assert.match(listCall, /tzOffset: new Date\(\)\.getTimezoneOffset\(\)/);
  assert.match(listCall, /dateFrom, dateTo/);
});

test('Date column shows the order date with the order time under it', () => {
  assert.match(page, /formatDate\(order\.orderDate \|\| order\.createdAt\)/);
  assert.match(page, /formatDateTime\(order\.orderDate \|\| order\.createdAt\)\.replace/);
});

test('Amazon and Myntra orders show their SLA (dispatch-by) date in red', () => {
  const header = page.slice(page.indexOf('<TableHeader>'), page.indexOf('</TableHeader>'));
  assert.match(header, /SLA Date/);
  assert.match(page, /order\.slaDate \? \(\s*<div className="font-medium text-red-600"/);
  assert.match(page, /formatDate\(order\.slaDate\)/);
  assert.match(page, /formatDateTime\(order\.slaDate\)\.replace/);
});

test('Myntra MNOW / hyperlocal orders show a Hyperlocal Order badge on the list', () => {
  assert.match(page, /import \{ myntraAlertTags, isMyntraManagedTag \} from '\.\.\/\.\.\/lib\/myntraHyperlocal'/);
  assert.match(page, /myntraAlertTags\(order\)/);
  assert.match(page, /Hyperlocal Order/);
  assert.match(page, /tagloopRequired/);
  assert.match(page, /bg-red-600/);
});

test('orders have row checkboxes and a select-all box to pack or generate labels for many orders in one go', () => {
  const header = page.slice(page.indexOf('<TableHeader>'), page.indexOf('</TableHeader>'));
  assert.match(header, /type="checkbox"[^>]*aria-label="Select all orders on this page"/);
  assert.match(header, /togglePage\(prev, pageIds\)/);
  const body = page.slice(page.indexOf('<TableBody>'), page.indexOf('</TableBody>'));
  assert.match(body, /type="checkbox"[^>]*checked=\{selectedIds\.includes\(order\.id\)\}/);
  assert.match(body, /toggleId\(prev, order\.id\)/);
  assert.match(page, /packableIds\(filteredOrders, selectedIds\)/);
  assert.match(page, /setStatus\(id, 'Packed'\)/);
  assert.match(page, /labelableIds\(filteredOrders, selectedIds\)/);
  assert.match(page, /queueLabelJob\(ids\)/);
  assert.match(page, /can\(PERMISSIONS\.ORDERS_EDIT\) && \(\s*<Button[^>]*onClick=\{packSelected\}/);
  assert.match(page, /can\(PERMISSIONS\.SHIPPING_GENERATE\) && \(\s*<Button[^>]*onClick=\{labelSelected\}/);
  const listLoad = page.slice(page.indexOf('const loadOrders'), page.indexOf('const filteredOrders'));
  assert.match(listLoad, /setSelectedIds\(\[\]\)/);
});

test('Status header filter is a searchable multi-select list with Select all, clear and apply', () => {
  const header = page.slice(page.indexOf('<TableHeader>'), page.indexOf('</TableHeader>'));
  assert.match(header, /<StatusColumnFilter[^>]*value=\{activeTab\}/);
  const filter = page.slice(page.indexOf('function StatusColumnFilter'), page.indexOf('export default function OrdersPage'));
  assert.match(filter, /Filter By Status/);
  assert.match(filter, /placeholder="Search"/);
  assert.match(filter, /SELECT ALL/i);
  assert.match(filter, /type="checkbox"/);
  assert.match(filter, /statusOptions\(STATUS_TABS, search\)/);
  assert.match(filter, /statusParam\(draft, STATUS_TABS\)/);
  assert.match(filter, /aria-label="Clear status filter"/);
  assert.match(filter, /aria-label="Apply status filter"/);
});

test('Sync Orders pulls Shopify, Amazon and Myntra together and waits for the jobs', () => {
  assert.match(page, /syncAllChannelOrders/);
  assert.match(page, /const syncOrders = async/);
  assert.doesNotMatch(page, /pullMyntraOrders\(\)/);
});

test('Orders soft refresh is only for list reload — Syncing does not cover the page', () => {
  assert.match(page, /<SoftRefresh show=\{refreshing\}/);
  assert.doesNotMatch(page, /SoftRefresh show=\{refreshing \|\| syncing\}/);
});

test('order search waits after typing and does not replace the page with a full loader', () => {
  const debounce = page.slice(page.indexOf('const [searchQuery'), page.indexOf('const loadOrders'));
  assert.match(debounce, /setTimeout\(\(\) => \{/);
  assert.match(debounce, /\}, 400\)/);
  assert.match(page, /searchSoftRef\.current = true/);
  assert.match(page, /loadOrders\(page, search \? \{ soft: true, search: true \} : undefined\)/);
  assert.match(page, /aria-label="Searching orders"/);
  const loader = page.slice(page.indexOf('<SoftRefresh'), page.indexOf('<Card>'));
  assert.match(loader, /loading && orderList\.length === 0/);
  assert.doesNotMatch(loader, /searching/);
});

test('channel and status filter hard-load so stale Shopify rows do not linger on Myntra', () => {
  const load = page.slice(page.indexOf('const loadOrders'), page.indexOf('Background channel pull'));
  assert.match(load, /const useSoft = soft === true/);
  assert.match(load, /setOrderList\(\[\]\)/);
  assert.doesNotMatch(load, /soft: orderList\.length > 0/);
  assert.match(load, /loadOrders\(page, search \? \{ soft: true, search: true \} : undefined\);/);
  assert.match(page, /await loadOrders\(page, \{ soft: true \}\)/);
});

test('Orders auto channel pull is silent, deferred and throttled so open stays interactive', () => {
  const mount = page.slice(page.indexOf('Background channel pull'), page.indexOf('Fresh visit'));
  assert.match(mount, /orders-auto-pull-at/);
  assert.match(mount, /pullOrdersNow/);
  assert.doesNotMatch(mount, /setSyncing\(true\)/);
  assert.match(page, /if \(!connected\.loaded\) return/);
});

test('orders get an Order ready badge and can be filtered by Order ready and vendor parcel status', () => {
  const listCall = page.slice(page.indexOf('const loadOrders'), page.indexOf('const filteredOrders'));
  assert.match(listCall, /ready: readyFilter/);
  assert.match(listCall, /parcel: parcelFilter/);
  const exportCall = page.slice(page.indexOf('const exportOrders'));
  assert.match(exportCall, /ready: readyFilter/);
  assert.match(exportCall, /parcel: parcelFilter/);
  assert.match(page, /\{order\.orderReady && \([\s\S]*?Order ready<\/Badge>/);
  assert.match(page, /<option value="ready">Order ready\{counts\.Ready != null/);
  assert.match(page, /<option value="not_ready">Not ready<\/option>/);
  assert.match(page, /<option value="Dispatched">Dispatched by vendor \(AWB\)<\/option>/);
  assert.match(page, /<option value="Delivered">Delivered by vendor<\/option>/);
  assert.match(page, /setReadyFilter\('all'\); setParcelFilter\('all'\);/);
});

test('list Label+Inv opens the same courier pick as order details, never silent Delhivery', () => {
  assert.match(page, /onClick=\{\(\) => openLabelInvoice\(order\)\}/);
  assert.match(page, /api\.get\(`\/orders\/\$\{encodeURIComponent\(order\.id\)\}\/courier-rates`\)/);
  assert.match(page, /Select courier/);
  assert.match(page, /courierChoice\(labelCouriers, courierCode\)/);
  assert.match(page, /labelRequest\(picked, labelAwb\)/);
  assert.match(page, /generateLabelInvoice\(labelFor\.id, request\.body\)/);
  assert.match(page, /Generate Label & Invoice/);
  assert.doesNotMatch(page, /courier: 'delhivery'/);
});

test('list Myntra Print Label generates via RTD then prints — no courier dialog', () => {
  assert.match(page, /printMyntraLabel\(order\)/);
  assert.match(page, /openBlankTab\(/);
  assert.match(page, /shipOnMarketplace/);
  assert.match(page, /openMyntraLabelAndInvoice\(snap, \{ window: labelWin, withInvoice: true \}\)/);
  assert.match(page, /Fetching Myntra label \+ invoice/);
  assert.doesNotMatch(page, /Building OMSKing label/);
  assert.match(page, /isMyntraChannel\(order\)/);
  assert.match(page, /!isChannelManaged\(order\)/);
});

test('list Amazon Print Label books Easy Ship if needed then auto-prints — no courier dialog', () => {
  assert.match(page, /printAmazonLabel\(order\)/);
  assert.match(page, /isAmazonChannel\(order\)/);
  assert.match(page, /amazonLabelStep\(order\)/);
  assert.match(page, /amazonLabels\(\[order\.id\]\)/);
  assert.match(page, /openAmazonLabel\(snap, \{ window: labelWin, print: true \}\)/);
  assert.match(page, /if \(isChannelManaged\(order\)\) return/);
});
