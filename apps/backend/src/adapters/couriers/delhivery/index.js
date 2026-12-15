const https = require('https');
const { URL } = require('url');
const { gatedRequest } = require('../../liveGate');

const HOST = 'https://track.delhivery.com';

function httpCall(method, url, { headers = {}, body } = {}) {
  const payload = body == null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'https:') {
      const err = new Error('Channel calls must use HTTPS');
      err.statusCode = 400;
      reject(err);
      return;
    }
    const req = https.request({
      protocol: 'https:',
      hostname: u.hostname,
      port: 443,
      path: `${u.pathname}${u.search}`,
      method,
      family: 4,
      timeout: 20000,
      headers: {
        ...headers,
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        resolve({ status: res.statusCode, text: body.toString('utf8'), body, headers: res.headers });
      });
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Timed out reaching ${u.hostname}`));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function authHeaders(token) {
  return { Authorization: `Token ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' };
}

function requireToken(creds) {
  const token = String(creds?.apiToken || '').trim();
  if (!token) {
    const err = new Error('Delhivery was not called. The API token is missing.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  return token;
}

function parseJson(text) {
  try { return JSON.parse(text || '{}'); } catch { return {}; }
}

async function serviceable(creds, opts = {}) {
  const { pincode, paymentMode } = opts;
  const token = requireToken(creds);
  const pin = String(pincode || '').trim();
  if (!/^\d{6}$/.test(pin)) {
    const err = new Error('Delhivery was not called. The delivery pincode must be 6 digits.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  const request = gatedRequest(creds, opts.request, httpCall);
  const res = await request('GET', `${HOST}/c/api/pin-codes/json/?filter_codes=${encodeURIComponent(pin)}`, {
    headers: authHeaders(token),
  });
  const row = parseJson(res.text).delivery_codes?.[0]?.postal_code;
  const cod = String(paymentMode || '').toUpperCase() === 'COD';
  const ok = res.status >= 200 && res.status < 300 && row && (cod ? row.cash === 'Y' : row.pre_paid === 'Y');
  if (!ok) {
    const err = new Error(`Delhivery cannot deliver pincode ${pin || '(missing)'}. No AWB was booked.`);
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  return { pincode: pin };
}

async function book(creds, shipment, opts = {}) {
  const token = requireToken(creds);
  const warehouse = String(creds.pickupWarehouse || creds.clientName || '').trim();
  if (!warehouse) {
    const err = new Error('Delhivery was not called. Pickup warehouse name is missing.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  const request = gatedRequest(creds, opts.request, httpCall);
  const paymentMode = shipment.paymentMode === 'COD' ? 'COD' : (shipment.paymentMode === 'Pickup' ? 'Pickup' : 'Prepaid');
  const codDue = shipment.codAmount === null || shipment.codAmount === undefined ? shipment.amount : shipment.codAmount;
  const payload = JSON.stringify({
    shipments: [{
      name: shipment.name,
      add: shipment.address,
      pin: shipment.pincode,
      city: shipment.city,
      state: shipment.state,
      phone: shipment.phone,
      order: shipment.orderNo,
      payment_mode: paymentMode,
      products_desc: shipment.description,
      quantity: shipment.quantity,
      total_amount: shipment.amount,
      cod_amount: paymentMode === 'COD' ? Math.round((Number(codDue) || 0) * 100) / 100 : 0,
      seller_add: shipment.pickupAddress,
      seller_name: creds.clientName || warehouse,
      ...(shipment.weightGrams ? { weight: shipment.weightGrams } : {}),
      ...(shipment.lengthCm ? { shipment_length: shipment.lengthCm } : {}),
      ...(shipment.breadthCm ? { shipment_width: shipment.breadthCm } : {}),
      ...(shipment.heightCm ? { shipment_height: shipment.heightCm } : {}),
      // Reverse pickup (RVP): deliver the parcel to these return_* fields after customer pickup.
      ...(shipment.returnAddress ? {
        return_name: shipment.returnName || creds.clientName || warehouse,
        return_add: shipment.returnAddress,
        return_city: shipment.returnCity || '',
        return_state: shipment.returnState || '',
        return_country: 'India',
        return_pin: shipment.returnPincode || '',
        return_phone: shipment.returnPhone || '',
      } : {}),
    }],
    pickup_location: { name: warehouse },
  });
  const res = await request('POST', `${HOST}/api/cmu/create.json`, {
    headers: { ...authHeaders(token), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `format=json&data=${encodeURIComponent(payload)}`,
  });
  const pack = parseJson(res.text).packages?.[0] || {};
  const waybill = String(pack.waybill || '').trim();
  if (res.status < 200 || res.status >= 300 || !waybill || /fail/i.test(String(pack.status || ''))) {
    const err = new Error(`Delhivery did not return an AWB. ${pack.remarks || pack.status || res.status}`);
    err.statusCode = 502;
    throw err;
  }
  return { awb: waybill, paymentMode: bookedPayment(pack) };
}

function bookedPayment(pack) {
  const text = String(pack.payment || '').trim();
  if (/cod|cash/i.test(text) || Number(pack.cod_amount) > 0) return 'COD';
  if (/pickup/i.test(text)) return 'Pickup';
  return text ? 'Prepaid' : '';
}

/** Reverse pickup (RVP): same CMU create API with payment_mode Pickup.
 *  Customer address is the pickup origin; return_* is the warehouse destination. */
async function bookReturn(creds, shipment, opts) {
  return book(creds, { ...shipment, paymentMode: 'Pickup' }, opts);
}

function asPdfBuffer(res) {
  const bytes = Buffer.isBuffer(res?.body) ? res.body : Buffer.from(res?.text || '', 'binary');
  return bytes.slice(0, 4).toString() === '%PDF' ? bytes : null;
}

async function labelPdf(creds, awb, opts = {}) {
  const token = requireToken(creds);
  const request = gatedRequest(creds, opts.request, httpCall);
  const res = await request('GET', `${HOST}/api/p/packing_slip?wbns=${encodeURIComponent(awb)}&pdf=true`, {
    headers: authHeaders(token),
  });
  if (res.status < 200 || res.status >= 300) {
    const err = new Error('Delhivery did not return a label PDF.');
    err.statusCode = 502;
    throw err;
  }
  // Older Delhivery responses were raw PDF; current live API returns JSON with pdf_download_link.
  const direct = asPdfBuffer(res);
  if (direct) return direct;
  const link = String(parseJson(res.text).packages?.[0]?.pdf_download_link || '').trim();
  if (!/^https:\/\//i.test(link)) {
    const err = new Error('Delhivery did not return a label PDF.');
    err.statusCode = 502;
    throw err;
  }
  const file = await request('GET', link, { headers: { Accept: 'application/pdf,*/*' } });
  const pdf = asPdfBuffer(file);
  if (file.status < 200 || file.status >= 300 || !pdf) {
    const err = new Error('Delhivery did not return a label PDF.');
    err.statusCode = 502;
    throw err;
  }
  return pdf;
}

function indiaCalendarDay(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

function delhiveryErrorDetail(text) {
  const json = parseJson(text);
  const nested = json.error || json.Error || json.message || json.Message || json.detail || json;
  if (typeof nested === 'string' && nested.trim()) return nested.trim();
  const msg = nested?.message || nested?.Message || nested?.error || nested?.msg
    || json.pickup_location || json.remark || json.remarks;
  if (typeof msg === 'string' && msg.trim()) return msg.trim();
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  return raw && raw !== '{}' ? raw.slice(0, 240) : '';
}

async function requestPickup(creds, opts = {}) {
  const { count } = opts;
  const token = requireToken(creds);
  // Same name used when booking AWB — blank warehouse falls back to registered client name.
  const pickupLocation = String(creds.pickupWarehouse || creds.clientName || '').trim();
  if (!pickupLocation) {
    const err = new Error('Delhivery was not called. Pickup warehouse name (or client name) is missing.');
    err.statusCode = 400;
    err.terminal = true;
    throw err;
  }
  const request = gatedRequest(creds, opts.request, httpCall);
  const pickupTime = String(opts.pickupTime || '16:00:00').trim() || '16:00:00';
  // India day — UTC midnight would send yesterday before ~05:30 IST and Delhivery returns 400.
  const pickupDate = String(opts.pickupDate || indiaCalendarDay()).trim() || indiaCalendarDay();
  const res = await request('POST', `${HOST}/fm/request/new/`, {
    headers: authHeaders(token),
    body: {
      pickup_location: pickupLocation,
      pickup_date: pickupDate,
      pickup_time: pickupTime,
      expected_package_count: count,
    },
  });
  if (res.status < 200 || res.status >= 300) {
    const detail = delhiveryErrorDetail(res.text);
    const err = new Error(detail
      ? `Delhivery pickup was not created (${res.status}): ${detail}`
      : `Delhivery pickup was not created (${res.status}).`);
    err.statusCode = res.status === 400 ? 400 : 502;
    throw err;
  }
  const json = parseJson(res.text);
  const nested = json.Upload_Pickup_Request_Response || json.pickup_request || json;
  const pickupId = String(
    nested.pickup_id || nested.pickupId || json.pickup_id || json.pickupId || json.pickup_location || '',
  ).trim();
  return { count, pickupId, pickupTime: pickupTime.slice(0, 5) };
}

async function cancelAwb(creds, awb, opts = {}) {
  const token = requireToken(creds);
  const request = gatedRequest(creds, opts.request, httpCall);
  const res = await request('POST', `${HOST}/api/p/edit`, {
    headers: authHeaders(token),
    body: { waybill: awb, cancellation: 'true' },
  });
  if (res.status < 200 || res.status >= 300) {
    const err = new Error(`Delhivery did not cancel AWB ${awb}.`);
    err.statusCode = 502;
    throw err;
  }
  return { awb };
}

function mapScanStatus(text) {
  const value = String(text || '').toLowerCase();
  if (!value) return '';
  if (value.includes('rto') || value.includes('return to origin')) return 'rto';
  // Pre-pickup first: Delhivery often sets StatusType=UD while Instructions are still "Pickup scheduled".
  if (/not picked|pickup scheduled|pending pickup|pickup request|manifest/.test(value)) return '';
  // Delhivery NDR: Status often stays "Pending" while StatusType=UD / Instructions explain the fail.
  if (
    /\bud\b/.test(value)
    || value.includes('ndr')
    || value.includes('consignee')
    || value.includes('undelivered')
    || value.includes('not available')
    || value.includes('unavailable')
    || value.includes('refused')
    || value.includes('rejected')
    || value.includes('door locked')
    || value.includes('incorrect address')
    || value.includes('wrong address')
    || value.includes('failed delivery')
    || value.includes('delivery failed')
  ) return 'ndr';
  if (value.includes('out for delivery')) return 'out_for_delivery';
  if (value.includes('delivered')) return 'delivered';
  if (value.includes('transit')) return 'in_transit';
  if (/picked|pick done|pickup done/.test(value)) return 'picked_up';
  return '';
}

function delhiveryScanBlob(row = {}) {
  return [row.Scan, row.StatusType, row.statusType, row.Instructions, row.Status]
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .join(' ');
}

async function trackShipment(creds, awb, opts = {}) {
  const token = requireToken(creds);
  const request = gatedRequest(creds, opts.request, httpCall);
  const res = await request('GET', `${HOST}/api/v1/packages/json/?waybill=${encodeURIComponent(awb)}`, {
    headers: authHeaders(token),
  });
  const body = parseJson(res.text);
  if (res.status < 200 || res.status >= 300) {
    const err = new Error(`Delhivery tracking returned ${res.status}.`);
    err.statusCode = 502;
    throw err;
  }
  const shipment = body.ShipmentData?.[0]?.Shipment || {};
  const scans = Array.isArray(shipment.Scans) ? shipment.Scans : [];
  const events = scans.map((scan) => {
    const row = scan.ScanDetail || scan;
    const status = mapScanStatus(delhiveryScanBlob(row));
    if (!status) return null;
    return {
      status,
      detail: String(row.Instructions || row.Scan || ''),
      eventKey: `${awb}:${row.ScanDateTime || row.Scan || status}:${status}`,
    };
  }).filter(Boolean);
  // Package Status/StatusType carries the live NDR even when older transit scans already mapped.
  const packageBlob = delhiveryScanBlob(shipment.Status || {});
  const packageStatus = mapScanStatus(packageBlob);
  if (packageStatus) {
    const detail = String(shipment.Status?.Instructions || shipment.Status?.Status || packageStatus);
    const already = events.some((row) => row.status === packageStatus && row.detail === detail);
    if (!already) {
      events.push({ status: packageStatus, detail, eventKey: `${awb}:${packageStatus}:current` });
    }
  }
  return events;
}

async function ndrAction(creds, payload, opts = {}) {
  const { awb, act, phone, address } = payload || {};
  const token = requireToken(creds);
  const request = gatedRequest(creds, opts.request, httpCall);
  const res = await request('POST', `${HOST}/api/p/update`, {
    headers: authHeaders(token),
    body: { data: [{ waybill: awb, act, phone: phone || '', add: address || '' }] },
  });
  if (res.status < 200 || res.status >= 300) {
    const err = new Error(`Delhivery did not accept the NDR action (${res.status}).`);
    err.statusCode = 502;
    throw err;
  }
  return { awb, act };
}

module.exports = {
  name: 'delhivery',
  serviceable,
  book,
  bookReturn,
  labelPdf,
  requestPickup,
  cancelAwb,
  trackShipment,
  ndrAction,
  mapScanStatus,
};
