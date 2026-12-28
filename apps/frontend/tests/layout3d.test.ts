import { describe, expect, it } from 'vitest';
import type { InfrastructureGraph, TopologyNode } from '@docker-universe/shared';
import { compute3DTopologyLayout } from '../src/components/topology/layout3d';

function makeDenseGraph(stackCount: number): InfrastructureGraph {
  const nodes: TopologyNode[] = [
    {
      id: 'host:local',
      kind: 'host',
      label: 'prod-node',
      status: 'online',
      resourceId: 'local',
    },
  ];

  for (let i = 0; i < stackCount; i += 1) {
    const stackName = `stack-${i}`;
    nodes.push({
      id: `stack:${stackName}`,
      kind: 'stack',
      label: stackName,
      status: 'healthy',
      stackName,
      resourceId: stackName,
      containerCount: 3,
    });
    for (let j = 0; j < 3; j += 1) {
      nodes.push({
        id: `container:${stackName}-c${j}`,
        kind: 'container',
        label: `${stackName}-svc-${j}`,
        status: 'running',
        health: 'healthy',
        stackName,
        resourceId: `${stackName}-c${j}`,
        cpuPercent: 10,
        memoryUsageBytes: 64 * 1024 * 1024,
      });
    }
  }

  for (let n = 0; n < 4; n += 1) {
    nodes.push({
      id: `network:net-${n}`,
      kind: 'network',
      label: `net-${n}`,
      resourceId: `net-${n}`,
    });
  }

  for (let v = 0; v < 6; v += 1) {
    nodes.push({
      id: `volume:vol-${v}`,
      kind: 'volume',
      label: `vol-${v}`,
      resourceId: `vol-${v}`,
    });
  }

  return {
    hostId: 'local',
    generatedAt: new Date().toISOString(),
    nodes,
    edges: [],
  };
}

describe('compute3DTopologyLayout (compact vertical tiers)', () => {
  it('places 12 stacks in a compact 3D grid with upper, main, and lower vertical tiers', () => {
    const graph = makeDenseGraph(12);
    const layout = compute3DTopologyLayout(graph);

    const stackPositions = Array.from(layout.stackMeta.keys()).map((id) =>
      layout.positions.get(id)!,
    );
    expect(stackPositions).toHaveLength(12);

    // Distinct vertical Y tiers (above, main, below)
    const distinctY = new Set(stackPositions.map((p) => Number(p[1].toFixed(2))));
    expect(distinctY.size).toBe(3);
    expect(Math.max(...stackPositions.map((p) => p[1]))).toBeGreaterThan(0);
    expect(Math.min(...stackPositions.map((p) => p[1]))).toBeLessThan(0);

    // Much more compact than old giant circle (old 12-stack radius was ~35, diameter ~70+)
    const maxAbsX = Math.max(...stackPositions.map((p) => Math.abs(p[0])));
    const maxAbsZ = Math.max(...stackPositions.map((p) => Math.abs(p[2])));
    expect(maxAbsX).toBeLessThanOrEqual(10);
    expect(maxAbsZ).toBeLessThanOrEqual(10);

    // Volumes stay tucked tightly instead of expanding to radius 40+
    const volPositions = graph.nodes
      .filter((n) => n.kind === 'volume')
      .map((n) => layout.positions.get(n.id)!);
    const maxVolRadius = Math.max(...volPositions.map((p) => Math.hypot(p[0], p[2])));
    expect(maxVolRadius).toBeLessThan(12);
  });

  it('never places two stacks on the exact same (x, z) cell', () => {
    const graph = makeDenseGraph(10);
    const layout = compute3DTopologyLayout(graph);

    const keys = new Set<string>();
    for (const id of layout.stackMeta.keys()) {
      const pos = layout.positions.get(id)!;
      const cellKey = `${pos[0].toFixed(1)},${pos[2].toFixed(1)}`;
      expect(keys.has(cellKey)).toBe(false);
      keys.add(cellKey);
    }
  });
});
