import { useEffect, useMemo } from 'react';
import useOrderStore from '../../stores/orderStore';
import useVendorStore from '../../stores/vendorStore';
import { vendorReturnLines } from '../../lib/vendorLines';
import { formatDate, formatINR } from '../../utils/format';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '../../components/ui/Table';
import EmptyState from '../../components/ui/EmptyState';
import PageLoader from '../../components/ui/PageLoader';
import { VendorPage, VendorStat, VendorSheet } from '../../components/vendor/VendorChrome';
import ProductThumb from '../../components/ui/ProductThumb';
import { RotateCcw } from 'lucide-react';

export default function VendorReturnsPage() {
  const orders = useOrderStore((s) => s.orders);
  const loaded = useOrderStore((s) => s.loaded);
  const hydrateFromApi = useOrderStore((s) => s.hydrateFromApi);
  const vendors = useVendorStore((s) => s.vendors);
  const loadVendors = useVendorStore((s) => s.load);
  const vendorNames = useMemo(() => vendors.filter((row) => !row.removed).map((row) => row.name), [vendors]);

  useEffect(() => {
    hydrateFromApi();
    loadVendors();
  }, [hydrateFromApi, loadVendors]);

  const items = useMemo(() => vendorReturnLines(orders, vendorNames)
    .map((row) => ({
      ...row,
      tracking: row.reversePickup?.awb || '',
      reason: row.reversePickup?.reason || '',
      dispatchDate: row.reversePickup?.bookedAt || row.reversePickup?.createdAt || '',
    })), [orders, vendorNames]);

  return (
    <VendorPage title="Vendor Returns" subtitle="Defective or returned pieces created from My Orders.">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <VendorStat label="Total returns" value={items.length} icon={RotateCcw} tone="blue" />
      </div>

      {!loaded ? (
        <PageLoader label="Loading returns..." />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<RotateCcw className="h-6 w-6 text-muted-foreground" />}
          title="No vendor returns"
          description="Select an order on My Orders and click Return to create one."
        />
      ) : (
        <VendorSheet>
          <Table className="min-w-[900px]">
            <TableHeader>
              <TableRow>
                <TableHead className="h-9 px-2">Order ID</TableHead>
                <TableHead className="h-9 px-2">Photo</TableHead>
                <TableHead className="h-9 px-2">SKU</TableHead>
                <TableHead className="h-9 px-2">Qty</TableHead>
                <TableHead className="h-9 px-2">Cost</TableHead>
                <TableHead className="h-9 px-2">Tracking ID</TableHead>
                <TableHead className="h-9 px-2">Reason</TableHead>
                <TableHead className="h-9 px-2">Date of Dispatch</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="p-2 font-medium whitespace-nowrap">{item.orderId}</TableCell>
                  <TableCell className="p-2 whitespace-nowrap">
                    <ProductThumb name={item.product || item.sku} sku={item.sku} src={item.imageUrl} />
                  </TableCell>
                  <TableCell className="p-2 font-mono text-xs whitespace-nowrap">{item.sku}</TableCell>
                  <TableCell className="p-2">{item.qty}</TableCell>
                  <TableCell className="p-2 whitespace-nowrap">{item.assignPrice ? formatINR(item.assignPrice) : '—'}</TableCell>
                  <TableCell className="p-2 font-mono text-xs whitespace-nowrap">{item.tracking || '—'}</TableCell>
                  <TableCell className="p-2">{item.reason || '—'}</TableCell>
                  <TableCell className="p-2 whitespace-nowrap">{item.dispatchDate ? formatDate(item.dispatchDate) : '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </VendorSheet>
      )}
    </VendorPage>
  );
}
