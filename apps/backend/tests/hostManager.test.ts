import { describe, expect, it } from 'vitest';
import { HostManager, slugifyHostId } from '../src/services/docker/HostManager.js';
import { MockDockerAdapter } from '../src/services/docker/MockDockerAdapter.js';
import { NotFoundError } from '../src/utils/errors.js';

describe('HostManager & multi-host helpers', () => {
  it('slugifies friendly host names into safe lowercase identifiers', () => {
    expect(slugifyHostId('Production Node 2')).toBe('production-node-2');
    expect(slugifyHostId('  EU-West / App_01  ')).toBe('eu-west-app-01');
    expect(slugifyHostId('a').startsWith('host-')).toBe(true);
  });

  it('registers fallback default host and rejects unknown explicit host IDs', () => {
    const adapter = new MockDockerAdapter({ hostId: 'local-docker', readOnly: true });
    const manager = new HostManager(adapter);

    expect(manager.getDefaultHostId()).toBe('local-docker');
    expect(manager.getEntry().hostId).toBe('local-docker');
    expect(manager.getEntry(undefined).hostId).toBe('local-docker');
    expect(manager.getEntry('local-docker').adapter).toBe(adapter);
    expect(manager.listEntries()).toHaveLength(1);

    expect(() => manager.getEntry('missing-host')).toThrow(NotFoundError);
  });
});
