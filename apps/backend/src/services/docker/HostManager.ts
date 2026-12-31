import type { HostConnectionMode } from '@docker-universe/shared';
import { isDatabaseConnected } from '../../config/database.js';
import { logger } from '../../config/logger.js';
import { type DockerHostDocument, DockerHostModel } from '../../models/DockerHost.js';
import { NotFoundError } from '../../utils/errors.js';
import { decryptSecret } from '../../utils/secretCrypto.js';
import { AgentDockerAdapter } from './AgentDockerAdapter.js';
import { agentTunnelHub } from './AgentTunnelHub.js';
import type { DockerAdapter } from './DockerAdapter.js';
import { DockerDiscoveryService } from './DockerDiscoveryService.js';
import { DockerodeAdapter } from './DockerodeAdapter.js';
import { MockDockerAdapter } from './MockDockerAdapter.js';
import { UpdateService } from './UpdateService.js';

export interface HostRegistryEntry {
  hostId: string;
  name: string;
  mode: HostConnectionMode;
  endpoint: string;
  readOnly: boolean;
  isDefault: boolean;
  signature: string;
  adapter: DockerAdapter;
  discovery: DockerDiscoveryService;
  updates: UpdateService;
}

export interface HostConnectionTestResult {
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

export function slugifyHostId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug.length >= 2 ? slug : `host-${Date.now().toString(36)}`;
}

function computeHostSignature(doc: Pick<
  DockerHostDocument,
  | 'hostId'
  | 'name'
  | 'mode'
  | 'endpoint'
  | 'readOnly'
  | 'isDefault'
  | 'tlsCaEncrypted'
  | 'tlsCertEncrypted'
  | 'tlsKeyEncrypted'
  | 'agentKeyEncrypted'
>): string {
  return JSON.stringify([
    doc.hostId,
    doc.name,
    doc.mode,
    doc.endpoint,
    doc.readOnly,
    doc.isDefault,
    Boolean(doc.tlsCaEncrypted),
    doc.tlsCaEncrypted?.slice(-12) ?? '',
    doc.tlsCertEncrypted?.slice(-12) ?? '',
    doc.tlsKeyEncrypted?.slice(-12) ?? '',
    doc.agentKeyEncrypted?.slice(-12) ?? '',
  ]);
}

function buildAdapterForHostDoc(doc: DockerHostDocument): DockerAdapter {
  if (doc.mode === 'mock') {
    return new MockDockerAdapter({
      hostId: doc.hostId,
      readOnly: doc.readOnly,
    });
  }

  if (doc.mode === 'agent-direct' || doc.mode === 'agent-tunnel') {
    let agentKey = '';
    if (doc.agentKeyEncrypted) {
      try {
        agentKey = decryptSecret(doc.agentKeyEncrypted);
      } catch (err) {
        logger.warn(
          { err, hostId: doc.hostId },
          'Failed to decrypt agent shared key for Docker host',
        );
      }
    }
    return new AgentDockerAdapter({
      hostId: doc.hostId,
      name: doc.name,
      connectionMode: doc.mode,
      endpoint: doc.endpoint,
      agentKey,
      readOnly: doc.readOnly,
    });
  }

  let tlsCa: string | undefined;
  let tlsCert: string | undefined;
  let tlsKey: string | undefined;

  if (doc.mode === 'tcp-tls' && doc.tlsCaEncrypted && doc.tlsCertEncrypted && doc.tlsKeyEncrypted) {
    try {
      tlsCa = decryptSecret(doc.tlsCaEncrypted);
      tlsCert = decryptSecret(doc.tlsCertEncrypted);
      tlsKey = decryptSecret(doc.tlsKeyEncrypted);
    } catch (err) {
      logger.warn(
        { err, hostId: doc.hostId },
        'Failed to decrypt TLS certificates for Docker host; falling back without inline certs',
      );
    }
  }

  // Keep env-based socket/proxy/TLS config intact when local-docker matches default socket/env
  if (doc.hostId === 'local-docker' && !tlsCa) {
    return new DockerodeAdapter({
      hostId: doc.hostId,
      name: doc.name,
      readOnly: doc.readOnly,
      ...(doc.endpoint ? { mode: doc.mode, endpoint: doc.endpoint } : {}),
    });
  }

  return new DockerodeAdapter({
    hostId: doc.hostId,
    name: doc.name,
    mode: doc.mode,
    endpoint: doc.endpoint,
    readOnly: doc.readOnly,
    tlsCa,
    tlsCert,
    tlsKey,
  });
}

export class HostManager {
  private readonly entries = new Map<string, HostRegistryEntry>();
  private readonly fallbackEntry: HostRegistryEntry;
  private changeListeners = new Set<() => void>();

  constructor(defaultAdapter: DockerAdapter) {
    this.fallbackEntry = {
      hostId: defaultAdapter.hostId,
      name: 'Local Docker Engine',
      mode: defaultAdapter.mode === 'mock' ? 'mock' : 'socket',
      endpoint: defaultAdapter.mode === 'mock' ? 'mock://docker-engine' : 'env',
      readOnly: defaultAdapter.readOnly,
      isDefault: true,
      signature: 'fallback',
      adapter: defaultAdapter,
      discovery: new DockerDiscoveryService(defaultAdapter),
      updates: new UpdateService(defaultAdapter),
    };
    this.entries.set(this.fallbackEntry.hostId, this.fallbackEntry);
  }

  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  private notifyChange(): void {
    for (const listener of this.changeListeners) {
      try {
        listener();
      } catch (err) {
        logger.debug({ err }, 'HostManager change listener failed');
      }
    }
  }

  async syncFromDatabase(): Promise<void> {
    if (!isDatabaseConnected()) return;

    const docs = await DockerHostModel.find({ isEnabled: true }).sort({ isDefault: -1, name: 1 });
    if (docs.length === 0) {
      this.entries.clear();
      this.entries.set(this.fallbackEntry.hostId, this.fallbackEntry);
      this.notifyChange();
      return;
    }

    const nextIds = new Set<string>();
    let changed = false;

    for (const doc of docs) {
      nextIds.add(doc.hostId);
      const signature = computeHostSignature(doc);
      const existing = this.entries.get(doc.hostId);
      if (existing && existing.signature === signature) {
        continue;
      }

      const adapter =
        doc.hostId === 'local-docker' &&
        !doc.tlsCaEncrypted &&
        doc.mode === this.fallbackEntry.mode &&
        doc.readOnly === this.fallbackEntry.readOnly &&
        doc.name === this.fallbackEntry.name
          ? this.fallbackEntry.adapter
          : buildAdapterForHostDoc(doc);

      const entry: HostRegistryEntry = {
        hostId: doc.hostId,
        name: doc.name,
        mode: doc.mode,
        endpoint: doc.endpoint,
        readOnly: doc.readOnly,
        isDefault: doc.isDefault,
        signature,
        adapter,
        discovery:
          adapter === this.fallbackEntry.adapter
            ? this.fallbackEntry.discovery
            : new DockerDiscoveryService(adapter),
        updates:
          adapter === this.fallbackEntry.adapter
            ? this.fallbackEntry.updates
            : new UpdateService(adapter),
      };
      this.entries.set(doc.hostId, entry);
      changed = true;
    }

    for (const existingId of Array.from(this.entries.keys())) {
      if (!nextIds.has(existingId)) {
        this.entries.delete(existingId);
        agentTunnelHub.disconnectHost(existingId);
        changed = true;
      }
    }

    if (changed) {
      logger.info({ hostIds: Array.from(this.entries.keys()) }, 'Synced Docker hosts from MongoDB');
      this.notifyChange();
    }
  }

  getDefaultHostId(): string {
    for (const entry of this.entries.values()) {
      if (entry.isDefault) return entry.hostId;
    }
    if (this.entries.has('local-docker')) return 'local-docker';
    const first = this.entries.keys().next().value;
    return first ?? this.fallbackEntry.hostId;
  }

  listEntries(): HostRegistryEntry[] {
    return Array.from(this.entries.values()).sort((a, b) => {
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  getEntry(hostId?: string | null): HostRegistryEntry {
    const cleaned = hostId?.trim();
    if (!cleaned) {
      const def = this.entries.get(this.getDefaultHostId());
      return def ?? this.fallbackEntry;
    }

    const found = this.entries.get(cleaned);
    if (!found) {
      throw new NotFoundError('Docker host', cleaned);
    }
    return found;
  }

  async testHostDoc(doc: DockerHostDocument): Promise<HostConnectionTestResult> {
    const existing = this.entries.get(doc.hostId);
    const adapter =
      existing && existing.signature === computeHostSignature(doc)
        ? existing.adapter
        : buildAdapterForHostDoc(doc);

    const info = await adapter.getHostInfo();
    return {
      ok: info.connected,
      hostId: doc.hostId,
      name: doc.name,
      dockerVersion: info.dockerVersion,
      apiVersion: info.apiVersion,
      os: info.os,
      architecture: info.architecture,
      totalContainers: info.totalContainers,
      runningContainers: info.runningContainers,
      ...(info.error ? { error: info.error } : {}),
    };
  }
}
