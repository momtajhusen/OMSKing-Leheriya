const { paymentStanding, invoiceNumber } = require('../services/finance.service');

const SLA_CHANNELS = ['Amazon', 'Myntra'];

function slaDateOf(order) {
  if (!SLA_CHANNELS.includes(order.channel)) return null;
  const dates = (order.channelLines || []).map((line) => line.shipByTime).filter(Boolean).map((d) => new Date(d));
  return dates.length ? new Date(Math.min(...dates)) : null;
}

function toOrderDto(doc) {
  const order = typeof doc.toObject === 'function' ? doc.toObject() : doc;
  const subOrders = order.subOrders || [];
  return {
    id: order.orderNo,
    orderNo: order.orderNo,
    channelOrderNo: order.channelOrderNo || (order.channel === 'Shopify' ? '' : order.externalOrderId || ''),
    customer: order.customer,
    email: order.email,
    phone: order.phone,
    address: order.address,
    city: order.city,
    customerGstin: order.customerGstin || '',
    notes: order.notes || '',
    tags: Array.isArray(order.tags) ? order.tags.filter(Boolean).map((tag) => String(tag)) : [],
    channel: order.channel,
    warehouseCode: order.warehouseCode || '',
    package: order.package && (Number(order.package.weightKg) > 0
      || Number(order.package.lengthCm) > 0
      || Number(order.package.breadthCm) > 0
      || Number(order.package.heightCm) > 0)
      ? {
        weightKg: Number(order.package.weightKg) || 0,
        lengthCm: Number(order.package.lengthCm) || 0,
        breadthCm: Number(order.package.breadthCm) || 0,
        heightCm: Number(order.package.heightCm) || 0,
      }
      : null,
    status: order.status,
    paymentMode: order.paymentMode,
    labelPaymentMode: order.labelPaymentMode || '',
    codAmount: order.codAmount == null ? null : Number(order.codAmount),
    paymentStatus: order.paymentStatus || '',
    paymentLabel: paymentStanding(order).label,
    paid: paymentStanding(order).paid,
    shipState: order.shipState || '',
    fulfilmentSource: order.fulfilmentSource,
    assignedVendor: order.assignedVendor || '',
    shopifyVendor: order.shopifyVendor || '',
    items: (order.items || []).map((item) => ({
      name: item.name,
      sku: item.sku,
      qty: item.qty,
      price: item.price,
      discount: Number(item.discount) || 0,
      finalPrice: Number(item.finalPrice) > 0
        ? Number(item.finalPrice)
        : Math.max(0, (Number(item.price) || 0) - (Number(item.discount) || 0)),
      cost: item.cost,
      hsn: item.hsn,
      gst: item.gst,
      imageUrl: item.imageUrl,
      vendor: item.vendor || '',
      channelVariantId: item.channelVariantId || '',
      masterSkuId: item.masterSkuId ? String(item.masterSkuId) : '',
      fulfilmentSource: item.fulfilmentSource || order.fulfilmentSource || 'Offline',
      pack: item.pack || null,
    })),
    subOrders: subOrders.map((sub) => ({
      id: sub.id,
      index: sub.index,
      sku: sub.sku,
      title: sub.title,
      imageUrl: sub.imageUrl,
      qty: sub.qty,
      price: sub.price,
      cost: sub.cost ?? null,
      assignedVendor: sub.assignedVendor,
      vendorPhone: sub.vendorPhone,
      vendorEmail: sub.vendorEmail,
      vendorLocation: sub.vendorLocation,
      assignedDate: sub.assignedDate,
      dispatchDate: sub.dispatchDate,
      deliveryStatus: sub.deliveryStatus,
      status: sub.status,
      address: sub.address,
      customer: sub.customer,
      fulfilmentSource: sub.fulfilmentSource || order.fulfilmentSource || 'Offline',
      vendorStatus: sub.vendorStatus || (sub.assignedVendor ? 'Accepted' : ''),
      rejectReason: sub.rejectReason || '',
      trackingNumber: sub.trackingNumber || '',
      courier: sub.courier || '',
      deliveredDate: sub.deliveredDate || '',
    })),
    subOrderIndexMap: Object.fromEntries(subOrders.map((sub) => [String(sub.index), sub.id])),
    total: order.total,
    createdAt: order.orderDate || order.createdAt,
    courier: order.courier || '',
    awb: order.awb || '',
    hyperlocal: Boolean(order.hyperlocal),
    invoiceNo: order.channel === 'Shopify'
      ? (order.invoiceGeneratedAt || order.invoiceNo ? invoiceNumber(order) : '')
      : (order.invoiceNo || ''),
    labelGeneratedAt: order.labelGeneratedAt || null,
    handoverAt: order.handoverAt || null,
    manifestNo: order.manifestNo || '',
    manifestPickupId: order.manifestPickupId || '',
    pickedUpAt: order.pickedUpAt || null,
    easyShip: order.easyShip?.packageId ? {
      packageId: order.easyShip.packageId,
      status: order.easyShip.status || '',
      slotStart: order.easyShip.slotStart || null,
      slotEnd: order.easyShip.slotEnd || null,
      handover: order.easyShip.handover || '',
    } : null,
    invoiceGeneratedAt: order.invoiceGeneratedAt || null,
    creditNoteGeneratedAt: order.creditNoteGeneratedAt || null,
    shippingCharge: order.shippingCharge || 0,
    reversePickup: order.reversePickup?.returnId ? {
      returnId: order.reversePickup.returnId,
      awb: order.reversePickup.awb || '',
      courier: order.reversePickup.courier || '',
      reason: order.reversePickup.reason || '',
      bookedAt: order.reversePickup.bookedAt || null,
    } : null,
    source: order.source || 'demo',
    externalOrderId: order.externalOrderId || '',
    channelStatus: order.channelStatus || '',
    channelLines: (order.channelLines || []).map((line) => ({
      sellerOrderId: line.sellerOrderId,
      orderLineId: line.orderLineId,
      sku: line.sku,
      imageUrl: line.imageUrl || '',
      status: line.status,
      packetId: line.packetId || '',
      invoiceNumber: line.invoiceNumber || '',
      trackingNumber: line.trackingNumber || '',
      courierCode: line.courierCode || '',
      cancellationReason: line.cancellationReason || '',
      packByTime: line.packByTime || null,
      shipByTime: line.shipByTime || null,
      tagloopRequired: Boolean(line.tagloopRequired),
      preferredExpressTag: line.preferredExpressTag || '',
    })),
    lastChannelSyncAt: order.lastChannelSyncAt || null,
    slaDate: slaDateOf(order),
  };
}

module.exports = { toOrderDto };
