import type { ContainerState, ContainerStats, ContainerSummary, StackSummary } from '@docker-universe/shared';

export type SortDirection = 'asc' | 'desc';

export type StackSortField = 'name' | 'cpu' | 'memory' | 'containers' | 'running';

export type ContainerSortField = 'name' | 'cpu' | 'memory' | 'state' | 'uptime';

const CONTAINER_STATE_RANK: Record<ContainerState, number> = {
  running: 0,
  restarting: 1,
  paused: 2,
  created: 3,
  removing: 4,
  exited: 5,
  dead: 6,
  unknown: 7,
};

export function sortStacks(
  stacks: StackSummary[],
  field: StackSortField,
  direction: SortDirection,
): StackSummary[] {
  const factor = direction === 'asc' ? 1 : -1;
  return [...stacks].sort((a, b) => {
    let cmp = 0;
    switch (field) {
      case 'name':
        cmp = a.name.localeCompare(b.name);
        break;
      case 'cpu':
        cmp = a.cpuPercent - b.cpuPercent;
        break;
      case 'memory':
        cmp = a.memoryUsageBytes - b.memoryUsageBytes;
        break;
      case 'containers':
        cmp = a.containerCount - b.containerCount;
        break;
      case 'running':
        cmp = a.runningCount - b.runningCount;
        break;
    }
    if (cmp !== 0) return cmp * factor;
    return a.name.localeCompare(b.name);
  });
}

export function sortContainers(
  containers: ContainerSummary[],
  field: ContainerSortField,
  direction: SortDirection,
  liveStats: Record<string, ContainerStats> = {},
): ContainerSummary[] {
  const factor = direction === 'asc' ? 1 : -1;
  return [...containers].sort((a, b) => {
    const statsA = liveStats[a.id] ?? a.stats;
    const statsB = liveStats[b.id] ?? b.stats;
    let cmp = 0;

    switch (field) {
      case 'name':
        cmp = a.name.localeCompare(b.name);
        break;
      case 'cpu':
        cmp = (statsA?.cpuPercent ?? 0) - (statsB?.cpuPercent ?? 0);
        break;
      case 'memory':
        cmp = (statsA?.memoryUsageBytes ?? 0) - (statsB?.memoryUsageBytes ?? 0);
        break;
      case 'state':
        cmp = CONTAINER_STATE_RANK[a.state] - CONTAINER_STATE_RANK[b.state];
        break;
      case 'uptime':
        cmp = (a.uptimeSeconds ?? -1) - (b.uptimeSeconds ?? -1);
        break;
    }

    if (cmp !== 0) return cmp * factor;
    return a.name.localeCompare(b.name);
  });
}
