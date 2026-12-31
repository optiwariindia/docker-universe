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
  Server,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type { HostConfigItem, HostConnectionMode } from '@docker-universe/shared';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { useAuth } from '@/contexts/AuthContext';
import { ApiError, apiRequest } from '@/lib/api';

interface HostTestResponse {
  ok: boolean;
  hostId: string;
  name: string;
  dockerVersion: string;
  apiVersion: string;
  os: string;
  architecture: string;
  totalContainers: number;
  runningContainers: number;
  error?: string;
}

interface HostFormState {
  hostId: string;
  name: string;
  mode: HostConnectionMode;
  endpoint: string;
  readOnly: boolean;
  isEnabled: boolean;
  isDefault: boolean;
  description: string;
  tlsCaPem: string;
  tlsCertPem: string;
  tlsKeyPem: string;
  agentKey: string;
}

interface AgentSetupInfo {
  host: HostConfigItem;
  agentKey: string;
}

const EMPTY_FORM: HostFormState = {
  hostId: '',
  name: '',
  mode: 'agent-tunnel',
  endpoint: '',
  readOnly: true,
  isEnabled: true,
  isDefault: false,
  description: '',
  tlsCaPem: '',
  tlsCertPem: '',
  tlsKeyPem: '',
  agentKey: '',
};

function buildAgentDockerRunSnippet(host: HostConfigItem, agentKey: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://universe.example.com';
  const sockMount = host.readOnly
    ? '-v /var/run/docker.sock:/var/run/docker.sock:ro'
    : '-v /var/run/docker.sock:/var/run/docker.sock';

  if (host.mode === 'agent-direct') {
    return [
      'docker run -d --name docker-universe-agent --restart unless-stopped \\',
      '  -p 9443:9443 \\',
      `  ${sockMount} \\`,
      '  -v /proc:/host/proc:ro \\',
      '  -e AGENT_MODE=direct \\',
      `  -e AGENT_HOST_ID=${host.id} \\`,
      `  -e AGENT_NAME="${host.name}" \\`,
      `  -e AGENT_KEY="${agentKey}" \\`,
      `  -e AGENT_READ_ONLY=${String(host.readOnly)} \\`,
      '  -e HOST_PROC_PATH=/host/proc \\',
      '  optiwariindia/docker-universe-agent:latest',
    ].join('\n');
  }

  return [
    'docker run -d --name docker-universe-agent --restart unless-stopped \\',
    `  ${sockMount} \\`,
    '  -v /proc:/host/proc:ro \\',
    '  -e AGENT_MODE=tunnel \\',
    `  -e AGENT_SERVER_URL=${origin} \\`,
    `  -e AGENT_HOST_ID=${host.id} \\`,
    `  -e AGENT_NAME="${host.name}" \\`,
    `  -e AGENT_KEY="${agentKey}" \\`,
    `  -e AGENT_READ_ONLY=${String(host.readOnly)} \\`,
    '  -e HOST_PROC_PATH=/host/proc \\',
    '  optiwariindia/docker-universe-agent:latest',
  ].join('\n');
}

function buildAgentComposeSnippet(host: HostConfigItem, agentKey: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://universe.example.com';
  const sockMount = host.readOnly
    ? '/var/run/docker.sock:/var/run/docker.sock:ro'
    : '/var/run/docker.sock:/var/run/docker.sock';

  const modeLines =
    host.mode === 'agent-direct'
      ? ['      AGENT_MODE: direct', '      AGENT_PORT: "9443"']
      : ['      AGENT_MODE: tunnel', `      AGENT_SERVER_URL: ${origin}`];

  const portsBlock = host.mode === 'agent-direct' ? ['    ports:', '      - "9443:9443"'] : [];

  return [
    'services:',
    '  docker-universe-agent:',
    '    image: optiwariindia/docker-universe-agent:latest',
    '    container_name: docker-universe-agent',
    '    restart: unless-stopped',
    ...portsBlock,
    '    environment:',
    ...modeLines,
    `      AGENT_HOST_ID: ${host.id}`,
    `      AGENT_NAME: "${host.name}"`,
    `      AGENT_KEY: "${agentKey}"`,
    `      AGENT_READ_ONLY: "${String(host.readOnly)}"`,
    '      HOST_PROC_PATH: /host/proc',
    '    volumes:',
    `      - ${sockMount}`,
    '      - /proc:/host/proc:ro',
  ].join('\n');
}

export function DockerHostsSection(): React.ReactElement {
  const { isAdmin } = useAuth();
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = React.useState(false);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [form, setForm] = React.useState<HostFormState>(EMPTY_FORM);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [feedback, setFeedback] = React.useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [testingId, setTestingId] = React.useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<HostConfigItem | null>(null);
  const [agentSetup, setAgentSetup] = React.useState<AgentSetupInfo | null>(null);
  const [copiedField, setCopiedField] = React.useState<string | null>(null);

  const hostsQuery = useQuery({
    queryKey: ['host-configs'],
    queryFn: () => apiRequest<{ hosts: HostConfigItem[] }>('/host-configs'),
    refetchInterval: 10_000,
  });

  const hosts = hostsQuery.data?.hosts ?? [];

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['host-configs'] });
    void queryClient.invalidateQueries({ queryKey: ['hosts'] });
  };

  const copyText = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(label);
      window.setTimeout(() => setCopiedField(null), 1800);
    } catch {
      // Ignore clipboard failure in insecure contexts
    }
  };

  const saveMutation = useMutation({
    mutationFn: async (
      state: HostFormState,
    ): Promise<{ host: HostConfigItem; generatedAgentKey?: string }> => {
      const isAgent = state.mode === 'agent-direct' || state.mode === 'agent-tunnel';
      if (editingId) {
        const payload: Record<string, unknown> = {
          name: state.name.trim(),
          mode: state.mode,
          endpoint: state.endpoint.trim(),
          readOnly: state.readOnly,
          isEnabled: state.isEnabled,
          isDefault: state.isDefault,
          description: state.description.trim(),
        };
        if (state.mode === 'tcp-tls') {
          if (state.tlsCaPem.trim()) payload.tlsCaPem = state.tlsCaPem.trim();
          if (state.tlsCertPem.trim()) payload.tlsCertPem = state.tlsCertPem.trim();
          if (state.tlsKeyPem.trim()) payload.tlsKeyPem = state.tlsKeyPem.trim();
        }
        if (isAgent && state.agentKey.trim()) {
          payload.agentKey = state.agentKey.trim();
        }
        return apiRequest<{ host: HostConfigItem }>(
          `/host-configs/${encodeURIComponent(editingId)}`,
          { method: 'PATCH', body: JSON.stringify(payload) },
        );
      }

      const payload: Record<string, unknown> = {
        name: state.name.trim(),
        mode: state.mode,
        endpoint: state.endpoint.trim(),
        readOnly: state.readOnly,
        isEnabled: state.isEnabled,
        isDefault: state.isDefault,
        description: state.description.trim(),
      };
      if (state.hostId.trim()) payload.hostId = state.hostId.trim().toLowerCase();
      if (state.mode === 'tcp-tls') {
        if (state.tlsCaPem.trim()) payload.tlsCaPem = state.tlsCaPem.trim();
        if (state.tlsCertPem.trim()) payload.tlsCertPem = state.tlsCertPem.trim();
        if (state.tlsKeyPem.trim()) payload.tlsKeyPem = state.tlsKeyPem.trim();
      }
      if (isAgent && state.agentKey.trim()) {
        payload.agentKey = state.agentKey.trim();
      }
      return apiRequest<{ host: HostConfigItem; generatedAgentKey?: string }>('/host-configs', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: (res) => {
      setModalOpen(false);
      setEditingId(null);
      setForm(EMPTY_FORM);
      setFormError(null);
      if (res.generatedAgentKey) {
        setAgentSetup({ host: res.host, agentKey: res.generatedAgentKey });
      }
      setFeedback({
        type: 'success',
        text: `Saved Docker host '${res.host.name}' (${res.host.id}) — active immediately with zero restart.`,
      });
      invalidate();
    },
    onError: (err) => {
      setFormError(err instanceof ApiError ? err.message : 'Failed to save Docker host');
    },
  });

  const rotateKeyMutation = useMutation({
    mutationFn: (hostId: string) =>
      apiRequest<{ host: HostConfigItem; generatedAgentKey: string }>(
        `/host-configs/${encodeURIComponent(hostId)}/rotate-key`,
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      setAgentSetup({ host: res.host, agentKey: res.generatedAgentKey });
      setFeedback({
        type: 'success',
        text: `Rotated shared key for '${res.host.name}'. Update the agent container with the new key shown in the setup dialog.`,
      });
      invalidate();
    },
    onError: (err) => {
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to rotate agent shared key',
      });
    },
  });

  const toggleMutation = useMutation({
    mutationFn: (host: HostConfigItem) =>
      apiRequest<{ host: HostConfigItem }>(`/host-configs/${encodeURIComponent(host.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ isEnabled: !host.isEnabled }),
      }),
    onSuccess: (res) => {
      setFeedback({
        type: 'success',
        text: `Host '${res.host.name}' ${res.host.isEnabled ? 'enabled' : 'disabled'}.`,
      });
      invalidate();
    },
    onError: (err) => {
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to update host status',
      });
    },
  });

  const setDefaultMutation = useMutation({
    mutationFn: (host: HostConfigItem) =>
      apiRequest<{ host: HostConfigItem }>(`/host-configs/${encodeURIComponent(host.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ isDefault: true, isEnabled: true }),
      }),
    onSuccess: (res) => {
      setFeedback({
        type: 'success',
        text: `'${res.host.name}' is now the default Docker host.`,
      });
      invalidate();
    },
    onError: (err) => {
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to set default host',
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (hostId: string) =>
      apiRequest<{ deleted: boolean; id: string }>(
        `/host-configs/${encodeURIComponent(hostId)}`,
        { method: 'DELETE' },
      ),
    onSuccess: (res) => {
      setDeleteTarget(null);
      setFeedback({
        type: 'success',
        text: `Removed Docker host '${res.id}'.`,
      });
      invalidate();
    },
    onError: (err) => {
      setDeleteTarget(null);
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to delete Docker host',
      });
    },
  });

  const handleTest = async (hostId: string) => {
    setTestingId(hostId);
    setFeedback(null);
    try {
      const res = await apiRequest<HostTestResponse>(
        `/host-configs/${encodeURIComponent(hostId)}/test`,
        { method: 'POST' },
      );
      if (res.ok) {
        setFeedback({
          type: 'success',
          text: `Connected to '${res.name}' — Docker ${res.dockerVersion} (${res.os}/${res.architecture}), ${res.runningContainers}/${res.totalContainers} containers running.`,
        });
      } else {
        setFeedback({
          type: 'error',
          text: `Unable to reach '${res.name}': ${res.error || 'connection failed'}`,
        });
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : `Connection test failed for '${hostId}'`,
      });
    } finally {
      setTestingId(null);
    }
  };

  const openCreateModal = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (host: HostConfigItem) => {
    setEditingId(host.id);
    setForm({
      hostId: host.id,
      name: host.name,
      mode: host.mode,
      endpoint: host.endpoint,
      readOnly: host.readOnly,
      isEnabled: host.isEnabled,
      isDefault: host.isDefault,
      description: host.description ?? '',
      tlsCaPem: '',
      tlsCertPem: '',
      tlsKeyPem: '',
      agentKey: '',
    });
    setFormError(null);
    setModalOpen(true);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    saveMutation.mutate(form);
  };

  const isAgentMode = form.mode === 'agent-direct' || form.mode === 'agent-tunnel';

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle className="flex items-center gap-2">
            <Server className="h-4 w-4 text-sky-400" />
            Configured Docker Hosts
          </CardTitle>
          <p className="mt-1 text-xs text-slate-400">
            Connect remote servers using the <code className="font-mono">Docker Universe Agent</code>{' '}
            (<strong>Reverse Tunnel</strong> for hosts behind NAT/proxy, or{' '}
            <strong>Direct Pull</strong> over private networks),{' '}
            <code className="font-mono">docker-socket-proxy</code>, or mutual TLS.
          </p>
        </div>
        {isAdmin && (
          <Button type="button" size="sm" onClick={openCreateModal}>
            <Plus className="h-4 w-4" />
            Add Server
          </Button>
        )}
      </CardHeader>

      <CardContent className="space-y-3">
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

        {hosts.length === 0 ? (
          <p className="text-sm text-slate-500">
            Using environment-configured Docker connection.
          </p>
        ) : (
          <div className="space-y-2.5">
            {hosts.map((host) => {
              const hostIsAgent = host.mode === 'agent-direct' || host.mode === 'agent-tunnel';
              return (
                <div
                  key={host.id}
                  className="rounded-lg border border-slate-800 bg-slate-950/60 p-3.5 text-sm"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-white">{host.name}</span>
                        <code className="rounded bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                          {host.id}
                        </code>
                        <Badge variant="default">{host.mode}</Badge>
                        {host.mode === 'agent-tunnel' && (
                          <Badge variant={host.tunnelConnected ? 'success' : 'warning'}>
                            {host.tunnelConnected ? 'tunnel online' : 'waiting for agent'}
                          </Badge>
                        )}
                        {host.isDefault && <Badge variant="success">default</Badge>}
                        {!host.isEnabled && <Badge variant="muted">disabled</Badge>}
                        {host.readOnly && <Badge variant="warning">read-only</Badge>}
                        {host.hasAgentKey && <Badge variant="muted">shared key</Badge>}
                        {host.hasTlsCerts && <Badge variant="muted">mTLS certs</Badge>}
                      </div>
                      <div className="mt-1 truncate font-mono text-xs text-slate-400">
                        {host.endpoint}
                      </div>
                      {host.description && (
                        <div className="mt-0.5 text-xs text-slate-500">{host.description}</div>
                      )}
                    </div>

                    {isAdmin && (
                      <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={testingId === host.id}
                          onClick={() => void handleTest(host.id)}
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${testingId === host.id ? 'animate-spin' : ''}`}
                          />
                          Test
                        </Button>
                        {hostIsAgent && (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            title="Rotate agent shared key"
                            disabled={rotateKeyMutation.isPending}
                            onClick={() => rotateKeyMutation.mutate(host.id)}
                          >
                            <KeyRound className="h-3.5 w-3.5" />
                            Key
                          </Button>
                        )}
                        {!host.isDefault && (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            title="Set as default host"
                            disabled={setDefaultMutation.isPending}
                            onClick={() => setDefaultMutation.mutate(host)}
                          >
                            <Star className="h-3.5 w-3.5" />
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          title={host.isEnabled ? 'Disable host' : 'Enable host'}
                          disabled={toggleMutation.isPending}
                          onClick={() => toggleMutation.mutate(host)}
                        >
                          <Power className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={() => openEditModal(host)}
                        >
                          <Edit2 className="h-3.5 w-3.5" />
                        </Button>
                        {host.id !== 'local-docker' && (
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            onClick={() => setDeleteTarget(host)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="rounded-lg border border-sky-500/20 bg-sky-500/5 p-3 text-[11px] text-slate-400">
          <span className="font-semibold text-sky-300">Agent modes:</span> Use{' '}
          <code className="font-mono text-slate-300">agent-tunnel</code> when the remote server is
          behind NAT/firewall (outbound WebSocket to this server, zero open ports on remote host).
          Use <code className="font-mono text-slate-300">agent-direct</code> when the remote agent
          is reachable from this backend over a private network/VPN. Both modes collect real remote
          OS metrics (<code className="font-mono">/proc</code>) and use AES-256-GCM encrypted shared
          keys.
        </div>
      </CardContent>

      {/* Add / Edit Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl border border-slate-700/80 bg-[#0b1224] p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-lg font-semibold text-white">
                {editingId ? `Edit Docker Host (${editingId})` : 'Add Remote Docker Server'}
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
                    maxLength={64}
                    placeholder="Edge Node 1"
                    value={form.name}
                    onChange={(e) => setForm((s) => ({ ...s, name: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    Host ID {editingId ? '(locked)' : '(optional slug)'}
                  </label>
                  <Input
                    disabled={Boolean(editingId)}
                    pattern="[a-z0-9][a-z0-9-]*"
                    minLength={2}
                    maxLength={48}
                    placeholder="edge-node-1"
                    className="font-mono text-xs"
                    value={form.hostId}
                    onChange={(e) =>
                      setForm((s) => ({ ...s, hostId: e.target.value.toLowerCase() }))
                    }
                  />
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs text-slate-300">Connection Mode *</label>
                  <select
                    value={form.mode}
                    onChange={(e) => {
                      const nextMode = e.target.value as HostConnectionMode;
                      setForm((s) => ({
                        ...s,
                        mode: nextMode,
                        endpoint:
                          nextMode === 'agent-tunnel'
                            ? ''
                            : s.endpoint.startsWith('agent-tunnel://')
                              ? ''
                              : s.endpoint,
                      }));
                    }}
                    className="flex h-9 w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3 text-sm text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                  >
                    <option value="agent-tunnel">agent-tunnel (NAT/reverse)</option>
                    <option value="agent-direct">agent-direct (pull + key)</option>
                    <option value="proxy">proxy (socket-proxy)</option>
                    <option value="tcp-tls">tcp-tls (mTLS)</option>
                    <option value="socket">socket (Unix)</option>
                    <option value="mock">mock (demo)</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs text-slate-300">
                    {form.mode === 'agent-tunnel' ? 'Endpoint (auto-assigned)' : 'Endpoint *'}
                  </label>
                  <Input
                    required={form.mode !== 'agent-tunnel'}
                    disabled={form.mode === 'agent-tunnel'}
                    placeholder={
                      form.mode === 'agent-tunnel'
                        ? 'Agent connects outbound to /agent'
                        : form.mode === 'agent-direct'
                          ? 'http://10.0.0.12:9443'
                          : form.mode === 'socket'
                            ? '/var/run/docker.sock'
                            : form.mode === 'tcp-tls'
                              ? 'tcp://10.0.0.12:2376'
                              : 'tcp://10.0.0.12:2375'
                    }
                    className="font-mono text-xs"
                    value={form.endpoint}
                    onChange={(e) => setForm((s) => ({ ...s, endpoint: e.target.value }))}
                  />
                </div>
              </div>

              {isAgentMode && (
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    Shared Key{' '}
                    {editingId
                      ? '(leave blank to keep current key)'
                      : '(leave blank to auto-generate a secure key)'}
                  </label>
                  <Input
                    type="password"
                    placeholder={editingId ? '•••••••• (unchanged)' : 'Auto-generated if blank'}
                    className="font-mono text-xs"
                    value={form.agentKey}
                    onChange={(e) => setForm((s) => ({ ...s, agentKey: e.target.value }))}
                  />
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs text-slate-300">Description (optional)</label>
                <Input
                  maxLength={255}
                  placeholder="Office edge server behind NAT firewall"
                  value={form.description}
                  onChange={(e) => setForm((s) => ({ ...s, description: e.target.value }))}
                />
              </div>

              {form.mode === 'tcp-tls' && (
                <div className="space-y-3 rounded-lg border border-slate-800 bg-slate-950/50 p-3.5">
                  <p className="text-xs font-medium text-sky-300">
                    Mutual TLS Certificates (AES-256-GCM encrypted in MongoDB
                    {editingId ? ' — leave blank to keep existing' : ''})
                  </p>
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-400">
                      CA Certificate (PEM)
                    </label>
                    <textarea
                      rows={3}
                      placeholder="-----BEGIN CERTIFICATE-----"
                      value={form.tlsCaPem}
                      onChange={(e) => setForm((s) => ({ ...s, tlsCaPem: e.target.value }))}
                      className="w-full rounded-lg border border-slate-700/80 bg-slate-950/80 p-2 font-mono text-[11px] text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-400">
                      Client Certificate (PEM)
                    </label>
                    <textarea
                      rows={3}
                      placeholder="-----BEGIN CERTIFICATE-----"
                      value={form.tlsCertPem}
                      onChange={(e) => setForm((s) => ({ ...s, tlsCertPem: e.target.value }))}
                      className="w-full rounded-lg border border-slate-700/80 bg-slate-950/80 p-2 font-mono text-[11px] text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-400">
                      Client Private Key (PEM)
                    </label>
                    <textarea
                      rows={3}
                      placeholder="-----BEGIN PRIVATE KEY-----"
                      value={form.tlsKeyPem}
                      onChange={(e) => setForm((s) => ({ ...s, tlsKeyPem: e.target.value }))}
                      className="w-full rounded-lg border border-slate-700/80 bg-slate-950/80 p-2 font-mono text-[11px] text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                    />
                  </div>
                </div>
              )}

              <div className="flex flex-wrap gap-5 pt-1 text-xs text-slate-300">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.readOnly}
                    onChange={(e) => setForm((s) => ({ ...s, readOnly: e.target.checked }))}
                    className="h-4 w-4 rounded border-slate-700 bg-slate-900 accent-sky-500"
                  />
                  Read-only monitoring mode
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.isEnabled}
                    onChange={(e) => setForm((s) => ({ ...s, isEnabled: e.target.checked }))}
                    className="h-4 w-4 rounded border-slate-700 bg-slate-900 accent-sky-500"
                  />
                  Enabled
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.isDefault}
                    onChange={(e) => setForm((s) => ({ ...s, isDefault: e.target.checked }))}
                    className="h-4 w-4 rounded border-slate-700 bg-slate-900 accent-sky-500"
                  />
                  Set as default host
                </label>
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-800 pt-4">
                <Button type="button" variant="ghost" onClick={() => setModalOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={saveMutation.isPending}>
                  {saveMutation.isPending
                    ? 'Saving...'
                    : editingId
                      ? 'Save Changes'
                      : 'Add Server'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* One-time Agent Shared Key & Install Snippet Modal */}
      {agentSetup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-emerald-500/40 bg-[#0b1224] p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-lg font-semibold text-white">
                  Agent Credentials — {agentSetup.host.name}
                </h3>
                <p className="mt-0.5 text-xs text-amber-300">
                  Copy this shared key now — it is stored encrypted and will not be shown again.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAgentSetup(null)}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <div>
                <div className="mb-1 flex items-center justify-between text-xs text-slate-300">
                  <span>Shared Key (AGENT_KEY)</span>
                  <button
                    type="button"
                    onClick={() => void copyText('key', agentSetup.agentKey)}
                    className="inline-flex items-center gap-1 text-sky-400 hover:underline"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    {copiedField === 'key' ? 'Copied!' : 'Copy key'}
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-xs text-emerald-300">
                  {agentSetup.agentKey}
                </pre>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between text-xs text-slate-300">
                  <span>Quick Start (docker run)</span>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(
                        'run',
                        buildAgentDockerRunSnippet(agentSetup.host, agentSetup.agentKey),
                      )
                    }
                    className="inline-flex items-center gap-1 text-sky-400 hover:underline"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    {copiedField === 'run' ? 'Copied!' : 'Copy command'}
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-slate-200">
                  {buildAgentDockerRunSnippet(agentSetup.host, agentSetup.agentKey)}
                </pre>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between text-xs text-slate-300">
                  <span>Docker Compose (docker-compose.yml)</span>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(
                        'compose',
                        buildAgentComposeSnippet(agentSetup.host, agentSetup.agentKey),
                      )
                    }
                    className="inline-flex items-center gap-1 text-sky-400 hover:underline"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    {copiedField === 'compose' ? 'Copied!' : 'Copy YAML'}
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-slate-200">
                  {buildAgentComposeSnippet(agentSetup.host, agentSetup.agentKey)}
                </pre>
              </div>
            </div>

            <div className="mt-5 flex justify-end border-t border-slate-800 pt-4">
              <Button type="button" onClick={() => setAgentSetup(null)}>
                Done
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-xl border border-rose-500/40 bg-[#0b1224] p-6 shadow-2xl">
            <h3 className="text-base font-semibold text-white">Remove Docker Host?</h3>
            <p className="mt-2 text-sm text-slate-300">
              Remove <span className="font-semibold text-white">{deleteTarget.name}</span> (
              <code className="font-mono text-xs text-sky-300">{deleteTarget.id}</code>) from
              Docker Universe? Containers on the remote host are not affected.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setDeleteTarget(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate(deleteTarget.id)}
              >
                {deleteMutation.isPending ? 'Removing...' : 'Remove Host'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}
