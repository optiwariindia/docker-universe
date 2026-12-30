import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Cpu, HardDrive, Info, Network, RotateCcw, Server } from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { HostMetrics, PrimaryNetworkSource } from '@docker-universe/shared';
import { formatBytes, formatPercent, formatUptime } from '@docker-universe/shared';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { useAuth } from '@/contexts/AuthContext';
import { useRealtime } from '@/contexts/RealtimeContext';
import { apiRequest, ApiError } from '@/lib/api';

interface HostHistoryPoint {
  timestamp: string;
  cpuUsagePercent: number;
  memoryUsagePercent: number;
  memoryUsedBytes: number;
}

const PRIMARY_SOURCE_LABELS: Record<PrimaryNetworkSource, string> = {
  'auto-route': 'auto · default route',
  'auto-heuristic': 'auto · heuristic',
  manual: 'manual override',
  unknown: 'unidentified',
};

export function HostMonitoringPage(): React.ReactElement {
  const { isAdmin } = useAuth();
  const queryClient = useQueryClient();
  const { latestHostMetrics } = useRealtime();
  const [series, setSeries] = React.useState<HostHistoryPoint[]>([]);
  const [showVirtual, setShowVirtual] = React.useState(false);
  const [customIface, setCustomIface] = React.useState('');
  const [netFeedback, setNetFeedback] = React.useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const hostQuery = useQuery({
    queryKey: ['host-metrics'],
    queryFn: () =>
      apiRequest<{ current: HostMetrics; history: HostHistoryPoint[] }>('/host/metrics?hours=1'),
  });

  const networkOverrideMutation = useMutation({
    mutationFn: (interfaceName: string | null) =>
      apiRequest<{
        ok: boolean;
        preferredHostInterface: string | null;
        metrics: HostMetrics;
      }>('/host/network', {
        method: 'PATCH',
        body: JSON.stringify({ interfaceName }),
      }),
    onSuccess: (res) => {
      setCustomIface(res.preferredHostInterface ?? '');
      setNetFeedback({
        type: 'success',
        text: res.preferredHostInterface
          ? `Primary host network set to '${res.preferredHostInterface}'.`
          : 'Primary host network reset to automatic detection.',
      });
      void queryClient.invalidateQueries({ queryKey: ['host-metrics'] });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (err) => {
      setNetFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to update host network interface',
      });
    },
  });

  React.useEffect(() => {
    if (hostQuery.data?.history) {
      setSeries(hostQuery.data.history);
    }
    if (hostQuery.data?.current?.primaryNetworkSource === 'manual') {
      setCustomIface(hostQuery.data.current.primaryNetworkInterface ?? '');
    }
  }, [hostQuery.data?.history, hostQuery.data?.current?.primaryNetworkSource, hostQuery.data?.current?.primaryNetworkInterface]);

  React.useEffect(() => {
    if (!latestHostMetrics) return;
    setSeries((prev) =>
      [
        ...prev,
        {
          timestamp: latestHostMetrics.timestamp,
          cpuUsagePercent: latestHostMetrics.cpuUsagePercent,
          memoryUsagePercent: latestHostMetrics.memoryUsagePercent,
          memoryUsedBytes: latestHostMetrics.memoryUsedBytes,
        },
      ].slice(-90),
    );
  }, [latestHostMetrics]);

  if (hostQuery.isLoading) {
    return <div className="py-12 text-center text-sm text-slate-400">Loading host metrics...</div>;
  }

  const m = latestHostMetrics ?? hostQuery.data?.current;
  if (!m) {
    return <Card className="p-6 text-sm text-rose-300">Unable to load host metrics.</Card>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Host System Monitoring</h1>
          <p className="text-sm text-slate-400">
            Host-level compute, memory, filesystem, and network interfaces for{' '}
            <span className="font-mono text-sky-300">{m.hostname}</span>.
          </p>
        </div>
        <Badge variant="default">Docker Engine {m.dockerVersion}</Badge>
      </div>

      <div className="flex items-start gap-2.5 rounded-xl border border-sky-500/25 bg-sky-500/10 p-3.5 text-xs text-sky-200">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
        <span>{m.metricsSourceNote}</span>
      </div>

      {/* Host KPI Grid */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Host CPU ({m.cpuCores} cores)</span>
            <Cpu className="h-4 w-4 text-sky-400" />
          </div>
          <div className="mt-2 font-mono text-3xl font-bold text-sky-300">
            {formatPercent(m.cpuUsagePercent)}
          </div>
          <div className="mt-1 font-mono text-xs text-slate-400">
            Load avg: {m.loadAverage.join(' / ')}
          </div>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Host Memory</span>
            <Server className="h-4 w-4 text-amber-300" />
          </div>
          <div className="mt-2 font-mono text-3xl font-bold text-amber-300">
            {formatPercent(m.memoryUsagePercent)}
          </div>
          <div className="mt-1 font-mono text-xs text-slate-400">
            Used: {formatBytes(m.memoryUsedBytes)} / Total: {formatBytes(m.memoryTotalBytes)}
          </div>
          <div className="mt-0.5 font-mono text-xs text-emerald-300">
            Available: {formatBytes(m.memoryAvailableBytes)}
          </div>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Host Disk ({m.diskMountPath})</span>
            <HardDrive className="h-4 w-4 text-indigo-300" />
          </div>
          <div className="mt-2 font-mono text-3xl font-bold text-white">
            {formatPercent(m.diskUsagePercent)}
          </div>
          <div className="mt-1 font-mono text-xs text-slate-400">
            {formatBytes(m.diskUsedBytes)} / {formatBytes(m.diskTotalBytes)}
          </div>
        </Card>

        <Card className="p-5">
          <div className="text-xs text-slate-400">Host Uptime &amp; Engine</div>
          <div className="mt-2 font-mono text-2xl font-bold text-emerald-300">
            {formatUptime(m.uptimeSeconds)}
          </div>
          <div className="mt-1 text-xs text-slate-300">{m.operatingSystem}</div>
          <div className="font-mono text-[11px] text-slate-400">
            Kernel {m.kernelVersion} • {m.architecture}
          </div>
        </Card>
      </div>

      {/* Live Host Charts */}
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Host CPU Utilization (%)</CardTitle>
          </CardHeader>
          <CardContent className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={series}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis
                  dataKey="timestamp"
                  tickFormatter={(v) => new Date(String(v)).toLocaleTimeString()}
                  stroke="#64748b"
                  fontSize={11}
                />
                <YAxis stroke="#64748b" fontSize={11} domain={[0, 100]} unit="%" />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0a1226',
                    border: '1px solid rgba(56,189,248,0.3)',
                    borderRadius: '8px',
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="cpuUsagePercent"
                  stroke="#38bdf8"
                  fill="#0ea5e9"
                  fillOpacity={0.22}
                  name="Host CPU %"
                />
              </AreaChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Host Memory Utilization (%)</CardTitle>
          </CardHeader>
          <CardContent className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={series}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis
                  dataKey="timestamp"
                  tickFormatter={(v) => new Date(String(v)).toLocaleTimeString()}
                  stroke="#64748b"
                  fontSize={11}
                />
                <YAxis stroke="#64748b" fontSize={11} domain={[0, 100]} unit="%" />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0a1226',
                    border: '1px solid rgba(250,204,21,0.3)',
                    borderRadius: '8px',
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="memoryUsagePercent"
                  stroke="#facc15"
                  fill="#eab308"
                  fillOpacity={0.2}
                  name="Host RAM %"
                />
              </AreaChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      {/* Host Network Interfaces */}
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex flex-wrap items-center gap-2">
              <Network className="h-4 w-4 text-cyan-400" />
              Host Network Interfaces ({m.networkInterfaces.length})
              {m.primaryNetworkInterface ? (
                <Badge variant={m.primaryNetworkSource === 'manual' ? 'warning' : 'success'}>
                  Primary: {m.primaryNetworkInterface} (
                  {PRIMARY_SOURCE_LABELS[m.primaryNetworkSource ?? 'unknown']})
                </Badge>
              ) : (
                <Badge variant="danger">Primary host network not identified</Badge>
              )}
            </CardTitle>
            <p className="mt-1 text-xs text-slate-400">
              {m.networkInterfaces.some((i) => i.source === 'host-proc')
                ? 'Discovered from host PID 1 procfs (/host/proc/1/net).'
                : 'Discovered via container/host OS network interfaces.'}
            </p>
          </div>

          <Button
            type="button"
            size="sm"
            variant={showVirtual ? 'outline' : 'secondary'}
            onClick={() => setShowVirtual((v) => !v)}
          >
            {showVirtual ? 'Hide Virtual / Loopback' : 'Show Virtual / Loopback'}
          </Button>
        </CardHeader>

        <CardContent className="space-y-4">
          {isAdmin && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setNetFeedback(null);
                networkOverrideMutation.mutate(customIface.trim() || null);
              }}
              className="flex flex-wrap items-end gap-2.5 rounded-lg border border-sky-500/20 bg-slate-950/50 p-3"
            >
              <div className="min-w-[200px] flex-1">
                <label className="mb-1 block text-[11px] font-medium text-slate-400">
                  Identify Primary Host Network (manual override if unrecognized)
                </label>
                <div className="flex flex-wrap gap-2">
                  <select
                    aria-label="Choose detected host network interface"
                    value={
                      m.networkInterfaces.some((i) => i.name === customIface) ? customIface : ''
                    }
                    onChange={(e) => setCustomIface(e.target.value)}
                    className="h-9 rounded-lg border border-sky-500/20 bg-slate-950 px-2.5 text-xs text-slate-200 focus:outline-none"
                  >
                    <option value="">Select detected interface…</option>
                    {m.networkInterfaces.map((i) => (
                      <option key={i.name} value={i.name}>
                        {i.name} ({i.kind ?? (i.internal ? 'loopback' : 'physical')})
                      </option>
                    ))}
                  </select>
                  <Input
                    value={customIface}
                    onChange={(e) => setCustomIface(e.target.value)}
                    placeholder="Or type e.g. eth0, ens33, enp3s0"
                    className="w-56 font-mono text-xs"
                  />
                </div>
              </div>
              <Button
                type="submit"
                size="sm"
                disabled={networkOverrideMutation.isPending || !customIface.trim()}
              >
                <Check className="h-3.5 w-3.5" />
                Set Primary
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={networkOverrideMutation.isPending}
                onClick={() => {
                  setNetFeedback(null);
                  networkOverrideMutation.mutate(null);
                }}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Auto-Detect
              </Button>
              {netFeedback && (
                <span
                  className={
                    netFeedback.type === 'success'
                      ? 'w-full text-xs text-emerald-300'
                      : 'w-full text-xs text-rose-300'
                  }
                >
                  {netFeedback.text}
                </span>
              )}
            </form>
          )}

          {(() => {
            const visibleInterfaces = m.networkInterfaces.filter((iface) => {
              if (showVirtual || iface.isPrimary) return true;
              if (iface.kind) return iface.kind === 'physical';
              return !iface.internal;
            });
            const hiddenCount = m.networkInterfaces.length - visibleInterfaces.length;

            return (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-800 text-xs uppercase text-slate-400">
                        <th className="py-2 pr-4">Interface</th>
                        <th className="py-2 pr-4">Role / Type</th>
                        <th className="py-2 pr-4">IPv4</th>
                        <th className="py-2 pr-4">IPv6</th>
                        <th className="py-2 pr-4">MAC</th>
                        <th className="py-2 pr-4">RX / TX</th>
                        <th className="py-2">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {visibleInterfaces.map((iface) => (
                        <tr
                          key={iface.name}
                          className={iface.isPrimary ? 'bg-sky-500/5' : undefined}
                        >
                          <td className="py-2.5 pr-4 font-mono font-semibold text-cyan-300">
                            {iface.name}
                          </td>
                          <td className="py-2.5 pr-4">
                            <div className="flex flex-wrap gap-1">
                              {iface.isPrimary && <Badge variant="success">primary</Badge>}
                              <Badge
                                variant={
                                  iface.kind === 'virtual'
                                    ? 'warning'
                                    : iface.internal || iface.kind === 'loopback'
                                      ? 'muted'
                                      : 'default'
                                }
                              >
                                {iface.kind ?? (iface.internal ? 'loopback' : 'physical')}
                              </Badge>
                              {iface.source === 'manual' && (
                                <Badge variant="warning">manual</Badge>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 pr-4 font-mono text-xs text-slate-200">
                            {iface.ipv4.join(', ') || '—'}
                          </td>
                          <td className="py-2.5 pr-4 font-mono text-xs text-slate-400">
                            {iface.ipv6[0] || '—'}
                          </td>
                          <td className="py-2.5 pr-4 font-mono text-xs text-slate-400">
                            {iface.mac}
                          </td>
                          <td className="py-2.5 pr-4 font-mono text-xs text-slate-300">
                            {iface.rxBytes !== undefined || iface.txBytes !== undefined
                              ? `${formatBytes(iface.rxBytes)} / ${formatBytes(iface.txBytes)}`
                              : '—'}
                          </td>
                          <td className="py-2.5">
                            {isAdmin && !iface.isPrimary && (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={networkOverrideMutation.isPending}
                                onClick={() => {
                                  setNetFeedback(null);
                                  networkOverrideMutation.mutate(iface.name);
                                }}
                              >
                                Mark as Host
                              </Button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {hiddenCount > 0 && (
                  <p className="text-xs text-slate-500">
                    Hiding {hiddenCount} virtual/loopback interface{hiddenCount === 1 ? '' : 's'}{' '}
                    (toggle above to view all).
                  </p>
                )}
              </>
            );
          })()}
        </CardContent>
      </Card>
    </div>
  );
}
