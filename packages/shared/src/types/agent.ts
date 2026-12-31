import type { ContainerLogLine, DockerEventItem } from './docker.js';

export type HostConnectionMode =
  | 'socket'
  | 'proxy'
  | 'tcp-tls'
  | 'agent-direct'
  | 'agent-tunnel'
  | 'mock';

export type AgentRpcMethod =
  | 'ping'
  | 'getHostInfo'
  | 'getHostMetrics'
  | 'listContainers'
  | 'inspectContainer'
  | 'getContainerStats'
  | 'getContainerLogs'
  | 'performContainerAction'
  | 'listNetworks'
  | 'inspectNetwork'
  | 'listVolumes'
  | 'inspectVolume'
  | 'removeVolume'
  | 'pruneUnusedVolumes'
  | 'listImages'
  | 'pruneImages'
  | 'checkImageUpdate'
  | 'pullImage'
  | 'updateContainer';

export interface AgentRpcRequest {
  id: string;
  method: AgentRpcMethod;
  params?: Record<string, unknown>;
}

export interface AgentRpcResponse<T = unknown> {
  id: string;
  ok: boolean;
  data?: T;
  error?: {
    message: string;
    code?: string;
    statusCode?: number;
  };
}

export interface AgentLogLinePayload {
  streamId: string;
  containerId: string;
  line: ContainerLogLine;
}

export interface AgentToServerEvents {
  'agent:hello': (payload: {
    hostId: string;
    name: string;
    readOnly: boolean;
    agentVersion: string;
  }) => void;
  'agent:rpc:response': (payload: AgentRpcResponse) => void;
  'agent:docker-event': (event: DockerEventItem) => void;
  'agent:logs:line': (payload: AgentLogLinePayload) => void;
  'agent:logs:error': (payload: { streamId: string; containerId: string; message: string }) => void;
}

export interface ServerToAgentEvents {
  'agent:rpc:request': (payload: AgentRpcRequest) => void;
  'agent:logs:subscribe': (payload: { streamId: string; containerId: string; tail: number }) => void;
  'agent:logs:unsubscribe': (payload: { streamId: string }) => void;
}

export const AGENT_MUTATION_METHODS = new Set<AgentRpcMethod>([
  'performContainerAction',
  'removeVolume',
  'pruneUnusedVolumes',
  'pruneImages',
  'pullImage',
  'updateContainer',
]);
