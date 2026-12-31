import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { hostManager } from '../services/docker/index.js';
import { realtimeMonitorService } from '../services/monitoring/RealtimeMonitorService.js';

function initSseResponse(res: Response): (event: string, data: unknown) => void {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  res.write('retry: 3000\n\n');

  return (event: string, data: unknown) => {
    if (res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
}

function resolveStreamHostId(req: Request): string {
  const raw = typeof req.query.hostId === 'string' ? req.query.hostId.trim() : '';
  if (!raw) return hostManager.getDefaultHostId();
  try {
    return hostManager.getEntry(raw).hostId;
  } catch {
    return hostManager.getDefaultHostId();
  }
}

export function sseStreamController(req: Request, res: Response): void {
  const clientId = crypto.randomUUID();
  const hostId = resolveStreamHostId(req);
  const send = initSseResponse(res);

  const unregister = realtimeMonitorService.registerSseClient({
    id: clientId,
    hostId,
    send,
  });

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      res.write(': keepalive\n\n');
    }
  }, 20_000);

  req.on('close', () => {
    clearInterval(heartbeat);
    unregister();
    if (!res.writableEnded) {
      res.end();
    }
  });
}

export async function sseContainerLogsController(req: Request, res: Response): Promise<void> {
  const containerId = String(req.params.id);
  const hostId = resolveStreamHostId(req);
  const rawTail = Number(req.query.tail ?? 200);
  const tail = Number.isFinite(rawTail) ? Math.min(Math.max(Math.trunc(rawTail), 10), 500) : 200;

  const subscriberId = crypto.randomUUID();
  const send = initSseResponse(res);

  let closed = false;
  let unsubscribe: (() => void) | null = null;

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      res.write(': keepalive\n\n');
    }
  }, 20_000);

  req.on('close', () => {
    closed = true;
    clearInterval(heartbeat);
    unsubscribe?.();
    if (!res.writableEnded) {
      res.end();
    }
  });

  const unsub = await realtimeMonitorService.subscribeSseLogs(
    subscriberId,
    containerId,
    tail,
    (payload) => {
      send('container:log', payload);
    },
    hostId,
  );

  if (closed) {
    unsub();
  } else {
    unsubscribe = unsub;
  }
}
