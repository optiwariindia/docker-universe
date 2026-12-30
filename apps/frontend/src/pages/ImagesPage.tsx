import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowUpCircle, Disc, RefreshCw, Search, Trash2 } from 'lucide-react';
import type {
  ImageSummary,
  ImageUpdateInfo,
  ImageUpdateResult,
  PruneImagesResult,
} from '@docker-universe/shared';
import { formatBytes } from '@docker-universe/shared';
import { ConfirmUpdateDialog, UpdateStatusBadge } from '@/components/updates/UpdateControls';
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

export function ImagesPage(): React.ReactElement {
  const { canManageContainers } = useAuth();
  const queryClient = useQueryClient();
  const [search, setSearch] = React.useState('');
  const [updatesByKey, setUpdatesByKey] = React.useState<Record<string, ImageUpdateInfo>>({});
  const [lastCheckedAt, setLastCheckedAt] = React.useState<string | null>(null);
  const [pendingRef, setPendingRef] = React.useState<string | null>(null);
  const [pruneOpen, setPruneOpen] = React.useState(false);
  const [danglingOnly, setDanglingOnly] = React.useState(true);
  const [feedback, setFeedback] = React.useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const pruneMutation = useMutation({
    mutationFn: (onlyDangling: boolean) =>
      apiRequest<PruneImagesResult>('/images/prune', {
        method: 'POST',
        body: JSON.stringify({ confirm: true, danglingOnly: onlyDangling }),
      }),
    onSuccess: (res) => {
      setPruneOpen(false);
      const reclaimed = res.spaceReclaimedBytes > 0 ? ` Reclaimed ${formatBytes(res.spaceReclaimedBytes)}.` : '';
      setFeedback({ type: 'success', text: `${res.message}${reclaimed}` });
      void queryClient.invalidateQueries({ queryKey: ['images'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
    },
    onError: (err) => {
      setPruneOpen(false);
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to prune unused images',
      });
    },
  });

  const imagesQuery = useQuery({
    queryKey: ['images'],
    queryFn: () => apiRequest<{ images: ImageSummary[] }>('/images'),
  });

  const checkMutation = useMutation({
    mutationFn: () =>
      apiRequest<{ updates: ImageUpdateInfo[]; checkedAt: string }>('/images/updates?force=true'),
    onSuccess: (res) => {
      const next: Record<string, ImageUpdateInfo> = {};
      for (const info of res.updates) {
        next[info.imageId] = info;
      }
      setUpdatesByKey(next);
      setLastCheckedAt(res.checkedAt);
      const outdated = res.updates.filter((u) => u.status === 'update-available').length;
      setFeedback({
        type: 'success',
        text:
          outdated > 0
            ? `${outdated} image update${outdated === 1 ? '' : 's'} available.`
            : 'Check complete — no registry updates found.',
      });
    },
    onError: (err) => {
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to check image updates',
      });
    },
  });

  const pullMutation = useMutation({
    mutationFn: (imageRef: string) =>
      apiRequest<ImageUpdateResult>('/images/update', {
        method: 'POST',
        body: JSON.stringify({ imageRef, confirm: true }),
      }),
    onSuccess: (res) => {
      setPendingRef(null);
      setFeedback({ type: 'success', text: res.message });
      void queryClient.invalidateQueries({ queryKey: ['images'] });
      void checkMutation.mutateAsync().catch(() => undefined);
    },
    onError: (err) => {
      setPendingRef(null);
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to pull updated image',
      });
    },
  });

  const images = (imagesQuery.data?.images ?? []).filter((img) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      img.repoTags.some((t) => t.toLowerCase().includes(q)) ||
      img.shortId.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Docker Images</h1>
          <p className="text-sm text-slate-400">
            Local container images discovered on the Docker host.
            {lastCheckedAt && (
              <span className="ml-2 text-xs text-slate-500">
                Last checked: {new Date(lastCheckedAt).toLocaleTimeString()}
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-60">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter tag or image ID..."
              className="pl-9"
            />
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={checkMutation.isPending}
            onClick={() => {
              setFeedback(null);
              checkMutation.mutate();
            }}
          >
            <RefreshCw className={`h-4 w-4 ${checkMutation.isPending ? 'animate-spin' : ''}`} />
            {checkMutation.isPending ? 'Checking...' : 'Check for Updates'}
          </Button>
          {canManageContainers && (
            <Button
              type="button"
              variant="secondary"
              disabled={pruneMutation.isPending}
              onClick={() => {
                setFeedback(null);
                setDanglingOnly(true);
                setPruneOpen(true);
              }}
            >
              <Trash2 className="h-4 w-4 text-rose-400" />
              Clean Unused Images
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
                <th className="px-4 py-3">Repository &amp; Tags</th>
                <th className="px-4 py-3">Image ID</th>
                <th className="px-4 py-3">Size</th>
                <th className="px-4 py-3">In Use</th>
                <th className="px-4 py-3">Update Status</th>
                <th className="px-4 py-3">Created</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {imagesQuery.isLoading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-slate-400">
                    Loading images...
                  </td>
                </tr>
              ) : (
                images.map((img) => {
                  const updateInfo = updatesByKey[img.id];
                  const primaryTag = img.repoTags.find((t) => t !== '<none>:<none>');
                  const canUpdate =
                    canManageContainers &&
                    Boolean(primaryTag) &&
                    updateInfo?.status === 'update-available';

                  return (
                    <tr key={img.id} className="hover:bg-slate-900/50">
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Disc className="h-4 w-4 shrink-0 text-amber-300" />
                          {img.repoTags.map((tag) => (
                            <span key={tag} className="font-mono text-xs text-sky-200">
                              {tag}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-400">
                        {img.shortId}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-amber-300">
                        {formatBytes(img.sizeBytes)}
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant={img.containersUsing > 0 ? 'success' : 'muted'}>
                          {img.containersUsing} container{img.containersUsing === 1 ? '' : 's'}
                        </Badge>
                      </td>
                      <td className="px-4 py-3">
                        {updateInfo ? (
                          <UpdateStatusBadge
                            status={updateInfo.status}
                            error={updateInfo.error}
                          />
                        ) : (
                          <span className="text-xs text-slate-500">Not checked</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-400">
                        {new Date(img.createdAt).toLocaleDateString()}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {canUpdate && primaryTag ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="warning"
                            disabled={pullMutation.isPending}
                            onClick={() => setPendingRef(primaryTag)}
                          >
                            <ArrowUpCircle className="h-3.5 w-3.5" />
                            Pull Update
                          </Button>
                        ) : (
                          <span className="text-xs text-slate-600">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <ConfirmUpdateDialog
        open={pendingRef !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRef(null);
        }}
        title="Pull Updated Image"
        targetLabel={pendingRef ?? ''}
        description="This will pull the latest image manifest from the registry for this tag. Running containers will keep using their current image until they are updated/recreated."
        confirmLabel="Pull Latest Image"
        isLoading={pullMutation.isPending}
        onConfirm={() => {
          if (pendingRef) pullMutation.mutate(pendingRef);
        }}
      />

      <Dialog open={pruneOpen} onOpenChange={setPruneOpen}>
        <DialogContent>
          <DialogHeader>
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-rose-500/15 text-rose-400">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <DialogTitle>Clean Unused Docker Images</DialogTitle>
            </div>
            <DialogDescription className="pt-2">
              {(() => {
                const unused = (imagesQuery.data?.images ?? []).filter(
                  (i) => i.containersUsing === 0,
                );
                const approxBytes = unused.reduce((sum, i) => sum + i.sizeBytes, 0);
                return `${unused.length} unused image(s) detected (~${formatBytes(approxBytes)} nominal size). Images referenced by any running or stopped container are never removed.`;
              })()}
            </DialogDescription>
          </DialogHeader>

          <div className="mt-4 space-y-2.5 text-sm">
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-sky-500/20 bg-slate-950/60 p-3">
              <input
                type="radio"
                name="pruneMode"
                checked={danglingOnly}
                onChange={() => setDanglingOnly(true)}
                className="mt-0.5"
              />
              <div>
                <div className="font-medium text-white">Dangling images only (Recommended)</div>
                <div className="text-xs text-slate-400">
                  Removes only untagged <code>&lt;none&gt;:&lt;none&gt;</code> layers.
                </div>
              </div>
            </label>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-amber-400/25 bg-slate-950/60 p-3">
              <input
                type="radio"
                name="pruneMode"
                checked={!danglingOnly}
                onChange={() => setDanglingOnly(false)}
                className="mt-0.5"
              />
              <div>
                <div className="font-medium text-amber-200">
                  All unused images (including tagged)
                </div>
                <div className="text-xs text-slate-400">
                  Removes every image not referenced by any container (may require re-pulling later).
                </div>
              </div>
            </label>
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
              disabled={pruneMutation.isPending}
              onClick={() => pruneMutation.mutate(danglingOnly)}
            >
              <Trash2 className="h-4 w-4" />
              {pruneMutation.isPending ? 'Cleaning...' : 'Confirm Cleanup'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
