import { describe, expect, it } from 'vitest';
import { MockDockerAdapter } from '../src/services/docker/MockDockerAdapter.js';
import { UpdateService } from '../src/services/docker/UpdateService.js';

describe('UpdateService', () => {
  it('checks images and flags outdated mock tags cleanly', async () => {
    const adapter = new MockDockerAdapter();
    const service = new UpdateService(adapter);

    const updates = await service.checkAllImages(true);
    expect(updates.length).toBeGreaterThan(0);

    const traefik = updates.find((u) => u.imageRef.startsWith('traefik:'));
    expect(traefik?.status).toBe('update-available');

    const redis = updates.find((u) => u.imageRef.startsWith('redis:'));
    expect(redis?.status).toBe('up-to-date');
  });

  it('pulls an updated image and invalidates cache so re-check turns up-to-date', async () => {
    const adapter = new MockDockerAdapter();
    const service = new UpdateService(adapter);

    const before = await service.checkAllImages(true);
    const target = before.find((u) => u.imageRef.startsWith('traefik:'))!;
    expect(target.status).toBe('update-available');

    const pullRes = await service.updateImage(target.imageRef);
    expect(pullRes.ok).toBe(true);
    expect(pullRes.updated).toBe(true);

    const after = await service.checkAllImages(false);
    const updatedTarget = after.find((u) => u.imageRef === target.imageRef);
    expect(updatedTarget?.status).toBe('up-to-date');
  });

  it('checks and updates outdated containers in a Compose stack', async () => {
    const adapter = new MockDockerAdapter();
    const service = new UpdateService(adapter);

    const stackCheck = await service.checkStack('ecommerce-core', true);
    expect(stackCheck.updatesAvailable).toBe(2); // api-gateway + postgres

    const updateRes = await service.updateStack('ecommerce-core');
    expect(updateRes.updatedCount).toBe(2);
    expect(updateRes.failedCount).toBe(0);
    expect(updateRes.skippedCount).toBe(1); // orders-worker already up to date

    const afterCheck = await service.checkStack('ecommerce-core', true);
    expect(afterCheck.updatesAvailable).toBe(0);
  });
});
