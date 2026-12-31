import http from 'node:http';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import type { AgentRpcRequest } from '@docker-universe/shared';
import type { DockerAdapter } from '../services/docker/DockerAdapter.js';
import { logger } from '../config/logger.js';
import { extractAgentKeyFromHeaders, verifyAgentSharedKey } from './agentAuth.js';
import { executeAgentRpc } from './agentRpcHandler.js';

export interface AgentDirectServerHandle {
  close: () => Promise<void>;
}

export function startAgentDirectServer(options: {
  adapter: DockerAdapter;
  hostId: string;
  agentKey: string;
  readOnly: boolean;
  bindHost: string;
  port: number;
}): AgentDirectServerHandle {
  const app = express();
  app.use(helmet());
  app.use(express.json({ limit: '512kb' }));

  const requireAgentKey = (req: Request, res: Response, next: NextFunction): void => {
    const provided = extractAgentKeyFromHeaders(req.headers);
    if (!verifyAgentSharedKey(options.agentKey, provided)) {
      res.status(401).json({
        ok: false,
        error: { message: 'Invalid or missing agent shared key', code: 'UNAUTHORIZED' },
      });
      return;
    }
    next();
  };

  app.get('/agent/v1/health', requireAgentKey, async (_req, res) => {
    const dockerConnected = await options.adapter.ping();
    res.json({
      ok: true,
      hostId: options.hostId,
      readOnly: options.readOnly,
      dockerConnected,
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/agent/v1/rpc', requireAgentKey, async (req, res) => {
    const body = req.body as Partial<AgentRpcRequest>;
    if (!body?.id || !body?.method) {
      res.status(400).json({
        id: body?.id ?? 'unknown',
        ok: false,
        error: { message: 'RPC request requires id and method', code: 'VALIDATION_ERROR' },
      });
      return;
    }
    const response = await executeAgentRpc(
      options.adapter,
      { id: body.id, method: body.method, params: body.params },
      options.readOnly,
    );
    res.status(response.ok ? 200 : (response.error?.statusCode ?? 500)).json(response);
  });

  app.get('/agent/v1/events/stream', requireAgentKey, async (req, res) => {
    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write('\n');
    }, 20_000);

    let unsubscribe: (() => void) | null = null;
    try {
      unsubscribe = await options.adapter.subscribeEvents(
        (event) => {
          if (!res.writableEnded) {
            res.write(`${JSON.stringify(event)}\n`);
          }
        },
        (err) => {
          logger.debug({ err }, 'Agent direct event stream error');
        },
      );
    } catch (err) {
      clearInterval(heartbeat);
      if (!res.writableEnded) res.end();
      logger.warn({ err }, 'Failed to open Docker events stream in direct agent mode');
      return;
    }

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe?.();
      if (!res.writableEnded) res.end();
    });
  });

  app.get('/agent/v1/logs/stream', requireAgentKey, async (req, res) => {
    const containerId = String(req.query.containerId ?? '').trim();
    const rawTail = Number(req.query.tail ?? 200);
    const tail = Number.isFinite(rawTail) ? Math.min(Math.max(Math.trunc(rawTail), 10), 500) : 200;

    if (!containerId || !/^[a-zA-Z0-9_.-]+$/.test(containerId)) {
      res.status(400).json({ ok: false, error: { message: 'Invalid containerId' } });
      return;
    }

    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    let closed = false;
    let cleanup: (() => void) | null = null;

    req.on('close', () => {
      closed = true;
      cleanup?.();
      if (!res.writableEnded) res.end();
    });

    try {
      const stop = await options.adapter.streamContainerLogs(
        containerId,
        tail,
        (line) => {
          if (!res.writableEnded) {
            res.write(`${JSON.stringify(line)}\n`);
          }
        },
        (err) => {
          logger.debug({ err, containerId }, 'Agent direct log stream error');
        },
      );
      if (closed) {
        stop();
      } else {
        cleanup = stop;
      }
    } catch (err) {
      logger.warn({ err, containerId }, 'Failed to stream container logs in direct agent mode');
      if (!res.writableEnded) res.end();
    }
  });

  const server = http.createServer(app);
  server.listen(options.port, options.bindHost, () => {
    logger.info(
      { hostId: options.hostId, bindHost: options.bindHost, port: options.port, readOnly: options.readOnly },
      'Docker Universe Agent direct HTTP server listening',
    );
  });

  return {
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
