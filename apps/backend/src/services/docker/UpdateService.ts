import os from 'node:os';
import type {
  ContainerUpdateCheck,
  ImageUpdateInfo,
  ImageUpdateResult,
  StackUpdateCheck,
  StackUpdateResult,
  UpdateExecutionItemResult,
} from '@docker-universe/shared';
import { runWithConcurrency } from '../../utils/concurrency.js';
import type { DockerAdapter } from './DockerAdapter.js';
import { buildStacksFromContainers } from './DockerDiscoveryService.js';
import { NotFoundError } from '../../utils/errors.js';

const CACHE_TTL_MS = 5 * 60 * 1000;

interface CacheEntry {
  expiresAt: number;
  value: ImageUpdateInfo;
}

export class UpdateService {
  private cache = new Map<string, CacheEntry>();

  constructor(private readonly adapter: DockerAdapter) {}

  invalidateCache(imageRef?: string): void {
    if (imageRef) {
      this.cache.delete(imageRef);
      return;
    }
    this.cache.clear();
  }

  private async checkRefCached(
    imageRef: string,
    localImageId: string,
    force = false,
  ): Promise<ImageUpdateInfo> {
    const key = `${localImageId}:${imageRef}`;
    if (!force) {
      const existing = this.cache.get(key);
      if (existing && existing.expiresAt > Date.now()) {
        return existing.value;
      }
    }

    const result = await this.adapter.checkImageUpdate(imageRef, localImageId);
    this.cache.set(key, {
      expiresAt: Date.now() + CACHE_TTL_MS,
      value: result,
    });
    return result;
  }

  async checkAllImages(force = false): Promise<ImageUpdateInfo[]> {
    const images = await this.adapter.listImages();
    return runWithConcurrency(images, 3, async (img) => {
      const primaryRef = img.repoTags.find((t) => t !== '<none>:<none>') ?? '<none>:<none>';
      return this.checkRefCached(primaryRef, img.id, force);
    });
  }

  async checkAllContainers(force = false): Promise<ContainerUpdateCheck[]> {
    const containers = await this.adapter.listContainers(false);
    const selfHost = os.hostname();

    return runWithConcurrency(containers, 3, async (c) => {
      const imageRef = `${c.image}:${c.imageTag}`;
      const info = await this.checkRefCached(imageRef, c.imageId, force);
      const isSelfContainer =
        Boolean(selfHost) && c.id.startsWith(selfHost);

      return {
        containerId: c.id,
        containerName: c.name,
        imageRef,
        imageId: c.imageId,
        stackName: c.stackName,
        status: info.status,
        localDigest: info.localDigest,
        remoteDigest: info.remoteDigest,
        checkedAt: info.checkedAt,
        isSelfContainer,
        ...(info.error ? { error: info.error } : {}),
      };
    });
  }

  async checkContainer(containerId: string, force = false): Promise<ContainerUpdateCheck> {
    const detail = await this.adapter.inspectContainer(containerId);
    const imageRef = `${detail.image}:${detail.imageTag}`;
    const info = await this.checkRefCached(imageRef, detail.imageId, force);
    const selfHost = os.hostname();
    const isSelfContainer =
      Boolean(selfHost) && (detail.id.startsWith(selfHost) || detail.hostname === selfHost);

    return {
      containerId: detail.id,
      containerName: detail.name,
      imageRef,
      imageId: detail.imageId,
      stackName: detail.stackName,
      status: info.status,
      localDigest: info.localDigest,
      remoteDigest: info.remoteDigest,
      checkedAt: info.checkedAt,
      isSelfContainer,
      ...(info.error ? { error: info.error } : {}),
    };
  }

  async checkStack(stackName: string, force = false): Promise<StackUpdateCheck> {
    const containers = await this.adapter.listContainers(false);
    const { stacks } = buildStacksFromContainers(containers);
    if (!stacks.some((s) => s.name === stackName)) {
      throw new NotFoundError('Stack', stackName);
    }

    const stackContainers = containers.filter((c) => c.stackName === stackName);
    const selfHost = os.hostname();

    const checks = await runWithConcurrency(stackContainers, 3, async (c) => {
      const imageRef = `${c.image}:${c.imageTag}`;
      const info = await this.checkRefCached(imageRef, c.imageId, force);
      return {
        containerId: c.id,
        containerName: c.name,
        imageRef,
        imageId: c.imageId,
        stackName: c.stackName,
        status: info.status,
        localDigest: info.localDigest,
        remoteDigest: info.remoteDigest,
        checkedAt: info.checkedAt,
        isSelfContainer: Boolean(selfHost) && c.id.startsWith(selfHost),
        ...(info.error ? { error: info.error } : {}),
      };
    });

    return {
      stackName,
      totalContainers: checks.length,
      updatesAvailable: checks.filter((c) => c.status === 'update-available').length,
      containers: checks,
      checkedAt: new Date().toISOString(),
    };
  }

  async updateImage(imageRef: string): Promise<ImageUpdateResult> {
    const result = await this.adapter.pullImage(imageRef);
    this.invalidateCache();
    return result;
  }

  async updateContainer(containerId: string): Promise<UpdateExecutionItemResult> {
    const result = await this.adapter.updateContainer(containerId);
    this.invalidateCache();
    return result;
  }

  async updateStack(stackName: string): Promise<StackUpdateResult> {
    const containers = await this.adapter.listContainers(false);
    const { stacks } = buildStacksFromContainers(containers);
    if (!stacks.some((s) => s.name === stackName)) {
      throw new NotFoundError('Stack', stackName);
    }

    const stackContainers = containers
      .filter((c) => c.stackName === stackName)
      .sort((a, b) => a.name.localeCompare(b.name));

    const results: UpdateExecutionItemResult[] = [];
    for (const c of stackContainers) {
      const imageRef = `${c.image}:${c.imageTag}`;
      try {
        const res = await this.adapter.updateContainer(c.id);
        results.push(res);
      } catch (err) {
        results.push({
          containerId: c.id,
          name: c.name,
          imageRef,
          status: 'failed',
          message: err instanceof Error ? err.message : 'Container update failed',
        });
      }
    }

    this.invalidateCache();

    return {
      stackName,
      total: results.length,
      updatedCount: results.filter((r) => r.status === 'updated').length,
      skippedCount: results.filter(
        (r) => r.status === 'up-to-date' || r.status === 'skipped',
      ).length,
      failedCount: results.filter((r) => r.status === 'failed').length,
      results,
    };
  }
}
