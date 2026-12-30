import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Copy,
  Edit2,
  KeyRound,
  Plus,
  Power,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type { OidcProviderConfig, UserRole } from '@docker-universe/shared';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { ApiError, apiRequest } from '@/lib/api';

interface OidcProvidersResponse {
  providers: OidcProviderConfig[];
  authSettings: {
    disableLocalLogin: boolean;
  };
}

interface DiscoveryTestResponse {
  ok: boolean;
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  hasUserinfo: boolean;
  jwksUri: string;
}

interface ProviderFormState {
  slug: string;
  name: string;
  enabled: boolean;
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string;
  autoProvision: boolean;
  defaultRole: UserRole;
  groupsClaim: string;
  adminGroup: string;
  operatorGroup: string;
}

const EMPTY_FORM: ProviderFormState = {
  slug: '',
  name: '',
  enabled: true,
  issuerUrl: '',
  clientId: '',
  clientSecret: '',
  redirectUri: '',
  scopes: 'openid profile email',
  autoProvision: true,
  defaultRole: 'viewer',
  groupsClaim: 'groups',
  adminGroup: '',
  operatorGroup: '',
};

function getCallbackPreview(slug: string): string {
  const safeSlug = slug.trim().toLowerCase() || '<slug>';
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://your-domain';
  return `${origin}/api/v1/auth/oidc/${safeSlug}/callback`;
}

export function OidcProvidersSection(): React.ReactElement {
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = React.useState(false);
  const [editingSlug, setEditingSlug] = React.useState<string | null>(null);
  const [form, setForm] = React.useState<ProviderFormState>(EMPTY_FORM);
  const [feedback, setFeedback] = React.useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [testingSlug, setTestingSlug] = React.useState<string | null>(null);
  const [copiedSlug, setCopiedSlug] = React.useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<OidcProviderConfig | null>(null);

  const providersQuery = useQuery({
    queryKey: ['oidc-providers'],
    queryFn: () => apiRequest<OidcProvidersResponse>('/auth/oidc/providers'),
  });

  const providers = providersQuery.data?.providers ?? [];
  const disableLocalLogin = providersQuery.data?.authSettings?.disableLocalLogin ?? false;
  const enabledCount = providers.filter((p) => p.enabled).length;

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['oidc-providers'] });
  };

  const saveMutation = useMutation({
    mutationFn: async (state: ProviderFormState) => {
      if (editingSlug) {
        const payload: Record<string, unknown> = {
          name: state.name.trim(),
          enabled: state.enabled,
          issuerUrl: state.issuerUrl.trim(),
          clientId: state.clientId.trim(),
          redirectUri: state.redirectUri.trim(),
          scopes: state.scopes.trim(),
          autoProvision: state.autoProvision,
          defaultRole: state.defaultRole,
          groupsClaim: state.groupsClaim.trim(),
          adminGroup: state.adminGroup.trim(),
          operatorGroup: state.operatorGroup.trim(),
        };
        if (state.clientSecret.trim()) {
          payload.clientSecret = state.clientSecret;
        }
        return apiRequest<{ provider: OidcProviderConfig; localLoginReenabled: boolean }>(
          `/auth/oidc/providers/${encodeURIComponent(editingSlug)}`,
          { method: 'PATCH', body: JSON.stringify(payload) },
        );
      }

      return apiRequest<{ provider: OidcProviderConfig }>('/auth/oidc/providers', {
        method: 'POST',
        body: JSON.stringify({
          slug: state.slug.trim().toLowerCase(),
          name: state.name.trim(),
          enabled: state.enabled,
          issuerUrl: state.issuerUrl.trim(),
          clientId: state.clientId.trim(),
          clientSecret: state.clientSecret,
          redirectUri: state.redirectUri.trim(),
          scopes: state.scopes.trim(),
          autoProvision: state.autoProvision,
          defaultRole: state.defaultRole,
          groupsClaim: state.groupsClaim.trim(),
          adminGroup: state.adminGroup.trim(),
          operatorGroup: state.operatorGroup.trim(),
        }),
      });
    },
    onSuccess: (res) => {
      setModalOpen(false);
      setEditingSlug(null);
      setFormError(null);
      setForm(EMPTY_FORM);
      const reenabled =
        'localLoginReenabled' in res && res.localLoginReenabled
          ? ' Local password login was automatically re-enabled because no providers remain active.'
          : '';
      setFeedback({
        type: 'success',
        text: `Saved OIDC provider '${res.provider.name}' — active immediately with no restart.${reenabled}`,
      });
      invalidate();
    },
    onError: (err) => {
      setFormError(err instanceof ApiError ? err.message : 'Failed to save OIDC provider');
    },
  });

  const toggleEnabledMutation = useMutation({
    mutationFn: (provider: OidcProviderConfig) =>
      apiRequest<{ provider: OidcProviderConfig; localLoginReenabled: boolean }>(
        `/auth/oidc/providers/${encodeURIComponent(provider.slug)}`,
        { method: 'PATCH', body: JSON.stringify({ enabled: !provider.enabled }) },
      ),
    onSuccess: (res) => {
      const status = res.provider.enabled ? 'enabled' : 'disabled';
      const reenabled = res.localLoginReenabled
        ? ' Local login was automatically re-enabled.'
        : '';
      setFeedback({
        type: 'success',
        text: `Provider '${res.provider.name}' ${status}.${reenabled}`,
      });
      invalidate();
    },
    onError: (err) => {
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to update provider status',
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (slug: string) =>
      apiRequest<{ deleted: boolean; slug: string; localLoginReenabled: boolean }>(
        `/auth/oidc/providers/${encodeURIComponent(slug)}`,
        { method: 'DELETE' },
      ),
    onSuccess: (res) => {
      setDeleteTarget(null);
      const reenabled = res.localLoginReenabled
        ? ' Local password login was automatically re-enabled.'
        : '';
      setFeedback({
        type: 'success',
        text: `Removed provider '${res.slug}'.${reenabled}`,
      });
      invalidate();
    },
    onError: (err) => {
      setDeleteTarget(null);
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to delete provider',
      });
    },
  });

  const authSettingsMutation = useMutation({
    mutationFn: (nextDisableLocal: boolean) =>
      apiRequest<{ disableLocalLogin: boolean }>('/auth/settings', {
        method: 'PATCH',
        body: JSON.stringify({ disableLocalLogin: nextDisableLocal }),
      }),
    onSuccess: (res) => {
      setFeedback({
        type: 'success',
        text: res.disableLocalLogin
          ? 'Local password login disabled (SSO-only mode active).'
          : 'Local password login re-enabled.',
      });
      invalidate();
    },
    onError: (err) => {
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to update auth setting',
      });
    },
  });

  const handleTest = async (slug: string) => {
    setTestingSlug(slug);
    setFeedback(null);
    try {
      const res = await apiRequest<DiscoveryTestResponse>(
        `/auth/oidc/providers/${encodeURIComponent(slug)}/test`,
        { method: 'POST' },
      );
      setFeedback({
        type: 'success',
        text: `Discovery succeeded for '${slug}' (issuer: ${res.issuer}${res.hasUserinfo ? ', userinfo available' : ''}).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : `Discovery test failed for '${slug}'.`,
      });
    } finally {
      setTestingSlug(null);
    }
  };

  const handleCopyCallback = async (provider: OidcProviderConfig) => {
    const uri = provider.redirectUri || getCallbackPreview(provider.slug);
    try {
      await navigator.clipboard.writeText(uri);
      setCopiedSlug(provider.slug);
      window.setTimeout(() => setCopiedSlug(null), 1800);
    } catch {
      // Ignore clipboard failure in insecure contexts
    }
  };

  const openCreateModal = () => {
    setEditingSlug(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (provider: OidcProviderConfig) => {
    setEditingSlug(provider.slug);
    setForm({
      slug: provider.slug,
      name: provider.name,
      enabled: provider.enabled,
      issuerUrl: provider.issuerUrl,
      clientId: provider.clientId,
      clientSecret: '',
      redirectUri: provider.redirectUri,
      scopes: provider.scopes,
      autoProvision: provider.autoProvision,
      defaultRole: provider.defaultRole,
      groupsClaim: provider.groupsClaim,
      adminGroup: provider.adminGroup,
      operatorGroup: provider.operatorGroup,
    });
    setFormError(null);
    setModalOpen(true);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!editingSlug && !form.clientSecret.trim()) {
      setFormError('Client secret is required when creating a new provider.');
      return;
    }
    saveMutation.mutate(form);
  };

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-sky-400" />
            OIDC / SSO Identity Providers
          </CardTitle>
          <p className="mt-1 text-xs text-slate-400">
            Configure multiple OpenID Connect providers (Authentik, Keycloak, Google, Entra ID,
            GitHub/Dex, etc.). Changes apply immediately with zero restart; client secrets are
            encrypted at rest with AES-256-GCM.
          </p>
        </div>
        <Button type="button" size="sm" onClick={openCreateModal}>
          <Plus className="h-4 w-4" />
          Add Provider
        </Button>
      </CardHeader>

      <CardContent className="space-y-4">
        {feedback && (
          <div
            className={
              feedback.type === 'success'
                ? 'flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300'
                : 'rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300'
            }
          >
            {feedback.type === 'success' && <CheckCircle2 className="h-4 w-4 shrink-0" />}
            <span>{feedback.text}</span>
          </div>
        )}

        {/* SSO-only mode toggle */}
        <div className="flex flex-col gap-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="text-sm font-medium text-white">Disable Local Password Login (SSO-only)</div>
            <p className="text-xs text-slate-400">
              {enabledCount === 0
                ? 'Enable at least one OIDC provider before turning on SSO-only mode.'
                : 'When enabled, only SSO buttons are shown on the login screen.'}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant={disableLocalLogin ? 'warning' : 'outline'}
            disabled={
              authSettingsMutation.isPending || (!disableLocalLogin && enabledCount === 0)
            }
            onClick={() => authSettingsMutation.mutate(!disableLocalLogin)}
          >
            <Power className="h-3.5 w-3.5" />
            {disableLocalLogin ? 'SSO-Only Active (Re-enable Local)' : 'Enable SSO-Only Mode'}
          </Button>
        </div>

        {/* Provider list */}
        {providersQuery.isLoading ? (
          <p className="py-4 text-center text-sm text-slate-500">Loading OIDC providers...</p>
        ) : providers.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 py-8 text-center">
            <p className="text-sm text-slate-400">No OIDC providers configured yet.</p>
            <p className="mt-1 text-xs text-slate-500">
              Click <span className="text-sky-300">Add Provider</span> to connect your first identity
              provider without editing <code className="font-mono">.env</code> or restarting.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {providers.map((provider) => {
              const callbackUrl = provider.redirectUri || getCallbackPreview(provider.slug);
              return (
                <div
                  key={provider.slug}
                  className="rounded-lg border border-slate-800 bg-slate-950/60 p-4"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-white">{provider.name}</span>
                        <code className="rounded bg-slate-800/80 px-1.5 py-0.5 font-mono text-[11px] text-slate-300">
                          {provider.slug}
                        </code>
                        <Badge variant={provider.enabled ? 'success' : 'muted'}>
                          {provider.enabled ? 'Enabled' : 'Disabled'}
                        </Badge>
                        <Badge variant="default">default: {provider.defaultRole}</Badge>
                        {provider.autoProvision && (
                          <Badge variant="muted">auto-provision</Badge>
                        )}
                      </div>

                      <div className="truncate font-mono text-xs text-slate-400">
                        Issuer: {provider.issuerUrl}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-sky-300/90">
                        <span className="text-slate-500">Callback:</span>
                        <span className="break-all">{callbackUrl}</span>
                        <button
                          type="button"
                          onClick={() => void handleCopyCallback(provider)}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                          title="Copy callback URL"
                        >
                          <Copy className="h-3 w-3" />
                          {copiedSlug === provider.slug ? 'Copied' : 'Copy'}
                        </button>
                      </div>

                      {(provider.adminGroup || provider.operatorGroup) && (
                        <div className="flex flex-wrap gap-3 text-[11px] text-slate-400">
                          <span>Claim: <code className="font-mono text-slate-300">{provider.groupsClaim}</code></span>
                          {provider.adminGroup && (
                            <span>Admin group: <code className="font-mono text-amber-300">{provider.adminGroup}</code></span>
                          )}
                          {provider.operatorGroup && (
                            <span>Operator group: <code className="font-mono text-sky-300">{provider.operatorGroup}</code></span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={testingSlug === provider.slug}
                        onClick={() => void handleTest(provider.slug)}
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${testingSlug === provider.slug ? 'animate-spin' : ''}`}
                        />
                        Test
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={toggleEnabledMutation.isPending}
                        onClick={() => toggleEnabledMutation.mutate(provider)}
                      >
                        <Power className="h-3.5 w-3.5" />
                        {provider.enabled ? 'Disable' : 'Enable'}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => openEditModal(provider)}
                      >
                        <Edit2 className="h-3.5 w-3.5" />
                        Edit
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        onClick={() => setDeleteTarget(provider)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>

      {/* Add / Edit Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-700/80 bg-[#0b1224] p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-lg font-semibold text-white">
                {editingSlug ? `Edit OIDC Provider (${editingSlug})` : 'Add OIDC Provider'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="mt-4 space-y-4">
              {formError && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {formError}
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-slate-300">Display Name *</label>
                  <Input
                    required
                    minLength={2}
                    maxLength={48}
                    placeholder="Authentik"
                    value={form.name}
                    onChange={(e) => setForm((s) => ({ ...s, name: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-300">Slug (URL identifier) *</label>
                  <Input
                    required
                    disabled={Boolean(editingSlug)}
                    pattern="[a-z0-9][a-z0-9-]*"
                    minLength={2}
                    maxLength={32}
                    placeholder="authentik"
                    className="font-mono text-xs"
                    value={form.slug}
                    onChange={(e) =>
                      setForm((s) => ({ ...s, slug: e.target.value.toLowerCase() }))
                    }
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs text-slate-300">Issuer URL *</label>
                <Input
                  required
                  type="url"
                  placeholder="https://auth.example.com/application/o/docker-universe/"
                  className="font-mono text-xs"
                  value={form.issuerUrl}
                  onChange={(e) => setForm((s) => ({ ...s, issuerUrl: e.target.value }))}
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-slate-300">Client ID *</label>
                  <Input
                    required
                    className="font-mono text-xs"
                    value={form.clientId}
                    onChange={(e) => setForm((s) => ({ ...s, clientId: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    Client Secret {editingSlug ? '(leave blank to keep current)' : '*'}
                  </label>
                  <Input
                    type="password"
                    required={!editingSlug}
                    placeholder={editingSlug ? '•••••••• (unchanged)' : 'Enter client secret'}
                    className="font-mono text-xs"
                    value={form.clientSecret}
                    onChange={(e) => setForm((s) => ({ ...s, clientSecret: e.target.value }))}
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs text-slate-300">
                  Redirect URI Override (optional — auto-detected if blank)
                </label>
                <Input
                  placeholder={getCallbackPreview(editingSlug ?? form.slug)}
                  className="font-mono text-xs"
                  value={form.redirectUri}
                  onChange={(e) => setForm((s) => ({ ...s, redirectUri: e.target.value }))}
                />
                <p className="mt-1 font-mono text-[11px] text-slate-500">
                  Register this callback URL in your IdP: {form.redirectUri.trim() || getCallbackPreview(editingSlug ?? form.slug)}
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-slate-300">Scopes</label>
                  <Input
                    className="font-mono text-xs"
                    value={form.scopes}
                    onChange={(e) => setForm((s) => ({ ...s, scopes: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-300">Default Role</label>
                  <select
                    value={form.defaultRole}
                    onChange={(e) =>
                      setForm((s) => ({ ...s, defaultRole: e.target.value as UserRole }))
                    }
                    className="flex h-9 w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3 text-sm text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                  >
                    <option value="viewer">viewer</option>
                    <option value="operator">operator</option>
                    <option value="admin">admin</option>
                  </select>
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs text-slate-300">Groups Claim</label>
                  <Input
                    className="font-mono text-xs"
                    value={form.groupsClaim}
                    onChange={(e) => setForm((s) => ({ ...s, groupsClaim: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-300">Admin Group</label>
                  <Input
                    placeholder="docker-admins"
                    className="font-mono text-xs"
                    value={form.adminGroup}
                    onChange={(e) => setForm((s) => ({ ...s, adminGroup: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-300">Operator Group</label>
                  <Input
                    placeholder="docker-operators"
                    className="font-mono text-xs"
                    value={form.operatorGroup}
                    onChange={(e) => setForm((s) => ({ ...s, operatorGroup: e.target.value }))}
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-6 pt-1 text-xs text-slate-300">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.enabled}
                    onChange={(e) => setForm((s) => ({ ...s, enabled: e.target.checked }))}
                    className="h-4 w-4 rounded border-slate-700 bg-slate-900 accent-sky-500"
                  />
                  Provider enabled
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.autoProvision}
                    onChange={(e) =>
                      setForm((s) => ({ ...s, autoProvision: e.target.checked }))
                    }
                    className="h-4 w-4 rounded border-slate-700 bg-slate-900 accent-sky-500"
                  />
                  Auto-provision new users on first SSO login
                </label>
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-800 pt-4">
                <Button type="button" variant="ghost" onClick={() => setModalOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={saveMutation.isPending}>
                  {saveMutation.isPending
                    ? 'Saving...'
                    : editingSlug
                      ? 'Save Changes'
                      : 'Add Provider'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-xl border border-rose-500/40 bg-[#0b1224] p-6 shadow-2xl">
            <h3 className="text-base font-semibold text-white">Delete OIDC Provider?</h3>
            <p className="mt-2 text-sm text-slate-300">
              Remove <span className="font-semibold text-white">{deleteTarget.name}</span> (
              <code className="font-mono text-xs text-sky-300">{deleteTarget.slug}</code>)? Users
              will no longer be able to sign in through this provider. If this is the last active
              provider, local password login will be re-enabled automatically.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setDeleteTarget(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate(deleteTarget.slug)}
              >
                {deleteMutation.isPending ? 'Deleting...' : 'Delete Provider'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}
