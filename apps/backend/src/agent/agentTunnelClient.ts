import { io, type Socket } from 'socket.io-client';
import type { AgentToServerEvents, ServerToAgentEvents } from '@docker-universe/shared';
import type { DockerAdapter } from '../services/docker/DockerAdapter.js';
import { logger } from '../config/logger.js';
import { executeAgentRpc } from './agentRpcHandler.js';

export interface AgentTunnelClientHandle {
  close: () => void;
}

export function startAgentTunnelClient(options: {
  adapter: DockerAdapter;
  hostId: string;
  name: string;
  agentKey: string;
  serverUrl: string;
  readOnly: boolean;
}): AgentTunnelClientHandle {
  const baseUrl = options.serverUrl.trim().replace(/\/+$/, '');
  const namespaceUrl = `${baseUrl}/agent`;

  const socket = io(namespaceUrl, {
    auth: {
      hostId: options.hostId,
      key: options.agentKey,
    },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 2000,
    reconnectionDelayMax: 15_000,
    timeout: 15_000,
  }) as Socket<ServerToAgentEvents, AgentToServerEvents>;

  let unsubscribeDockerEvents: (() => void) | null = null;
  const activeLogStreams = new Map<string, () => void>();

  const cleanupStreams = () => {
    unsubscribeDockerEvents?.();
    unsubscribeDockerEvents = null;
    for (const stop of activeLogStreams.values()) {
      stop();
    }
    activeLogStreams.clear();
  };

  socket.on('connect', () => {
    logger.info(
      { hostId: options.hostId, serverUrl: namespaceUrl, readOnly: options.readOnly },
      'Connected to Docker Universe server via reverse tunnel',
    );
    socket.emit('agent:hello', {
      hostId: options.hostId,
      name: options.name,
      readOnly: options.readOnly,
      agentVersion: '1.0.0',
    });

    if (!unsubscribeDockerEvents) {
      void options.adapter
        .subscribeEvents(
          (event) => {
            socket.emit('agent:docker-event', event);
          },
          (err) => {
            logger.warn({ err }, 'Agent tunnel Docker events stream error');
          },
        )
        .then((unsub) => {
          if (socket.connected) {
            unsubscribeDockerEvents = unsub;
          } else {
            unsub();
          }
        })
        .catch((err) => {
          logger.warn({ err }, 'Failed to subscribe to Docker events in agent tunnel mode');
        });
    }
  });

  socket.on('disconnect', (reason) => {
    logger.warn({ reason, hostId: options.hostId }, 'Disconnected from Docker Universe server');
    cleanupStreams();
  });

  socket.on('connect_error', (err) => {
    logger.warn(
      { err: err.message, serverUrl: namespaceUrl },
      'Unable to connect to Docker Universe server; retrying',
    );
  });

  socket.on('agent:rpc:request', (req) => {
    void executeAgentRpc(options.adapter, req, options.readOnly).then((response) => {
      socket.emit('agent:rpc:response', response);
    });
  });

  socket.on('agent:logs:subscribe', ({ streamId, containerId, tail }) => {
    if (activeLogStreams.has(streamId)) return;
    void options.adapter
      .streamContainerLogs(
        containerId,
        tail,
        (line) => {
          socket.emit('agent:logs:line', { streamId, containerId, line });
        },
        (err) => {
          socket.emit('agent:logs:error', {
            streamId,
            containerId,
            message: err.message,
          });
        },
      )
      .then((stop) => {
        activeLogStreams.set(streamId, stop);
      })
      .catch((err) => {
        socket.emit('agent:logs:error', {
          streamId,
          containerId,
          message: err instanceof Error ? err.message : 'Unable to stream container logs',
        });
      });
  });

  socket.on('agent:logs:unsubscribe', ({ streamId }) => {
    const stop = activeLogStreams.get(streamId);
    if (stop) {
      stop();
      activeLogStreams.delete(streamId);
    }
  });

  return {
    close: () => {
      cleanupStreams();
      socket.disconnect();
    },
  };
}
