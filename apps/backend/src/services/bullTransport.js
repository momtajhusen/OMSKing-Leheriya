const { Queue, Worker } = require('bullmq');
const IORedis = require('ioredis');

const QUEUE_NAME = 'omsking-integrations';

let queue = null;
let worker = null;
let queueConn = null;
let workerConn = null;

function bullEnabled() {
  return Boolean(queue);
}

function attachError(conn) {
  conn.on('error', (err) => {
    console.error('[JOBS]', err.message);
  });
  return conn;
}

function makeConn(url) {
  return attachError(new IORedis(url, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    connectTimeout: 2000,
  }));
}

async function redisReachable(url) {
  const probe = new IORedis(url, {
    connectTimeout: 2000,
    maxRetriesPerRequest: 1,
    lazyConnect: true,
    retryStrategy: () => null,
  });
  probe.on('error', () => {});
  try {
    await probe.connect();
    return (await probe.ping()) === 'PONG';
  } catch {
    return false;
  } finally {
    probe.disconnect();
  }
}

/**
 * Drop leftover Redis jobs from a previous crash so a fresh boot is not crushed
 * before HTTP can answer /health. Mongo integration_jobs stays the source of truth.
 */
async function drainStaleBullJobs() {
  if (!queue) return 0;
  try {
    await queue.obliterate({ force: true });
    console.log('[JOBS] Cleared stale BullMQ jobs on boot');
    return 1;
  } catch (err) {
    console.error('[JOBS] Boot drain failed:', err.message);
    return 0;
  }
}

// Locks must outlive slow jobs on a throttled CPU, otherwise BullMQ retries them in a loop.
const WORKER_OPTIONS = { concurrency: 2, lockDuration: 60000, stalledInterval: 30000 };

/**
 * Redis is the Phase 1 queue. The Mongo integration_jobs row stays the status record.
 * handler receives the integration job id.
 * Worker starts paused; call resumeBullWorker() after app.listen so /health stays up.
 */
async function startBullTransport(url, handler) {
  if (queue) return true;
  if (!(await redisReachable(url))) return false;
  queueConn = makeConn(url);
  workerConn = makeConn(url);
  queue = new Queue(QUEUE_NAME, { connection: queueConn });
  if (process.env.NODE_ENV !== 'test') await drainStaleBullJobs();
  worker = new Worker(
    QUEUE_NAME,
    async (bullJob) => {
      await handler(bullJob.data.integrationJobId);
    },
    { connection: workerConn, ...WORKER_OPTIONS, autorun: false },
  );
  worker.on('error', (err) => console.error('[JOBS]', err.message));
  queue.on('error', (err) => console.error('[JOBS]', err.message));
  return true;
}

async function resumeBullWorker() {
  if (!worker) return false;
  if (typeof worker.isRunning === 'function' && worker.isRunning()) return true;
  worker.run().catch((err) => console.error('[JOBS]', err.message));
  return true;
}

/** Lower number runs first. Shopify webhooks must beat pulls (Shipway-style realtime). */
function bullPriority(jobType) {
  if (jobType === 'webhook_dispatch') return 1;
  if (jobType === 'orders_pull') return 2;
  if (jobType === 'return_pull') return 3;
  if (jobType === 'products_pull') return 4;
  if (jobType === 'stock_import') return 5;
  if (jobType === 'inventory_push') return 10;
  return 6;
}

async function scheduleBull(row, delayMs = 0) {
  if (!queue || !row?._id) return;
  const jobId = `${row._id}:${row.retriesCount || 0}:${Date.now()}`;
  try {
    await queue.add(
      row.jobType || 'manual',
      { integrationJobId: String(row._id) },
      {
        jobId,
        delay: Math.max(0, Number(delayMs) || 0),
        priority: bullPriority(row.jobType),
        removeOnComplete: 1000,
        removeOnFail: 1000,
      },
    );
  } catch (err) {
    const msg = String(err?.message || '');
    if (!/already exists|JobId|duplicate/i.test(msg)) console.error('[JOBS]', msg);
  }
}

async function stopBullTransport() {
  if (worker) await worker.close();
  if (queue) await queue.close();
  if (queueConn) queueConn.disconnect();
  if (workerConn) workerConn.disconnect();
  worker = null;
  queue = null;
  queueConn = null;
  workerConn = null;
}

module.exports = {
  QUEUE_NAME,
  WORKER_OPTIONS,
  bullEnabled,
  bullPriority,
  redisReachable,
  startBullTransport,
  resumeBullWorker,
  drainStaleBullJobs,
  scheduleBull,
  stopBullTransport,
};
