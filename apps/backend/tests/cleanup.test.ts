import { describe, expect, it } from 'vitest';
import { MockDockerAdapter } from '../src/services/docker/MockDockerAdapter.js';
import { ValidationError } from '../src/utils/errors.js';

describe('safe image & volume cleanup', () => {
  it('refuses to delete a mounted volume and skips mounted volumes during prune', async () => {
    const adapter = new MockDockerAdapter();
    const volumesBefore = await adapter.listVolumes();
    const mounted = volumesBefore.find((v) => v.associatedContainersCount > 0)!;

    await expect(adapter.removeVolume(mounted.name)).rejects.toThrow(ValidationError);

    const pruneRes = await adapter.pruneUnusedVolumes([mounted.name]);
    expect(pruneRes.deletedCount).toBe(0);
    expect(pruneRes.skippedCount).toBe(1);
  });

  it('prunes unused images without touching images used by containers', async () => {
    const adapter = new MockDockerAdapter();
    const before = await adapter.listImages();
    const res = await adapter.pruneImages(false);
    expect(res.ok).toBe(true);
    // All seeded mock images are referenced by seeded containers
    expect(res.deletedCount).toBe(0);
    expect((await adapter.listImages()).length).toBe(before.length);
  });
});
