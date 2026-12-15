import api from './api';
import { openPrintHtml } from './orderPrint';

export function isMyntraChannel(order) {
  return order?.channel === 'Myntra' && ['channel_api', 'channel_push'].includes(order?.source);
}

/** Amazon marketplace Easy Ship — never Delhivery / courier-pick dialog. */
export function isAmazonChannel(order) {
  return String(order?.channel || '') === 'Amazon';
}

/**
 * Marketplace owns the label PDF (Myntra packet or Amazon Easy Ship) — never Delhivery/courier pick.
 * True for live Myntra even before packetId, and every Amazon channel order.
 */
export function isChannelManaged(order) {
  return isMyntraChannel(order) || isAmazonChannel(order);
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

function loadingHtml(loadingText) {
  const safe = String(loadingText || 'Loading…').replace(/</g, '');
  return `<!doctype html><html><head><meta charset="utf-8"/><title>${safe}</title>
<style>html,body{height:100%;margin:0;font:15px system-ui,sans-serif;display:flex;align-items:center;justify-content:center;background:#0b1220;color:#e8eef7}
p{max-width:22rem;margin:0;padding:0 1rem;text-align:center;line-height:1.45}</style></head>
<body><p>${safe}</p></body></html>`;
}

/**
 * Open a loading tab in the same click turn (before any await).
 * Use a blob: HTML URL — Chrome often leaves about:blank + document.write as a
 * white page when Myntra RTD / PDF fetch takes more than a moment.
 * Do not pass noopener — that makes window.open always return null in Chrome.
 * Unique `name` keeps Myntra and Amazon labels from sharing one tab.
 */
export function openBlankTab(name, { loadingText = 'Loading label…' } = {}) {
  const url = URL.createObjectURL(new Blob([loadingHtml(loadingText)], { type: 'text/html' }));
  const win = window.open(url, name);
  setTimeout(() => URL.revokeObjectURL(url), 120_000);
  return win;
}

/** Update the loading message in a tab opened by openBlankTab (best-effort). */
export function setTabStatus(win, loadingText) {
  if (!win || win.closed) return;
  try {
    const p = win.document?.querySelector?.('p');
    if (p) {
      p.textContent = String(loadingText || '');
      if (win.document) win.document.title = String(loadingText || '');
      return;
    }
  } catch {
    /* cross-origin after PDF nav, or closed */
  }
  try {
    const url = URL.createObjectURL(new Blob([loadingHtml(loadingText)], { type: 'text/html' }));
    win.location = url;
    setTimeout(() => URL.revokeObjectURL(url), 120_000);
  } catch {
    /* ignore */
  }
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

/**
 * Print Label: OMSKing 4×6 packing slip + compact tax invoice in one print job
 * (same design as Shopify Label+Invoice / reference PDF). Myntra still owns the AWB;
 * OMSKing does not book Delhivery.
 */
export async function openMyntraLabelAndInvoice(order, opts = {}) {
  if (String(order?.channel || '') !== 'Myntra') {
    throw new Error('Myntra documents are only for Myntra orders.');
  }
  const orderId = order.id || order.orderNo;
  if (!orderId) throw new Error('Order id is missing for the Myntra label.');
  const packetId = packetIdOf(order);
  const tabKey = packetId || String(orderId).replace(/[^\w.-]+/g, '-');
  const withInvoice = opts.withInvoice !== false;
  const win = opts.window || openBlankTab(`omsking-myntra-label-invoice-${tabKey}`, {
    loadingText: withInvoice ? 'Building OMSKing label + invoice…' : 'Building OMSKing label…',
  });
  setTabStatus(win, withInvoice ? 'Building OMSKing label + invoice…' : 'Building OMSKing label…');
  try {
    const { data } = await api.post(`/orders/${encodeURIComponent(orderId)}/label-invoice`, { withInvoice });
    const html = data?.data?.labelHtml;
    if (!html) throw new Error(data?.message || 'Label + Invoice HTML was empty');
    const target = (win && !win.closed) ? win : null;
    if (target) {
      // Reuse the click-gesture tab (same as openPrintHtml, but keep the handle).
      const withPrint = /<\/body>/i.test(html)
        ? html.replace(/<\/body>/i, `<script>
(function () {
  function go() { try { window.focus(); window.print(); } catch (e) {} }
  if (document.readyState === 'complete') setTimeout(go, 50);
  else window.addEventListener('load', function () { setTimeout(go, 50); });
})();
</script></body>`)
        : html;
      target.document.open();
      target.document.write(withPrint);
      target.document.close();
      return data.data;
    }
    openPrintHtml(html);
    return data.data;
  } catch (err) {
    if (win && !win.closed) win.close();
    throw new Error(await blobErrorMessage(err, 'Could not open the Myntra label + invoice'));
  }
}

/** Opens the stored Amazon Easy Ship / Amazon Shipping label PDF (reprint); Amazon is not called again. Auto-prints by default (Myntra-style). */
export async function openAmazonLabel(order, opts = {}) {
  if (!isAmazonLabelOrder(order)) {
    throw new Error('Amazon label is only for Amazon Easy Ship or Amazon Shipping orders — not Myntra.');
  }
  const orderId = order.id || order.orderNo;
  if (!orderId) throw new Error('Order id is missing for the Amazon label.');
  const win = opts.window || openBlankTab(`omsking-amazon-label-${orderId}`, {
    loadingText: 'Fetching Amazon label…',
  });
  const print = opts.print != null ? Boolean(opts.print) : true;
  try {
    const { data } = await api.get(`/orders/${encodeURIComponent(orderId)}/amazon-label`, { responseType: 'blob' });
    await openPdfBlob(data, `amazon-label-${orderId}`, win, { print });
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
