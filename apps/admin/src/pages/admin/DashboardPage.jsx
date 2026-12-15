import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  LineChart, Line, BarChart, Bar, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
} from 'recharts';
import api, { apiError } from '../../lib/api';
import useAuthStore from '../../stores/authStore';
import useChannelStore from '../../stores/channelStore';
import { formatINR, statusBadgeVariant } from '../../utils/format';
import { relativeTime, statusShare } from '../../lib/orderMetrics';
import { ordersChannelPath } from '../../lib/ordersChannelLink';
import { periodParams, periodLabel } from '../../lib/dashboardPeriod';
import { orderChannelLabel } from '../../constants/channelCatalog';
import useConnectedChannels from '../../hooks/useConnectedChannels';
import useCachedQuery from '../../hooks/useCachedQuery';
import KpiCard from '../../components/ui/KpiCard';
import Button from '../../components/ui/Button';
import Select from '../../components/ui/Select';
import Input from '../../components/ui/Input';
import { FieldLabel } from '../../components/ui/TableToolbar';
import PageLoader from '../../components/ui/PageLoader';
import SoftRefresh from '../../components/ui/SoftRefresh';
import EmptyState from '../../components/ui/EmptyState';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/Card';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '../../components/ui/Table';
import Badge from '../../components/ui/Badge';
import ProductThumb from '../../components/ui/ProductThumb';
import { TrendingUp, Package, ShoppingCart, RotateCcw, AlertTriangle } from 'lucide-react';

const COLORS = ['#7C3AED', '#D97706', '#2563EB', '#10B981', '#F43F5E', '#64748B', '#0891B2', '#CA8A04', '#DB2777', '#65A30D'];
const CHANNEL_STROKES = ['#7C3AED', '#D97706', '#2563EB', '#059669', '#DB2777', '#0891B2', '#CA8A04'];

const STATUS_TABS = ['all', 'New', 'Processing', 'Pending', 'Dispatched', 'Delivered'];

export default function DashboardPage() {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState('all');
  const [channelFilter, setChannelFilter] = useState('all');
  const [range, setRange] = useState('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const tenantName = useAuthStore((s) => s.user?.tenantName || '');
  const statusError = useChannelStore((s) => s.statusError);
  const [jobs, setJobs] = useState([]);
  const connected = useConnectedChannels({ refresh: true });

  const trendChannels = channelFilter === 'all'
    ? connected.channels
    : connected.channels.filter((channel) => orderChannelLabel(channel) === channelFilter);
  const channelKey = connected.labels.join(',');
  const trendKey = trendChannels.map((channel) => `${channel.id}:${orderChannelLabel(channel)}`).join(',');
  const tenantId = useAuthStore((s) => s.user?.tenantId || '');

  const fetchSummary = useCallback(async () => {
    const { data } = await api.get('/orders/summary', {
      params: {
        connected: statusError ? undefined : (channelKey || '__none__'),
        channelIds: trendChannels.map((channel) => channel.id).join(','),
        channelLabels: trendChannels.map((channel) => orderChannelLabel(channel)).join(','),
        channel: channelFilter,
        ...periodParams(range, fromDate, toDate),
        tzOffset: new Date().getTimezoneOffset(),
      },
    });
    return data.data || null;
  }, [statusError, channelKey, trendKey, channelFilter, range, fromDate, toDate]);

  const {
    data: summary,
    loading: summaryLoading,
    refreshing: summaryRefreshing,
    error: summaryErr,
  } = useCachedQuery(
    ['dashboard-summary', tenantId, channelKey, trendKey, channelFilter, range, fromDate, toDate, statusError ? '1' : '0'],
    fetchSummary,
    { enabled: connected.loaded, ttlMs: 30_000 },
  );
  const loadError = summaryErr ? apiError(summaryErr, 'Could not load dashboard') : '';

  useEffect(() => {
    api.get('/integrations/jobs').then(({ data }) => setJobs((data.data || []).slice(0, 6))).catch(() => setJobs([]));
  }, []);

  const stats = summary && {
    newOrders: summary.newOrders,
    returns: summary.returns,
    missingInvoice: summary.missingInvoice,
    revenue: summary.revenue,
    grossSales: summary.grossSales || 0,
    channels: summary.channels || [],
    statuses: summary.statuses || [],
    trend: summary.trend || [],
    top: summary.top || [],
  };
  const orderCount = summary?.total || 0;
  const recentOrders = summary?.recent?.[activeTab] || [];
  const pulseCount = (tab) => summary?.counts?.[tab] || 0;

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold">Dashboard</h1>
          <p className="text-sm text-muted-foreground">
            {tenantName ? `${tenantName} · ` : ''}{orderCount} orders from connected channels
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-end">
          <FieldLabel label="Filters" className="w-full sm:w-auto">
            <div className="flex w-full min-w-0 flex-col gap-2 sm:w-auto sm:flex-row">
              <Select className="h-9 w-full sm:w-40" value={channelFilter} onChange={(event) => setChannelFilter(event.target.value)} aria-label="Channel">
                <option value="all">All channels</option>
                {connected.labels.map((label) => <option key={label} value={label}>{label}</option>)}
              </Select>
              <Select className="h-9 w-full sm:w-36" value={range} onChange={(event) => setRange(event.target.value)} aria-label="Period">
                <option value="all">All time</option>
                <option value="today">Today</option>
                <option value="7">Last 7 days</option>
                <option value="14">Last 14 days</option>
                <option value="30">Last 30 days</option>
                <option value="custom">Custom range</option>
              </Select>
              {range === 'custom' && (
                <>
                  <Input type="date" className="h-9 w-full sm:w-40" value={fromDate} max={toDate || undefined} onChange={(event) => setFromDate(event.target.value)} aria-label="From date" />
                  <Input type="date" className="h-9 w-full sm:w-40" value={toDate} min={fromDate || undefined} onChange={(event) => setToDate(event.target.value)} aria-label="To date" />
                </>
              )}
            </div>
          </FieldLabel>
          <Button variant="outline" className="h-9 w-full sm:w-auto" onClick={() => navigate('/orders')}>View all orders</Button>
        </div>
      </div>

      {loadError && (
        <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{loadError}</p>
      )}

      <SoftRefresh show={summaryRefreshing} />
      {summaryLoading && !summary ? (
        <PageLoader label="Loading dashboard..." />
      ) : !summary ? (
        <EmptyState title="No dashboard data" description="Connect a channel or sync orders to fill this page." />
      ) : (
      <>
      <div className="flex items-center gap-2 overflow-x-auto pb-2 -mx-4 px-4 sm:mx-0 sm:px-0 no-scrollbar">
        {STATUS_TABS.map((tab) => (
          <Button
            key={tab}
            variant={activeTab === tab ? 'default' : 'outline'}
            size="sm"
            onClick={() => setActiveTab(tab)}
            className="text-xs shrink-0"
          >
            {tab === 'all' ? `All ${pulseCount('all')}` : `${tab} ${pulseCount(tab)}`}
          </Button>
        ))}
      </div>

      <div className="kpi-grid">
        <KpiCard label="New Orders" value={stats.newOrders} icon={ShoppingCart} tone="emerald" onClick={() => setActiveTab('New')} />
        {stats.channels.map((row) => (
          <KpiCard
            key={`new-${row.channel}`}
            label={`New · ${row.channel}`}
            title={`New Orders · ${row.channel}`}
            value={row.newOrders || 0}
            icon={ShoppingCart}
            tone="emerald"
            onClick={() => navigate(ordersChannelPath(row.channel))}
          />
        ))}
        <KpiCard label="Return issues" value={stats.returns} icon={RotateCcw} tone="rose" onClick={() => navigate('/returns')} />
      </div>

      <div className="kpi-grid">
        <KpiCard
          label="Net Sales"
          title={`Net = booked ${formatINR(stats.grossSales)} (excl. cancelled) minus RTO orders and refunded returns`}
          value={formatINR(stats.revenue)}
          icon={TrendingUp}
          tone="violet"
          onClick={() => navigate('/reports')}
        />
        {stats.channels.map((row) => (
          <KpiCard key={`sales-${row.channel}`} label={row.channel} value={formatINR(row.revenue)} icon={Package} onClick={() => navigate(ordersChannelPath(row.channel))} />
        ))}
        <KpiCard label="Problem invoices" value={stats.missingInvoice} icon={AlertTriangle} tone="orange" onClick={() => navigate('/gst-invoice')} />
      </div>

      {orderCount === 0 ? (
        <EmptyState
          title={channelFilter !== 'all' || range !== 'all' ? 'Nothing in this filter' : 'No orders yet'}
          description={channelFilter !== 'all' || range !== 'all' ? 'Choose another channel or period.' : 'Connect a channel and run Sync Orders on the Orders page.'}
        />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle>
                  Orders Trend ({summary.range?.capped ? `${summary.range.from} to ${summary.range.to || 'today'}, max 366 days` : periodLabel(range, fromDate, toDate)})
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={250}>
                  <LineChart data={stats.trend}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="date" tick={{ fontSize: 12 }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                    <Tooltip />
                    <Legend />
                    {trendChannels.map((channel, index) => (
                      <Line
                        key={channel.id}
                        type="monotone"
                        dataKey={channel.id}
                        name={orderChannelLabel(channel)}
                        stroke={CHANNEL_STROKES[index % CHANNEL_STROKES.length]}
                      />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Order Status</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="relative">
                  <ResponsiveContainer width="100%" height={170}>
                    <PieChart>
                      <Pie
                        data={stats.statuses}
                        nameKey="status"
                        dataKey="count"
                        cx="50%"
                        cy="50%"
                        innerRadius={54}
                        outerRadius={78}
                        paddingAngle={stats.statuses.length > 1 ? 1.5 : 0}
                        minAngle={3}
                        stroke="none"
                      >
                        {stats.statuses.map((entry, index) => (
                          <Cell key={entry.status} fill={COLORS[index % COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip formatter={(value, name) => [`${value} · ${statusShare(value, orderCount)}`, name]} />
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                    <span className="text-2xl font-bold leading-none">{orderCount}</span>
                    <span className="mt-1 text-xs text-muted-foreground">orders</span>
                  </div>
                </div>
                <ul data-status-legend className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2 lg:grid-cols-1">
                  {stats.statuses.map((entry, index) => (
                    <li key={entry.status} className="flex min-w-0 items-center gap-2">
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: COLORS[index % COLORS.length] }} aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate" title={entry.status}>{entry.status}</span>
                      <span className="shrink-0 tabular-nums font-medium">{entry.count}</span>
                      <span className="w-9 shrink-0 text-right tabular-nums text-xs text-muted-foreground">{statusShare(entry.count, orderCount)}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Sales by Channel (net vs gross booked, excluding cancelled)</CardTitle>
            </CardHeader>
            <CardContent>
              <ResponsiveContainer width="100%" height={250}>
                <BarChart data={stats.channels}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="channel" tick={{ fontSize: 12 }} />
                  <YAxis tick={{ fontSize: 12 }} />
                  <Tooltip formatter={(value) => formatINR(value)} />
                  <Legend />
                  <Bar dataKey="revenue" name="Net sales" fill="#7C3AED" radius={[6, 6, 0, 0]} />
                  <Bar dataKey="grossSales" name="Gross booked" fill="#C4B5FD" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>
        </>
      )}

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>Top Selling SKUs</CardTitle>
            <Button variant="ghost" size="sm" onClick={() => navigate('/products')}>Open</Button>
          </CardHeader>
          <CardContent>
            {stats.top.length === 0 ? (
              <EmptyState title="No sales yet" />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>SKU</TableHead>
                    <TableHead>Units</TableHead>
                    <TableHead>Channel</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {stats.top.map((sku) => (
                    <TableRow key={sku.sku} className="cursor-pointer" onClick={() => navigate('/products')}>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <ProductThumb name={sku.name || sku.sku} sku={sku.sku} src={sku.imageUrl} />
                          <div>
                            <div className="font-medium">{sku.name}</div>
                            <div className="text-xs text-muted-foreground">{sku.sku}</div>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>{sku.units}</TableCell>
                      <TableCell><Badge variant="outline">{sku.channel}</Badge></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>Recent Orders</CardTitle>
            <Button variant="ghost" size="sm" onClick={() => navigate('/orders')}>Open</Button>
          </CardHeader>
          <CardContent>
            {recentOrders.length === 0 ? (
              <EmptyState title="No orders in this status" description="Try another tab or open the full orders list." />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Order ID</TableHead>
                    <TableHead>Customer</TableHead>
                    <TableHead>Value</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {recentOrders.map((order) => (
                    <TableRow key={order.id} className="cursor-pointer" onClick={() => navigate(`/orders/${encodeURIComponent(order.id)}`)}>
                      <TableCell className="font-medium text-primary">
                        <div>{order.channelOrderNo || order.id}</div>
                        {order.channelOrderNo && order.channelOrderNo !== order.id && (
                          <div className="text-[11px] font-normal text-muted-foreground">{order.id}</div>
                        )}
                      </TableCell>
                      <TableCell>
                        <div>{order.customer}</div>
                        <div className="text-xs text-muted-foreground">{order.channel}</div>
                      </TableCell>
                      <TableCell>{formatINR(order.total)}</TableCell>
                      <TableCell><Badge variant={statusBadgeVariant(order.status)}>{order.status}</Badge></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>Channel sync activity</CardTitle>
            <Button variant="ghost" size="sm" onClick={() => navigate('/integrations')}>Open</Button>
          </CardHeader>
          <CardContent>
            {jobs.length === 0 ? (
              <EmptyState title="No sync jobs yet" description="Order pulls and webhooks show here." />
            ) : (
              <div className="space-y-4">
                {jobs.filter((job) => connected.ids.includes(String(job.channel || '').toLowerCase())).map((job) => (
                  <button
                    key={job.id}
                    type="button"
                    className="flex w-full items-start gap-3 rounded-lg p-2 text-left hover:bg-[hsl(var(--color-muted))]/50"
                    onClick={() => navigate('/integrations')}
                  >
                    <div className={`w-2 h-2 mt-2 rounded-full ${job.status === 'failed' ? 'bg-destructive' : 'bg-primary'}`} />
                    <div className="flex-1">
                      <p className="text-xs sm:text-sm font-medium capitalize">{job.channel} · {String(job.jobType).replace(/_/g, ' ')} · {job.status}</p>
                      <p className="text-xs text-muted-foreground">{job.lastError || job.shortSummary}</p>
                      <p className="text-xs text-muted-foreground mt-1">{relativeTime(job.finishedAt || job.createdAt)}</p>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
      </>
      )}
    </div>
  );
}