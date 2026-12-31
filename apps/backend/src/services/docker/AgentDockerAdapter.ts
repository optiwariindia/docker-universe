import crypto from 'node:crypto';
import type {
  AgentRpcMethod,
  AgentRpcResponse,
  ContainerAction,
  ContainerDetail,
  ContainerLogLine,
  ContainerStats,
  ContainerSummary,
  DockerEventItem,
  HostInfo,
  HostMetrics,
  ImageSummary,
  ImageUpdateInfo,
  ImageUpdateResult,
  NetworkDetail,
  NetworkSummary,
  PruneImagesResult,
  PruneVolumesResult,
  UpdateExecutionItemResult,
  VolumeDetail,
  VolumeSummary,
} from '@docker-universe/shared';
import { AGENT_MUTATION_METHODS } from '@docker-universe/shared';
import { AGENT_KEY_HEADER } from '../../agent/agentAuth.js';
import {
  AppError,
  DockerUnavailableError,
  ReadOnlyDockerProxyError,
} from '../../utils/errors.js';
import { agentTunnelHub } from './AgentTunnelHub.js';
import type { DockerAdapter, LogQueryOptions } from './DockerAdapter.js';

export interface AgentDockerAdapterOptions {
  hostId: string;
  name: string;
  connectionMode: 'agent-direct' | 'agent-tunnel';
  endpoint: string;
  agentKey: string;
  readOnly: boolean;
}

export class AgentDockerAdapter implements DockerAdapter {
  public readonly mode = 'agent' as const;
  public readonly hostId: string;
  public readonly readOnly: boolean;
  private readonly hostName: string;
  private readonly connectionMode: 'agent-direct' | 'agent-tunnel';
  private readonly baseUrl: string;
  private readonly agentKey: string;

  constructor(options: AgentDockerAdapterOptions) {
    this.hostId = options.hostId;
    this.hostName = options.name;
    this.connectionMode = options.connectionMode;
    this.baseUrl = options.endpoint.trim().replace(/\/+$/, '');
    this.agentKey = options.agentKey;
    this.readOnly = options.readOnly;
  }

  private async call<T>(
    method: AgentRpcMethod,
    params?: Record<string, unknown>,
    timeoutMs = 30_000,
  ): Promise<T> {
    if (this.readOnly && AGENT_MUTATION_METHODS.has(method)) {
      throw new ReadOnlyDockerProxyError(method);
    }

    if (this.connectionMode === 'agent-tunnel') {
      return agentTunnelHub.callRpc<T>(this.hostId, method, params, timeoutMs);
    }

    // Direct pull mode over HTTP/HTTPS with shared key
    if (!this.baseUrl) {
      throw new DockerUnavailableError(
        `Agent '${this.hostId}' is missing its direct endpoint URL.`,
      );
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}/agent/v1/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          [AGENT_KEY_HEADER]: this.agentKey,
        },
        body: JSON.stringify({
          id: crypto.randomUUID(),
          method,
          params,
        }),
        signal: controller.signal,
      });

      const payload = (await res.json()) as AgentRpcResponse<T>;
      if (!res.ok || !payload.ok) {
        throw new AppError(
          payload.error?.message || `Agent request failed (${res.status})`,
          payload.error?.statusCode ?? res.status,
          payload.error?.code ?? 'AGENT_RPC_ERROR',
        );
      }
      return payload.data as T;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new DockerUnavailableError(
        `Unable to reach agent '${this.hostName}' (${this.baseUrl}): ${err instanceof Error ? err.message : 'network error'}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async ping(): Promise<boolean> {
    try {
      if (this.connectionMode === 'agent-tunnel' && !agentTunnelHub.isConnected(this.hostId)) {
        return false;
      }
      return await this.call<boolean>('ping', undefined, 5_000);
    } catch {
      return false;
    }
  }

  async getHostInfo(): Promise<HostInfo> {
    try {
      const info = await this.call<HostInfo>('getHostInfo', undefined, 8_000);
      return {
        ...info,
        id: this.hostId,
        name: this.hostName || info.name,
        mode: this.connectionMode,
        endpoint:
          this.connectionMode === 'agent-tunnel' ? `agent-tunnel://${this.hostId}` : this.baseUrl,
        readOnly: this.readOnly || info.readOnly,
      };
    } catch (err) {
      return {
        id: this.hostId,
        name: this.hostName,
        mode: this.connectionMode,
        endpoint:
          this.connectionMode === 'agent-tunnel' ? `agent-tunnel://${this.hostId}` : this.baseUrl,
        readOnly: this.readOnly,
        connected: false,
        dockerVersion: 'unavailable',
        apiVersion: 'unavailable',
        os: 'unknown',
        architecture: 'unknown',
        totalContainers: 0,
        runningContainers: 0,
        stoppedContainers: 0,
        imagesCount: 0,
        lastCheckedAt: new Date().toISOString(),
        error: err instanceof Error ? err.message : 'Agent unreachable',
      };
    }
  }

  async getHostMetrics(): Promise<HostMetrics> {
    const metrics = await this.call<HostMetrics>('getHostMetrics', undefined, 10_000);
    return { ...metrics, hostId: this.hostId };
  }

  listContainers(includeStats = true): Promise<ContainerSummary[]> {
    return this.call<ContainerSummary[]>('listContainers', { includeStats }, 20_000);
  }

  inspectContainer(id: string): Promise<ContainerDetail> {
    return this.call<ContainerDetail>('inspectContainer', { id });
  }

  getContainerStats(id: string): Promise<ContainerStats> {
    return this.call<ContainerStats>('getContainerStats', { id }, 10_000);
  }

  getContainerLogs(id: string, options?: LogQueryOptions): Promise<ContainerLogLine[]> {
    return this.call<ContainerLogLine[]>('getContainerLogs', { id, options });
  }

  async streamContainerLogs(
    id: string,
    tail: number,
    onLine: (line: ContainerLogLine) => void,
    onError: (err: Error) => void,
  ): Promise<() => void> {
    if (this.connectionMode === 'agent-tunnel') {
      return agentTunnelHub.subscribeLogs(this.hostId, id, tail, onLine, onError);
    }

    const controller = new AbortController();
    const url = `${this.baseUrl}/agent/v1/logs/stream?containerId=${encodeURIComponent(id)}&tail=${tail}`;

    void (async () => {
      try {
        const res = await fetch(url, {
          headers: { [AGENT_KEY_HEADER]: this.agentKey },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          throw new DockerUnavailableError(`Agent log stream failed (${res.status})`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const raw of lines) {
            const trimmed = raw.trim();
            if (!trimmed) continue;
            try {
              onLine(JSON.parse(trimmed) as ContainerLogLine);
            } catch {
              // Ignore malformed NDJSON chunk
            }
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          onError(err instanceof Error ? err : new Error('Agent log stream error'));
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }

  async performContainerAction(
    id: string,
    action: ContainerAction,
    timeoutSeconds?: number,
  ): Promise<void> {
    await this.call('performContainerAction', { id, action, timeoutSeconds }, 60_000);
  }

  listNetworks(): Promise<NetworkSummary[]> {
    return this.call<NetworkSummary[]>('listNetworks');
  }

  inspectNetwork(id: string): Promise<NetworkDetail> {
    return this.call<NetworkDetail>('inspectNetwork', { id });
  }

  listVolumes(): Promise<VolumeSummary[]> {
    return this.call<VolumeSummary[]>('listVolumes');
  }

  inspectVolume(name: string): Promise<VolumeDetail> {
    return this.call<VolumeDetail>('inspectVolume', { name });
  }

  async removeVolume(name: string): Promise<void> {
    await this.call('removeVolume', { name });
  }

  pruneUnusedVolumes(names?: string[]): Promise<PruneVolumesResult> {
    return this.call<PruneVolumesResult>('pruneUnusedVolumes', { names }, 60_000);
  }

  listImages(): Promise<ImageSummary[]> {
    return this.call<ImageSummary[]>('listImages');
  }

  pruneImages(danglingOnly = true): Promise<PruneImagesResult> {
    return this.call<PruneImagesResult>('pruneImages', { danglingOnly }, 60_000);
  }

  checkImageUpdate(imageRef: string, localImageId?: string): Promise<ImageUpdateInfo> {
    return this.call<ImageUpdateInfo>('checkImageUpdate', { imageRef, localImageId }, 25_000);
  }

  pullImage(imageRef: string): Promise<ImageUpdateResult> {
    return this.call<ImageUpdateResult>('pullImage', { imageRef }, 180_000);
  }

  updateContainer(id: string): Promise<UpdateExecutionItemResult> {
    return this.call<UpdateExecutionItemResult>('updateContainer', { id }, 180_000);
  }

  async subscribeEvents(
    onEvent: (event: DockerEventItem) => void,
    onError: (err: Error) => void,
  ): Promise<() => void> {
    if (this.connectionMode === 'agent-tunnel') {
      return agentTunnelHub.subscribeEvents(this.hostId, onEvent);
    }

    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`${this.baseUrl}/agent/v1/events/stream`, {
          headers: { [AGENT_KEY_HEADER]: this.agentKey },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          throw new DockerUnavailableError(`Agent event stream failed (${res.status})`);
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const raw of lines) {
            const trimmed = raw.trim();
            if (!trimmed) continue;
            try {
              onEvent(JSON.parse(trimmed) as DockerEventItem);
            } catch {
              // Ignore malformed NDJSON chunk
            }
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          onError(err instanceof Error ? err : new Error('Agent event stream error'));
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }
}
