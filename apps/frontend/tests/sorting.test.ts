import { describe, expect, it } from 'vitest';
import type { ContainerSummary, StackSummary } from '@docker-universe/shared';
import { sortContainers, sortStacks } from '../src/lib/sorting';

const mockStacks: StackSummary[] = [
  {
    name: 'zeta-stack',
    containerCount: 2,
    runningCount: 1,
    stoppedCount: 1,
    pausedCount: 0,
    unhealthyCount: 0,
    networks: [],
    volumes: [],
    cpuPercent: 55.2,
    memoryUsageBytes: 256 * 1024 * 1024,
    memoryLimitBytes: 1024 * 1024 * 1024,
  },
  {
    name: 'alpha-stack',
    containerCount: 5,
    runningCount: 5,
    stoppedCount: 0,
    pausedCount: 0,
    unhealthyCount: 0,
    networks: [],
    volumes: [],
    cpuPercent: 12.1,
    memoryUsageBytes: 1024 * 1024 * 1024,
    memoryLimitBytes: 2048 * 1024 * 1024,
  },
  {
    name: 'mid-stack',
    containerCount: 3,
    runningCount: 2,
    stoppedCount: 1,
    pausedCount: 0,
    unhealthyCount: 0,
    networks: [],
    volumes: [],
    cpuPercent: 30.0,
    memoryUsageBytes: 512 * 1024 * 1024,
    memoryLimitBytes: 1024 * 1024 * 1024,
  },
];

function makeContainer(overrides: Partial<ContainerSummary>): ContainerSummary {
  return {
    id: 'c',
    shortId: 'c',
    name: 'container',
    image: 'nginx',
    imageTag: 'latest',
    imageId: 'img',
    command: '',
    createdAt: new Date().toISOString(),
    startedAt: null,
    uptimeSeconds: null,
    state: 'running',
    statusText: 'Up',
    health: 'healthy',
    stackName: null,
    composeService: null,
    networks: [],
    networkAttachments: [],
    mounts: [],
    ports: [],
    labels: {},
    stats: null,
    ...overrides,
  };
}

describe('sorting helpers', () => {
  it('sorts stacks by name, cpu, memory, container count, and running count', () => {
    expect(sortStacks(mockStacks, 'name', 'asc').map((s) => s.name)).toEqual([
      'alpha-stack',
      'mid-stack',
      'zeta-stack',
    ]);
    expect(sortStacks(mockStacks, 'cpu', 'desc').map((s) => s.name)).toEqual([
      'zeta-stack',
      'mid-stack',
      'alpha-stack',
    ]);
    expect(sortStacks(mockStacks, 'memory', 'desc').map((s) => s.name)).toEqual([
      'alpha-stack',
      'mid-stack',
      'zeta-stack',
    ]);
    expect(sortStacks(mockStacks, 'containers', 'desc').map((s) => s.name)).toEqual([
      'alpha-stack',
      'mid-stack',
      'zeta-stack',
    ]);
    expect(sortStacks(mockStacks, 'running', 'asc').map((s) => s.name)).toEqual([
      'zeta-stack',
      'mid-stack',
      'alpha-stack',
    ]);
  });

  it('sorts containers by live stats, state, uptime, and name', () => {
    const c1 = makeContainer({ id: 'c1', name: 'beta', state: 'exited', uptimeSeconds: null });
    const c2 = makeContainer({ id: 'c2', name: 'alpha', state: 'running', uptimeSeconds: 500 });
    const c3 = makeContainer({ id: 'c3', name: 'gamma', state: 'paused', uptimeSeconds: 1200 });

    const liveStats = {
      c1: {
        containerId: 'c1',
        timestamp: '',
        cpuPercent: 0,
        memoryUsageBytes: 0,
        memoryLimitBytes: 100,
        memoryPercent: 0,
        networkRxBytes: 0,
        networkTxBytes: 0,
        blockReadBytes: 0,
        blockWriteBytes: 0,
        pids: 0,
      },
      c2: {
        containerId: 'c2',
        timestamp: '',
        cpuPercent: 45,
        memoryUsageBytes: 200,
        memoryLimitBytes: 1000,
        memoryPercent: 20,
        networkRxBytes: 0,
        networkTxBytes: 0,
        blockReadBytes: 0,
        blockWriteBytes: 0,
        pids: 5,
      },
      c3: {
        containerId: 'c3',
        timestamp: '',
        cpuPercent: 10,
        memoryUsageBytes: 800,
        memoryLimitBytes: 1000,
        memoryPercent: 80,
        networkRxBytes: 0,
        networkTxBytes: 0,
        blockReadBytes: 0,
        blockWriteBytes: 0,
        pids: 3,
      },
    };

    expect(sortContainers([c1, c2, c3], 'name', 'asc', liveStats).map((c) => c.id)).toEqual([
      'c2',
      'c1',
      'c3',
    ]);
    expect(sortContainers([c1, c2, c3], 'cpu', 'desc', liveStats).map((c) => c.id)).toEqual([
      'c2',
      'c3',
      'c1',
    ]);
    expect(sortContainers([c1, c2, c3], 'memory', 'desc', liveStats).map((c) => c.id)).toEqual([
      'c3',
      'c2',
      'c1',
    ]);
    expect(sortContainers([c1, c2, c3], 'state', 'asc', liveStats).map((c) => c.id)).toEqual([
      'c2',
      'c3',
      'c1',
    ]);
    expect(sortContainers([c1, c2, c3], 'uptime', 'desc', liveStats).map((c) => c.id)).toEqual([
      'c3',
      'c2',
      'c1',
    ]);
  });
});
