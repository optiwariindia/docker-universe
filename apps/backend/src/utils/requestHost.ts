import type { Request } from 'express';
import { hostManager, type HostRegistryEntry } from '../services/docker/index.js';

export function getRequestHostId(req: Request): string | undefined {
  const headerVal = req.get('x-host-id');
  if (headerVal && headerVal.trim()) {
    return headerVal.trim();
  }
  const queryVal = req.query.hostId;
  if (typeof queryVal === 'string' && queryVal.trim()) {
    return queryVal.trim();
  }
  return undefined;
}

export function getRequestHostEntry(req: Request): HostRegistryEntry {
  return hostManager.getEntry(getRequestHostId(req));
}
