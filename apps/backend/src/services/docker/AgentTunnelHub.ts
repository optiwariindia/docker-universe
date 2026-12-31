import crypto from 'node:crypto';
import type { Namespace, Server as SocketIOServer, Socket } from 'socket.io';
import type {
  AgentRpcMethod,
  AgentRpcResponse,
  AgentToServerEvents,
  ClientToServerEvents,
  ContainerLogLine,
  DockerEventItem,
  ServerToAgentEvents,
  ServerToClientEvents,
} from '@docker-universe/shared';
import { verifyAgentSharedKey } from '../../agent/agentAuth.js';
import { isDatabaseConnected } from '../../config/database.js';
import { logger } from '../../config/logger.js';
import { DockerHostModel } from '../../models/DockerHost.js';
import {
  AppError,
  DockerUnavailableError,
} from '../../utils/errors.js';
import { decryptSecret } from '../../utils/secretCrypto.js';

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface LogStreamListener {
  onLine: (line: ContainerLogLine) => void;
  onError: (err: Error) => void;
}

interface ConnectedAgent {
  hostId: string;
  socket: Socket<AgentToServerEvents, ServerToAgentEvents>;
  agentVersion: string;
  readOnly: boolean;
  connectedAt: string;
}

const DEFAULT_RPC_TIMEOUT_MS = 30_000;

export class AgentTunnelHub {
  private nsp: Namespace<AgentToServerEvents, ServerToAgentEvents> | null = null;
  private agents = new Map<string, ConnectedAgent>();
  private pendingRpcs = new Map<string, PendingRpc>();
  private pendingByHost = new Map<string, Set<string>>();
  private eventListeners = new Map<string, Set<(event: DockerEventItem) => void>>();
  private logListeners = new Map<string, LogStreamListener>();

  attach(io: SocketIOServer<ClientToServerEvents, ServerToClientEvents>): void {
    const nsp = io.of('/agent') as unknown as Namespace<AgentToServerEvents, ServerToAgentEvents>;
    this.nsp = nsp;

    nsp.use((socket, next) => {
      void this.authenticateSocket(socket)
        .then(() => next())
        .catch((err) => next(err instanceof Error ? err : new Error('Agent authentication failed')));
    });

    nsp.on('connection', (socket) => {
      const hostId = String(socket.data.hostId ?? '');
      if (!hostId) {
        socket.disconnect(true);
        return;
      }

      // Replace stale socket if the same agent reconnects
      const existing = this.agents.get(hostId);
      if (existing && existing.socket.id !== socket.id) {
        logger.info({ hostId }, 'Replacing previous agent tunnel connection');
        existing.socket.disconnect(true);
      }

      const entry: ConnectedAgent = {
        hostId,
        socket,
        agentVersion: 'unknown',
        readOnly: true,
        connectedAt: new Date().toISOString(),
      };
      this.agents.set(hostId, entry);
      logger.info({ hostId, socketId: socket.id }, 'Docker Universe Agent connected via tunnel');

      socket.on('agent:hello', (hello) => {
        entry.agentVersion = hello.agentVersion;
        entry.readOnly = hello.readOnly;
        logger.info({ hostId, version: hello.agentVersion, readOnly: hello.readOnly }, 'Agent tunnel ready');
      });

      socket.on('agent:rpc:response', (res) => {
        this.handleRpcResponse(res);
      });

      socket.on('agent:docker-event', (event) => {
        const listeners = this.eventListeners.get(hostId);
        if (!listeners) return;
        for (const fn of listeners) {
          try {
            fn(event);
          } catch (err) {
            logger.debug({ err, hostId }, 'Agent event listener error');
          }
        }
      });

      socket.on('agent:logs:line', ({ streamId, line }) => {
        const listener = this.logListeners.get(streamId);
        listener?.onLine(line);
      });

      socket.on('agent:logs:error', ({ streamId, message }) => {
        const listener = this.logListeners.get(streamId);
        listener?.onError(new Error(message));
      });

      socket.on('disconnect', (reason) => {
        const current = this.agents.get(hostId);
        if (current?.socket.id === socket.id) {
          this.agents.delete(hostId);
          this.rejectPendingForHost(hostId, `Agent '${hostId}' disconnected (${reason})`);
          logger.warn({ hostId, reason }, 'Docker Universe Agent disconnected from tunnel');
        }
      });
    });

    logger.info('AgentTunnelHub listening on Socket.IO namespace /agent');
  }

  private async authenticateSocket(
    socket: Socket<AgentToServerEvents, ServerToAgentEvents>,
  ): Promise<void> {
    if (!isDatabaseConnected()) {
      throw new Error('Authentication database unavailable');
    }

    const auth = (socket.handshake.auth ?? {}) as { hostId?: string; key?: string };
    const headerHostId = socket.handshake.headers['x-agent-id'];
    const headerKey = socket.handshake.headers['x-agent-key'];

    const hostId = (
      typeof auth.hostId === 'string' && auth.hostId.trim()
        ? auth.hostId
        : typeof headerHostId === 'string'
          ? headerHostId
          : ''
    )
      .trim()
      .toLowerCase();

    const providedKey =
      typeof auth.key === 'string' && auth.key.trim()
        ? auth.key
        : typeof headerKey === 'string'
          ? headerKey
          : '';

    if (!hostId || !providedKey) {
      throw new Error('Missing agent hostId or shared key');
    }

    const hostDoc = await DockerHostModel.findOne({ hostId, isEnabled: true });
    if (!hostDoc || hostDoc.mode !== 'agent-tunnel' || !hostDoc.agentKeyEncrypted) {
      throw new Error(`Unauthorized agent host '${hostId}'`);
    }

    let expectedKey: string;
    try {
      expectedKey = decryptSecret(hostDoc.agentKeyEncrypted);
    } catch {
      throw new Error(`Unable to decrypt stored agent key for '${hostId}'`);
    }

    if (!verifyAgentSharedKey(expectedKey, providedKey)) {
      throw new Error('Invalid agent shared key');
    }

    socket.data.hostId = hostId;
  }

  isConnected(hostId: string): boolean {
    const agent = this.agents.get(hostId);
    return Boolean(agent?.socket.connected);
  }

  disconnectHost(hostId: string): void {
    const agent = this.agents.get(hostId);
    if (agent) {
      agent.socket.disconnect(true);
      this.agents.delete(hostId);
      this.rejectPendingForHost(hostId, `Agent '${hostId}' configuration updated or disabled`);
    }
  }

  private rejectPendingForHost(hostId: string, reason: string): void {
    const ids = this.pendingByHost.get(hostId);
    if (!ids) return;
    for (const id of ids) {
      const pending = this.pendingRpcs.get(id);
      if (pending) {
        clearTimeout(pending.timer);
        pending.reject(new DockerUnavailableError(reason));
        this.pendingRpcs.delete(id);
      }
    }
    this.pendingByHost.delete(hostId);
  }

  private handleRpcResponse(res: AgentRpcResponse): void {
    const pending = this.pendingRpcs.get(res.id);
    if (!pending) return;

    clearTimeout(pending.timer);
    this.pendingRpcs.delete(res.id);
    for (const set of this.pendingByHost.values()) {
      set.delete(res.id);
    }

    if (res.ok) {
      pending.resolve(res.data);
      return;
    }

    const errMsg = res.error?.message || 'Agent RPC failed';
    pending.reject(
      new AppError(errMsg, res.error?.statusCode ?? 500, res.error?.code ?? 'AGENT_RPC_ERROR'),
    );
  }

  callRpc<T>(
    hostId: string,
    method: AgentRpcMethod,
    params?: Record<string, unknown>,
    timeoutMs = DEFAULT_RPC_TIMEOUT_MS,
  ): Promise<T> {
    const agent = this.agents.get(hostId);
    if (!agent || !agent.socket.connected) {
      return Promise.reject(
        new DockerUnavailableError(
          `Reverse-tunnel agent '${hostId}' is currently offline. Waiting for outbound agent connection.`,
        ),
      );
    }

    const id = crypto.randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(id);
        this.pendingByHost.get(hostId)?.delete(id);
        reject(new DockerUnavailableError(`Agent '${hostId}' timed out executing '${method}'.`));
      }, timeoutMs);

      this.pendingRpcs.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });

      const hostSet = this.pendingByHost.get(hostId) ?? new Set<string>();
      hostSet.add(id);
      this.pendingByHost.set(hostId, hostSet);

      agent.socket.emit('agent:rpc:request', { id, method, params });
    });
  }

  subscribeEvents(hostId: string, onEvent: (event: DockerEventItem) => void): () => void {
    const set = this.eventListeners.get(hostId) ?? new Set();
    set.add(onEvent);
    this.eventListeners.set(hostId, set);

    return () => {
      const current = this.eventListeners.get(hostId);
      if (!current) return;
      current.delete(onEvent);
      if (current.size === 0) {
        this.eventListeners.delete(hostId);
      }
    };
  }

  subscribeLogs(
    hostId: string,
    containerId: string,
    tail: number,
    onLine: (line: ContainerLogLine) => void,
    onError: (err: Error) => void,
  ): () => void {
    const agent = this.agents.get(hostId);
    if (!agent || !agent.socket.connected) {
      onError(new DockerUnavailableError(`Agent '${hostId}' is not connected.`));
      return () => undefined;
    }

    const streamId = crypto.randomUUID();
    this.logListeners.set(streamId, { onLine, onError });
    agent.socket.emit('agent:logs:subscribe', { streamId, containerId, tail });

    return () => {
      this.logListeners.delete(streamId);
      const current = this.agents.get(hostId);
      current?.socket.emit('agent:logs:unsubscribe', { streamId });
    };
  }

  getConnectedCount(): number {
    return this.agents.size;
  }

  isAttached(): boolean {
    return this.nsp !== null;
  }
}

export const agentTunnelHub = new AgentTunnelHub();
