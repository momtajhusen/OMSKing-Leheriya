import { useEffect, useMemo } from 'react';
import useOrderStore from '../../stores/orderStore';
import useVendorStore from '../../stores/vendorStore';
import { vendorLines } from '../../lib/vendorLines';
import { useAuth } from '../../hooks/useAuth';
import { VendorPage, VendorStat } from '../../components/vendor/VendorChrome';
import PageLoader from '../../components/ui/PageLoader';
import { CheckCircle, PackageCheck, Truck } from 'lucide-react';

export default function VendorDashboardPage() {
  const { user } = useAuth();
  const orders = useOrderStore((s) => s.orders);
  const loaded = useOrderStore((s) => s.loaded);
  const hydrateFromApi = useOrderStore((s) => s.hydrateFromApi);
  const vendors = useVendorStore((s) => s.vendors);
  const loadVendors = useVendorStore((s) => s.load);
  const vendorNames = useMemo(() => vendors.filter((row) => !row.removed).map((row) => row.name), [vendors]);
  const rows = useMemo(() => vendorLines(orders, vendorNames), [orders, vendorNames]);

  useEffect(() => {
    hydrateFromApi();
    loadVendors();
  }, [hydrateFromApi, loadVendors]);

  const accepted = rows.filter((r) => r.status === 'Accepted');
  const ready = rows.filter((r) => r.status === 'Ready to Dispatch');
  const dispatched = rows.filter((r) => r.status === 'Dispatched' || r.status === 'Delivered');

  return (
    <VendorPage
      title="Dashboard"
      subtitle={`Hello ${user?.name || 'vendor'}. Ship your lines from My Orders, or reject one you cannot supply.`}
    >
      {!loaded ? (
        <PageLoader label="Loading dashboard..." />
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <VendorStat label="In progress" value={accepted.length} icon={CheckCircle} tone="blue" />
          <VendorStat label="Ready to ship" value={ready.length} icon={PackageCheck} tone="emerald" />
          <VendorStat label="Dispatched" value={dispatched.length} icon={Truck} tone="slate" />
        </div>
      )}
    </VendorPage>
  );
}
