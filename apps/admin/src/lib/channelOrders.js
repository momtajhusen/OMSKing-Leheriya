import api from './api';

export function isMyntraChannel(order) {
  return order?.channel === 'Myntra' && ['channel_api', 'channel_push'].includes(order?.source);
}

/**
 * Myntra PPMP always uses Myntra's own label PDF (RTD + packet) — never Delhivery/courier pick.
 * True for every live Myntra channel order, even before packetId / SFX_HL AWB exists.
 */
export function isChannelManaged(order) {
  return isMyntraChannel(order);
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
 * Open a blank tab in the same click turn (before any await).
 * Do not pass noopener — that makes window.open always return null in Chrome,
 * which used to navigate the OMS tab away and broke Myntra/Amazon Print Label.
 * Unique `name` keeps Myntra and Amazon labels from sharing one tab.
 */
function openBlankTab(name, { loadingText = 'Loading label…' } = {}) {
  const win = window.open('about:blank', name);
  if (win) {
    try {
      // Fill immediately so RTD/fetch wait is not a white about:blank.
      win.document.open();
      win.document.write(`<!doctype html><html><head><title>${String(loadingText).replace(/</g, '')}</title>
<style>html,body{height:100%;margin:0;font:14px system-ui,sans-serif;display:flex;align-items:center;justify-content:center;background:#111;color:#eee}</style>
</head><body><p>${String(loadingText).replace(/</g, '')}</p></body></html>`);
      win.document.close();
    } catch {
      // Ignore if the blank document is not writable yet.
    }
  }
  return win;
}

/** Put a fetched PDF into a tab opened on click (or open a named tab if none). */
async function openPdfBlob(data, filename, win, { print = false } = {}) {
  assertPdfBlob(data, filename || 'label');
  const url = URL.createObjectURL(data);
  const name = String(filename || 'omsking-label').replace(/[^\w.-]+/g, '-');
  // Navigate to the blob URL — reliable in Chrome. document.write+embed left a blank tab.
  const target = (win && !win.closed) ? win : window.open(url, name);
  if (target && !target.closed) {
    try {
      target.location = url;
    } catch {
      /* ignore */
    }
    if (print) {
      const tryPrint = () => {
        try {
          target.focus();
          target.print();
        } catch { /* PDF viewer may block until fully painted */ }
      };
      setTimeout(tryPrint, 900);
      setTimeout(tryPrint, 2000);
    }
  } else {
    // Truly blocked — download-style anchor keeps the OMS page.
    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }
  setTimeout(() => URL.revokeObjectURL(url), print ? 120_000 : 60_000);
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

/** Opens Myntra's own shipping label or tax invoice PDF for the order's packet. Labels auto-print. */
export async function openMyntraDocument(order, type, opts = {}) {
  if (String(order?.channel || '') !== 'Myntra') {
    throw new Error('Myntra documents are only for Myntra orders.');
  }
  const packetId = packetIdOf(order);
  if (!packetId) throw new Error('Myntra has not created a packet for this order yet');
  // Prefer a window opened on the click gesture (printMyntraLabel); else open one now.
  const win = opts.window || openBlankTab(`omsking-myntra-${type}-${packetId}`, {
    loadingText: type === 'label' ? 'Fetching Myntra label…' : `Fetching Myntra ${type}…`,
  });
  const print = opts.print != null ? Boolean(opts.print) : type === 'label';
  try {
    const { data } = await api.get(`/integrations/myntra/packets/${encodeURIComponent(packetId)}/${type}`, {
      responseType: 'blob',
    });
    await openPdfBlob(data, `myntra-${type}-${packetId}`, win, { print });
  } catch (err) {
    if (win && !win.closed) win.close();
    throw new Error(await blobErrorMessage(err, `Could not open the Myntra ${type}`));
  }
}

/** Opens the stored Amazon Easy Ship / Amazon Shipping label PDF (reprint); Amazon is not called again. */
export async function openAmazonLabel(order, opts = {}) {
  if (!isAmazonLabelOrder(order)) {
    throw new Error('Amazon label is only for Amazon Easy Ship or Amazon Shipping orders — not Myntra.');
  }
  const orderId = order.id || order.orderNo;
  if (!orderId) throw new Error('Order id is missing for the Amazon label.');
  const win = opts.window || openBlankTab(`omsking-amazon-label-${orderId}`);
  try {
    const { data } = await api.get(`/orders/${encodeURIComponent(orderId)}/amazon-label`, { responseType: 'blob' });
    await openPdfBlob(data, `amazon-label-${orderId}`, win);
  } catch (err) {
    if (win && !win.closed) win.close();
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
