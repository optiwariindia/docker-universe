import type { NextFunction, Request, Response } from 'express';
import type { ContainerAction } from '@docker-universe/shared';
import { isDatabaseConnected } from '../config/database.js';
import { recordAuditLog } from '../services/auth/AuditService.js';
import { hostManager } from '../services/docker/index.js';
import { metricsPersistenceService } from '../services/monitoring/MetricsPersistenceService.js';
import { realtimeMonitorService } from '../services/monitoring/RealtimeMonitorService.js';
import { ValidationError } from '../utils/errors.js';
import { getRequestHostEntry } from '../utils/requestHost.js';

export async function healthController(_req: Request, res: Response): Promise<void> {
  const defaultEntry = hostManager.getEntry();
  const dockerConnected = await defaultEntry.adapter.ping();
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    databaseConnected: isDatabaseConnected(),
    hostsCount: hostManager.listEntries().length,
    docker: {
      connected: dockerConnected,
      adapter: defaultEntry.adapter.mode,
      readOnly: defaultEntry.adapter.readOnly,
    },
  });
}

export async function listHostsController(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entries = hostManager.listEntries();
    const hosts = await Promise.all(entries.map((entry) => entry.adapter.getHostInfo()));
    res.json({ hosts });
  } catch (err) {
    next(err);
  }
}

export async function overviewController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entry = getRequestHostEntry(req);
    const overview = await entry.discovery.getOverview();
    res.json(overview);
  } catch (err) {
    next(err);
  }
}

export async function listStacksController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entry = getRequestHostEntry(req);
    const data = await entry.discovery.listStacks();
    res.json(data);
  } catch (err) {
    next(err);
  }
}

export async function getStackDetailController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entry = getRequestHostEntry(req);
    const name = String(req.params.name);
    const detail = await entry.discovery.getStackDetail(name);
    res.json(detail);
  } catch (err) {
    next(err);
  }
}

export async function listContainersController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entry = getRequestHostEntry(req);
    let containers = await entry.adapter.listContainers(true);
    const { search, state, stack } = req.query as {
      search?: string;
      state?: string;
      stack?: string;
    };

    if (search && search.trim()) {
      const q = search.trim().toLowerCase();
      containers = containers.filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.shortId.toLowerCase().includes(q) ||
          c.image.toLowerCase().includes(q) ||
          (c.stackName?.toLowerCase().includes(q) ?? false),
      );
    }

    if (state && state !== 'all') {
      if (state === 'stopped') {
        containers = containers.filter(
          (c) => c.state === 'exited' || c.state === 'dead' || c.state === 'created',
        );
      } else if (state === 'unhealthy') {
        containers = containers.filter((c) => c.health === 'unhealthy');
      } else {
        containers = containers.filter((c) => c.state === state);
      }
    }

    if (stack) {
      containers =
        stack === '__unassigned__'
          ? containers.filter((c) => !c.stackName)
          : containers.filter((c) => c.stackName === stack);
    }

    res.json({ containers });
  } catch (err) {
    next(err);
  }
}

export async function getContainerDetailController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entry = getRequestHostEntry(req);
    const id = String(req.params.id);
    const detail = await entry.adapter.inspectContainer(id);
    res.json(detail);
  } catch (err) {
    next(err);
  }
}

export async function getContainerStatsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entry = getRequestHostEntry(req);
    const id = String(req.params.id);
    const hours = Number(req.query.hours ?? 1);
    const [current, history] = await Promise.all([
      entry.adapter.getContainerStats(id).catch(() => null),
      metricsPersistenceService.getContainerHistory(id, hours, entry.hostId),
    ]);
    res.json({ current, history });
  } catch (err) {
    next(err);
  }
}

export async function getContainerLogsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entry = getRequestHostEntry(req);
    const id = String(req.params.id);
    const { tail, since, search, stream } = req.query as {
      tail?: number;
      since?: number;
      search?: string;
      stream?: 'all' | 'stdout' | 'stderr';
    };

    const lines = await entry.adapter.getContainerLogs(id, {
      tail: Number(tail ?? 200),
      since: since ? Number(since) : undefined,
      search,
      stream: stream ?? 'all',
    });

    res.json({ containerId: id, lines });
  } catch (err) {
    next(err);
  }
}

const DISRUPTIVE_ACTIONS = new Set<ContainerAction>(['stop', 'restart', 'pause']);

export function makeContainerActionController(action: ContainerAction) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const entry = getRequestHostEntry(req);
    const id = String(req.params.id);
    const { confirm, timeoutSeconds } = (req.body ?? {}) as {
      confirm?: boolean;
      timeoutSeconds?: number;
    };

    try {
      if (DISRUPTIVE_ACTIONS.has(action) && confirm !== true) {
        throw new ValidationError(
          `Action '${action}' is disruptive and requires explicit confirmation (confirm: true).`,
        );
      }

      let targetName = id;
      try {
        const info = await entry.adapter.inspectContainer(id);
        targetName = info.name;
      } catch {
        // Proceed to let performContainerAction handle missing container error
      }

      await entry.adapter.performContainerAction(id, action, timeoutSeconds ?? 10);

      if (req.user) {
        await recordAuditLog({
          userId: req.user.sub,
          username: req.user.username,
          role: req.user.role,
          action: `container.${action}`,
          targetType: 'container',
          targetId: id,
          targetName,
          hostId: entry.hostId,
          status: 'success',
          details: `Executed ${action} on container ${targetName}`,
          ipAddress: req.ip || '',
        });
      }

      void realtimeMonitorService.pollContainers(entry.hostId);
      void realtimeMonitorService.pollOverview(entry.hostId);

      res.json({ ok: true, action, containerId: id });
    } catch (err) {
      if (req.user) {
        await recordAuditLog({
          userId: req.user.sub,
          username: req.user.username,
          role: req.user.role,
          action: `container.${action}`,
          targetType: 'container',
          targetId: id,
          targetName: id,
          hostId: entry.hostId,
          status: 'failure',
          details: err instanceof Error ? err.message : 'Action failed',
          ipAddress: req.ip || '',
        });
      }
      next(err);
    }
  };
}

export async function listNetworksController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entry = getRequestHostEntry(req);
    const networks = await entry.adapter.listNetworks();
    res.json({ networks, readOnly: true });
  } catch (err) {
    next(err);
  }
}

export async function getNetworkDetailController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entry = getRequestHostEntry(req);
    const id = String(req.params.id);
    const detail = await entry.adapter.inspectNetwork(id);
    res.json(detail);
  } catch (err) {
    next(err);
  }
}

export async function listVolumesController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entry = getRequestHostEntry(req);
    const volumes = await entry.adapter.listVolumes();
    res.json({ volumes, autoDeleteDisabled: true });
  } catch (err) {
    next(err);
  }
}

export async function getVolumeDetailController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entry = getRequestHostEntry(req);
    const name = String(req.params.name);
    const detail = await entry.adapter.inspectVolume(name);
    res.json(detail);
  } catch (err) {
    next(err);
  }
}

export async function listImagesController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entry = getRequestHostEntry(req);
    const images = await entry.adapter.listImages();
    res.json({ images });
  } catch (err) {
    next(err);
  }
}

export async function hostMetricsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entry = getRequestHostEntry(req);
    const hours = Number(req.query.hours ?? 1);
    const [current, history] = await Promise.all([
      entry.adapter.getHostMetrics(),
      metricsPersistenceService.getHostHistory(entry.hostId, hours),
    ]);
    res.json({ current, history });
  } catch (err) {
    next(err);
  }
}

export async function eventsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entry = getRequestHostEntry(req);
    const limit = Number(req.query.limit ?? 100);
    const type = String(req.query.type ?? 'all');
    const events = realtimeMonitorService.getRecentEvents(limit, type, entry.hostId);
    res.json({ events });
  } catch (err) {
    next(err);
  }
}
