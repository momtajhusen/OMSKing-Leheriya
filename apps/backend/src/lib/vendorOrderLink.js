const jwt = require('jsonwebtoken');
const config = require('../config');

const TYP = 'vendor_wa_link';
const EXPIRES = '7d';

/** Signed WhatsApp → vendor-portal link (no password). */
function signVendorOrderLink({ tenantId, vendorId, orderNo }) {
  const tid = String(tenantId || '').trim();
  const vid = String(vendorId || '').trim();
  const ord = String(orderNo || '').trim();
  if (!tid || !vid || !ord) {
    const err = new Error('tenantId, vendorId and orderNo are required for a vendor order link');
    err.statusCode = 400;
    throw err;
  }
  return jwt.sign(
    { typ: TYP, tid, vid, ord },
    config.jwt.accessSecret,
    { expiresIn: EXPIRES },
  );
}

function verifyVendorOrderLink(token) {
  const raw = String(token || '').trim();
  if (!raw) {
    const err = new Error('Vendor link is missing');
    err.statusCode = 400;
    throw err;
  }
  let payload;
  try {
    payload = jwt.verify(raw, config.jwt.accessSecret);
  } catch {
    const err = new Error('This vendor link is invalid or has expired');
    err.statusCode = 401;
    throw err;
  }
  if (payload?.typ !== TYP || !payload.tid || !payload.vid || !payload.ord) {
    const err = new Error('This vendor link is invalid or has expired');
    err.statusCode = 401;
    throw err;
  }
  return {
    tenantId: String(payload.tid),
    vendorId: String(payload.vid),
    orderNo: String(payload.ord),
  };
}

module.exports = {
  TYP,
  signVendorOrderLink,
  verifyVendorOrderLink,
};
