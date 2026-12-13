import api from './api';

export function isMyntraChannel(order) {
  return order?.channel === 'Myntra' && ['channel_api', 'channel_push'].includes(order?.source);
}

/** True only when this Myntra order actually ships on Myntra logistics (packet / Myntra courier). */
export function isChannelManaged(order) {
  if (!isMyntraChannel(order)) return false;
  return Boolean(packetIdOf(order)) || /myntra/i.test(String(order?.courier || ''));
}

export function packetIdOf(order) {
  return (order?.channelLines || []).find((line) => line.packetId)?.packetId || '';
}

/**
 * Orders allowed on GET /amazon-label: Amazon Easy Ship, or Shopify API couriers
 * (Amazon Shipping / Blue Dart / Maruti) that store a label PDF on the shipment.
 * Myntra must never use this path — it has its own packet PDF API.
 */
export function isAmazonLabelOrder(order) {
  const channel = String(order?.channel || '');
  if (channel === 'Myntra') return false;
  if (channel === 'Amazon') return true;
  const courier = String(order?.courier || '');
  return /amazon\s*shipping/i.test(courier)
    || /^amazon-shipping$/i.test(courier)
    || /^blue\s*dart$/i.test(courier)
    || /shree[-\s]?maruti|^maruti$/i.test(courier);
}

function assertPdfBlob(data, what) {
  if (!(data instanceof Blob) || data.size < 5) {
    throw new Error(`Could not open the ${what}`);
  }
}

/**
 * Open a PDF blob in a fresh tab AFTER the bytes are ready.
 * Opening about:blank first lets Chrome reuse the same tab when two prints race,
 * so an Amazon click can show the previous Myntra PDF (and the other way around).
 */
async function openPdfBlob(data, filename) {
  assertPdfBlob(data, filename || 'label');
  const url = URL.createObjectURL(data);
  const win = window.open(url, '_blank', 'noopener,noreferrer');
  if (!win) {
    // Popup blocked — fall back to same-tab navigation.
    window.location.href = url;
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function blobErrorMessage(err, fallback) {
  let message = fallback;
  if (err?.response?.data instanceof Blob) {
    try {
      message = JSON.parse(await err.response.data.text())?.message || message;
    } catch { /* keep default */ }
  } else if (err?.message) {
    message = err.message;
  }
  return message;
}

/** Opens Myntra's own shipping label or tax invoice PDF for the order's packet. */
export async function openMyntraDocument(order, type) {
  if (String(order?.channel || '') !== 'Myntra') {
    throw new Error('Myntra documents are only for Myntra orders.');
  }
  const packetId = packetIdOf(order);
  if (!packetId) throw new Error('Myntra has not created a packet for this order yet');
  try {
    const { data } = await api.get(`/integrations/myntra/packets/${encodeURIComponent(packetId)}/${type}`, {
      responseType: 'blob',
    });
    await openPdfBlob(data, `myntra-${type}`);
  } catch (err) {
    throw new Error(await blobErrorMessage(err, `Could not open the Myntra ${type}`));
  }
}

/** Opens the stored Amazon Easy Ship / Amazon Shipping label PDF (reprint); Amazon is not called again. */
export async function openAmazonLabel(order) {
  if (!isAmazonLabelOrder(order)) {
    throw new Error('Amazon label is only for Amazon Easy Ship or Amazon Shipping orders — not Myntra.');
  }
  const orderId = order.id || order.orderNo;
  if (!orderId) throw new Error('Order id is missing for the Amazon label.');
  try {
    const { data } = await api.get(`/orders/${encodeURIComponent(orderId)}/amazon-label`, { responseType: 'blob' });
    await openPdfBlob(data, 'amazon-label');
  } catch (err) {
    throw new Error(await blobErrorMessage(err, 'Could not open the Amazon label'));
  }
}

const DONE = new Set(['success', 'failed', 'partial_success', 'cancelled']);

async function waitForJob(jobId, { timeoutMs = 120_000 } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const res = await api.get('/integrations/jobs');
    const job = (res.data?.data || []).find((row) => row.id === jobId);
    if (job && DONE.has(job.status)) return job;
    if (job?.status === 'queued' && job.lastError) return job;
  }
  return { id: jobId, status: 'running', shortSummary: 'Still running. Refresh in a minute.' };
}

/**
 * Instant pull from live channels (no job queue). Used on Orders page open/refresh and Sync.
 * @returns {Promise<{ results: object[], created: number, message?: string }>}
 */
export async function pullOrdersNow({ hours = 48, channels } = {}) {
  const { data } = await api.post('/orders/pull-now', { hours, channels }, { timeout: 90_000 });
  return {
    results: data?.data?.results || [],
    created: data?.data?.created || 0,
    message: data?.message,
  };
}

/** Queues a live Myntra order pull and waits for the worker to finish it. */
export async function pullMyntraOrders({ timeoutMs = 120_000 } = {}) {
  const { data } = await api.post('/integrations/myntra/orders/pull', {});
  return waitForJob(data?.data?.id, { timeoutMs });
}

/** Queues orders_pull for one live channel and waits until the worker finishes. */
export async function pullChannelOrders(channel, { timeoutMs = 120_000 } = {}) {
  const { data } = await api.post('/integrations/jobs', { channel, jobType: 'orders_pull' });
  return waitForJob(data?.data?.id, { timeoutMs });
}

/** Sync Orders: instant channel pull (falls back to queued jobs only if pull-now is unavailable). */
export async function syncAllChannelOrders({ timeoutMs = 120_000 } = {}) {
  try {
    const { results, created, message } = await pullOrdersNow({ hours: 48 });
    return results.map((row) => ({
      ...row,
      created: row.created ?? (row.channel === results[0]?.channel ? created : row.created),
      shortSummary: row.shortSummary || message,
    }));
  } catch (err) {
    if (err?.response?.status !== 404) throw err;
  }
  const channels = ['shopify', 'amazon', 'myntra'];
  const started = await Promise.all(channels.map(async (channel) => {
    try {
      const { data } = await api.post('/integrations/jobs', { channel, jobType: 'orders_pull' });
      return { channel, jobId: data?.data?.id, error: null };
    } catch (err) {
      if (err?.response?.status === 400) {
        return { channel, jobId: null, error: err.response?.data?.message || err.message || 'not connected' };
      }
      throw err;
    }
  }));
  const results = [];
  for (const row of started) {
    if (!row.jobId) {
      results.push({ channel: row.channel, status: 'skipped', lastError: row.error, shortSummary: row.error });
      continue;
    }
    const job = await waitForJob(row.jobId, { timeoutMs });
    results.push({ ...job, channel: row.channel });
  }
  return results;
}
