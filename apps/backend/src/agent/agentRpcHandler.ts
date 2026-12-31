import {
  AGENT_MUTATION_METHODS,
  type AgentRpcRequest,
  type AgentRpcResponse,
  type ContainerAction,
} from '@docker-universe/shared';
import type { DockerAdapter, LogQueryOptions } from '../services/docker/DockerAdapter.js';
import { AppError, ReadOnlyDockerProxyError, ValidationError } from '../utils/errors.js';

export async function executeAgentRpc(
  adapter: DockerAdapter,
  req: AgentRpcRequest,
  readOnly: boolean,
): Promise<AgentRpcResponse> {
  const params = req.params ?? {};

  try {
    if (readOnly && AGENT_MUTATION_METHODS.has(req.method)) {
      throw new ReadOnlyDockerProxyError(req.method);
    }

    let data: unknown;

    switch (req.method) {
      case 'ping':
        data = await adapter.ping();
        break;
      case 'getHostInfo':
        data = await adapter.getHostInfo();
        break;
      case 'getHostMetrics':
        data = await adapter.getHostMetrics();
        break;
      case 'listContainers':
        data = await adapter.listContainers(Boolean(params.includeStats ?? true));
        break;
      case 'inspectContainer':
        data = await adapter.inspectContainer(String(params.id ?? ''));
        break;
      case 'getContainerStats':
        data = await adapter.getContainerStats(String(params.id ?? ''));
        break;
      case 'getContainerLogs':
        data = await adapter.getContainerLogs(
          String(params.id ?? ''),
          (params.options ?? {}) as LogQueryOptions,
        );
        break;
      case 'performContainerAction':
        await adapter.performContainerAction(
          String(params.id ?? ''),
          String(params.action ?? '') as ContainerAction,
          params.timeoutSeconds !== undefined ? Number(params.timeoutSeconds) : undefined,
        );
        data = { ok: true };
        break;
      case 'listNetworks':
        data = await adapter.listNetworks();
        break;
      case 'inspectNetwork':
        data = await adapter.inspectNetwork(String(params.id ?? ''));
        break;
      case 'listVolumes':
        data = await adapter.listVolumes();
        break;
      case 'inspectVolume':
        data = await adapter.inspectVolume(String(params.name ?? ''));
        break;
      case 'removeVolume':
        await adapter.removeVolume(String(params.name ?? ''));
        data = { ok: true };
        break;
      case 'pruneUnusedVolumes':
        data = await adapter.pruneUnusedVolumes(
          Array.isArray(params.names) ? (params.names as string[]) : undefined,
        );
        break;
      case 'listImages':
        data = await adapter.listImages();
        break;
      case 'pruneImages':
        data = await adapter.pruneImages(Boolean(params.danglingOnly ?? true));
        break;
      case 'checkImageUpdate':
        data = await adapter.checkImageUpdate(
          String(params.imageRef ?? ''),
          params.localImageId ? String(params.localImageId) : undefined,
        );
        break;
      case 'pullImage':
        data = await adapter.pullImage(String(params.imageRef ?? ''));
        break;
      case 'updateContainer':
        data = await adapter.updateContainer(String(params.id ?? ''));
        break;
      default:
        throw new ValidationError(`Unsupported agent RPC method: ${String(req.method)}`);
    }

    return { id: req.id, ok: true, data };
  } catch (err) {
    if (err instanceof AppError) {
      return {
        id: req.id,
        ok: false,
        error: {
          message: err.message,
          code: err.code,
          statusCode: err.statusCode,
        },
      };
    }
    return {
      id: req.id,
      ok: false,
      error: {
        message: err instanceof Error ? err.message : 'Agent RPC execution failed',
        code: 'AGENT_RPC_ERROR',
        statusCode: 500,
      },
    };
  }
}
