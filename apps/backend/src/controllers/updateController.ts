import type { NextFunction, Request, Response } from 'express';
import { recordAuditLog } from '../services/auth/AuditService.js';
import { realtimeMonitorService } from '../services/monitoring/RealtimeMonitorService.js';
import { ValidationError } from '../utils/errors.js';
import { getRequestHostEntry } from '../utils/requestHost.js';

export async function checkImageUpdatesController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entry = getRequestHostEntry(req);
    const force = Boolean(req.query.force);
    const updates = await entry.updates.checkAllImages(force);
    res.json({ updates, checkedAt: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
}

export async function updateImageController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const entry = getRequestHostEntry(req);
  const { imageRef, confirm } = (req.body ?? {}) as { imageRef: string; confirm?: boolean };
  try {
    if (confirm !== true) {
      throw new ValidationError('Pulling an updated image requires confirm: true.');
    }

    const result = await entry.updates.updateImage(imageRef);

    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'image.update',
        targetType: 'container',
        targetId: result.imageId,
        targetName: imageRef,
        hostId: entry.hostId,
        status: 'success',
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
        action: 'image.update',
        targetType: 'container',
        targetId: imageRef,
        targetName: imageRef,
        hostId: entry.hostId,
        status: 'failure',
        details: err instanceof Error ? err.message : 'Image update failed',
        ipAddress: req.ip || '',
      });
    }
    next(err);
  }
}

export async function checkAllContainerUpdatesController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entry = getRequestHostEntry(req);
    const force = Boolean(req.query.force);
    const updates = await entry.updates.checkAllContainers(force);
    res.json({ updates, checkedAt: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
}

export async function checkContainerUpdateController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entry = getRequestHostEntry(req);
    const id = String(req.params.id);
    const force = Boolean(req.query.force);
    const update = await entry.updates.checkContainer(id, force);
    res.json(update);
  } catch (err) {
    next(err);
  }
}

export async function updateContainerController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const entry = getRequestHostEntry(req);
  const id = String(req.params.id);
  const { confirm } = (req.body ?? {}) as { confirm?: boolean };

  try {
    if (confirm !== true) {
      throw new ValidationError(
        'Updating and recreating a container requires explicit confirmation (confirm: true).',
      );
    }

    const result = await entry.updates.updateContainer(id);

    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'container.update',
        targetType: 'container',
        targetId: result.newContainerId ?? id,
        targetName: result.name,
        hostId: entry.hostId,
        status: result.status === 'failed' ? 'failure' : 'success',
        details: result.message,
        ipAddress: req.ip || '',
      });
    }

    void realtimeMonitorService.pollContainers(entry.hostId);
    void realtimeMonitorService.pollOverview(entry.hostId);
    res.json(result);
  } catch (err) {
    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'container.update',
        targetType: 'container',
        targetId: id,
        targetName: id,
        hostId: entry.hostId,
        status: 'failure',
        details: err instanceof Error ? err.message : 'Container update failed',
        ipAddress: req.ip || '',
      });
    }
    next(err);
  }
}

export async function checkStackUpdateController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const entry = getRequestHostEntry(req);
    const name = String(req.params.name);
    const force = Boolean(req.query.force);
    const update = await entry.updates.checkStack(name, force);
    res.json(update);
  } catch (err) {
    next(err);
  }
}

export async function updateStackController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const entry = getRequestHostEntry(req);
  const name = String(req.params.name);
  const { confirm } = (req.body ?? {}) as { confirm?: boolean };

  try {
    if (confirm !== true) {
      throw new ValidationError(
        'Updating a stack recreates its outdated containers and requires explicit confirmation (confirm: true).',
      );
    }

    const result = await entry.updates.updateStack(name);

    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'stack.update',
        targetType: 'container',
        targetId: name,
        targetName: name,
        hostId: entry.hostId,
        status: result.failedCount > 0 ? 'failure' : 'success',
        details: `Updated ${result.updatedCount}/${result.total} containers (${result.skippedCount} skipped/up-to-date, ${result.failedCount} failed)`,
        ipAddress: req.ip || '',
      });
    }

    void realtimeMonitorService.pollContainers(entry.hostId);
    void realtimeMonitorService.pollOverview(entry.hostId);
    res.json(result);
  } catch (err) {
    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'stack.update',
        targetType: 'container',
        targetId: name,
        targetName: name,
        hostId: entry.hostId,
        status: 'failure',
        details: err instanceof Error ? err.message : 'Stack update failed',
        ipAddress: req.ip || '',
      });
    }
    next(err);
  }
}
