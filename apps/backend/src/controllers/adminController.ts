import type { NextFunction, Request, Response } from 'express';
import type { HostConnectionMode } from '@docker-universe/shared';
import { generateAgentKey } from '../agent/agentAuth.js';
import { isDatabaseConnected } from '../config/database.js';
import { env } from '../config/env.js';
import { AppSettingsModel } from '../models/AppSettings.js';
import { type DockerHostDocument, DockerHostModel } from '../models/DockerHost.js';
import { listAuditLogs, recordAuditLog } from '../services/auth/AuditService.js';
import { agentTunnelHub, hostManager, slugifyHostId } from '../services/docker/index.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { getPreferredHostInterface, setPreferredHostInterface } from '../utils/hostMetrics.js';
import { getRequestHostEntry } from '../utils/requestHost.js';
import { encryptSecret } from '../utils/secretCrypto.js';

function toHostConfigItem(d: DockerHostDocument) {
  return {
    id: d.hostId,
    name: d.name,
    mode: d.mode,
    endpoint: d.endpoint,
    isDefault: d.isDefault,
    isEnabled: d.isEnabled,
    readOnly: d.readOnly,
    hasTlsCerts: Boolean(d.tlsCaEncrypted && d.tlsCertEncrypted && d.tlsKeyEncrypted),
    hasAgentKey: Boolean(d.agentKeyEncrypted),
    tunnelConnected:
      d.mode === 'agent-tunnel' ? agentTunnelHub.isConnected(d.hostId) : undefined,
    description: d.description,
    createdAt: new Date(d.createdAt).toISOString(),
    updatedAt: new Date(d.updatedAt).toISOString(),
  };
}

export async function getSettingsController(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!isDatabaseConnected()) {
      res.json({
        id: 'default',
        monitoring: {
          statsIntervalMs: env.POLL_STATS_INTERVAL_MS,
          containersIntervalMs: env.POLL_CONTAINERS_INTERVAL_MS,
          topologyIntervalMs: env.POLL_TOPOLOGY_INTERVAL_MS,
          metricsRetentionDays: env.METRICS_RETENTION_DAYS,
          auditRetentionDays: env.AUDIT_RETENTION_DAYS,
          enable3DByDefault: true,
          defaultLogTailLines: 200,
          preferredHostInterface: getPreferredHostInterface() ?? '',
        },
        updatedAt: new Date().toISOString(),
        updatedBy: 'system',
      });
      return;
    }

    const doc = await AppSettingsModel.findOne({ key: 'global' });
    res.json({
      id: doc ? String(doc._id) : 'global',
      monitoring: doc?.monitoring ?? {
        statsIntervalMs: env.POLL_STATS_INTERVAL_MS,
        containersIntervalMs: env.POLL_CONTAINERS_INTERVAL_MS,
        topologyIntervalMs: env.POLL_TOPOLOGY_INTERVAL_MS,
        metricsRetentionDays: env.METRICS_RETENTION_DAYS,
        auditRetentionDays: env.AUDIT_RETENTION_DAYS,
        enable3DByDefault: true,
        defaultLogTailLines: 200,
        preferredHostInterface: getPreferredHostInterface() ?? '',
      },
      updatedAt: doc?.updatedAt?.toISOString() ?? new Date().toISOString(),
      updatedBy: doc?.updatedBy ?? 'system',
    });
  } catch (err) {
    next(err);
  }
}

export async function updateSettingsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { monitoring } = req.body as {
      monitoring: Record<string, unknown> & { preferredHostInterface?: string };
    };
    const updatedBy = req.user?.username ?? 'system';

    const doc = await AppSettingsModel.findOneAndUpdate(
      { key: 'global' },
      { $set: { monitoring, updatedBy } },
      { new: true, upsert: true },
    );

    if (monitoring.preferredHostInterface !== undefined) {
      setPreferredHostInterface(monitoring.preferredHostInterface || null);
    }

    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'settings.update',
        targetType: 'settings',
        targetId: 'global',
        targetName: 'Application Settings',
        status: 'success',
        details: 'Updated monitoring preferences',
        ipAddress: req.ip || '',
      });
    }

    res.json({
      id: String(doc._id),
      monitoring: doc.monitoring,
      updatedAt: doc.updatedAt.toISOString(),
      updatedBy: doc.updatedBy,
    });
  } catch (err) {
    next(err);
  }
}

export async function updateHostNetworkController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { interfaceName } = req.body as { interfaceName: string | null };
    const normalized = interfaceName?.trim() || '';
    const updatedBy = req.user?.username ?? 'system';

    setPreferredHostInterface(normalized || null);

    if (isDatabaseConnected()) {
      await AppSettingsModel.findOneAndUpdate(
        { key: 'global' },
        {
          $set: {
            'monitoring.preferredHostInterface': normalized,
            updatedBy,
          },
        },
        { new: true, upsert: true },
      );
    }

    const entry = getRequestHostEntry(req);

    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'host.network.update',
        targetType: 'host',
        targetId: entry.hostId,
        targetName: normalized || 'auto-detect',
        status: 'success',
        details: normalized
          ? `Set primary host network interface override to '${normalized}'`
          : 'Reset primary host network interface to automatic detection',
        ipAddress: req.ip || '',
      });
    }

    const metrics = await entry.adapter.getHostMetrics();
    res.json({
      ok: true,
      preferredHostInterface: normalized || null,
      metrics,
    });
  } catch (err) {
    next(err);
  }
}

export async function listHostConfigsController(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!isDatabaseConnected()) {
      res.json({ hosts: [] });
      return;
    }
    const docs = await DockerHostModel.find().sort({ isDefault: -1, name: 1 });
    res.json({
      hosts: docs.map(toHostConfigItem),
    });
  } catch (err) {
    next(err);
  }
}

export async function createHostConfigController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!isDatabaseConnected()) {
      throw new AppError('Database is unavailable', 503, 'DB_UNAVAILABLE');
    }

    const body = req.body as {
      hostId?: string;
      name: string;
      mode: HostConnectionMode;
      endpoint?: string;
      readOnly: boolean;
      isEnabled: boolean;
      isDefault: boolean;
      description: string;
      tlsCaPem?: string;
      tlsCertPem?: string;
      tlsKeyPem?: string;
      agentKey?: string;
    };

    const hostId = (body.hostId?.trim().toLowerCase() || slugifyHostId(body.name)).slice(0, 48);
    const existing = await DockerHostModel.findOne({ hostId });
    if (existing) {
      throw new AppError(`Docker host with ID '${hostId}' already exists`, 409, 'CONFLICT');
    }

    const isAgentMode = body.mode === 'agent-direct' || body.mode === 'agent-tunnel';
    const rawEndpoint = (body.endpoint ?? '').trim();
    const resolvedEndpoint =
      body.mode === 'agent-tunnel' ? rawEndpoint || `agent-tunnel://${hostId}` : rawEndpoint;

    if (!resolvedEndpoint) {
      throw new ValidationError(`Endpoint URL is required for mode '${body.mode}'.`);
    }

    let generatedAgentKey: string | undefined;
    let agentKeyEncrypted = '';
    if (isAgentMode) {
      const chosenKey = body.agentKey?.trim() || generateAgentKey();
      if (chosenKey.length < 16) {
        throw new ValidationError('Agent shared key must be at least 16 characters.');
      }
      generatedAgentKey = chosenKey;
      agentKeyEncrypted = encryptSecret(chosenKey);
    }

    if (body.isDefault) {
      await DockerHostModel.updateMany({}, { $set: { isDefault: false } });
    }

    const created = await DockerHostModel.create({
      hostId,
      name: body.name,
      mode: body.mode,
      endpoint: resolvedEndpoint,
      readOnly: body.readOnly,
      isEnabled: body.isEnabled,
      isDefault: body.isDefault,
      description: body.description ?? '',
      tlsCaEncrypted: body.tlsCaPem?.trim() ? encryptSecret(body.tlsCaPem.trim()) : '',
      tlsCertEncrypted: body.tlsCertPem?.trim() ? encryptSecret(body.tlsCertPem.trim()) : '',
      tlsKeyEncrypted: body.tlsKeyPem?.trim() ? encryptSecret(body.tlsKeyPem.trim()) : '',
      agentKeyEncrypted,
    });

    await hostManager.syncFromDatabase();

    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'host.create',
        targetType: 'host',
        targetId: created.hostId,
        targetName: created.name,
        hostId: created.hostId,
        status: 'success',
        details: `Added Docker host '${created.name}' (${created.mode}: ${created.endpoint})`,
        ipAddress: req.ip || '',
      });
    }

    res.status(201).json({
      host: toHostConfigItem(created),
      ...(generatedAgentKey ? { generatedAgentKey } : {}),
    });
  } catch (err) {
    next(err);
  }
}

export async function updateHostConfigController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!isDatabaseConnected()) {
      throw new AppError('Database is unavailable', 503, 'DB_UNAVAILABLE');
    }

    const hostId = String(req.params.id).trim();
    const doc = await DockerHostModel.findOne({ hostId });
    if (!doc) {
      throw new NotFoundError('Docker host', hostId);
    }

    const body = req.body as {
      name?: string;
      mode?: HostConnectionMode;
      endpoint?: string;
      readOnly?: boolean;
      isEnabled?: boolean;
      isDefault?: boolean;
      description?: string;
      tlsCaPem?: string;
      tlsCertPem?: string;
      tlsKeyPem?: string;
      agentKey?: string;
    };

    if (body.isEnabled === false) {
      const otherEnabled = await DockerHostModel.countDocuments({
        hostId: { $ne: hostId },
        isEnabled: true,
      });
      if (otherEnabled === 0) {
        throw new ValidationError('At least one Docker host must remain enabled.');
      }
    }

    if (body.isDefault === true) {
      await DockerHostModel.updateMany(
        { hostId: { $ne: hostId } },
        { $set: { isDefault: false } },
      );
      doc.isDefault = true;
    } else if (body.isDefault === false) {
      doc.isDefault = false;
    }

    if (body.name !== undefined) doc.name = body.name;
    if (body.mode !== undefined) doc.mode = body.mode;
    if (body.endpoint !== undefined) {
      doc.endpoint =
        (body.mode ?? doc.mode) === 'agent-tunnel'
          ? body.endpoint.trim() || `agent-tunnel://${doc.hostId}`
          : body.endpoint.trim();
    }
    if (body.readOnly !== undefined) doc.readOnly = body.readOnly;
    if (body.isEnabled !== undefined) doc.isEnabled = body.isEnabled;
    if (body.description !== undefined) doc.description = body.description;
    if (body.tlsCaPem?.trim()) doc.tlsCaEncrypted = encryptSecret(body.tlsCaPem.trim());
    if (body.tlsCertPem?.trim()) doc.tlsCertEncrypted = encryptSecret(body.tlsCertPem.trim());
    if (body.tlsKeyPem?.trim()) doc.tlsKeyEncrypted = encryptSecret(body.tlsKeyPem.trim());

    let updatedAgentKey = false;
    if (body.agentKey?.trim()) {
      if (body.agentKey.trim().length < 16) {
        throw new ValidationError('Agent shared key must be at least 16 characters.');
      }
      doc.agentKeyEncrypted = encryptSecret(body.agentKey.trim());
      updatedAgentKey = true;
    }

    await doc.save();
    if (updatedAgentKey || doc.isEnabled === false) {
      agentTunnelHub.disconnectHost(doc.hostId);
    }
    await hostManager.syncFromDatabase();

    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'host.update',
        targetType: 'host',
        targetId: doc.hostId,
        targetName: doc.name,
        hostId: doc.hostId,
        status: 'success',
        details: `Updated Docker host '${doc.name}' (${doc.mode}: ${doc.endpoint})`,
        ipAddress: req.ip || '',
      });
    }

    res.json({ host: toHostConfigItem(doc) });
  } catch (err) {
    next(err);
  }
}

export async function deleteHostConfigController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!isDatabaseConnected()) {
      throw new AppError('Database is unavailable', 503, 'DB_UNAVAILABLE');
    }

    const hostId = String(req.params.id).trim();
    if (hostId === 'local-docker') {
      throw new ValidationError(
        "The primary 'local-docker' host cannot be deleted. You can disable or update it instead.",
      );
    }

    const deleted = await DockerHostModel.findOneAndDelete({ hostId });
    if (!deleted) {
      throw new NotFoundError('Docker host', hostId);
    }

    if (deleted.isDefault) {
      await DockerHostModel.findOneAndUpdate(
        { isEnabled: true },
        { $set: { isDefault: true } },
        { sort: { createdAt: 1 } },
      );
    }

    await hostManager.syncFromDatabase();

    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'host.delete',
        targetType: 'host',
        targetId: deleted.hostId,
        targetName: deleted.name,
        hostId: deleted.hostId,
        status: 'success',
        details: `Deleted Docker host '${deleted.name}' (${deleted.hostId})`,
        ipAddress: req.ip || '',
      });
    }

    res.json({ deleted: true, id: deleted.hostId });
  } catch (err) {
    next(err);
  }
}

export async function testHostConfigController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!isDatabaseConnected()) {
      throw new AppError('Database is unavailable', 503, 'DB_UNAVAILABLE');
    }

    const hostId = String(req.params.id).trim();
    const doc = await DockerHostModel.findOne({ hostId });
    if (!doc) {
      throw new NotFoundError('Docker host', hostId);
    }

    const result = await hostManager.testHostDoc(doc);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

export async function rotateHostAgentKeyController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!isDatabaseConnected()) {
      throw new AppError('Database is unavailable', 503, 'DB_UNAVAILABLE');
    }

    const hostId = String(req.params.id).trim();
    const doc = await DockerHostModel.findOne({ hostId });
    if (!doc) {
      throw new NotFoundError('Docker host', hostId);
    }
    if (doc.mode !== 'agent-direct' && doc.mode !== 'agent-tunnel') {
      throw new ValidationError('Agent shared keys only apply to agent-direct or agent-tunnel hosts.');
    }

    const generatedAgentKey = generateAgentKey();
    doc.agentKeyEncrypted = encryptSecret(generatedAgentKey);
    await doc.save();

    agentTunnelHub.disconnectHost(hostId);
    await hostManager.syncFromDatabase();

    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'host.agent_key.rotate',
        targetType: 'host',
        targetId: doc.hostId,
        targetName: doc.name,
        hostId: doc.hostId,
        status: 'success',
        details: `Rotated shared key for Docker Universe Agent '${doc.name}'`,
        ipAddress: req.ip || '',
      });
    }

    res.json({
      host: toHostConfigItem(doc),
      generatedAgentKey,
    });
  } catch (err) {
    next(err);
  }
}

export async function listAuditLogsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const page = Number(req.query.page ?? 1);
    const limit = Number(req.query.limit ?? 25);
    const result = await listAuditLogs(page, limit);
    res.json(result);
  } catch (err) {
    next(err);
  }
}
