/* Live check: Shopify webhook + jobs for Leheriya. Prints no secrets. */
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

function loadEnv(p) {
  if (!fs.existsSync(p)) return;
  fs.readFileSync(p, 'utf8').split(/\n/).forEach((line) => {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m || process.env[m[1]]) return;
    process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
}

loadEnv(path.resolve(__dirname, '../../../.env'));
loadEnv(path.resolve(__dirname, '../.env'));

async function main() {
  const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
  if (!uri) throw new Error('NO_MONGO_URI');
  await mongoose.connect(uri);
  const db = mongoose.connection.db;

  const allTenants = await db.collection('tenants').find({}).project({ name: 1, slug: 1, kind: 1 }).limit(30).toArray();
  console.log('ALL_TENANTS', JSON.stringify(allTenants.map((t) => ({ id: String(t._id), name: t.name, slug: t.slug, kind: t.kind }))));
  const tenants = allTenants.filter((t) => /leheriya|leh/i.test(`${t.name || ''} ${t.slug || ''}`));
  const pick = tenants[0] || allTenants.find((t) => t.kind === 'merchant') || allTenants[0];
  console.log('PICKED', JSON.stringify(pick ? { id: String(pick._id), name: pick.name, slug: pick.slug } : null));
  const tid = pick?._id;
  if (!tid) throw new Error('NO_TENANT');

  let conn = null;
  let connCol = '';
  for (const n of ['channelconnections', 'channelConnections']) {
    conn = await db.collection(n).findOne({ tenantId: tid, channel: 'shopify' });
    if (conn) { connCol = n; break; }
  }
  console.log('SHOPIFY_CONN', JSON.stringify(conn ? {
    col: connCol,
    status: conn.status,
    shopDomain: conn.shopDomain || conn.shop || '',
    keys: Object.keys(conn),
    updatedAt: conn.updatedAt,
  } : null));

  const since = new Date(Date.now() - 48 * 3600e3);
  for (const jn of ['integrationjobs', 'integrationJobs']) {
    const jobs = await db.collection(jn).aggregate([
      { $match: { tenantId: tid, channel: 'shopify', createdAt: { $gte: since } } },
      { $group: { _id: { type: '$jobType', status: '$status' }, n: { $sum: 1 }, last: { $max: '$createdAt' } } },
      { $sort: { last: -1 } },
    ]).toArray();
    if (jobs.length) {
      console.log('JOBS_48H', jn, JSON.stringify(jobs.map((j) => ({ ...j._id, n: j.n, last: j.last }))));
    }
  }

  for (const wn of ['webhookevents', 'webhookEvents']) {
    const wh = await db.collection(wn).find({
      $or: [{ tenantId: tid }, { channel: 'shopify' }],
      createdAt: { $gte: since },
    }).sort({ createdAt: -1 }).limit(20).toArray();
    console.log('WEBHOOK_EVENTS', wn, wh.length, JSON.stringify(wh.slice(0, 15).map((e) => ({
      topic: e.topic || e.eventType,
      status: e.status,
      applied: e.applied,
      at: e.createdAt,
      ch: e.channel,
      err: String(e.error || e.lastError || '').slice(0, 100),
    }))));
  }

  const recentOrders = await db.collection('orders').find({
    tenantId: tid,
    channel: /shopify/i,
    createdAt: { $gte: since },
  }).sort({ createdAt: -1 }).limit(12).project({
    orderNo: 1, status: 1, createdAt: 1, updatedAt: 1, source: 1, externalOrderId: 1,
  }).toArray();
  console.log('ORDERS_48H', JSON.stringify(recentOrders.map((o) => ({
    no: o.orderNo, status: o.status, at: o.createdAt, upd: o.updatedAt, source: o.source,
  }))));

  console.log('PUBLIC_API', process.env.PUBLIC_API_BASE_URL || process.env.SUPPORT_LIVE_API_URL || '(unset default omskingapi)');
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error('ERR', err.message);
  process.exit(1);
});
