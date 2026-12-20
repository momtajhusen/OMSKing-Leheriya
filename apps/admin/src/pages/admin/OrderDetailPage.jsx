import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import useOrderStore from '../../stores/orderStore';
import useVendorStore from '../../stores/vendorStore';
import { formatINR, formatDate, formatDateTime, statusBadgeVariant } from '../../utils/format';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../../components/ui/Card';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '../../components/ui/Table';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import Select from '../../components/ui/Select';
import Modal from '../../components/ui/Modal';
import Input from '../../components/ui/Input';
import Breadcrumbs from '../../components/ui/Breadcrumbs';
import ProductThumb from '../../components/ui/ProductThumb';
import EmptyState from '../../components/ui/EmptyState';
import PageLoader from '../../components/ui/PageLoader';
import { usePermissions } from '../../hooks/usePermissions';
import { PERMISSIONS } from '../../constants/permissions';
import { FileText, Printer, ArrowLeft, Store, RotateCcw, CheckCircle, Pencil, RefreshCw, ChevronDown } from 'lucide-react';
import { isChannelManaged, isMyntraChannel, packetIdOf, openMyntraDocument, openMyntraLabelAndInvoice, openAmazonLabel, openBlankTab, setTabStatus } from '../../lib/channelOrders';
import { myntraAlertTags, isMyntraManagedTag } from '../../lib/myntraHyperlocal';
import { orderTagBadgeClass } from '../../lib/orderTagBadge';
import { shipWarehouseTag } from '../../lib/channelWarehouse';
import { amazonLabelStep, trackingOf, courierChoice, courierOptionText, labelRequest, manifestPrintHtml, pickupSlotText, rateNote, canCancelLabel } from '../../lib/shippingStatus';
import { openPrintHtml } from '../../lib/orderPrint';
import { shortOrderId, shortSubOrderId } from '../../lib/orderIds';
import { vendorPick, mappedVendor, pendingAssigns, vendorSaveAction } from '../../lib/vendorLines';
import { vendorAssignNotifyToasts } from '../../lib/vendorAssignNotify';
import { barcodeBars, printBarcodeLabel } from '../../lib/barcodeLabel';
import { PACKAGE_SOURCE, packageForm, packagePayload, packageSize, packageWeight } from '../../lib/itemPackage';
import { canEditOrder, asksShopifyPush, orderEditForm } from '../../lib/orderEdit';
import { reverseTrackUrl, courierTrackUrl } from '../../lib/reverseTrack';
import { DropdownMenu, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from '../../components/ui/DropdownMenu';
import useConnectedChannels from '../../hooks/useConnectedChannels';
import { pullChannelOrders } from '../../lib/channelOrders';
import { orderChannelLabel } from '../../constants/channelCatalog';
import api, { apiError } from '../../lib/api';

const RISK_TONE = { High: 'text-red-600', Medium: 'text-orange-500', Low: 'text-green-600' };

function BarcodeImage({ value }) {
  const { bars, width } = barcodeBars(value);
  // Fixed box so SKU→barcode swap does not shove the Qty/Price columns.
  if (!width) {
    return (
      <span className="inline-flex h-11 w-28 items-center justify-center text-[10px] text-muted-foreground">
        {value || '—'}
      </span>
    );
  }
  return (
    <span className="inline-flex h-11 w-28 flex-col items-center justify-center rounded bg-white px-1.5 text-black" title={value}>
      <svg viewBox={`0 0 ${width} 28`} className="h-7 w-full" preserveAspectRatio="none" role="img" aria-label={`Barcode ${value}`}>
        {bars.map((bar) => <rect key={bar.x} x={bar.x} y="0" width={bar.w} height="28" fill="currentColor" />)}
      </svg>
      <span className="truncate text-[10px] leading-tight max-w-full">{value}</span>
    </span>
  );
}

function todayIso() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export default function OrderDetailPage() {
  const { orderId } = useParams();
  const navigate = useNavigate();
  const { can } = usePermissions();
  const connected = useConnectedChannels();
  const orders = useOrderStore((s) => s.orders);
  const getById = useOrderStore((s) => s.getById);
  const hydrateFromApi = useOrderStore((s) => s.hydrateFromApi);
  const generateLabel = useOrderStore((s) => s.generateLabel);
  const generateLabelInvoice = useOrderStore((s) => s.generateLabelInvoice);
  const syncChannelOrder = useOrderStore((s) => s.syncChannelOrder);
  const cancelLabel = useOrderStore((s) => s.cancelLabel);
  const amazonLabels = useOrderStore((s) => s.amazonLabels);
  const shipOnMarketplace = useOrderStore((s) => s.shipOnMarketplace);
  const generateInvoice = useOrderStore((s) => s.generateInvoice);
  const assignSubOrder = useOrderStore((s) => s.assignSubOrder);
  const vendorUpdate = useOrderStore((s) => s.vendorUpdate);
  const markDelivered = useOrderStore((s) => s.markDelivered);
  const bookReversePickup = useOrderStore((s) => s.bookReversePickup);
  const cancelReversePickup = useOrderStore((s) => s.cancelReversePickup);
  const editOrder = useOrderStore((s) => s.editOrder);
  const saveOrderNotes = useOrderStore((s) => s.saveOrderNotes);
  const [notesDraft, setNotesDraft] = useState(null);
  const saveOrderPackage = useOrderStore((s) => s.saveOrderPackage);
  const saveItemHsn = useOrderStore((s) => s.saveItemHsn);
  const [packOpen, setPackOpen] = useState(false);
  const [packForm, setPackForm] = useState(packageForm());
  const [hsnItem, setHsnItem] = useState(null);
  const [hsnDraft, setHsnDraft] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [editForm, setEditForm] = useState(orderEditForm());
  const [askPush, setAskPush] = useState(false);
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [labelOpen, setLabelOpen] = useState(false);
  /** Default ON — Label + Invoice (4×6) combined print; toggle in the courier dialog. */
  const [labelWithInvoice, setLabelWithInvoice] = useState(true);
  const [labelCouriers, setLabelCouriers] = useState([]);
  const [courierCode, setCourierCode] = useState('');
  const [labelAwb, setLabelAwb] = useState('');
  const [labelPackage, setLabelPackage] = useState(null);
  const [customerGstin, setCustomerGstin] = useState('');
  const [reverseOpen, setReverseOpen] = useState(false);
  const [reverseReason, setReverseReason] = useState('Customer reverse pickup');
  const [reverseCourier, setReverseCourier] = useState('Delhivery');
  const [reverseAwb, setReverseAwb] = useState('');
  const allVendors = useVendorStore((s) => s.vendors);
  const loadVendors = useVendorStore((s) => s.load);
  const vendors = useMemo(() => allVendors.filter((vendor) => !vendor.removed && vendor.status === 'Active'), [allVendors]);
  const [busy, setBusy] = useState('');
  const [picks, setPicks] = useState({});
  const [tracking, setTracking] = useState(null);
  const [history, setHistory] = useState(null);
  const mapItemSku = useOrderStore((s) => s.mapItemSku);
  const [mapItem, setMapItem] = useState(null);
  const [mapCode, setMapCode] = useState('');
  const [masterHits, setMasterHits] = useState([]);
  const [masterSearchBusy, setMasterSearchBusy] = useState(false);

  const fetchOrder = useOrderStore((s) => s.fetchOrder);
  const [detailReady, setDetailReady] = useState(false);

  useEffect(() => {
    hydrateFromApi();
    loadVendors();
  }, [hydrateFromApi, loadVendors]);

  // Always load the full order (barcode + package) before paint — list rows look like dummy data.
  useEffect(() => {
    let live = true;
    setDetailReady(false);
    setHistory(null);
    fetchOrder(orderId).finally(() => {
      if (live) setDetailReady(true);
    });
    return () => { live = false; };
  }, [orderId, fetchOrder]);

  // Map SKU: search Master SKUs for this company only (min 1 char, 250ms debounce).
  useEffect(() => {
    if (!mapItem) {
      setMasterHits([]);
      return undefined;
    }
    const q = mapCode.trim();
    if (q.length < 1) {
      setMasterHits([]);
      return undefined;
    }
    let live = true;
    const timer = setTimeout(async () => {
      setMasterSearchBusy(true);
      try {
        const { data } = await api.get('/master-skus', { params: { q, page: 1, limit: 20 } });
        if (live) setMasterHits(data.data || []);
      } catch {
        if (live) setMasterHits([]);
      } finally {
        if (live) setMasterSearchBusy(false);
      }
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [mapItem, mapCode]);

  const order = useMemo(() => getById(orderId), [getById, orderId, orders]);
  const highlightId = order && order.id !== orderId ? orderId : '';
  const masterId = order?.id;

  useEffect(() => {
    if (!masterId || !detailReady) return undefined;
    let live = true;
    api.get(`/orders/${encodeURIComponent(masterId)}/customer-history`)
      .then(({ data }) => { if (live) setHistory(data.data); })
      .catch(() => { if (live) setHistory(null); });
    return () => { live = false; };
  }, [masterId, detailReady]);

  if (!order && !detailReady) {
    return (
      <div className="p-6">
        <PageLoader label="Loading order..." />
      </div>
    );
  }

  if (!order) {
    return (
      <div className="p-6">
        <EmptyState
          title="Order not found"
          description={`${orderId} is not on this tenant.`}
          action={<Button variant="outline" onClick={() => navigate('/orders')}>Back to orders</Button>}
        />
      </div>
    );
  }

  const runLabel = async (subOrderId) => {
    setBusy(subOrderId || 'label');
    const next = await generateLabel(order.id, subOrderId);
    setBusy('');
    if (next?.error) toast.error(next.error);
    else toast.success(`Label opened. ${next.id} is ${next.status}.`);
  };

  const openLabel = (withInvoice = true) => {
    // Same courier dialog for Actions › Generate Label and Generate Label & Invoice.
    // Never preselect Delhivery — ops must pick the courier explicitly.
    // Switch defaults ON so Label + Invoice combined print is active unless ops turns it off.
    setLabelWithInvoice(withInvoice !== false);
    setCourierCode('');
    setLabelAwb('');
    setLabelOpen(true);
    setLabelPackage(null);
    api.get(`/orders/${encodeURIComponent(order.id)}/courier-rates`)
      .then(({ data }) => { setLabelCouriers(data.data?.couriers || []); setLabelPackage(data.data?.package || null); })
      .catch(() => setLabelCouriers([]));
  };

  const runSyncChannel = async (channelId) => {
    setBusy('sync');
    try {
      const orderCh = String(order.channel || '').toLowerCase();
      if (channelId === 'shopify' && orderCh === 'shopify') {
        const next = await syncChannelOrder(order.id);
        if (next?.error) { toast.error(next.error); return; }
        toast.success(next.message || 'Order synced from Shopify');
        return;
      }
      const job = await pullChannelOrders(channelId);
      const channel = connected.channels.find((row) => row.id === channelId);
      const label = channel ? orderChannelLabel(channel) : channelId;
      toast.success(job?.shortSummary || `${label} orders synced`);
    } catch (err) {
      toast.error(apiError(err, 'Sync failed'));
    } finally {
      setBusy('');
    }
  };

  const runSyncAllChannels = async () => {
    const ids = connected.ids || [];
    if (!ids.length) {
      toast.error('No channel is connected');
      return;
    }
    setBusy('sync');
    try {
      const orderCh = String(order.channel || '').toLowerCase();
      if (ids.includes('shopify') && orderCh === 'shopify') {
        const next = await syncChannelOrder(order.id);
        if (next?.error) toast.error(next.error);
        else toast.success(next.message || 'Order synced from Shopify');
      }
      const results = await Promise.all(ids.map(async (channelId) => {
        try {
          const job = await pullChannelOrders(channelId);
          return { channelId, ok: true, summary: job?.shortSummary };
        } catch (err) {
          return { channelId, ok: false, summary: apiError(err, 'failed') };
        }
      }));
      const failed = results.filter((row) => !row.ok);
      if (failed.length === results.length) {
        toast.error(failed.map((row) => `${row.channelId}: ${row.summary}`).join(' · '));
      } else if (failed.length) {
        toast.error(`Some channels failed: ${failed.map((row) => row.channelId).join(', ')}`);
      } else {
        toast.success(`Synced ${results.length} connected channel${results.length === 1 ? '' : 's'}`);
      }
    } finally {
      setBusy('');
    }
  };

  const runCancelLabel = async () => {
    setBusy('cancel-label');
    const next = await cancelLabel(order.id);
    setBusy('');
    if (next?.error) { toast.error(next.error); return; }
    toast.success('Label cancelled. You can generate a new one.');
  };

  const { list: courierList, picked } = courierChoice(labelCouriers, courierCode);

  const saveLabel = async () => {
    if (busy === 'label' || busy === 'label-invoice') return;
    if (!picked?.code) { toast.error('Choose a courier'); return; }
    const request = labelRequest(picked, labelAwb);
    if (request.error) { toast.error(request.error); return; }
    setBusy(labelWithInvoice ? 'label-invoice' : 'label');
    const next = labelWithInvoice
      ? await generateLabelInvoice(order.id, request.body)
      : await generateLabel(order.id, undefined, request.body);
    setBusy('');
    if (next?.error) { toast.error(next.error); return; }
    setLabelOpen(false);
    setLabelWithInvoice(true);
    if (next?.shopifyWarning) {
      toast.error(next.shopifyWarning);
      toast.success(`AWB ${next.awb || ''} saved · ${next.status}. Fix Shopify tracking, then Generate Label again.`);
      return;
    }
    toast.success(labelWithInvoice
      ? `Label + Invoice (4×6) opened. ${next.id} is ${next.status}. Next: Ready to hand over → Schedule Pickup.`
      : `${picked.name} label done. ${next.id} is ${next.status}. Next: Ready to hand over → Schedule Pickup so courier comes.`);
  };

  const handOverParcel = async () => {
    setBusy('handover');
    try {
      const { data } = await api.post('/orders/handover', { orderIds: [order.id] });
      const result = data.data || {};
      await fetchOrder(order.id);
      const names = (result.manifests || []).map((row) => row.manifestNo).join(', ');
      toast.success(
        names
          ? `Ready to hand over (${names}). Schedule Pickup next — label alone does not call the courier.`
          : 'Ready to hand over. Schedule Pickup next — label alone does not call the courier.',
      );
    } catch (err) {
      toast.error(apiError(err, 'Could not move to Ready to hand over'));
    } finally {
      setBusy('');
    }
  };

  const schedulePickup = async () => {
    if (!order.manifestNo) {
      toast.error('Ready to hand over first, then Schedule Pickup');
      return;
    }
    setBusy('pickup');
    try {
      const { data } = await api.post(`/orders/handover-manifests/${encodeURIComponent(order.manifestNo)}/pickup`);
      const manifest = data.data;
      await fetchOrder(order.id);
      if (manifest) openPrintHtml(manifestPrintHtml(manifest), `${manifest.manifestNo || 'manifest'}.html`);
      toast.success(data.message || `Pickup ${manifest?.pickupId || ''} sent to ${manifest?.courier || order.courier}. Courier is notified.`);
    } catch (err) {
      toast.error(apiError(err, 'Could not schedule pickup — courier was not notified'));
    } finally {
      setBusy('');
    }
  };

  /** One click: book Easy Ship if needed, then always open the label PDF. */
  const printAmazonLabel = async () => {
    const labelWin = openBlankTab(`omsking-amazon-label-${order.id || order.orderNo || 'pending'}`, {
      loadingText: 'Generating Amazon label…',
    });
    setBusy('amazon-label');
    try {
      let snap = { id: order.id, orderNo: order.orderNo, channel: order.channel, courier: order.courier };
      if (!trackingOf(order) && amazonLabelStep(order) === 'make') {
        setTabStatus(labelWin, 'Booking Easy Ship on Amazon… this can take a minute');
        const result = await amazonLabels([order.id]);
        if (result?.error) {
          if (labelWin && !labelWin.closed) labelWin.close();
          toast.error(result.error);
          return;
        }
        const made = result?.done?.[0];
        if (!made) {
          if (labelWin && !labelWin.closed) labelWin.close();
          toast.error(result?.failed?.[0]?.reason || 'Easy Ship label was not made');
          return;
        }
        snap = { id: order.id, orderNo: order.orderNo, channel: order.channel, courier: order.courier };
        toast.success(`Label ready · AWB ${made.awb}`);
      }
      setTabStatus(labelWin, 'Opening Amazon label PDF…');
      await openAmazonLabel(snap, { window: labelWin, print: true });
    } catch (err) {
      if (labelWin && !labelWin.closed) labelWin.close();
      toast.error(err.message || 'Could not open the Amazon label');
    } finally {
      setBusy('');
    }
  };

  /** One click: RTD if needed, then always open the Myntra packet label PDF. */
  const printMyntraLabel = async () => {
    // Open the tab in this click turn so the browser does not block the PDF after RTD/fetch.
    const existingPacket = packetIdOf(order);
    const labelWin = openBlankTab(
      existingPacket ? `omsking-myntra-label-${existingPacket}` : `omsking-myntra-label-${order.id || 'pending'}`,
      { loadingText: 'Generating Myntra label…' },
    );
    setBusy('label');
    try {
      let snap = {
        id: order.id,
        orderNo: order.orderNo,
        channel: order.channel,
        source: order.source,
        channelLines: order.channelLines,
      };
      if (!packetIdOf(snap)) {
        setTabStatus(labelWin, 'Packing on Myntra (ready-to-dispatch)… this can take a minute');
        toast.info('Myntra se packet ban raha hai — naya tab band mat karo');
        const next = await shipOnMarketplace(order.id);
        if (next?.error) {
          if (labelWin && !labelWin.closed) labelWin.close();
          toast.error(next.error);
          return;
        }
        snap = {
          id: next.id || order.id,
          orderNo: next.orderNo || order.orderNo,
          channel: next.channel || order.channel,
          source: next.source || order.source,
          channelLines: next.channelLines || order.channelLines,
        };
        if (!packetIdOf(snap)) {
          if (labelWin && !labelWin.closed) labelWin.close();
          toast.error('Myntra ready-to-dispatch did not return a packet id. Sync the order and try again.');
          return;
        }
        toast.success(`Label ready${next.awb ? ` · AWB ${next.awb}` : ''}`);
      }
      setTabStatus(labelWin, labelWithInvoice ? 'Building OMSKing label + invoice…' : 'Building OMSKing label…');
      await openMyntraLabelAndInvoice(snap, { window: labelWin, withInvoice: labelWithInvoice });
    } catch (err) {
      if (labelWin && !labelWin.closed) labelWin.close();
      toast.error(err.message || 'Could not open the Myntra label');
    } finally {
      setBusy('');
    }
  };

  /** B2C: one click, no GSTIN modal. */
  const runInvoice = async (gstin = '') => {
    setBusy('invoice');
    const next = await generateInvoice(order.id, { customerGstin: gstin });
    setBusy('');
    if (next?.error) {
      toast.error(next.error);
      return;
    }
    setInvoiceOpen(false);
    toast.success(`Invoice ${next.invoiceNo} opened`);
  };

  /** B2B only: ask for buyer GSTIN, then generate. */
  const openB2bInvoice = () => {
    setCustomerGstin(order.customerGstin || '');
    setInvoiceOpen(true);
  };

  const openEdit = () => {
    setEditForm(orderEditForm(order));
    setAskPush(false);
    setEditOpen(true);
  };

  const saveEdit = async (pushToShopify) => {
    setBusy('edit');
    const next = await editOrder(order.id, { ...editForm, pushToShopify });
    setBusy('');
    if (next?.error) {
      toast.error(next.error);
      return;
    }
    toast.success(next.message || 'Order updated');
    setEditOpen(false);
  };

  const setEditField = (key) => (e) => setEditForm((form) => ({ ...form, [key]: e.target.value }));

  const saveNotes = async () => {
    setBusy('notes');
    const next = await saveOrderNotes(order.id, notesDraft);
    setBusy('');
    if (next?.error) {
      toast.error(next.error);
      return;
    }
    toast.success(next.message || 'Order notes saved');
    setNotesDraft(null);
  };

  const openPack = () => {
    setPackForm(packageForm(order.package));
    setPackOpen(true);
  };

  const savePack = async () => {
    setBusy('pack');
    const next = await saveOrderPackage(order.id, packagePayload(packForm));
    setBusy('');
    if (next?.error) {
      toast.error(next.error);
      return;
    }
    toast.success(next.message || 'Parcel weight and size saved');
    setPackOpen(false);
  };

  const openHsn = (item, index) => {
    setHsnItem({ ...item, index });
    setHsnDraft(String(item.hsn || '').replace(/\D/g, '').slice(0, 8));
  };

  const saveHsn = async () => {
    setBusy('hsn');
    const next = await saveItemHsn(order.id, hsnItem.index, hsnDraft);
    setBusy('');
    if (next?.error) {
      toast.error(next.error);
      return;
    }
    toast.success(next.message || 'HSN saved');
    setHsnItem(null);
  };

  const suggestMasterCode = (item) => String(item?.name || item?.title || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);

  const openMap = (item) => {
    setMapItem(item);
    setMapCode(suggestMasterCode(item));
    setMasterHits([]);
  };

  const saveMap = async ({ createMaster = false } = {}) => {
    setBusy(createMaster ? 'map-create' : 'map');
    const next = await mapItemSku(order.id, {
      sku: mapItem.sku,
      masterSkuCode: mapCode,
      createMaster,
    });
    setBusy('');
    if (next?.error) {
      toast.error(next.error);
      return;
    }
    toast.success(next.message || (createMaster ? 'Master SKU created and mapped' : 'SKU mapped'));
    setMapItem(null);
  };

  const channelManaged = isChannelManaged(order);
  const myntraOrder = isMyntraChannel(order);
  const amazonOrder = order.channel === 'Amazon';
  const amazonStep = amazonLabelStep(order);
  const amazonSlot = pickupSlotText(order);
  const packetId = packetIdOf(order);
  const displayId = shortOrderId(order);
  // Same staff who can Generate Label on Shopify must see Amazon / Myntra label actions.
  const canMakeLabel = can(PERMISSIONS.SHIPPING_GENERATE) || can(PERMISSIONS.ORDERS_EDIT);

  const isSavedVendor = (name) => vendors.some((vendor) => vendor.name.toLowerCase() === String(name || '').toLowerCase());
  const shopifyVendorOf = (sub) => order.items.find((item) => item.sku === sub.sku)?.vendor || order.shopifyVendor || '';
  const mappedOf = (sub) => mappedVendor(vendors, shopifyVendorOf(sub));

  const assignPicked = async (sub) => {
    const { value: name } = vendorPick(picks, sub, mappedOf(sub));
    setBusy(`assign-${sub.id}`);
    const next = await assignSubOrder(order.id, sub.id, { assignedVendor: name });
    setBusy('');
    if (next?.error) {
      toast.error(next.error);
      return;
    }
    setPicks(({ [sub.id]: _done, ...rest }) => rest);
    toast.success(`${shortSubOrderId(order, sub)} assigned to ${name || 'unassigned'}`);
    vendorAssignNotifyToasts(next, toast);
  };

  const assignAll = async () => {
    const pending = pendingAssigns(order.subOrders, picks, mappedOf);
    setBusy('assign-all');
    let done = 0;
    for (const { sub, name } of pending) {
      const next = await assignSubOrder(order.id, sub.id, { assignedVendor: name });
      if (next?.error) {
        toast.error(`${shortSubOrderId(order, sub)}: ${next.error}`);
        continue;
      }
      done += 1;
      setPicks(({ [sub.id]: _done, ...rest }) => rest);
      vendorAssignNotifyToasts(next, toast);
    }
    setBusy('');
    if (done) toast.success(`${done} sub-order${done === 1 ? '' : 's'} assigned`);
  };

  const openTracking = (sub) => setTracking({
    subId: sub.id,
    status: sub.vendorStatus,
    trackingNumber: sub.trackingNumber || '',
    courier: sub.courier || '',
    deliveryDate: sub.deliveredDate || todayIso(),
  });
  const trackingStep = tracking
    ? vendorSaveAction({ status: tracking.status, trackingNumber: tracking.trackingNumber, courier: tracking.courier, deliveryDate: tracking.deliveryDate })
    : null;

  const saveTracking = async () => {
    if (trackingStep.error) {
      toast.error(trackingStep.error);
      return;
    }
    setBusy('tracking');
    const next = await vendorUpdate(order.id, tracking.subId, {
      action: trackingStep.action,
      trackingNumber: tracking.trackingNumber,
      courier: tracking.courier,
      ...(trackingStep.action === 'deliver' ? { deliveredDate: tracking.deliveryDate } : {}),
    });
    setBusy('');
    if (next?.error) {
      toast.error(next.error);
      return;
    }
    await fetchOrder(order.id);
    setTracking(null);
    toast.success('Tracking saved');
  };

  const runChannelDoc = async (type) => {
    if (type === 'label') {
      await printMyntraLabel();
      return;
    }
    const snap = {
      id: order.id,
      orderNo: order.orderNo,
      channel: order.channel,
      source: order.source,
      channelLines: order.channelLines,
    };
    setBusy(type);
    try {
      await openMyntraDocument(snap, type);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-3 xl:flex-row xl:items-start xl:justify-between">
        <div className="space-y-2">
          <Breadcrumbs items={[{ label: 'Orders', href: '/orders' }, { label: displayId }]} />
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold">{displayId}</h1>
            {courierTrackUrl(order.courier, order.awb) ? (
              <a
                href={courierTrackUrl(order.courier, order.awb)}
                target="_blank"
                rel="noopener noreferrer"
                title="Open courier tracking in a new tab"
                className="inline-flex"
              >
                <Badge variant={statusBadgeVariant(order.status)} className="cursor-pointer underline-offset-2 hover:underline">
                  {order.status}
                </Badge>
              </a>
            ) : (
              <Badge variant={statusBadgeVariant(order.status)}>{order.status}</Badge>
            )}
            <Badge variant="outline">{order.channel}</Badge>
            {(order.tags || []).filter((tag) => !isMyntraManagedTag(tag)).map((tag) => (
              <Badge
                key={tag}
                variant={orderTagBadgeClass(tag) ? 'default' : 'secondary'}
                className={`rounded-sm font-normal ${orderTagBadgeClass(tag)}`.trim()}
              >
                {tag}
              </Badge>
            ))}
            {myntraAlertTags(order).map((tag) => (
              <Badge
                key={tag}
                className="rounded-sm border-transparent bg-red-600 text-white hover:bg-red-600"
                title={tag === 'Hyperlocal Order' ? 'Myntra MNOW / preferredExpressTag' : 'Myntra tagloopRequired'}
              >
                {tag}
              </Badge>
            ))}
            {shipWarehouseTag(order) && (
              <span className="text-xs text-muted-foreground" title={shipWarehouseTag(order).title}>
                Ships from {shipWarehouseTag(order).code}
              </span>
            )}
            <Badge variant="secondary">{order.paymentMode}</Badge>
            {order.paymentDetail === 'Partially paid' && (
              <span className="text-xs text-muted-foreground">Partially paid, handled as COD</span>
            )}
            {order.paymentMode === 'Void' && (
              <span className="text-xs text-muted-foreground">Void. Not booked as COD.</span>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            Master order stays one. Qty &gt; 1 is split as {masterHint(order)}.
          </p>
          {displayId !== order.id && (
            <p className="text-xs text-muted-foreground">OMS ref {order.id}</p>
          )}
          {history && (
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs">
              {history.pastOrders ? (
                <>
                  <span>Last order status: <span className="font-semibold">{history.lastOrderStatus || '—'}</span></span>
                  <span>Past orders: <span className="font-semibold">{history.pastOrders}</span>
                    {history.shopifyOrders ? <span className="text-muted-foreground"> (Shopify {history.shopifyOrders})</span> : null}
                  </span>
                  <span>Delivered orders: <span className="font-semibold">{history.delivered}</span></span>
                  <span>Cancelled orders: <span className="font-semibold">{history.cancelled}</span></span>
                </>
              ) : (
                <span className="text-muted-foreground">First order from this customer</span>
              )}
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-start justify-end gap-2 self-start">
          <Button
            type="button"
            variant="outline"
            className="gap-2 shadow-sm"
            onClick={() => navigate('/orders')}
          >
            <ArrowLeft className="h-4 w-4" />
            All orders
          </Button>
          {can(PERMISSIONS.ORDERS_EDIT) && (
            <Button
              type="button"
              variant="outline"
              className="gap-2 shadow-sm"
              disabled={busy === 'sync'}
              title="Pull the latest copy of this order from the channel"
              onClick={() => {
                const ch = String(order.channel || '').toLowerCase();
                if (ch === 'shopify' || connected.ids?.includes(ch)) runSyncChannel(ch);
                else runSyncAllChannels();
              }}
            >
              <RefreshCw className={`h-4 w-4 ${busy === 'sync' ? 'animate-spin' : ''}`} />
              {busy === 'sync' ? 'Syncing…' : 'Sync'}
            </Button>
          )}
          {(can(PERMISSIONS.SHIPPING_GENERATE) || can(PERMISSIONS.ORDERS_EDIT)) && !channelManaged && !amazonOrder && (
            <Button
              type="button"
              variant="outline"
              className="gap-2 shadow-sm"
              disabled={busy === 'label' || busy === 'label-invoice'}
              onClick={() => openLabel(true)}
            >
              <Printer className="h-4 w-4" />
              {busy === 'label-invoice' ? 'Opening…' : 'Generate Label & Invoice'}
            </Button>
          )}
          {can(PERMISSIONS.SHIPPING_GENERATE) && !channelManaged && !amazonOrder && order.awb && !order.handoverAt && (
            <Button
              type="button"
              className="gap-2 shadow-sm"
              disabled={busy === 'handover'}
              onClick={handOverParcel}
              title="Courier pickup is not booked by the label alone — hand over then Schedule Pickup"
            >
              {busy === 'handover' ? 'Saving…' : 'Ready to hand over'}
            </Button>
          )}
          {can(PERMISSIONS.SHIPPING_GENERATE) && !channelManaged && !amazonOrder && order.manifestNo && !order.manifestPickupId && (
            <Button
              type="button"
              className="gap-2 shadow-sm"
              disabled={busy === 'pickup'}
              onClick={schedulePickup}
              title="Sends the FM pickup request so the courier comes to WH-001"
            >
              {busy === 'pickup' ? 'Scheduling…' : 'Schedule Pickup'}
            </Button>
          )}
          {canMakeLabel && amazonStep && (
            <Button
              type="button"
              variant="outline"
              className="gap-2 shadow-sm"
              disabled={busy === 'amazon-label'}
              onClick={printAmazonLabel}
            >
              <Printer className="h-4 w-4" />
              {busy === 'amazon-label' ? 'Printing…' : 'Print Label'}
            </Button>
          )}
          {canMakeLabel && myntraOrder && (packetId || !['Cancelled', 'Delivered', 'Returned'].includes(order.status)) && (
            <Button
              type="button"
              variant="outline"
              className="gap-2 shadow-sm"
              disabled={busy === 'label'}
              onClick={printMyntraLabel}
            >
              <Printer className="h-4 w-4" />
              {busy === 'label' ? 'Printing…' : 'Print Label'}
            </Button>
          )}
          <DropdownMenu
            align="end"
            className="w-[min(18.5rem,calc(100vw-2rem))]"
            trigger={
              <Button variant="outline" className="gap-2 shadow-sm">
                Actions
                <ChevronDown className="h-4 w-4 opacity-70" />
              </Button>
            }
          >
            <DropdownMenuLabel>Order</DropdownMenuLabel>
            {can(PERMISSIONS.ORDERS_EDIT) && canEditOrder(order) && (
              <DropdownMenuItem onClick={openEdit}>
                <Pencil className="h-4 w-4 text-muted-foreground" />
                Edit order
              </DropdownMenuItem>
            )}
            {can(PERMISSIONS.ORDERS_EDIT) && connected.ids?.length > 1 && (
              <DropdownMenuItem disabled={busy === 'sync'} onClick={runSyncAllChannels}>
                <RefreshCw className={`h-4 w-4 text-muted-foreground ${busy === 'sync' ? 'animate-spin' : ''}`} />
                Sync all channels
              </DropdownMenuItem>
            )}

            <DropdownMenuSeparator />
            <DropdownMenuLabel>Label & invoice</DropdownMenuLabel>
            {(can(PERMISSIONS.SHIPPING_GENERATE) || can(PERMISSIONS.ORDERS_EDIT)) && !channelManaged && !amazonOrder && (
              <DropdownMenuItem disabled={busy === 'label'} onClick={() => openLabel()}>
                <Printer className="h-4 w-4 text-muted-foreground" />
                {busy === 'label' ? 'Opening…' : 'Generate Label'}
              </DropdownMenuItem>
            )}
            {can(PERMISSIONS.FINANCE_VIEW) && !channelManaged && (
              <>
                <DropdownMenuItem disabled={busy === 'invoice'} onClick={() => runInvoice('')}>
                  <FileText className="h-4 w-4 text-muted-foreground" />
                  {busy === 'invoice' ? 'Opening…' : 'Generate Invoice'}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={busy === 'invoice'} onClick={openB2bInvoice}>
                  <FileText className="h-4 w-4 text-muted-foreground" />
                  Generate B2B Invoice
                </DropdownMenuItem>
              </>
            )}
            {myntraOrder && (
              <>
                {packetId && (
                  <DropdownMenuItem disabled={busy === 'invoice' || !order.invoiceNo} onClick={() => runChannelDoc('invoice')}>
                    <FileText className="h-4 w-4 text-muted-foreground" />
                    {busy === 'invoice' ? 'Opening…' : 'Myntra Invoice'}
                  </DropdownMenuItem>
                )}
                {canMakeLabel && (packetId || !['Cancelled', 'Delivered', 'Returned'].includes(order.status)) && (
                  <DropdownMenuItem disabled={busy === 'label'} onClick={printMyntraLabel}>
                    <Printer className="h-4 w-4 text-muted-foreground" />
                    {busy === 'label' ? 'Printing…' : 'Print Label'}
                  </DropdownMenuItem>
                )}
              </>
            )}
            {canMakeLabel && amazonStep && (
              <DropdownMenuItem disabled={busy === 'amazon-label'} onClick={printAmazonLabel}>
                <Printer className="h-4 w-4 text-muted-foreground" />
                {busy === 'amazon-label' ? 'Printing…' : 'Print Label'}
              </DropdownMenuItem>
            )}
            {canMakeLabel && !amazonOrder && order.courier === 'Amazon Shipping' && order.awb && (
              <DropdownMenuItem disabled={busy === 'amazon-label'} onClick={printAmazonLabel}>
                <Printer className="h-4 w-4 text-muted-foreground" />
                Print Label
              </DropdownMenuItem>
            )}
            {canMakeLabel && !amazonOrder && /^blue\s*dart$/i.test(order.courier || '') && order.awb && (
              <DropdownMenuItem disabled={busy === 'amazon-label'} onClick={printAmazonLabel}>
                <Printer className="h-4 w-4 text-muted-foreground" />
                Print Label
              </DropdownMenuItem>
            )}
            {canMakeLabel && !amazonOrder && /shree[-\s]?maruti|^maruti$/i.test(order.courier || '') && order.awb && (
              <DropdownMenuItem disabled={busy === 'amazon-label'} onClick={printAmazonLabel}>
                <Printer className="h-4 w-4 text-muted-foreground" />
                Print Label
              </DropdownMenuItem>
            )}
            {canMakeLabel && !channelManaged && !amazonOrder && canCancelLabel(order) && (
              <DropdownMenuItem disabled={busy === 'cancel-label'} onClick={runCancelLabel}>
                {busy === 'cancel-label' ? 'Cancelling…' : 'Cancel Label'}
              </DropdownMenuItem>
            )}
            {canMakeLabel && amazonOrder && amazonStep === 'print' && Boolean(String(order.awb || '').trim()) && (
              <DropdownMenuItem disabled={busy === 'cancel-label'} onClick={runCancelLabel}>
                {busy === 'cancel-label' ? 'Cancelling…' : 'Cancel Label'}
              </DropdownMenuItem>
            )}

            {(can(PERMISSIONS.ORDERS_EDIT) && ['Dispatched', 'In transit'].includes(order.status) && !channelManaged)
              || ((can(PERMISSIONS.SHIPPING_GENERATE) || can(PERMISSIONS.ORDERS_EDIT)) && order.status === 'Delivered' && !channelManaged && !order.reversePickup?.returnId)
              || ((can(PERMISSIONS.SHIPPING_GENERATE) || can(PERMISSIONS.ORDERS_EDIT)) && order.reversePickup?.returnId) ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>Status & reverse</DropdownMenuLabel>
              </>
            ) : null}
            {can(PERMISSIONS.ORDERS_EDIT) && ['Dispatched', 'In transit'].includes(order.status) && !channelManaged && (
              <DropdownMenuItem
                disabled={busy === 'delivered'}
                onClick={async () => {
                  setBusy('delivered');
                  const next = await markDelivered(order.id);
                  setBusy('');
                  if (next?.error) { toast.error(next.error); return; }
                  toast.success(`${displayId} marked delivered. Book reverse pickup when you are ready.`);
                }}
              >
                <CheckCircle className="h-4 w-4 text-muted-foreground" />
                Mark delivered
              </DropdownMenuItem>
            )}
            {(can(PERMISSIONS.SHIPPING_GENERATE) || can(PERMISSIONS.ORDERS_EDIT)) && order.status === 'Delivered' && !channelManaged && !order.reversePickup?.returnId && (
              <DropdownMenuItem
                onClick={() => {
                  setReverseReason('Customer reverse pickup');
                  setReverseCourier(order.courier || 'Delhivery');
                  setReverseOpen(true);
                }}
              >
                <RotateCcw className="h-4 w-4 text-muted-foreground" />
                Book reverse pickup
              </DropdownMenuItem>
            )}
            {(can(PERMISSIONS.SHIPPING_GENERATE) || can(PERMISSIONS.ORDERS_EDIT)) && order.reversePickup?.returnId && (
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                disabled={busy === 'cancel-reverse'}
                onClick={async () => {
                  setBusy('cancel-reverse');
                  const next = await cancelReversePickup(order.id);
                  setBusy('');
                  if (next?.error) {
                    toast.error(next.error);
                    return;
                  }
                  toast.success(next.message || 'Reverse pickup cancelled');
                }}
              >
                {busy === 'cancel-reverse' ? 'Cancelling…' : 'Cancel reverse pickup'}
              </DropdownMenuItem>
            )}
          </DropdownMenu>
        </div>
      </div>

      {!detailReady ? (
        <PageLoader label="Loading order..." />
      ) : (
        <>

      {order.reversePickup?.returnId && (
        <div role="note" className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
          <span className="font-medium">Reverse pickup {order.reversePickup.returnId}</span>
          {' · '}
          {order.reversePickup.courier || 'Courier pending'}
          {' · '}
          <span className="font-mono">{order.reversePickup.awb || 'AWB pending'}</span>
          {reverseTrackUrl(order.reversePickup.courier, order.reversePickup.awb) && (
            <>
              {' · '}
              <a
                href={reverseTrackUrl(order.reversePickup.courier, order.reversePickup.awb)}
                target="_blank"
                rel="noreferrer"
                className="underline"
              >
                Track
              </a>
            </>
          )}
          {' · '}
          <Link to="/returns" className="underline">Open Returns</Link>
          {' to print the reverse label, add AWB, or cancel.'}
        </div>
      )}

      {amazonOrder && (
        <div role="note" className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
          {amazonStep ? (
            <>
              <span className="font-medium">Print Label</span>
              {' '}books Easy Ship if needed and opens the Amazon label PDF here
              {order.awb ? ` · AWB ${order.awb}` : ''}
              {amazonSlot ? ` · ${amazonSlot}` : ''}.
            </>
          ) : (
            <span>This order is closed on Amazon, so OMSKing cannot print a new Easy Ship label.</span>
          )}
          {' '}
          <span className="text-muted-foreground">
            Bulk / Cancel are on the{' '}
            <Link to="/shipping" className="underline">Shipping page</Link>.
          </span>
        </div>
      )}
      {myntraOrder && (
        <div role="note" className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
          <span className="font-medium">Print Label</span>
          {' '}packs on Myntra (ready-to-dispatch) if needed, then prints OMSKing Label + Invoice together as two 4×6 pages (same packing-slip design as Shopify)
          {order.awb ? ` · AWB ${order.awb}` : ''}.
        </div>
      )}
      {myntraOrder && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/80 bg-gradient-to-r from-emerald-500/[0.06] via-transparent to-transparent px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">Include tax invoice</p>
            <p className="text-xs text-muted-foreground sm:text-sm">
              On = Label + Invoice combined print (4×6). Off = packing slip only.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={labelWithInvoice}
            aria-label="Include tax invoice"
            onClick={() => setLabelWithInvoice((prev) => !prev)}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0 transition-colors ${labelWithInvoice ? 'bg-primary' : 'bg-muted'}`}
          >
            <span
              aria-hidden
              className={`pointer-events-none absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${labelWithInvoice ? 'translate-x-5' : 'translate-x-0'}`}
            />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Customer & address</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
            <div>
              <p className="text-muted-foreground">
                Customer
                {history?.risk && (
                  <span className={`ml-2 text-xs font-semibold uppercase ${RISK_TONE[history.risk]}`}>{history.risk} risk</span>
                )}
              </p>
              <p className="font-medium">{order.customer}</p>
              <p className="text-xs text-muted-foreground">{order.phone}</p>
              <p className="text-xs text-muted-foreground">{order.email}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Placed</p>
              <p className="font-medium">{formatDateTime(order.createdAt)}</p>
              <p className="text-xs text-muted-foreground mt-2">Fulfil from {order.fulfilmentSource}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Shipping address</p>
              <p>{order.address || order.city}</p>
              {order.address && order.city && <p className="text-xs text-muted-foreground">{order.city}</p>}
            </div>
            <div>
              <p className="text-muted-foreground">Order notes</p>
              {can(PERMISSIONS.ORDERS_EDIT) ? (
                <>
                  <textarea
                    className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                    rows={2}
                    maxLength={1000}
                    placeholder="e.g. Dispatch after 10 Nov. Customer not available."
                    value={notesDraft ?? order.notes ?? ''}
                    onChange={(e) => setNotesDraft(e.target.value)}
                  />
                  {notesDraft !== null && notesDraft !== (order.notes || '') && (
                    <div className="mt-1 flex gap-2">
                      <Button size="sm" disabled={busy === 'notes'} onClick={saveNotes}>
                        {busy === 'notes' ? 'Saving…' : 'Save notes'}
                      </Button>
                      <Button size="sm" variant="outline" disabled={busy === 'notes'} onClick={() => setNotesDraft(null)}>Cancel</Button>
                    </div>
                  )}
                </>
              ) : (
                <p className="whitespace-pre-wrap">{order.notes || '—'}</p>
              )}
            </div>
            <div>
              <p className="text-muted-foreground">Parcel weight &amp; size</p>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <p className="font-medium">
                  {packageWeight(order.package)}
                  <span className="mx-2 text-muted-foreground">·</span>
                  {packageSize(order.package)}
                </p>
                {can(PERMISSIONS.ORDERS_EDIT) && (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-muted disabled:opacity-50"
                    disabled={Boolean(order.pickedUpAt)}
                    onClick={openPack}
                    title={order.pickedUpAt ? 'Locked after courier pickup' : 'Edit whole-parcel weight and size for the courier'}
                  >
                    <Pencil className="h-3 w-3" />
                    Edit
                  </button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                Whole box for the courier label
                {order.package?.source ? ` · ${PACKAGE_SOURCE[order.package.source] || order.package.source}` : ''}
                {order.pickedUpAt ? ' · locked after pickup' : ''}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground">Order tags</p>
              {(order.tags || []).length ? (
                <div className="mt-1 flex flex-wrap gap-1">
                  {(order.tags || []).map((tag) => (
                    <Badge
                      key={tag}
                      variant={orderTagBadgeClass(tag) ? 'default' : 'secondary'}
                      className={`rounded-sm font-normal ${orderTagBadgeClass(tag)}`.trim()}
                    >
                      {tag}
                    </Badge>
                  ))}
                </div>
              ) : (
                <p className="mt-1 text-muted-foreground">—</p>
              )}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Shipment</CardTitle>
            <CardDescription>AWB is stamped when a label is generated.</CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-[7rem_1fr] items-baseline gap-x-3 gap-y-2 text-sm">
            <span className="text-muted-foreground">Courier</span>
            <span className="font-medium text-foreground">{order.courier || '—'}</span>
            <span className="text-muted-foreground">AWB</span>
            {courierTrackUrl(order.courier, order.awb) ? (
              <a
                href={courierTrackUrl(order.courier, order.awb)}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono text-xs font-medium text-primary underline-offset-2 hover:underline"
                title="Open courier tracking"
              >
                {order.awb}
              </a>
            ) : (
              <span className="font-mono text-xs font-medium text-foreground">{order.awb || '—'}</span>
            )}
            <span className="text-muted-foreground">Total</span>
            <span className="font-semibold text-foreground">{formatINR(order.total)}</span>
            {order.invoiceNo ? (
              <>
                <span className="text-muted-foreground">Invoice</span>
                <span className="font-mono text-xs font-medium text-foreground">{order.invoiceNo}</span>
              </>
            ) : null}
            {order.manifestNo ? (
              <>
                <span className="text-muted-foreground">Manifest</span>
                <span className="font-mono text-xs font-medium text-foreground">{order.manifestNo}</span>
              </>
            ) : null}
            {order.awb && !order.manifestPickupId ? (
              <>
                <span className="text-muted-foreground">Pickup</span>
                <span className="text-xs text-amber-700 dark:text-amber-400">
                  Courier pickup is not booked by the label alone
                  {order.manifestNo ? ' — use Schedule Pickup' : ' — Ready to hand over, then Schedule Pickup'}
                </span>
              </>
            ) : null}
            {order.manifestPickupId ? (
              <>
                <span className="text-muted-foreground">Pickup</span>
                <span className="font-mono text-xs font-medium text-foreground">{order.manifestPickupId}</span>
              </>
            ) : null}
          </CardContent>
        </Card>
      </div>

      {myntraOrder && (
        <Card>
          <CardHeader>
            <CardTitle>Myntra lines</CardTitle>
            <CardDescription>
              Read from Myntra PPMP{order.lastChannelSyncAt ? `, last synced ${formatDateTime(order.lastChannelSyncAt)}` : ''}.
              Status changes come from Myntra on the next sync.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>SKU</TableHead>
                  <TableHead>Line</TableHead>
                  <TableHead>Myntra status</TableHead>
                  <TableHead>Packet</TableHead>
                  <TableHead>Tracking</TableHead>
                  <TableHead>Ship by</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(order.channelLines || []).map((line) => (
                  <TableRow key={line.orderLineId}>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <ProductThumb name={line.sku} sku={line.sku} src={line.imageUrl} />
                        <span className="font-mono text-xs">{line.sku}</span>
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{line.orderLineId}</TableCell>
                    <TableCell><Badge variant="outline">{line.status || '—'}</Badge></TableCell>
                    <TableCell className="font-mono text-xs">{line.packetId || '—'}</TableCell>
                    <TableCell className="font-mono text-xs">{line.trackingNumber || '—'}</TableCell>
                    <TableCell>{line.shipByTime ? formatDateTime(line.shipByTime) : '—'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Order items</CardTitle>
          <CardDescription>Same product photo is kept on every split sub-order.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Product</TableHead>
                <TableHead>SKU</TableHead>
                <TableHead>Barcode</TableHead>
                <TableHead>Qty</TableHead>
                <TableHead>Fulfil from</TableHead>
                <TableHead>Price</TableHead>
                <TableHead>Discount</TableHead>
                <TableHead>Final Amount</TableHead>
                <TableHead>HSN</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {order.items.map((item, index) => (
                <TableRow key={`${item.sku}-${item.name}`}>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <ProductThumb name={item.name} sku={item.sku} src={item.imageUrl} size="lg" />
                      <div className="min-w-[14rem] space-y-1">
                        <div className="font-medium">{item.name}</div>
                        <div className="text-xs text-muted-foreground">
                          Shopify vendor: <span className="font-medium text-foreground">{item.vendor || '—'}</span>
                        </div>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{item.sku}</TableCell>
                  <TableCell className="font-mono text-xs">
                    <div className="flex items-center gap-1">
                      <BarcodeImage value={item.barcode || item.sku} />
                      <button
                        type="button"
                        className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                        title="Print barcode (51 x 25 mm PDF)"
                        aria-label={`Print barcode for ${item.sku}`}
                        onClick={() => {
                          try {
                            printBarcodeLabel({
                              value: item.barcode || item.sku,
                              sku: item.sku,
                              name: item.name,
                              // Sticker shows catalogue Price (not Final after discount).
                              price: item.price,
                            });
                          } catch (err) {
                            toast.error(err.message);
                          }
                        }}
                      >
                        <Printer className="w-3 h-3" />
                      </button>
                    </div>
                  </TableCell>
                  <TableCell>{item.qty}</TableCell>
                  <TableCell>
                    {item.mappingFailed ? (
                      <div className="space-y-1">
                        <Badge variant="destructive">Unmapped</Badge>
                        <div className="text-[11px] text-muted-foreground">Map it before pack or vendor assign.</div>
                        {can(PERMISSIONS.CATALOG_EDIT) && (
                          <Button size="sm" variant="outline" onClick={() => openMap(item)}>
                            Map SKU
                          </Button>
                        )}
                      </div>
                    ) : (
                      <Badge variant="outline">{item.fulfilmentSource || order.fulfilmentSource}</Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="text-xs space-y-0.5">
                      <div>Price: <span className="font-medium">{formatINR(item.price)}</span></div>
                    </div>
                  </TableCell>
                  <TableCell>
                    {Number(item.discount) > 0 ? (
                      <span className="font-medium text-red-600">{formatINR(item.discount)}</span>
                    ) : '—'}
                  </TableCell>
                  <TableCell>
                    <span className="font-semibold">
                      {formatINR(item.finalPrice > 0 ? item.finalPrice : item.price)}
                    </span>
                  </TableCell>
                  <TableCell className="whitespace-nowrap font-mono text-xs">
                    <div className="flex items-center gap-1">
                      <span>{item.hsn || '—'}</span>
                      {can(PERMISSIONS.ORDERS_EDIT) && !order.invoiceGeneratedAt && (
                        <button
                          type="button"
                          className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                          title="Edit HSN (also updates product and Shopify)"
                          aria-label={`Edit HSN for ${item.sku}`}
                          onClick={() => openHsn(item, index)}
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Store className="h-5 w-5" />
            Fulfilment & vendor tracking
            {order.orderReady && <Badge variant="outline" className="border-emerald-500 text-emerald-700">Order ready</Badge>}
          </CardTitle>
          <CardDescription>
            {`Each unit is a sub-order (${displayId}-1, -2, …) and can be assigned to a vendor on its own.`}
          </CardDescription>
          {can(PERMISSIONS.ORDERS_EDIT) && (
            <div>
              <Button
                size="sm"
                disabled={!pendingAssigns(order.subOrders, picks, mappedOf).length || busy === 'assign-all'}
                onClick={assignAll}
              >
                Assign all
              </Button>
            </div>
          )}
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Sub-order</TableHead>
                <TableHead>Item</TableHead>
                <TableHead>Shopify vendor</TableHead>
                <TableHead>Vendor</TableHead>
                <TableHead>Contact</TableHead>
                <TableHead>Assigned</TableHead>
                <TableHead>Dispatch</TableHead>
                <TableHead>Date of delivery</TableHead>
                <TableHead>Delivery</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {order.subOrders.map((sub) => (
                <TableRow key={sub.id} className={highlightId === sub.id ? 'bg-emerald-50/80 dark:bg-emerald-950/20' : ''}>
                  <TableCell className="font-medium whitespace-nowrap">
                    <Link className="text-primary hover:underline" to={`/orders/${encodeURIComponent(sub.id)}`}>{shortSubOrderId(order, sub)}</Link>
                    <div className="text-[11px] text-muted-foreground">index {sub.index}</div>
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <ProductThumb name={sub.title} sku={sub.sku} src={sub.imageUrl} />
                      <div>
                        <div>{sub.title}</div>
                        <div className="text-xs text-muted-foreground">{sub.sku} · qty {sub.qty}</div>
                        <div className="text-xs text-muted-foreground">Offline stock: {sub.offlineQty ?? 0}</div>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="text-sm">
                    <div className="font-medium">{shopifyVendorOf(sub) || '—'}</div>
                    {can(PERMISSIONS.ORDERS_EDIT) && shopifyVendorOf(sub) && !mappedOf(sub) && (
                      <div className="text-[11px] text-muted-foreground">Not in Vendors yet</div>
                    )}
                    {can(PERMISSIONS.ORDERS_EDIT) && mappedOf(sub) && !isSavedVendor(shopifyVendorOf(sub)) && (
                      <div className="text-[11px] text-muted-foreground">Mapped to {mappedOf(sub)}</div>
                    )}
                  </TableCell>
                  <TableCell className="w-52">
                    {can(PERMISSIONS.ORDERS_EDIT) ? (
                      <>
                        <Select
                          className="h-9"
                          value={vendorPick(picks, sub, mappedOf(sub)).value}
                          onChange={(event) => setPicks((prev) => ({ ...prev, [sub.id]: event.target.value }))}
                        >
                          <option value="">Unassigned</option>
                          {sub.assignedVendor && !isSavedVendor(sub.assignedVendor) && (
                            <option value={sub.assignedVendor}>{sub.assignedVendor}</option>
                          )}
                          {vendors.map((vendor) => (
                            <option key={vendor.id} value={vendor.name}>{vendor.name}</option>
                          ))}
                        </Select>
                        {!vendors.length && (
                          <div className="mt-1 text-[11px] text-muted-foreground">
                            No vendors yet. <Link className="text-primary hover:underline" to="/vendors">Add vendors</Link>
                          </div>
                        )}
                      </>
                    ) : (
                      sub.assignedVendor || '—'
                    )}
                  </TableCell>
                  <TableCell className="text-xs">
                    {sub.assignedVendor ? (
                      <>
                        <div>{sub.vendorPhone || '—'}</div>
                        <div className="text-muted-foreground">{sub.vendorEmail || sub.vendorLocation}</div>
                        {sub.assignNotice && (
                          <div className={sub.assignNotice === 'sent' ? 'mt-1 text-emerald-700' : 'mt-1 text-destructive'}>
                            {sub.assignNotice === 'sent' ? 'Assigned' : 'Message failed'}
                          </div>
                        )}
                        {sub.vendorStatus && <div className="mt-1 font-medium">{sub.vendorStatus}</div>}
                        {sub.rejectReason && <div className="text-destructive">{sub.rejectReason}</div>}
                        {sub.trackingNumber && <div className="font-mono">{sub.courier} · {sub.trackingNumber}</div>}
                      </>
                    ) : '—'}
                  </TableCell>
                  <TableCell>{sub.assignedDate ? formatDate(sub.assignedDate) : '—'}</TableCell>
                  <TableCell>{sub.dispatchDate ? formatDate(sub.dispatchDate) : '—'}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    {can(PERMISSIONS.ORDERS_EDIT) && sub.assignedVendor ? (
                      <button
                        type="button"
                        className="text-primary hover:underline"
                        onClick={() => openTracking(sub)}
                        aria-label={`Edit date of delivery for ${shortSubOrderId(order, sub)}`}
                      >
                        {sub.deliveredDate ? formatDate(sub.deliveredDate) : '—'}
                      </button>
                    ) : (sub.deliveredDate ? formatDate(sub.deliveredDate) : '—')}
                  </TableCell>
                  <TableCell>
                    <Badge variant={statusBadgeVariant(sub.deliveryStatus || sub.status)}>{sub.deliveryStatus || sub.status}</Badge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-right">
                    {!channelManaged && !amazonOrder && (
                      <Button variant="ghost" size="sm" disabled={busy === sub.id} onClick={() => runLabel(sub.id)}>
                        Label
                      </Button>
                    )}
                    {can(PERMISSIONS.ORDERS_EDIT) && (
                      <Button
                        size="sm"
                        className="ml-1"
                        disabled={!vendorPick(picks, sub, mappedOf(sub)).changed || busy === `assign-${sub.id}`}
                        onClick={() => assignPicked(sub)}
                      >
                        Assign
                      </Button>
                    )}
                    {can(PERMISSIONS.ORDERS_EDIT) && sub.assignedVendor && (
                      <Button variant="outline" size="sm" className="ml-1" onClick={() => openTracking(sub)}>
                        Tracking
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Modal
        open={Boolean(tracking)}
        onOpenChange={(open) => { if (!open) setTracking(null); }}
        title="Tracking & delivery"
        description="Tracking ID comes from the vendor portal; enter it here if the vendor shared it another way. Delivery date marks a dispatched line Delivered."
        footer={(
          <>
            <Button variant="outline" onClick={() => setTracking(null)}>Cancel</Button>
            <Button disabled={busy === 'tracking'} onClick={saveTracking}>
              {{ dispatch: 'Mark dispatched', deliver: 'Mark delivered' }[trackingStep?.action] || 'Save'}
            </Button>
          </>
        )}
      >
        {tracking && (
          <div className="space-y-3">
            <div>
              <label className="text-sm font-medium">Tracking ID (AWB)</label>
              <Input value={tracking.trackingNumber} onChange={(e) => setTracking((prev) => ({ ...prev, trackingNumber: e.target.value }))} />
            </div>
            <div>
              <label className="text-sm font-medium">Courier</label>
              <Input value={tracking.courier} onChange={(e) => setTracking((prev) => ({ ...prev, courier: e.target.value }))} />
            </div>
            {tracking.status === 'Dispatched' && (
              <div>
                <label className="text-sm font-medium">Date of delivery</label>
                <Input type="date" value={tracking.deliveryDate} onChange={(e) => setTracking((prev) => ({ ...prev, deliveryDate: e.target.value }))} />
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={editOpen}
        onOpenChange={setEditOpen}
        title={askPush ? 'Push this change to Shopify?' : 'Edit order'}
        description={askPush
          ? 'Yes updates the order on Shopify too. No keeps the change here in OMS only.'
          : 'Customer and shipping details can be changed until a label is generated.'}
        footer={askPush ? (
          <>
            <Button variant="outline" disabled={busy === 'edit'} onClick={() => saveEdit(false)}>No, keep it here only</Button>
            <Button disabled={busy === 'edit'} onClick={() => saveEdit(true)}>Yes, push to Shopify</Button>
          </>
        ) : (
          <>
            <Button variant="outline" onClick={() => setEditOpen(false)}>Cancel</Button>
            <Button
              disabled={busy === 'edit'}
              onClick={() => (asksShopifyPush(order) ? setAskPush(true) : saveEdit(false))}
            >
              Save
            </Button>
          </>
        )}
      >
        {!askPush && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-sm font-medium">Customer</label>
              <Input value={editForm.customer} onChange={setEditField('customer')} />
            </div>
            <div>
              <label className="text-sm font-medium">Phone</label>
              <Input value={editForm.phone} onChange={setEditField('phone')} />
            </div>
            <div className="sm:col-span-2">
              <label className="text-sm font-medium">Email</label>
              <Input value={editForm.email} onChange={setEditField('email')} />
            </div>
            <div className="sm:col-span-2">
              <label className="text-sm font-medium">Shipping address</label>
              <Input value={editForm.address} onChange={setEditField('address')} />
            </div>
            <div>
              <label className="text-sm font-medium">City and PIN</label>
              <Input value={editForm.city} onChange={setEditField('city')} placeholder="Hyderabad 500008" />
            </div>
            <div>
              <label className="text-sm font-medium">State</label>
              <Input value={editForm.shipState} onChange={setEditField('shipState')} />
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={labelOpen}
        onOpenChange={(open) => { setLabelOpen(open); if (!open) setLabelWithInvoice(true); }}
        title={labelWithInvoice ? 'Generate Label & Invoice' : 'Generate Label'}
        description={labelWithInvoice
          ? 'Same booking dialog as Generate Label. Pick a courier, then Label + Invoice opens as two 4×6 pages.'
          : 'Pick a courier for this order. Only couriers enabled for this company are shown.'}
        footer={
          <>
            <Button variant="outline" onClick={() => { setLabelOpen(false); setLabelWithInvoice(true); }}>Cancel</Button>
            <Button disabled={!picked?.code || busy === 'label' || busy === 'label-invoice'} onClick={saveLabel}>
              {(busy === 'label' || busy === 'label-invoice')
                ? 'Booking…'
                : (labelWithInvoice
                  ? (picked ? `Book ${picked.name} + Invoice` : 'Book + Invoice')
                  : (picked ? `Book ${picked.name}` : 'Book label'))}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/80 bg-gradient-to-r from-emerald-500/[0.06] via-transparent to-transparent px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">Include tax invoice</p>
              <p className="text-xs text-muted-foreground sm:text-sm">
                When on, print Label + Invoice together as two 4×6 pages (packing slip and compact tax invoice).
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={labelWithInvoice}
              aria-label="Include tax invoice"
              onClick={() => setLabelWithInvoice((prev) => !prev)}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0 transition-colors ${labelWithInvoice ? 'bg-primary' : 'bg-muted'}`}
            >
              <span
                aria-hidden
                className={`pointer-events-none absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${labelWithInvoice ? 'translate-x-5' : 'translate-x-0'}`}
              />
            </button>
          </div>
          <label className="block text-sm font-medium">
            Courier
            <Select className="mt-1" value={courierCode} onChange={(event) => { setCourierCode(event.target.value); setLabelAwb(''); }}>
              <option value="">Select courier…</option>
              {courierList.map((courier) => (
                <option key={courier.code} value={courier.code}>{courierOptionText(courier)}</option>
              ))}
            </Select>
          </label>
          {picked ? (
            <>
              <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm">{rateNote(picked, labelPackage)}</p>
              {!picked.api && (
                <label className="block text-sm font-medium">
                  {picked.name} AWB
                  <Input className="mt-1" value={labelAwb} onChange={(event) => setLabelAwb(event.target.value)} placeholder={`AWB from the ${picked.name} portal`} />
                </label>
              )}
              <p className="text-sm text-muted-foreground">
                {picked.api
                  ? `${picked.name} is booked by API from WH-001 and the label is saved. The tracking number is sent to Shopify.`
                  : `Book the shipment on the ${picked.name} portal, then enter its AWB here. The tracking number is sent to Shopify. Couriers are enabled in Settings › Couriers.`}
              </p>
              {order.awb && (
                <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
                  This order already has {order.courier || 'a courier'} AWB {order.awb}. Picking a different courier needs Cancel Label first.
                </p>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Select which courier to book. Delhivery is not assumed.</p>
          )}
        </div>
      </Modal>

      <Modal
        open={invoiceOpen}
        onOpenChange={setInvoiceOpen}
        title="Generate B2B invoice"
        description="Billed To and Ship To come from the order's customer details. Enter the buyer's GSTIN for this B2B sale; it is saved on this order only and is not sent to Shopify."
        footer={
          <>
            <Button variant="outline" onClick={() => setInvoiceOpen(false)}>Cancel</Button>
            <Button disabled={busy === 'invoice' || !customerGstin.trim()} onClick={() => runInvoice(customerGstin)}>
              {busy === 'invoice' ? 'Opening…' : 'Generate B2B Invoice'}
            </Button>
          </>
        }
      >
        <div className="space-y-2">
          <label className="text-sm font-medium" htmlFor="invoice-customer-gstin">Customer GSTIN (B2B)</label>
          <Input
            id="invoice-customer-gstin"
            value={customerGstin}
            onChange={(e) => setCustomerGstin(e.target.value.toUpperCase())}
            placeholder="07AAQCP4784P1ZB"
            maxLength={15}
          />
          <div className="text-xs text-muted-foreground">Required for B2B. Normal B2C invoices use Generate Invoice (no GSTIN step).</div>
        </div>
      </Modal>

      <Modal
        open={Boolean(mapItem)}
        onOpenChange={(open) => { if (!open) setMapItem(null); }}
        title={`Map ${mapItem?.sku || 'SKU'}`}
        description="Link this channel SKU to a Master SKU, or create a new Master SKU here if it is not in the catalog yet. Every open order with this SKU / same product title is updated."
        footer={
          <>
            <Button variant="outline" onClick={() => setMapItem(null)}>Cancel</Button>
            <Button
              variant="outline"
              disabled={busy === 'map' || busy === 'map-create'}
              onClick={() => saveMap({ createMaster: true })}
            >
              {busy === 'map-create' ? 'Creating…' : 'Create new Master SKU'}
            </Button>
            <Button disabled={busy === 'map' || busy === 'map-create' || !mapCode.trim()} onClick={() => saveMap()}>
              {busy === 'map' ? 'Mapping…' : 'Map SKU'}
            </Button>
          </>
        }
      >
        <div className="space-y-2">
          {mapItem?.name && (
            <div className="rounded-lg border border-[hsl(var(--color-border-premium))] bg-muted/40 px-3 py-2 text-sm">
              <div className="font-medium">{mapItem.name}</div>
              <div className="text-xs text-muted-foreground">
                Channel SKU {mapItem.sku}
                {Number(mapItem.price) > 0 ? ` · ₹${mapItem.price}` : ''}
              </div>
            </div>
          )}
          <label className="text-sm font-medium" htmlFor="map-master-sku">Master SKU</label>
          <Input
            id="map-master-sku"
            value={mapCode}
            onChange={(e) => setMapCode(e.target.value)}
            placeholder="Search by Master SKU code or name…"
            autoComplete="off"
            autoFocus
          />
          {masterSearchBusy && <p className="text-xs text-muted-foreground">Searching…</p>}
          {!masterSearchBusy && mapCode.trim() && masterHits.length === 0 && (
            <p className="text-xs text-muted-foreground">
              No Master SKU match. Use <strong>Create new Master SKU</strong> — code is prefilled from the order line
              {mapItem?.name ? ` (“${mapItem.name}”` : ''}
              {Number(mapItem?.price) > 0 ? `, ₹${mapItem.price}` : ''}
              {mapItem?.name ? ')' : ''}.
            </p>
          )}
          {masterHits.length > 0 && (
            <ul className="max-h-40 overflow-auto rounded-lg border border-[hsl(var(--color-border-premium))] divide-y divide-[hsl(var(--color-border-premium))]">
              {masterHits.map((sku) => (
                <li key={sku.id}>
                  <button
                    type="button"
                    className="flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left text-sm hover:bg-muted"
                    onClick={() => { setMapCode(sku.code); setMasterHits([]); }}
                  >
                    <span className="font-mono font-medium">{sku.code}</span>
                    <span className="text-xs text-muted-foreground">{sku.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-muted-foreground">
            Pick a result then <strong>Map SKU</strong>, or <strong>Create new Master SKU</strong> when the catalog has none yet.
          </p>
        </div>
      </Modal>

      <Modal
        open={packOpen}
        onOpenChange={(open) => { if (!open) setPackOpen(false); }}
        title="Parcel weight & size"
        description="Whole box for the courier (Dim | Wt on the label). Starts from company default; leave all empty to use the default again."
        footer={
          <>
            <Button variant="outline" onClick={() => setPackOpen(false)}>Cancel</Button>
            <Button disabled={busy === 'pack'} onClick={savePack}>
              {busy === 'pack' ? 'Saving…' : 'Save'}
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-2 gap-3">
          {[
            ['weightG', 'Weight (g)'],
            ['lengthCm', 'Length (cm)'],
            ['breadthCm', 'Breadth (cm)'],
            ['heightCm', 'Height (cm)'],
          ].map(([key, label]) => (
            <div key={key} className="space-y-1">
              <label className="text-sm font-medium" htmlFor={`pack-${key}`}>{label}</label>
              <Input
                id={`pack-${key}`}
                type="number"
                min="0"
                max={key === 'weightG' ? '50000' : '1000'}
                step={key === 'weightG' ? '1' : 'any'}
                value={packForm[key]}
                onChange={(e) => setPackForm((form) => ({ ...form, [key]: e.target.value }))}
              />
            </div>
          ))}
        </div>
      </Modal>

      <Modal
        open={Boolean(hsnItem)}
        onOpenChange={(open) => { if (!open) setHsnItem(null); }}
        title={`HSN · ${hsnItem?.sku || 'item'}`}
        description="Saved on this order line, the Master SKU / product, and pushed to Shopify when the SKU is mapped."
        footer={
          <>
            <Button variant="outline" onClick={() => setHsnItem(null)}>Cancel</Button>
            <Button disabled={busy === 'hsn'} onClick={saveHsn}>
              {busy === 'hsn' ? 'Saving…' : 'Save HSN'}
            </Button>
          </>
        }
      >
        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor="order-item-hsn">HSN code</label>
          <Input
            id="order-item-hsn"
            inputMode="numeric"
            maxLength={8}
            value={hsnDraft}
            onChange={(e) => setHsnDraft(e.target.value.replace(/\D/g, '').slice(0, 8))}
            placeholder="4–8 digits"
            autoFocus
          />
          {hsnItem?.name && <div className="text-xs text-muted-foreground">{hsnItem.name}</div>}
        </div>
      </Modal>

      <Modal
        open={reverseOpen}
        onOpenChange={setReverseOpen}
        title="Book reverse pickup"
        description="A reverse label is generated and a new row is added on Returns to print it again."
        footer={
          <>
            <Button variant="outline" onClick={() => setReverseOpen(false)}>Cancel</Button>
            <Button
              disabled={busy === 'reverse'}
              onClick={async () => {
                setBusy('reverse');
                const reverseApi = /delhivery|blue\s*dart|bluedart/i.test(reverseCourier);
                if (!reverseApi && !String(reverseAwb || '').trim()) {
                  toast.error('Enter the reverse AWB from the courier portal so tracking shows on Returns');
                  setBusy('');
                  return;
                }
                const next = await bookReversePickup(order.id, { reason: reverseReason, courier: reverseCourier, awb: reverseAwb });
                setBusy('');
                if (next?.error) {
                  toast.error(next.error);
                  return;
                }
                toast.success(`${next?.reversePickup?.returnId || 'Return'} is on the Returns tab`);
                setReverseOpen(false);
                setReverseAwb('');
                navigate('/returns');
              }}
            >
              Generate reverse label
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div>
            <label className="text-sm font-medium">Reason</label>
            <Input value={reverseReason} onChange={(e) => setReverseReason(e.target.value)} />
          </div>
          <div>
            <label className="text-sm font-medium">Courier</label>
            <Select value={reverseCourier} onChange={(e) => setReverseCourier(e.target.value)}>
              <option>Delhivery</option>
              <option>Bluedart</option>
              <option>Xpressbees</option>
              <option>Ecom Express</option>
            </Select>
          </div>
          <div>
            <label className="text-sm font-medium">Reverse AWB{ /delhivery|blue\s*dart|bluedart/i.test(reverseCourier) ? ' (optional)' : '' }</label>
            <Input
              value={reverseAwb}
              onChange={(e) => setReverseAwb(e.target.value)}
              placeholder={/delhivery|blue\s*dart|bluedart/i.test(reverseCourier) ? 'Leave blank to book via courier API' : 'AWB from the courier portal'}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              {/delhivery|blue\s*dart|bluedart/i.test(reverseCourier)
                ? 'Delhivery and Bluedart reverse are booked by OMS API from WH-001. Paste an AWB only if you already booked on the portal.'
                : 'Required. OMS does not book this courier reverse by API — paste the AWB from the courier portal.'}
            </p>
          </div>
        </div>
      </Modal>        </>
      )}
    </div>
  );
}

function masterHint(order) {
  const ids = (order.subOrders || []).map((sub) => shortSubOrderId(order, sub));
  if (ids.length <= 1) return ids[0] || shortOrderId(order);
  return `${ids[0]}, ${ids[1]}${ids.length > 2 ? '…' : ''}`;
}
