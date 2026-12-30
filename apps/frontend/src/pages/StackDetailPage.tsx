import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowUpCircle,
  HardDrive,
  Layers,
  Network,
  RefreshCw,
  Server,
  Table2,
} from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import type {
  StackDetail,
  StackUpdateCheck,
  StackUpdateResult,
} from '@docker-universe/shared';
import { formatBytes, formatPercent } from '@docker-universe/shared';
import { ContainerStateBadge, HealthBadge } from '@/components/common/StatusBadge';
import { StackRackScene } from '@/components/stacks/StackRackScene';
import { ConfirmUpdateDialog, UpdateStatusBadge } from '@/components/updates/UpdateControls';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { useAuth } from '@/contexts/AuthContext';
import { apiRequest, ApiError } from '@/lib/api';

export function StackDetailPage(): React.ReactElement {
  const { name = '' } = useParams();
  const queryClient = useQueryClient();
  const { canManageContainers } = useAuth();
  const [viewMode, setViewMode] = React.useState<'3d' | 'table'>('3d');
  const [updateCheck, setUpdateCheck] = React.useState<StackUpdateCheck | null>(null);
  const [confirmStackUpdate, setConfirmStackUpdate] = React.useState(false);
  const [updateResult, setUpdateResult] = React.useState<StackUpdateResult | null>(null);
  const [updateError, setUpdateError] = React.useState<string | null>(null);

  const stackQuery = useQuery({
    queryKey: ['stack', name],
    queryFn: () => apiRequest<StackDetail>(`/stacks/${encodeURIComponent(name)}`),
    enabled: Boolean(name),
    refetchInterval: 10_000,
  });

  const checkStackMutation = useMutation({
    mutationFn: () =>
      apiRequest<StackUpdateCheck>(`/stacks/${encodeURIComponent(name)}/updates?force=true`),
    onSuccess: (res) => {
      setUpdateCheck(res);
      setUpdateError(null);
    },
    onError: (err) => {
      setUpdateError(err instanceof ApiError ? err.message : 'Failed to check stack updates');
    },
  });

  const updateStackMutation = useMutation({
    mutationFn: () =>
      apiRequest<StackUpdateResult>(`/stacks/${encodeURIComponent(name)}/update`, {
        method: 'POST',
        body: JSON.stringify({ confirm: true }),
      }),
    onSuccess: (res) => {
      setConfirmStackUpdate(false);
      setUpdateResult(res);
      setUpdateError(null);
      void queryClient.invalidateQueries({ queryKey: ['stack', name] });
      void queryClient.invalidateQueries({ queryKey: ['stacks'] });
      void queryClient.invalidateQueries({ queryKey: ['containers'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
      void checkStackMutation.mutateAsync().catch(() => undefined);
    },
    onError: (err) => {
      setConfirmStackUpdate(false);
      setUpdateError(err instanceof ApiError ? err.message : 'Failed to update stack');
    },
  });

  if (stackQuery.isLoading) {
    return <div className="py-12 text-center text-sm text-slate-400">Loading stack...</div>;
  }

  if (stackQuery.isError || !stackQuery.data) {
    return (
      <Card className="p-6 text-sm text-rose-300">
        Stack not found or unable to load stack details.
      </Card>
    );
  }

  const stack = stackQuery.data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link
            to="/stacks"
            className="mb-2 inline-flex items-center gap-1.5 text-xs text-sky-400 hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Stacks
          </Link>
          <div className="flex flex-wrap items-center gap-3">
            <Layers className="h-6 w-6 text-sky-400" />
            <h1 className="text-2xl font-bold text-white">{stack.name}</h1>
            <Badge variant={stack.unhealthyCount > 0 ? 'danger' : 'success'}>
              {stack.runningCount}/{stack.containerCount} running
            </Badge>
            {updateCheck && (
              <Badge variant={updateCheck.updatesAvailable > 0 ? 'warning' : 'success'}>
                {updateCheck.updatesAvailable > 0
                  ? `${updateCheck.updatesAvailable} update${updateCheck.updatesAvailable === 1 ? '' : 's'} available`
                  : 'All up to date'}
              </Badge>
            )}
          </div>
          {stack.workingDir && (
            <p className="mt-1 font-mono text-xs text-slate-400">
              Working dir: {stack.workingDir}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={checkStackMutation.isPending}
            onClick={() => {
              setUpdateError(null);
              setUpdateResult(null);
              checkStackMutation.mutate();
            }}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${checkStackMutation.isPending ? 'animate-spin' : ''}`}
            />
            {checkStackMutation.isPending ? 'Checking...' : 'Check Stack Updates'}
          </Button>
          {canManageContainers && (updateCheck?.updatesAvailable ?? 0) > 0 && (
            <Button
              type="button"
              size="sm"
              variant="warning"
              disabled={updateStackMutation.isPending}
              onClick={() => setConfirmStackUpdate(true)}
            >
              <ArrowUpCircle className="h-3.5 w-3.5" />
              Update Stack
            </Button>
          )}

          <div className="flex items-center gap-1 rounded-lg border border-sky-500/20 bg-slate-900/70 p-1">
            <Button
              type="button"
              size="sm"
              variant={viewMode === '3d' ? 'default' : 'ghost'}
              onClick={() => setViewMode('3d')}
            >
              <Server className="h-3.5 w-3.5" />
              3D Rack
            </Button>
            <Button
              type="button"
              size="sm"
              variant={viewMode === 'table' ? 'default' : 'ghost'}
              onClick={() => setViewMode('table')}
            >
              <Table2 className="h-3.5 w-3.5" />
              Table View
            </Button>
          </div>
        </div>
      </div>

      {updateError && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          {updateError}
        </div>
      )}

      {updateResult && (
        <div className="rounded-xl border border-sky-500/25 bg-slate-950/70 p-4 text-xs">
          <div className="font-semibold text-white">
            Stack Update Summary: {updateResult.updatedCount} updated,{' '}
            {updateResult.skippedCount} skipped/up-to-date, {updateResult.failedCount} failed
          </div>
          <div className="mt-2 space-y-1 font-mono">
            {updateResult.results.map((r) => (
              <div key={r.containerId} className="flex items-center justify-between gap-3">
                <span className="text-slate-200">{r.name}</span>
                <span
                  className={
                    r.status === 'updated'
                      ? 'text-emerald-300'
                      : r.status === 'failed'
                        ? 'text-rose-300'
                        : 'text-slate-400'
                  }
                >
                  [{r.status}] {r.message}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <ConfirmUpdateDialog
        open={confirmStackUpdate}
        onOpenChange={setConfirmStackUpdate}
        title="Update Entire Stack"
        targetLabel={`${stack.name} (${updateCheck?.updatesAvailable ?? 0} outdated)`}
        description="Sequentially pulls newer images and recreates each outdated container in this stack with preserved env vars, ports, mounts, and networks. Volumes are preserved, and failed containers roll back automatically."
        confirmLabel="Update Stack Now"
        isLoading={updateStackMutation.isPending}
        onConfirm={() => updateStackMutation.mutate()}
      />

      {/* Stack metrics */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-4">
          <div className="text-xs text-slate-400">Aggregate CPU</div>
          <div className="mt-1 font-mono text-2xl font-bold text-sky-300">
            {formatPercent(stack.cpuPercent)}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-slate-400">Aggregate RAM</div>
          <div className="mt-1 font-mono text-2xl font-bold text-amber-300">
            {formatBytes(stack.memoryUsageBytes)}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-slate-400">Stopped / Paused</div>
          <div className="mt-1 font-mono text-2xl font-bold text-slate-100">
            {stack.stoppedCount} / {stack.pausedCount}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-slate-400">Unhealthy Containers</div>
          <div className="mt-1 font-mono text-2xl font-bold text-rose-400">
            {stack.unhealthyCount}
          </div>
        </Card>
      </div>

      {viewMode === '3d' && (
        <Card className="overflow-hidden">
          <CardHeader className="border-b border-sky-500/15 pb-3">
            <CardTitle>Stack Rack Topology</CardTitle>
            <p className="text-xs text-slate-400">
              Focused 3D server rack wired to this stack&apos;s network switches and storage arrays.
            </p>
          </CardHeader>
          <CardContent className="p-3">
            <StackRackScene
              stacks={[stack]}
              containers={stack.containers}
              networks={stack.networkDetails}
              volumes={stack.volumeDetails}
              heightClassName="h-[520px]"
              showStandaloneToggle={false}
            />
          </CardContent>
        </Card>
      )}

      {/* Associated Containers */}
      <Card>
        <CardHeader>
          <CardTitle>Stack Containers ({stack.containers.length})</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-800 text-xs uppercase text-slate-400">
                  <th className="py-2.5 pr-4">Container</th>
                  <th className="py-2.5 pr-4">Service</th>
                  <th className="py-2.5 pr-4">Image</th>
                  <th className="py-2.5 pr-4">State</th>
                  <th className="py-2.5 pr-4">Health</th>
                  <th className="py-2.5 pr-4">Updates</th>
                  <th className="py-2.5 pr-4">CPU</th>
                  <th className="py-2.5">RAM</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {stack.containers.map((c) => {
                  const chk = updateCheck?.containers.find((u) => u.containerId === c.id);
                  return (
                    <tr key={c.id} className="hover:bg-slate-900/50">
                      <td className="py-2.5 pr-4 font-medium">
                        <Link
                          to={`/containers/${encodeURIComponent(c.id)}`}
                          className="text-sky-300 hover:underline"
                        >
                          {c.name}
                        </Link>
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-xs text-slate-300">
                        {c.composeService ?? '—'}
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-xs text-slate-400">
                        {c.image}:{c.imageTag}
                      </td>
                      <td className="py-2.5 pr-4">
                        <ContainerStateBadge state={c.state} />
                      </td>
                      <td className="py-2.5 pr-4">
                        <HealthBadge health={c.health} />
                      </td>
                      <td className="py-2.5 pr-4">
                        {chk ? (
                          <UpdateStatusBadge status={chk.status} error={chk.error} />
                        ) : (
                          <span className="text-xs text-slate-500">—</span>
                        )}
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-xs text-sky-300">
                        {formatPercent(c.stats?.cpuPercent)}
                      </td>
                      <td className="py-2.5 font-mono text-xs text-amber-300">
                        {formatBytes(c.stats?.memoryUsageBytes)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Associated Networks & Volumes */}
      <div className="grid gap-5 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Network className="h-4 w-4 text-cyan-400" />
              Stack Networks ({stack.networkDetails.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {stack.networkDetails.map((net) => (
              <Link
                key={net.id}
                to={`/networks/${encodeURIComponent(net.id)}`}
                className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 text-sm hover:border-cyan-400/50"
              >
                <span className="font-medium text-cyan-200">{net.name}</span>
                <span className="font-mono text-xs text-slate-400">
                  {net.driver} {net.subnet ? `• ${net.subnet}` : ''}
                </span>
              </Link>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <HardDrive className="h-4 w-4 text-amber-300" />
              Stack Volumes ({stack.volumeDetails.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {stack.volumeDetails.length === 0 ? (
              <p className="text-sm text-slate-500">No named volumes mounted by this stack.</p>
            ) : (
              stack.volumeDetails.map((vol) => (
                <Link
                  key={vol.name}
                  to={`/volumes/${encodeURIComponent(vol.name)}`}
                  className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 text-sm hover:border-amber-400/50"
                >
                  <span className="font-medium text-amber-200">{vol.name}</span>
                  <span className="font-mono text-xs text-slate-400">{vol.driver}</span>
                </Link>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
