import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDownWideNarrow,
  ArrowUpCircle,
  ArrowUpNarrowWide,
  Box,
  LayoutGrid,
  Network,
  RefreshCw,
  Search,
  Table2,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import type {
  ContainerSummary,
  ContainerUpdateCheck,
  UpdateExecutionItemResult,
} from '@docker-universe/shared';
import { formatBytes, formatPercent, formatUptime } from '@docker-universe/shared';
import { ContainerStateBadge, HealthBadge } from '@/components/common/StatusBadge';
import { ContainerActionsToolbar } from '@/components/containers/ContainerActionsToolbar';
import { ConfirmUpdateDialog, UpdateStatusBadge } from '@/components/updates/UpdateControls';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { useAuth } from '@/contexts/AuthContext';
import { useRealtime } from '@/contexts/RealtimeContext';
import { apiRequest, ApiError } from '@/lib/api';
import {
  sortContainers,
  type ContainerSortField,
  type SortDirection,
} from '@/lib/sorting';

export function ContainersPage(): React.ReactElement {
  const { canManageContainers } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialState = searchParams.get('state') || 'all';
  const [search, setSearch] = React.useState('');
  const [stateFilter, setStateFilter] = React.useState(initialState);
  const [viewMode, setViewMode] = React.useState<'cards' | 'table'>('cards');
  const [sortBy, setSortBy] = React.useState<ContainerSortField>('name');
  const [sortDir, setSortDir] = React.useState<SortDirection>('asc');
  const [updatesById, setUpdatesById] = React.useState<Record<string, ContainerUpdateCheck>>({});
  const [pendingUpdate, setPendingUpdate] = React.useState<ContainerSummary | null>(null);
  const [updateBanner, setUpdateBanner] = React.useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const { liveStats } = useRealtime();

  const checkUpdatesMutation = useMutation({
    mutationFn: () =>
      apiRequest<{ updates: ContainerUpdateCheck[]; checkedAt: string }>(
        '/containers/updates?force=true',
      ),
    onSuccess: (res) => {
      const next: Record<string, ContainerUpdateCheck> = {};
      for (const u of res.updates) {
        next[u.containerId] = u;
      }
      setUpdatesById(next);
      const count = res.updates.filter((u) => u.status === 'update-available').length;
      setUpdateBanner({
        type: 'success',
        text:
          count > 0
            ? `${count} container update${count === 1 ? '' : 's'} available.`
            : 'All checked containers are up to date.',
      });
    },
    onError: (err) => {
      setUpdateBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to check container updates',
      });
    },
  });

  const updateContainerMutation = useMutation({
    mutationFn: (containerId: string) =>
      apiRequest<UpdateExecutionItemResult>(
        `/containers/${encodeURIComponent(containerId)}/update`,
        {
          method: 'POST',
          body: JSON.stringify({ confirm: true }),
        },
      ),
    onSuccess: (res) => {
      setPendingUpdate(null);
      setUpdateBanner({
        type: res.status === 'failed' ? 'error' : 'success',
        text: `${res.name}: ${res.message}`,
      });
      void queryClient.invalidateQueries({ queryKey: ['containers'] });
      void queryClient.invalidateQueries({ queryKey: ['stacks'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
      void checkUpdatesMutation.mutateAsync().catch(() => undefined);
    },
    onError: (err) => {
      setPendingUpdate(null);
      setUpdateBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to update container',
      });
    },
  });

  const containersQuery = useQuery({
    queryKey: ['containers', stateFilter, search, ''],
    queryFn: () => {
      const qs = new URLSearchParams();
      if (stateFilter !== 'all') qs.set('state', stateFilter);
      if (search.trim()) qs.set('search', search.trim());
      return apiRequest<{ containers: ContainerSummary[] }>(`/containers?${qs.toString()}`);
    },
  });

  const containers = React.useMemo(
    () =>
      sortContainers(
        containersQuery.data?.containers ?? [],
        sortBy,
        sortDir,
        liveStats,
      ),
    [containersQuery.data?.containers, sortBy, sortDir, liveStats],
  );

  const handleStateChange = (next: string) => {
    setStateFilter(next);
    if (next === 'all') {
      searchParams.delete('state');
    } else {
      searchParams.set('state', next);
    }
    setSearchParams(searchParams, { replace: true });
  };

  const handleSortFieldChange = (next: ContainerSortField) => {
    setSortBy(next);
    setSortDir(next === 'name' || next === 'state' ? 'asc' : 'desc');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Containers</h1>
          <p className="text-sm text-slate-400">
            Real-time resource telemetry and lifecycle controls across all discovered containers.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-60">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, ID, image..."
              className="pl-9"
            />
          </div>
          <select
            aria-label="Filter container state"
            value={stateFilter}
            onChange={(e) => handleStateChange(e.target.value)}
            className="h-9 rounded-lg border border-sky-500/20 bg-slate-950/70 px-3 text-sm text-slate-200 focus:outline-none"
          >
            <option value="all">All States</option>
            <option value="running">Running</option>
            <option value="stopped">Stopped</option>
            <option value="paused">Paused</option>
            <option value="unhealthy">Unhealthy</option>
          </select>

          <div className="flex items-center gap-1">
            <select
              aria-label="Sort containers by"
              value={sortBy}
              onChange={(e) => handleSortFieldChange(e.target.value as ContainerSortField)}
              className="h-9 rounded-lg border border-sky-500/20 bg-slate-950/70 px-3 text-sm text-slate-200 focus:outline-none"
            >
              <option value="name">Sort: Name</option>
              <option value="cpu">Sort: CPU Usage</option>
              <option value="memory">Sort: RAM Usage</option>
              <option value="state">Sort: Status</option>
              <option value="uptime">Sort: Uptime</option>
            </select>
            <Button
              type="button"
              variant="secondary"
              size="icon"
              aria-label={`Sort direction: ${sortDir === 'asc' ? 'ascending' : 'descending'}`}
              title={sortDir === 'asc' ? 'Ascending (click to reverse)' : 'Descending (click to reverse)'}
              onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
            >
              {sortDir === 'asc' ? (
                <ArrowUpNarrowWide className="h-4 w-4" />
              ) : (
                <ArrowDownWideNarrow className="h-4 w-4" />
              )}
            </Button>
          </div>

          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={checkUpdatesMutation.isPending}
            onClick={() => {
              setUpdateBanner(null);
              checkUpdatesMutation.mutate();
            }}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${checkUpdatesMutation.isPending ? 'animate-spin' : ''}`}
            />
            {checkUpdatesMutation.isPending ? 'Checking...' : 'Check Updates'}
          </Button>

          <div className="flex items-center gap-1 rounded-lg border border-sky-500/20 bg-slate-900/70 p-1">
            <Button
              type="button"
              size="sm"
              variant={viewMode === 'cards' ? 'default' : 'ghost'}
              onClick={() => setViewMode('cards')}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              Cards
            </Button>
            <Button
              type="button"
              size="sm"
              variant={viewMode === 'table' ? 'default' : 'ghost'}
              onClick={() => setViewMode('table')}
            >
              <Table2 className="h-3.5 w-3.5" />
              Table
            </Button>
          </div>
        </div>
      </div>

      {updateBanner && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm ${
            updateBanner.type === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
          }`}
        >
          {updateBanner.text}
        </div>
      )}

      {containersQuery.isLoading ? (
        <div className="py-12 text-center text-sm text-slate-400">Loading containers...</div>
      ) : containers.length === 0 ? (
        <Card className="p-10 text-center text-sm text-slate-400">
          No containers matched your filter criteria.
        </Card>
      ) : viewMode === 'cards' ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {containers.map((c) => {
            const stats = liveStats[c.id] ?? c.stats;
            const cpuPct = Math.min(100, Math.max(0, stats?.cpuPercent ?? 0));
            const memPct = Math.min(100, Math.max(0, stats?.memoryPercent ?? 0));

            return (
              <div key={c.id} className="glass-card-hover flex flex-col justify-between p-5">
                <div>
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-start gap-2.5">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-500/15 text-sky-300">
                        <Box className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <Link
                          to={`/containers/${encodeURIComponent(c.id)}`}
                          className="block truncate text-base font-semibold text-white hover:text-sky-300 hover:underline"
                        >
                          {c.name}
                        </Link>
                        <p className="truncate font-mono text-[11px] text-slate-400">
                          {c.image}:{c.imageTag}
                        </p>
                      </div>
                    </div>
                    <ContainerStateBadge state={c.state} />
                  </div>

                  {/* Meta badges */}
                  <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="rounded bg-slate-950/70 px-2 py-0.5 font-mono text-slate-400">
                      {c.shortId}
                    </span>
                    <HealthBadge health={c.health} />
                    {c.stackName ? (
                      <Link to={`/stacks/${encodeURIComponent(c.stackName)}`}>
                        <Badge variant="default">{c.stackName}</Badge>
                      </Link>
                    ) : (
                      <Badge variant="muted">unassigned</Badge>
                    )}
                    {updatesById[c.id] && (
                      <UpdateStatusBadge
                        status={updatesById[c.id]?.status}
                        error={updatesById[c.id]?.error}
                      />
                    )}
                  </div>

                  {/* Telemetry bars */}
                  <div className="mt-4 space-y-2.5 rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                    <div>
                      <div className="mb-1 flex justify-between font-mono text-xs">
                        <span className="text-slate-400">CPU</span>
                        <span className="font-semibold text-sky-300">
                          {formatPercent(stats?.cpuPercent)}
                        </span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-slate-800">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-sky-500 to-cyan-300 transition-all"
                          style={{ width: `${cpuPct}%` }}
                        />
                      </div>
                    </div>

                    <div>
                      <div className="mb-1 flex justify-between font-mono text-xs">
                        <span className="text-slate-400">RAM</span>
                        <span className="font-semibold text-amber-300">
                          {formatBytes(stats?.memoryUsageBytes)}
                          {stats?.memoryLimitBytes ? ` (${formatPercent(stats.memoryPercent)})` : ''}
                        </span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-slate-800">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-amber-400 to-yellow-300 transition-all"
                          style={{ width: `${memPct}%` }}
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-between border-t border-slate-800/80 pt-2 text-[11px] text-slate-400">
                      <span className="flex items-center gap-1 truncate">
                        <Network className="h-3 w-3 shrink-0 text-cyan-400" />
                        <span className="truncate">
                          {c.networks.length > 0 ? c.networks.join(', ') : 'none'}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-slate-300">
                        {c.uptimeSeconds !== null ? formatUptime(c.uptimeSeconds) : c.statusText}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Actions footer */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/70 pt-3">
                  <div className="flex items-center gap-2">
                    <Link
                      to={`/containers/${encodeURIComponent(c.id)}`}
                      className="text-xs font-medium text-sky-400 hover:underline"
                    >
                      Inspect details →
                    </Link>
                    {canManageContainers &&
                      updatesById[c.id]?.status === 'update-available' &&
                      !updatesById[c.id]?.isSelfContainer && (
                        <Button
                          type="button"
                          size="sm"
                          variant="warning"
                          disabled={updateContainerMutation.isPending}
                          onClick={() => setPendingUpdate(c)}
                        >
                          <ArrowUpCircle className="h-3.5 w-3.5" />
                          Update
                        </Button>
                      )}
                  </div>
                  <ContainerActionsToolbar
                    containerId={c.id}
                    containerName={c.name}
                    state={c.state}
                    compact
                  />
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-sky-500/15 bg-slate-950/50 text-xs uppercase tracking-wider text-slate-400">
                  <th className="px-4 py-3">Name</th>
                  <th className="px-4 py-3">ID</th>
                  <th className="px-4 py-3">Image</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Health</th>
                  <th className="px-4 py-3">CPU</th>
                  <th className="px-4 py-3">RAM</th>
                  <th className="px-4 py-3">Network</th>
                  <th className="px-4 py-3">Uptime / Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {containers.map((c) => {
                  const stats = liveStats[c.id] ?? c.stats;
                  return (
                    <tr key={c.id} className="hover:bg-slate-900/50">
                      <td className="px-4 py-3">
                        <Link
                          to={`/containers/${encodeURIComponent(c.id)}`}
                          className="font-semibold text-sky-300 hover:underline"
                        >
                          {c.name}
                        </Link>
                        {c.stackName && (
                          <div className="text-[11px] text-slate-400">
                            stack:{' '}
                            <Link
                              to={`/stacks/${encodeURIComponent(c.stackName)}`}
                              className="text-sky-400/80 hover:underline"
                            >
                              {c.stackName}
                            </Link>
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-400">{c.shortId}</td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-300">
                        {c.image}:{c.imageTag}
                      </td>
                      <td className="px-4 py-3">
                        <ContainerStateBadge state={c.state} />
                      </td>
                      <td className="px-4 py-3">
                        <HealthBadge health={c.health} />
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-sky-300">
                        {formatPercent(stats?.cpuPercent)}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-amber-300">
                        {formatBytes(stats?.memoryUsageBytes)}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-300">
                        {c.networks.length > 0 ? c.networks.join(', ') : 'none'}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-400">
                        {c.uptimeSeconds !== null ? formatUptime(c.uptimeSeconds) : c.statusText}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1.5">
                          {canManageContainers &&
                            updatesById[c.id]?.status === 'update-available' &&
                            !updatesById[c.id]?.isSelfContainer && (
                              <Button
                                type="button"
                                size="sm"
                                variant="warning"
                                disabled={updateContainerMutation.isPending}
                                onClick={() => setPendingUpdate(c)}
                              >
                                <ArrowUpCircle className="h-3.5 w-3.5" />
                                Update
                              </Button>
                            )}
                          <ContainerActionsToolbar
                            containerId={c.id}
                            containerName={c.name}
                            state={c.state}
                            compact
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <ConfirmUpdateDialog
        open={pendingUpdate !== null}
        onOpenChange={(open) => {
          if (!open) setPendingUpdate(null);
        }}
        title="Update & Recreate Container"
        targetLabel={
          pendingUpdate
            ? `${pendingUpdate.name} (${pendingUpdate.image}:${pendingUpdate.imageTag})`
            : ''
        }
        description="Docker Universe will pull the latest image, rename the current container as a temporary backup, recreate it with preserved env/ports/mounts/networks, and start it. Volumes are never deleted. If startup fails, it automatically rolls back."
        confirmLabel="Pull & Update"
        isLoading={updateContainerMutation.isPending}
        onConfirm={() => {
          if (pendingUpdate) updateContainerMutation.mutate(pendingUpdate.id);
        }}
      />
    </div>
  );
}
