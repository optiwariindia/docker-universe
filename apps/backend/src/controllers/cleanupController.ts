import type { NextFunction, Request, Response } from 'express';
import { recordAuditLog } from '../services/auth/AuditService.js';
import { realtimeMonitorService } from '../services/monitoring/RealtimeMonitorService.js';
import { ValidationError } from '../utils/errors.js';
import { getRequestHostEntry } from '../utils/requestHost.js';

export const VOLUME_PRUNE_CONFIRM_PHRASE = 'DELETE UNUSED VOLUMES';

export async function pruneImagesController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const entry = getRequestHostEntry(req);
  const { confirm, danglingOnly = true } = (req.body ?? {}) as {
    confirm?: boolean;
    danglingOnly?: boolean;
  };

  try {
    if (confirm !== true) {
      throw new ValidationError('Cleaning unused images requires explicit confirmation (confirm: true).');
    }

    const result = await entry.adapter.pruneImages(danglingOnly);

    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'image.prune',
        targetType: 'container',
        targetId: danglingOnly ? 'dangling' : 'all-unused',
        targetName: danglingOnly ? 'Dangling Images' : 'All Unused Images',
        hostId: entry.hostId,
        status: 'success',
        details: `${result.message} Reclaimed ${result.spaceReclaimedBytes} bytes.`,
        ipAddress: req.ip || '',
      });
    }

    void realtimeMonitorService.pollOverview(entry.hostId);
    res.json(result);
  } catch (err) {
    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'image.prune',
        targetType: 'container',
        targetId: danglingOnly ? 'dangling' : 'all-unused',
        targetName: 'Unused Images',
        hostId: entry.hostId,
        status: 'failure',
        details: err instanceof Error ? err.message : 'Image prune failed',
        ipAddress: req.ip || '',
      });
    }
    next(err);
  }
}

export async function listUnusedVolumesController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entry = getRequestHostEntry(req);
    const all = await entry.adapter.listVolumes();
    const unused = all.filter((v) => v.associatedContainersCount === 0);
    res.json({
      volumes: unused,
      confirmPhrase: VOLUME_PRUNE_CONFIRM_PHRASE,
    });
  } catch (err) {
    next(err);
  }
}

export async function pruneVolumesController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const entry = getRequestHostEntry(req);
  const { confirm, confirmPhrase, names } = (req.body ?? {}) as {
    confirm?: boolean;
    confirmPhrase?: string;
    names?: string[];
  };

  try {
    if (confirm !== true) {
      throw new ValidationError('Deleting unused volumes requires explicit confirmation (confirm: true).');
    }
    if (confirmPhrase !== VOLUME_PRUNE_CONFIRM_PHRASE) {
      throw new ValidationError(
        `Safety safeguard: type the exact confirmation phrase '${VOLUME_PRUNE_CONFIRM_PHRASE}'.`,
      );
    }

    const result = await entry.adapter.pruneUnusedVolumes(names);

    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'volume.prune',
        targetType: 'container',
        targetId: 'unused-volumes',
        targetName: `${result.deletedCount} volume(s)`,
        hostId: entry.hostId,
        status: result.failedCount > 0 ? 'failure' : 'success',
        details: result.message,
        ipAddress: req.ip || '',
      });
    }

    void realtimeMonitorService.pollOverview(entry.hostId);
    res.json(result);
  } catch (err) {
    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'volume.prune',
        targetType: 'container',
        targetId: 'unused-volumes',
        targetName: 'Unused Volumes',
        hostId: entry.hostId,
        status: 'failure',
        details: err instanceof Error ? err.message : 'Volume prune failed',
        ipAddress: req.ip || '',
      });
    }
    next(err);
  }
}

export async function deleteVolumeController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const entry = getRequestHostEntry(req);
  const name = String(req.params.name);
  const { confirm, confirmName } = (req.body ?? {}) as {
    confirm?: boolean;
    confirmName?: string;
  };

  try {
    if (confirm !== true) {
      throw new ValidationError('Deleting a volume requires explicit confirmation (confirm: true).');
    }
    if (confirmName !== name) {
      throw new ValidationError(
        `Safety safeguard: confirmName must exactly match '${name}'.`,
      );
    }

    await entry.adapter.removeVolume(name);

    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'volume.delete',
        targetType: 'container',
        targetId: name,
        targetName: name,
        hostId: entry.hostId,
        status: 'success',
        details: `Deleted unused volume '${name}'`,
        ipAddress: req.ip || '',
      });
    }

    void realtimeMonitorService.pollOverview(entry.hostId);
    res.json({ ok: true, name, message: `Volume '${name}' deleted.` });
  } catch (err) {
    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'volume.delete',
        targetType: 'container',
        targetId: name,
        targetName: name,
        hostId: entry.hostId,
        status: 'failure',
        details: err instanceof Error ? err.message : 'Volume deletion failed',
        ipAddress: req.ip || '',
      });
    }
    next(err);
  }
}
