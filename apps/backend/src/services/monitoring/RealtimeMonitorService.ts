import type {
  ClientToServerEvents,
  ContainerStats,
  DockerEventItem,
  HostMetrics,
  OverviewSummary,
  RealtimeConnectionStatus,
  RealtimeContainersPayload,
  RealtimeLogPayload,
  RealtimeStatsPayload,
  ServerToClientEvents,
} from '@docker-universe/shared';
import type { Server as SocketIOServer } from 'socket.io';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { hostManager } from '../docker/index.js';
import { metricsPersistenceService } from './MetricsPersistenceService.js';

const MAX_EVENT_BUFFER = 250;

export interface SseClient {
  id: string;
  hostId: string;
  send: (event: string, data: unknown) => void;
}

interface LogStreamEntry {
  hostId: string;
  containerId: string;
  sockets: Set<string>;
  sseListeners: Map<string, (payload: RealtimeLogPayload) => void>;
  cleanup: () => void;
}

interface HostMonitorState {
  recentEvents: DockerEventItem[];
  lastConnectionStatus: RealtimeConnectionStatus | null;
  lastStatsPayload: RealtimeStatsPayload | null;
  lastHostMetrics: HostMetrics | null;
  lastOverview: OverviewSummary | null;
  lastContainersPayload: RealtimeContainersPayload | null;
  unsubscribeDockerEvents: (() => void) | null;
  isPollingStats: boolean;
  isPollingContainers: boolean;
  isPollingTopology: boolean;
}

function createEmptyHostState(): HostMonitorState {
  return {
    recentEvents: [],
    lastConnectionStatus: null,
    lastStatsPayload: null,
    lastHostMetrics: null,
    lastOverview: null,
    lastContainersPayload: null,
    unsubscribeDockerEvents: null,
    isPollingStats: false,
    isPollingContainers: false,
    isPollingTopology: false,
  };
}

export class RealtimeMonitorService {
  private io: SocketIOServer<ClientToServerEvents, ServerToClientEvents> | null = null;
  private sseClients = new Map<string, SseClient>();
  private hostStates = new Map<string, HostMonitorState>();
  private logStreamSubscribers = new Map<string, LogStreamEntry>();
  private subscribingHosts = new Set<string>();

  private statsTimer: NodeJS.Timeout | null = null;
  private containersTimer: NodeJS.Timeout | null = null;
  private topologyTimer: NodeJS.Timeout | null = null;
  private flushTimer: NodeJS.Timeout | null = null;
  private unsubscribeHostChanges: (() => void) | null = null;

  attachSocketServer(io: SocketIOServer<ClientToServerEvents, ServerToClientEvents>): void {
    this.io = io;
  }

  private getOrCreateHostState(hostId: string): HostMonitorState {
    let state = this.hostStates.get(hostId);
    if (!state) {
      state = createEmptyHostState();
      this.hostStates.set(hostId, state);
    }
    return state;
  }

  private emitToHost<K extends keyof ServerToClientEvents>(
    hostId: string,
    event: K,
    payload: Parameters<ServerToClientEvents[K]>[0],
  ): void {
    if (this.io) {
      (this.io.to(`host:${hostId}`).emit as (ev: string, data: unknown) => boolean)(
        event,
        payload,
      );
    }
    for (const client of this.sseClients.values()) {
      if (client.hostId !== hostId) continue;
      try {
        client.send(event, payload);
      } catch (err) {
        logger.debug({ err, clientId: client.id, hostId, event }, 'Failed writing SSE event');
      }
    }
  }

  registerSseClient(client: SseClient): () => void {
    this.sseClients.set(client.id, client);
    const state = this.getOrCreateHostState(client.hostId);
    const entry = hostManager.getEntry(client.hostId);

    // Push immediate snapshot for this host so newly connected clients don't wait for the next tick
    if (state.lastConnectionStatus) {
      client.send('connection:status', state.lastConnectionStatus);
    } else {
      void entry.adapter.ping().then((dockerConnected) => {
        if (!this.sseClients.has(client.id)) return;
        const status: RealtimeConnectionStatus = {
          connected: true,
          dockerConnected,
          adapter: entry.adapter.mode,
          readOnly: entry.adapter.readOnly,
          timestamp: new Date().toISOString(),
        };
        state.lastConnectionStatus = status;
        client.send('connection:status', status);
      });
    }

    if (state.lastStatsPayload) {
      client.send('stats:update', state.lastStatsPayload);
    }
    if (state.lastHostMetrics) {
      client.send('host:metrics', state.lastHostMetrics);
    }
    if (state.lastOverview) {
      client.send('overview:update', state.lastOverview);
    }
    if (state.lastContainersPayload) {
      client.send('containers:update', state.lastContainersPayload);
    }

    return () => {
      this.sseClients.delete(client.id);
    };
  }

  getRecentEvents(limit = 100, type = 'all', hostId?: string): DockerEventItem[] {
    const targetHostId = hostId || hostManager.getDefaultHostId();
    const state = this.hostStates.get(targetHostId);
    if (!state) return [];
    const filtered =
      type === 'all'
        ? state.recentEvents
        : state.recentEvents.filter((evt) => evt.type === type);
    return filtered.slice(0, limit);
  }

  async start(): Promise<void> {
    logger.info(
      {
        statsIntervalMs: env.POLL_STATS_INTERVAL_MS,
        containersIntervalMs: env.POLL_CONTAINERS_INTERVAL_MS,
        topologyIntervalMs: env.POLL_TOPOLOGY_INTERVAL_MS,
      },
      'Starting RealtimeMonitorService',
    );

    this.statsTimer = setInterval(() => {
      void this.pollAllStatsAndHost();
    }, env.POLL_STATS_INTERVAL_MS);

    this.containersTimer = setInterval(() => {
      void this.pollAllContainers();
    }, env.POLL_CONTAINERS_INTERVAL_MS);

    this.topologyTimer = setInterval(() => {
      void this.pollAllOverviews();
    }, env.POLL_TOPOLOGY_INTERVAL_MS);

    this.flushTimer = setInterval(() => {
      void metricsPersistenceService.flushAggregatedBuckets();
    }, env.METRICS_AGGREGATION_INTERVAL_MS);

    this.unsubscribeHostChanges = hostManager.onChange(() => {
      void this.syncHostSubscriptions();
    });

    await this.syncHostSubscriptions();
    void this.pollAllStatsAndHost();
    void this.pollAllOverviews();
  }

  async stop(): Promise<void> {
    if (this.statsTimer) clearInterval(this.statsTimer);
    if (this.containersTimer) clearInterval(this.containersTimer);
    if (this.topologyTimer) clearInterval(this.topologyTimer);
    if (this.flushTimer) clearInterval(this.flushTimer);
    this.statsTimer = null;
    this.containersTimer = null;
    this.topologyTimer = null;
    this.flushTimer = null;

    if (this.unsubscribeHostChanges) {
      this.unsubscribeHostChanges();
      this.unsubscribeHostChanges = null;
    }

    for (const state of this.hostStates.values()) {
      state.unsubscribeDockerEvents?.();
      state.unsubscribeDockerEvents = null;
    }
    this.hostStates.clear();

    for (const [key, sub] of this.logStreamSubscribers.entries()) {
      sub.cleanup();
      this.logStreamSubscribers.delete(key);
    }

    this.sseClients.clear();
    await metricsPersistenceService.flushAggregatedBuckets();
    logger.info('Stopped RealtimeMonitorService');
  }

  private async syncHostSubscriptions(): Promise<void> {
    const activeEntries = hostManager.listEntries();
    const activeIds = new Set(activeEntries.map((e) => e.hostId));

    // Detach removed/disabled hosts
    for (const [hostId, state] of this.hostStates.entries()) {
      if (!activeIds.has(hostId)) {
        state.unsubscribeDockerEvents?.();
        state.unsubscribeDockerEvents = null;
        this.hostStates.delete(hostId);
        for (const [logKey, sub] of this.logStreamSubscribers.entries()) {
          if (sub.hostId === hostId) {
            sub.cleanup();
            this.logStreamSubscribers.delete(logKey);
          }
        }
      }
    }

    // Attach new hosts
    for (const entry of activeEntries) {
      const state = this.getOrCreateHostState(entry.hostId);
      if (!state.unsubscribeDockerEvents && !this.subscribingHosts.has(entry.hostId)) {
        void this.subscribeToDockerEvents(entry.hostId);
        void this.pollStatsAndHost(entry.hostId);
        void this.pollOverview(entry.hostId);
      }
    }
  }

  private async subscribeToDockerEvents(hostId: string): Promise<void> {
    if (this.subscribingHosts.has(hostId)) return;
    this.subscribingHosts.add(hostId);
    try {
      const entry = hostManager.getEntry(hostId);
      const state = this.getOrCreateHostState(hostId);
      const unsubscribe = await entry.adapter.subscribeEvents(
        (event) => {
          state.recentEvents.unshift(event);
          if (state.recentEvents.length > MAX_EVENT_BUFFER) {
            state.recentEvents.pop();
          }

          this.emitToHost(hostId, 'docker:event', event);

          if (event.type === 'container') {
            void this.pollContainers(hostId);
            void this.pollOverview(hostId);
          } else if (event.type === 'network' || event.type === 'volume' || event.type === 'image') {
            void this.pollOverview(hostId);
          }
        },
        (err) => {
          logger.warn(
            { err, hostId },
            'Docker events stream error; continuing with periodic refresh',
          );
        },
      );
      state.unsubscribeDockerEvents = unsubscribe;
    } catch (err) {
      logger.warn({ err, hostId }, 'Could not attach Docker events listener');
    } finally {
      this.subscribingHosts.delete(hostId);
    }
  }

  private async pollAllStatsAndHost(): Promise<void> {
    await Promise.all(hostManager.listEntries().map((e) => this.pollStatsAndHost(e.hostId)));
  }

  private async pollAllContainers(): Promise<void> {
    await Promise.all(hostManager.listEntries().map((e) => this.pollContainers(e.hostId)));
  }

  private async pollAllOverviews(): Promise<void> {
    await Promise.all(hostManager.listEntries().map((e) => this.pollOverview(e.hostId)));
  }

  private async pollStatsAndHost(hostId?: string): Promise<void> {
    const targetHostId = hostId || hostManager.getDefaultHostId();
    const state = this.getOrCreateHostState(targetHostId);
    if (state.isPollingStats) return;
    state.isPollingStats = true;
    try {
      const entry = hostManager.getEntry(targetHostId);
      const [containers, hostMetrics] = await Promise.all([
        entry.adapter.listContainers(true),
        entry.adapter.getHostMetrics(),
      ]);

      const statsMap: Record<string, ContainerStats> = {};
      for (const c of containers) {
        if (c.stats) {
          statsMap[c.id] = c.stats;
          metricsPersistenceService.recordContainerSample(entry.hostId, c.stats);
        }
      }

      metricsPersistenceService.recordHostSample(hostMetrics);

      const statsPayload: RealtimeStatsPayload = {
        hostId: entry.hostId,
        timestamp: new Date().toISOString(),
        containers: statsMap,
      };
      state.lastStatsPayload = statsPayload;
      state.lastHostMetrics = hostMetrics;

      this.emitToHost(targetHostId, 'stats:update', statsPayload);
      this.emitToHost(targetHostId, 'host:metrics', hostMetrics);
    } catch (err) {
      logger.debug({ err, hostId: targetHostId }, 'Stats collection cycle failed');
    } finally {
      state.isPollingStats = false;
    }
  }

  async pollContainers(hostId?: string): Promise<void> {
    const targetHostId = hostId || hostManager.getDefaultHostId();
    const state = this.getOrCreateHostState(targetHostId);
    if (state.isPollingContainers) return;
    state.isPollingContainers = true;
    try {
      const entry = hostManager.getEntry(targetHostId);
      const containers = await entry.adapter.listContainers(true);
      const payload: RealtimeContainersPayload = {
        hostId: entry.hostId,
        timestamp: new Date().toISOString(),
        containers,
      };
      state.lastContainersPayload = payload;
      this.emitToHost(targetHostId, 'containers:update', payload);
    } catch (err) {
      logger.debug({ err, hostId: targetHostId }, 'Containers collection cycle failed');
    } finally {
      state.isPollingContainers = false;
    }
  }

  async pollOverview(hostId?: string): Promise<void> {
    const targetHostId = hostId || hostManager.getDefaultHostId();
    const state = this.getOrCreateHostState(targetHostId);
    if (state.isPollingTopology) return;
    state.isPollingTopology = true;
    let adapterMode: 'dockerode' | 'mock' | 'agent' = 'dockerode';
    let readOnly = false;
    try {
      const entry = hostManager.getEntry(targetHostId);
      adapterMode = entry.adapter.mode;
      readOnly = entry.adapter.readOnly;
      const overview = await entry.discovery.getOverview();
      const status: RealtimeConnectionStatus = {
        connected: true,
        dockerConnected: overview.host.connected,
        adapter: adapterMode,
        readOnly,
        timestamp: new Date().toISOString(),
      };
      state.lastOverview = overview;
      state.lastConnectionStatus = status;

      this.emitToHost(targetHostId, 'overview:update', overview);
      this.emitToHost(targetHostId, 'connection:status', status);
    } catch (err) {
      logger.debug({ err, hostId: targetHostId }, 'Overview collection cycle failed');
      const status: RealtimeConnectionStatus = {
        connected: true,
        dockerConnected: false,
        adapter: adapterMode,
        readOnly,
        timestamp: new Date().toISOString(),
        message: err instanceof Error ? err.message : 'Docker Engine unreachable',
      };
      state.lastConnectionStatus = status;
      this.emitToHost(targetHostId, 'connection:status', status);
    } finally {
      state.isPollingTopology = false;
    }
  }

  private async ensureLogStream(
    hostId: string,
    containerId: string,
    tail: number,
  ): Promise<LogStreamEntry | null> {
    const key = `${hostId}:${containerId}`;
    const existing = this.logStreamSubscribers.get(key);
    if (existing) return existing;

    const entry: LogStreamEntry = {
      hostId,
      containerId,
      sockets: new Set<string>(),
      sseListeners: new Map<string, (payload: RealtimeLogPayload) => void>(),
      cleanup: () => undefined,
    };

    try {
      const hostEntry = hostManager.getEntry(hostId);
      const cleanup = await hostEntry.adapter.streamContainerLogs(
        containerId,
        tail,
        (line) => {
          const payload: RealtimeLogPayload = {
            hostId: hostEntry.hostId,
            containerId,
            line,
          };
          this.io?.to(`logs:${containerId}`).emit('container:log', payload);
          for (const listener of entry.sseListeners.values()) {
            listener(payload);
          }
        },
        (err) => {
          logger.warn({ err, hostId, containerId }, 'Container log stream error');
        },
      );

      entry.cleanup = cleanup;
      this.logStreamSubscribers.set(key, entry);
      return entry;
    } catch (err) {
      logger.warn({ err, hostId, containerId }, 'Failed to open container log stream');
      return null;
    }
  }

  private cleanupLogStreamIfEmpty(key: string): void {
    const entry = this.logStreamSubscribers.get(key);
    if (!entry) return;
    if (entry.sockets.size === 0 && entry.sseListeners.size === 0) {
      entry.cleanup();
      this.logStreamSubscribers.delete(key);
    }
  }

  async subscribeSocketLogs(
    socketId: string,
    containerId: string,
    tail = 100,
    hostId?: string,
  ): Promise<void> {
    const targetHostId = hostId || hostManager.getDefaultHostId();
    const entry = await this.ensureLogStream(targetHostId, containerId, tail);
    entry?.sockets.add(socketId);
  }

  unsubscribeSocketLogs(socketId: string, containerId?: string): void {
    const entries = containerId
      ? Array.from(this.logStreamSubscribers.entries()).filter(
          ([, v]) => v.containerId === containerId,
        )
      : Array.from(this.logStreamSubscribers.entries());
    for (const [key, entry] of entries) {
      entry.sockets.delete(socketId);
      this.cleanupLogStreamIfEmpty(key);
    }
  }

  async subscribeSseLogs(
    subscriberId: string,
    containerId: string,
    tail: number,
    onLine: (payload: RealtimeLogPayload) => void,
    hostId?: string,
  ): Promise<() => void> {
    const targetHostId = hostId || hostManager.getDefaultHostId();
    const key = `${targetHostId}:${containerId}`;
    const entry = await this.ensureLogStream(targetHostId, containerId, tail);
    if (!entry) return () => undefined;

    entry.sseListeners.set(subscriberId, onLine);
    return () => {
      const current = this.logStreamSubscribers.get(key);
      if (!current) return;
      current.sseListeners.delete(subscriberId);
      this.cleanupLogStreamIfEmpty(key);
    };
  }
}

export const realtimeMonitorService = new RealtimeMonitorService();
