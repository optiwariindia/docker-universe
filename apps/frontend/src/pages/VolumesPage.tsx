import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, HardDrive, Search, ShieldAlert, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { PruneVolumesResult, VolumeSummary } from '@docker-universe/shared';
import { formatBytes } from '@docker-universe/shared';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { useAuth } from '@/contexts/AuthContext';
import { apiRequest, ApiError } from '@/lib/api';

const PRUNE_CONFIRM_PHRASE = 'DELETE UNUSED VOLUMES';

export function VolumesPage(): React.ReactElement {
  const { isAdmin } = useAuth();
  const queryClient = useQueryClient();
  const [search, setSearch] = React.useState('');
  const [feedback, setFeedback] = React.useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Bulk unused-volume cleanup safeguard modal
  const [pruneOpen, setPruneOpen] = React.useState(false);
  const [selectedVols, setSelectedVols] = React.useState<Set<string>>(new Set());
  const [prunePhrase, setPrunePhrase] = React.useState('');

  // Single-volume deletion safeguard modal
  const [singleTarget, setSingleTarget] = React.useState<string | null>(null);
  const [singleConfirmName, setSingleConfirmName] = React.useState('');

  const volumesQuery = useQuery({
    queryKey: ['volumes'],
    queryFn: () =>
      apiRequest<{ volumes: VolumeSummary[]; autoDeleteDisabled: boolean }>('/volumes'),
  });

  const pruneMutation = useMutation({
    mutationFn: (payload: { names: string[]; confirmPhrase: string }) =>
      apiRequest<PruneVolumesResult>('/volumes/prune', {
        method: 'POST',
        body: JSON.stringify({
          confirm: true,
          confirmPhrase: payload.confirmPhrase,
          names: payload.names,
        }),
      }),
    onSuccess: (res) => {
      setPruneOpen(false);
      setPrunePhrase('');
      setSelectedVols(new Set());
      setFeedback({
        type: res.failedCount > 0 ? 'error' : 'success',
        text: res.message,
      });
      void queryClient.invalidateQueries({ queryKey: ['volumes'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
    },
    onError: (err) => {
      setPruneOpen(false);
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to clean unused volumes',
      });
    },
  });

  const deleteSingleMutation = useMutation({
    mutationFn: (payload: { name: string; confirmName: string }) =>
      apiRequest<{ ok: boolean; name: string; message: string }>(
        `/volumes/${encodeURIComponent(payload.name)}`,
        {
          method: 'DELETE',
          body: JSON.stringify({ confirm: true, confirmName: payload.confirmName }),
        },
      ),
    onSuccess: (res) => {
      setSingleTarget(null);
      setSingleConfirmName('');
      setFeedback({ type: 'success', text: res.message });
      void queryClient.invalidateQueries({ queryKey: ['volumes'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
    },
    onError: (err) => {
      setSingleTarget(null);
      setSingleConfirmName('');
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to delete volume',
      });
    },
  });

  const allVolumes = volumesQuery.data?.volumes ?? [];
  const unusedVolumes = allVolumes.filter((v) => v.associatedContainersCount === 0);

  const volumes = allVolumes.filter((v) =>
    search.trim() ? v.name.toLowerCase().includes(search.toLowerCase()) : true,
  );

  const openPruneModal = () => {
    setFeedback(null);
    setSelectedVols(new Set(unusedVolumes.map((v) => v.name)));
    setPrunePhrase('');
    setPruneOpen(true);
  };

  const toggleVolumeSelection = (name: string) => {
    setSelectedVols((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold text-white">Docker Volumes</h1>
            <Badge variant="warning">
              <ShieldAlert className="h-3 w-3" /> Auto-Prune Safeguard Active
            </Badge>
          </div>
          <p className="text-sm text-slate-400">
            Persistent storage volumes discovered from Docker Engine. Volumes are never deleted
            automatically; manual deletion requires admin role &amp; typed confirmation.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-60">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter volume name..."
              className="pl-9"
            />
          </div>
          {isAdmin && (
            <Button
              type="button"
              variant="secondary"
              disabled={unusedVolumes.length === 0 || pruneMutation.isPending}
              onClick={openPruneModal}
            >
              <Trash2 className="h-4 w-4 text-rose-400" />
              Clean Unused Volumes ({unusedVolumes.length})
            </Button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm ${
            feedback.type === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-sky-500/15 bg-slate-950/50 text-xs uppercase tracking-wider text-slate-400">
                <th className="px-4 py-3">Volume Name</th>
                <th className="px-4 py-3">Driver</th>
                <th className="px-4 py-3">Scope</th>
                <th className="px-4 py-3">Mountpoint</th>
                <th className="px-4 py-3">Attached Containers</th>
                <th className="px-4 py-3">Usage</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {volumesQuery.isLoading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-slate-400">
                    Discovering Docker volumes...
                  </td>
                </tr>
              ) : volumes.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-slate-400">
                    No volumes found.
                  </td>
                </tr>
              ) : (
                volumes.map((vol) => (
                  <tr key={vol.name} className="hover:bg-slate-900/50">
                    <td className="px-4 py-3">
                      <Link
                        to={`/volumes/${encodeURIComponent(vol.name)}`}
                        className="inline-flex items-center gap-2 font-semibold text-amber-200 hover:underline"
                      >
                        <HardDrive className="h-4 w-4 text-amber-300" />
                        {vol.name}
                      </Link>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-300">{vol.driver}</td>
                    <td className="px-4 py-3 text-xs text-slate-300">{vol.scope}</td>
                    <td className="max-w-xs truncate px-4 py-3 font-mono text-xs text-slate-400">
                      {vol.mountpoint}
                    </td>
                    <td className="px-4 py-3">
                      {vol.associatedContainerNames.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {vol.associatedContainerNames.map((name) => (
                            <Badge key={name} variant="default">
                              {name}
                            </Badge>
                          ))}
                        </div>
                      ) : (
                        <Badge variant="muted">unused</Badge>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-300">
                      {vol.usageBytes !== null ? formatBytes(vol.usageBytes) : 'N/A'}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {isAdmin && vol.associatedContainersCount === 0 ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="text-rose-300 hover:bg-rose-500/10 hover:text-rose-200"
                          onClick={() => {
                            setFeedback(null);
                            setSingleTarget(vol.name);
                            setSingleConfirmName('');
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Delete
                        </Button>
                      ) : (
                        <span className="text-xs text-slate-600">
                          {vol.associatedContainersCount > 0 ? 'In use' : '—'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Bulk Unused Volumes Cleanup Modal (Requires explicit selection + phrase) */}
      <Dialog open={pruneOpen} onOpenChange={setPruneOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-rose-500/15 text-rose-400">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <DialogTitle>Delete Unused Docker Volumes</DialogTitle>
            </div>
            <DialogDescription className="pt-2 text-rose-200/90">
              Permanent data loss warning: deleting a Docker volume cannot be undone. Only volumes
              with zero attached containers (including stopped containers) are listed below.
            </DialogDescription>
          </DialogHeader>

          <div className="mt-4 max-h-48 space-y-1.5 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
            {unusedVolumes.map((vol) => (
              <label
                key={vol.name}
                className="flex cursor-pointer items-center gap-2.5 rounded px-2 py-1.5 text-xs hover:bg-slate-900"
              >
                <input
                  type="checkbox"
                  checked={selectedVols.has(vol.name)}
                  onChange={() => toggleVolumeSelection(vol.name)}
                />
                <span className="truncate font-mono text-amber-200">{vol.name}</span>
              </label>
            ))}
          </div>

          <div className="mt-4">
            <label className="mb-1.5 block text-xs text-slate-300">
              Type <code className="font-mono font-bold text-rose-300">{PRUNE_CONFIRM_PHRASE}</code>{' '}
              to confirm deleting {selectedVols.size} selected volume(s):
            </label>
            <Input
              value={prunePhrase}
              onChange={(e) => setPrunePhrase(e.target.value)}
              placeholder={PRUNE_CONFIRM_PHRASE}
              className="font-mono text-xs"
            />
          </div>

          <div className="mt-6 flex justify-end gap-2.5">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setPruneOpen(false)}
              disabled={pruneMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={
                pruneMutation.isPending ||
                selectedVols.size === 0 ||
                prunePhrase.trim() !== PRUNE_CONFIRM_PHRASE
              }
              onClick={() =>
                pruneMutation.mutate({
                  names: Array.from(selectedVols),
                  confirmPhrase: prunePhrase.trim(),
                })
              }
            >
              <Trash2 className="h-4 w-4" />
              {pruneMutation.isPending ? 'Deleting...' : `Delete ${selectedVols.size} Volume(s)`}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Single Volume Delete Modal (Requires exact volume name) */}
      <Dialog
        open={singleTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSingleTarget(null);
            setSingleConfirmName('');
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-rose-500/15 text-rose-400">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <DialogTitle>Delete Unused Volume</DialogTitle>
            </div>
            <DialogDescription className="pt-2">
              This permanently removes all data stored in{' '}
              <span className="font-mono font-semibold text-amber-200">{singleTarget}</span>.
            </DialogDescription>
          </DialogHeader>

          <div className="mt-4">
            <label className="mb-1.5 block text-xs text-slate-300">
              Type the exact volume name to confirm:
            </label>
            <Input
              value={singleConfirmName}
              onChange={(e) => setSingleConfirmName(e.target.value)}
              placeholder={singleTarget ?? ''}
              className="font-mono text-xs"
            />
          </div>

          <div className="mt-6 flex justify-end gap-2.5">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setSingleTarget(null);
                setSingleConfirmName('');
              }}
              disabled={deleteSingleMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={
                deleteSingleMutation.isPending ||
                !singleTarget ||
                singleConfirmName.trim() !== singleTarget
              }
              onClick={() => {
                if (singleTarget) {
                  deleteSingleMutation.mutate({
                    name: singleTarget,
                    confirmName: singleConfirmName.trim(),
                  });
                }
              }}
            >
              <Trash2 className="h-4 w-4" />
              {deleteSingleMutation.isPending ? 'Deleting...' : 'Permanently Delete'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
