import { create } from 'zustand';
import api, { apiError } from '../lib/api';
import { withSubOrders, findOrderMatch } from '../lib/orderSubOrders';
import { openPrintHtml, openPdfBase64 } from '../lib/orderPrint';
import useReturnsStore from './returnsStore';
import useChannelStore from './channelStore';
import { ordersOnConnectedChannels } from '../lib/connectedChannels';
import { loadConnectedChannels } from '../hooks/useConnectedChannels';
import { activeTenantId, sameCompanySnapshot } from '../lib/companyList';

function hydrate(list) {
  return (list || []).map((order) => withSubOrders(order));
}

/** List rows omit barcode/package/hsn; merge those from a richer detail copy already in the store. */
function itemDetailScore(items = []) {
  return items.reduce((score, item) => (
    score
    + (item.barcode ? 2 : 0)
    + (item.package && Number(item.package.weightKg) > 0 ? 2 : 0)
    + (item.hsn ? 1 : 0)
    + (Number(item.discount) > 0 ? 1 : 0)
    + (Number(item.finalPrice) > 0 ? 1 : 0)
  ), 0);
}

function mergeDetailItems(prevItems = [], nextItems = []) {
  return nextItems.map((item, index) => {
    const prev = prevItems[index]
      || prevItems.find((row) => row.sku && row.sku === item.sku)
      || {};
    return {
      ...item,
      barcode: item.barcode || prev.barcode || '',
      hsn: item.hsn || prev.hsn || '',
      package: (item.package && Number(item.package.weightKg) > 0) ? item.package : (prev.package || item.package || null),
    };
  });
}

function preferRicherOrder(prev, next) {
  if (!prev || prev.id !== next.id) return next;
  if (itemDetailScore(prev.items) > itemDetailScore(next.items)) {
    return { ...next, items: mergeDetailItems(prev.items, next.items) };
  }
  if (itemDetailScore(prev.items) > 0) {
    return { ...next, items: mergeDetailItems(prev.items, next.items) };
  }
  return next;
}

function stripHtml(data) {
  const { labelHtml: _label, invoiceHtml: _invoice, reverseLabelHtml: _reverse, invoicePdf: _pdf, invoiceEmail: _mail, ...rest } = data || {};
  return rest;
}

if (typeof localStorage !== 'undefined') localStorage.removeItem('omsking-order-desk');

export const OPEN_ORDER_STATUSES = ['New', 'Pending', 'Processing', 'Packed', 'Ready to Ship', 'Unfulfillable'];

const useOrderStore = create((set, get) => ({
  orders: [],
  loaded: false,
  /** Open orders only, for desk pages to render before the full list arrives. Unused once `loaded`. */
  openOrders: [],
  openLoaded: false,
  error: '',
  generation: 0,

  getById: (id) => findOrderMatch(get().orders, id),

  orderId: (id) => findOrderMatch(get().orders, id)?.id || id,

  /** Replace one order with the server copy. */
  putOrder: (dto) => {
    const next = withSubOrders(stripHtml(dto));
    const exists = get().orders.some((order) => order.id === next.id);
    set({
      orders: exists
        ? get().orders.map((order) => (order.id === next.id ? next : order))
        : [next, ...get().orders],
    });
    if (!get().loaded && get().openLoaded) {
      const open = get().openOrders;
      set({
        openOrders: open.some((order) => order.id === next.id)
          ? open.map((order) => (order.id === next.id ? next : order))
          : [next, ...open],
      });
    }
    return next;
  },

  setStatus: async (id, status) => {
    const orderId = get().orderId(id);
    if (!orderId) return { error: 'Order not found' };
    try {
      const { data } = await api.patch(`/orders/${encodeURIComponent(orderId)}/status`, { status });
      return get().putOrder(data.data);
    } catch (err) {
      return { error: apiError(err, 'Could not update status') };
    }
  },

  assignSubOrder: async (masterId, subOrderId, payload) => {
    try {
      const { data } = await api.patch(
        `/orders/${encodeURIComponent(masterId)}/sub-orders/${encodeURIComponent(subOrderId)}`,
        { assignedVendor: payload.assignedVendor, price: payload.price },
      );
      return {
        ...get().putOrder(data.data),
        telegram: data.meta?.telegram || '',
        email: data.meta?.email || '',
        emailReason: data.meta?.emailReason || '',
        whatsapp: data.meta?.whatsapp || '',
        whatsappReason: data.meta?.whatsappReason || '',
      };
    } catch (err) {
      return { error: apiError(err, 'Could not assign vendor') };
    }
  },

  readLineCost: async (masterId, subOrderId) => {
    try {
      const { data } = await api.get(
        `/orders/${encodeURIComponent(masterId)}/sub-orders/${encodeURIComponent(subOrderId)}/cost`,
      );
      return data.data;
    } catch (err) {
      return { error: apiError(err, 'Could not read the cost') };
    }
  },

  saveLineCost: async (masterId, subOrderId, cost) => {
    try {
      const { data } = await api.put(
        `/orders/${encodeURIComponent(masterId)}/sub-orders/${encodeURIComponent(subOrderId)}/cost`,
        { cost },
      );
      return { ...data.data, message: data.message };
    } catch (err) {
      return { error: apiError(err, 'Could not save the cost') };
    }
  },

  vendorUpdate: async (masterId, subOrderId, body) => {
    try {
      const { data } = await api.patch(
        `/orders/${encodeURIComponent(masterId)}/sub-orders/${encodeURIComponent(subOrderId)}/vendor`,
        body,
      );
      return get().putOrder(data.data);
    } catch (err) {
      return { error: apiError(err, 'Could not update line') };
    }
  },

  cancelLabel: async (id) => {
    const orderId = get().orderId(id);
    if (!orderId) return { error: 'Order not found' };
    try {
      const { data } = await api.post(`/orders/${encodeURIComponent(orderId)}/label/cancel`);
      return get().putOrder(data.data);
    } catch (err) {
      return { error: apiError(err, 'Could not cancel the label') };
    }
  },

  shipOnMarketplace: async (id) => {
    const orderId = get().orderId(id);
    if (!orderId) return { error: 'Order not found' };
    try {
      const { data } = await api.post(`/orders/${encodeURIComponent(orderId)}/ship`);
      return get().putOrder(data.data);
    } catch (err) {
      return { error: apiError(err, 'Could not ship on the marketplace') };
    }
  },

  amazonLabels: async (ids) => {
    const orderIds = ids.map((id) => get().orderId(id)).filter(Boolean);
    try {
      const { data } = await api.post('/orders/labels/amazon', { orderIds });
      await get().hydrateFromApi();
      return { ...data.data, message: data.message };
    } catch (err) {
      return { error: apiError(err, 'Could not make the Amazon labels') };
    }
  },

  queueLabelJob: async (orderIds) => {
    try {
      const { data } = await api.post('/orders/labels/bulk', { orderIds });
      return data.data;
    } catch (err) {
      return { error: apiError(err, 'Could not queue the label job') };
    }
  },

  closeManifest: async () => {
    try {
      const { data } = await api.post('/orders/manifest');
      return data.data;
    } catch (err) {
      return { error: apiError(err, 'Could not request today\'s pickup') };
    }
  },

  generateLabel: async (id, subOrderId, extra = {}) => {
    const orderId = get().orderId(id);
    if (!orderId) return { error: 'Order not found' };
    try {
      const { data } = await api.post(`/orders/${encodeURIComponent(orderId)}/label`, { ...extra, ...(subOrderId ? { subOrderId } : {}) });
      openPrintHtml(data.data.labelHtml);
      const next = get().putOrder(data.data);
      if (data.data?.shopifyWarning) return { ...next, shopifyWarning: data.data.shopifyWarning };
      return next;
    } catch (err) {
      return { error: apiError(err, 'Could not generate label') };
    }
  },

  /** Shipway-style: label + tax invoice on two 4×6 pages for a thermal printer. */
  generateLabelInvoice: async (id, extra = {}) => {
    const orderId = get().orderId(id);
    if (!orderId) return { error: 'Order not found' };
    try {
      const { data } = await api.post(`/orders/${encodeURIComponent(orderId)}/label-invoice`, extra);
      openPrintHtml(data.data.labelHtml);
      const next = get().putOrder(data.data);
      if (data.data?.shopifyWarning) return { ...next, shopifyWarning: data.data.shopifyWarning };
      return next;
    } catch (err) {
      return { error: apiError(err, 'Could not generate label + invoice') };
    }
  },

  syncChannelOrder: async (id) => {
    const orderId = get().orderId(id);
    if (!orderId) return { error: 'Order not found' };
    try {
      const { data } = await api.post(`/orders/${encodeURIComponent(orderId)}/sync`);
      return { ...get().putOrder(data.data), message: data.message };
    } catch (err) {
      return { error: apiError(err, 'Could not sync this order from Shopify') };
    }
  },

  generateInvoice: async (id, { kind = 'invoice', email = true, preview = true, customerGstin } = {}) => {
    const orderId = get().orderId(id);
    if (!orderId) return { error: 'Order not found' };
    try {
      const { data } = await api.post(
        `/orders/${encodeURIComponent(orderId)}/invoice`,
        { kind, email, ...(customerGstin === undefined ? {} : { customerGstin }) },
      );
      const pdf = data.data?.invoicePdf;
      const number = kind === 'credit'
        ? `CN-${data.data?.invoiceNo || orderId}`
        : (data.data?.invoiceNo || orderId);
      if (preview && pdf) openPdfBase64(pdf, `${number}.pdf`);
      else if (preview && data.data?.invoiceHtml) openPrintHtml(data.data.invoiceHtml);
      return { ...get().putOrder(data.data), invoicePdf: pdf, invoiceEmail: data.data?.invoiceEmail };
    } catch (err) {
      return { error: apiError(err, 'Could not generate invoice') };
    }
  },

  editOrder: async (id, body) => {
    const orderId = get().orderId(id);
    if (!orderId) return { error: 'Order not found' };
    try {
      const { data } = await api.patch(`/orders/${encodeURIComponent(orderId)}`, body);
      return { ...get().putOrder(data.data), message: data.message };
    } catch (err) {
      return { error: apiError(err, 'Could not update the order') };
    }
  },

  saveOrderNotes: async (id, notes) => {
    const orderId = get().orderId(id);
    if (!orderId) return { error: 'Order not found' };
    try {
      const { data } = await api.patch(`/orders/${encodeURIComponent(orderId)}/notes`, { notes });
      return { ...get().putOrder(data.data), message: data.message };
    } catch (err) {
      return { error: apiError(err, 'Could not save the order notes') };
    }
  },

  saveItemPackage: async (id, index, body) => {
    const orderId = get().orderId(id);
    if (!orderId) return { error: 'Order not found' };
    try {
      const { data } = await api.patch(`/orders/${encodeURIComponent(orderId)}/items/${index}/package`, body);
      return { ...get().putOrder(data.data), message: data.message };
    } catch (err) {
      return { error: apiError(err, 'Could not save the weight and size') };
    }
  },

  /** Whole-parcel pack for courier label / rates. */
  saveOrderPackage: async (id, body) => {
    const orderId = get().orderId(id);
    if (!orderId) return { error: 'Order not found' };
    try {
      const { data } = await api.patch(`/orders/${encodeURIComponent(orderId)}/package`, body);
      return { ...get().putOrder(data.data), message: data.message };
    } catch (err) {
      return { error: apiError(err, 'Could not save the parcel weight and size') };
    }
  },

  saveItemHsn: async (id, index, hsn) => {
    const orderId = get().orderId(id);
    if (!orderId) return { error: 'Order not found' };
    try {
      const { data } = await api.patch(`/orders/${encodeURIComponent(orderId)}/items/${index}/hsn`, { hsn });
      return { ...get().putOrder(data.data), message: data.message };
    } catch (err) {
      return { error: apiError(err, 'Could not save the HSN code') };
    }
  },

  mapItemSku: async (id, { sku, masterSkuCode, createMaster = false }) => {
    const orderId = get().orderId(id);
    if (!orderId) return { error: 'Order not found' };
    try {
      const { data } = await api.post(`/orders/${encodeURIComponent(orderId)}/map-sku`, {
        sku,
        masterSkuCode,
        createMaster: Boolean(createMaster),
      });
      return { ...get().putOrder(data.data), message: data.message };
    } catch (err) {
      return { error: apiError(err, 'Could not map the SKU') };
    }
  },

  markDelivered: (id) => get().setStatus(id, 'Delivered'),

  bookReversePickup: async (id, { reason, courier, awb } = {}) => {
    const orderId = get().orderId(id);
    if (!orderId) return { error: 'Order not found' };
    try {
      const { data } = await api.post(`/orders/${encodeURIComponent(orderId)}/reverse`, { reason, courier, awb });
      openPrintHtml(data.data.reverseLabelHtml);
      const next = get().putOrder(data.data);
      useReturnsStore.getState().syncFromOrders(get().orders);
      return next;
    } catch (err) {
      return { error: apiError(err, 'Could not book reverse pickup') };
    }
  },

  saveReverseTracking: async (id, { courier, awb, reason } = {}) => {
    const orderId = get().orderId(id);
    if (!orderId) return { error: 'Order not found' };
    try {
      const { data } = await api.patch(`/orders/${encodeURIComponent(orderId)}/reverse`, { courier, awb, reason });
      const next = get().putOrder(data.data);
      useReturnsStore.getState().syncFromOrders(get().orders);
      return { ...next, message: data.message };
    } catch (err) {
      return { error: apiError(err, 'Could not save reverse tracking') };
    }
  },

  cancelReversePickup: async (id) => {
    const orderId = get().orderId(id);
    if (!orderId) return { error: 'Order not found' };
    try {
      const { data } = await api.delete(`/orders/${encodeURIComponent(orderId)}/reverse`);
      const next = get().putOrder(data.data);
      useReturnsStore.getState().syncFromOrders(get().orders);
      return { ...next, message: data.message };
    } catch (err) {
      return { error: apiError(err, 'Could not cancel reverse pickup') };
    }
  },

  clearCompany() {
    set((state) => ({
      orders: [],
      loaded: false,
      openOrders: [],
      openLoaded: false,
      error: '',
      generation: (state.generation || 0) + 1,
    }));
  },

  /** Load one order the list does not hold (stale or filtered); null when the server has none. */
  fetchOrder: async (id) => {
    const started = { generation: get().generation || 0, tenantId: activeTenantId() };
    try {
      const { data } = await api.get(`/orders/${encodeURIComponent(id)}`);
      if (!sameCompanySnapshot(started, { generation: get().generation || 0, tenantId: activeTenantId() })) return null;
      if (!data?.data) return null;
      get().putOrder(data.data);
      return get().getById(id);
    } catch {
      return null;
    }
  },

  /** Fast first paint for desk pages: open orders only (a small fraction of the full list). */
  hydrateOpen: async () => {
    if (get().loaded) return get().orders;
    const started = { generation: get().generation || 0, tenantId: activeTenantId() };
    try {
      const [{ data }] = await Promise.all([
        api.get('/orders', { params: { status: OPEN_ORDER_STATUSES.join(',') } }),
        loadConnectedChannels(),
      ]);
      const now = { generation: get().generation || 0, tenantId: activeTenantId() };
      if (get().loaded || !sameCompanySnapshot(started, now)) return get().orders;
      set({ openOrders: ordersOnConnectedChannels(hydrate(data.data || []), useChannelStore.getState()), openLoaded: true });
    } catch {
      // The full list load reports the error.
    }
    return get().openOrders;
  },

  hydrateFromApi: async () => {
    const started = { generation: get().generation || 0, tenantId: activeTenantId() };
    const current = () => ({ generation: get().generation || 0, tenantId: activeTenantId() });
    try {
      const [{ data }] = await Promise.all([api.get('/orders'), loadConnectedChannels()]);
      if (!sameCompanySnapshot(started, current())) return get().orders;
      const prevById = new Map(get().orders.map((row) => [row.id, row]));
      const rows = ordersOnConnectedChannels(hydrate(data.data || []), useChannelStore.getState())
        .map((row) => preferRicherOrder(prevById.get(row.id), row));
      if (!sameCompanySnapshot(started, current())) return get().orders;
      set({ orders: rows, loaded: true, error: '' });
      useReturnsStore.getState().syncFromOrders(rows);
    } catch (err) {
      if (!sameCompanySnapshot(started, current())) return get().orders;
      set({ loaded: true, error: apiError(err, 'Could not load orders') });
    }
    return get().orders;
  },
}));

export default useOrderStore;
