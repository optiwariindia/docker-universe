import type { InfrastructureGraph, TopologyNode } from '@docker-universe/shared';

export interface PositionedNode {
  node: TopologyNode;
  position: [number, number, number];
}

export interface StackBuildingMeta {
  footprint: number;
  podiumHeight: number;
  buildingHeight: number;
  floorStep: number;
  perFloor: 1 | 2 | 4;
  moduleWidth: number;
  moduleDepth: number;
  visibleContainerCount: number;
  tierY: number;
}

export interface ContainerPlacementMeta {
  inStack: boolean;
  width: number;
  depth: number;
  height: number;
}

export interface Computed3DLayout {
  positions: Map<string, [number, number, number]>;
  positionedNodes: PositionedNode[];
  stackMeta: Map<string, StackBuildingMeta>;
  containerMeta: Map<string, ContainerPlacementMeta>;
  boundsCenter: [number, number, number];
  recommendedCameraPosition: [number, number, number];
  maxSpan: number;
}

export interface Layout3DOptions {
  showStopped?: boolean;
}

/**
 * Generates compact concentric square-grid slots around (0, 0) skipping the center host cell.
 * Keeps many stacks tightly clustered in 3D instead of expanding into a giant flat ring.
 */
function generateCompactGridCells(count: number): Array<[number, number]> {
  const cells: Array<[number, number]> = [];
  let ring = 1;

  while (cells.length < count) {
    // 1. Cardinal axes first for visual symmetry around the central host
    const ringCells: Array<[number, number]> = [];
    for (let x = -ring; x <= ring; x += 1) {
      for (let z = -ring; z <= ring; z += 1) {
        if (Math.max(Math.abs(x), Math.abs(z)) === ring) {
          ringCells.push([x, z]);
        }
      }
    }

    // Sort ring cells so cardinal positions fill before corners (balanced silhouette)
    ringCells.sort((a, b) => {
      const distA = Math.hypot(a[0], a[1]);
      const distB = Math.hypot(b[0], b[1]);
      if (Math.abs(distA - distB) > 0.01) return distA - distB;
      return Math.atan2(a[1], a[0]) - Math.atan2(b[1], b[0]);
    });

    for (const cell of ringCells) {
      if (cells.length >= count) break;
      cells.push(cell);
    }
    ring += 1;
  }

  return cells;
}

export function compute3DTopologyLayout(
  graph: InfrastructureGraph,
  options: Layout3DOptions = {},
): Computed3DLayout {
  const showStopped = options.showStopped ?? true;
  const positions = new Map<string, [number, number, number]>();
  const positionedNodes: PositionedNode[] = [];
  const stackMeta = new Map<string, StackBuildingMeta>();
  const containerMeta = new Map<string, ContainerPlacementMeta>();

  const hostNodes = graph.nodes.filter((n) => n.kind === 'host');
  const stackNodes = graph.nodes.filter((n) => n.kind === 'stack');
  const containerNodes = graph.nodes.filter((n) => {
    if (n.kind !== 'container') return false;
    if (!showStopped && n.status !== 'running' && n.status !== 'paused') {
      return false;
    }
    return true;
  });
  const networkNodes = graph.nodes.filter((n) => n.kind === 'network');
  const volumeNodes = graph.nodes.filter((n) => n.kind === 'volume');

  // Central Host Command Citadel anchored at origin (0, 0, 0)
  for (const host of hostNodes) {
    const pos: [number, number, number] = [0, 0, 0];
    positions.set(host.id, pos);
    positionedNodes.push({ node: host, position: pos });
  }

  // Compact multi-tier 3D grid for Compose stacks (no huge flat circle)
  const cellSpacing = 5.0;
  const unassigned = containerNodes.filter((c) => !c.stackName);
  const stackCells = generateCompactGridCells(stackNodes.length);

  // Alternate stacks up & down across vertical elevation tiers for depth & readability
  const tierElevations =
    stackNodes.length <= 2
      ? [0, 0]
      : stackNodes.length <= 4
        ? [0, 2.2, -1.8, 0]
        : [0, 2.8, -2.4];

  let maxStackDistXZ = 5.0;

  stackNodes.forEach((stack, idx) => {
    const cell = stackCells[idx] ?? [1, 0];
    const x = cell[0] * cellSpacing;
    const z = cell[1] * cellSpacing;
    const baseY = tierElevations[idx % tierElevations.length] ?? 0;

    const distXZ = Math.hypot(x, z);
    if (distXZ > maxStackDistXZ) maxStackDistXZ = distXZ;

    const stackPos: [number, number, number] = [x, baseY, z];
    positions.set(stack.id, stackPos);
    positionedNodes.push({ node: stack, position: stackPos });

    const members = containerNodes.filter((c) => c.stackName === stack.resourceId);
    const count = members.length;

    const perFloor: 1 | 2 | 4 = count <= 4 ? 1 : count <= 10 ? 2 : 4;
    const floorStep = 0.78;
    const podiumHeight = 0.44;
    const floorCount = Math.max(1, Math.ceil(count / perFloor));

    const footprint = perFloor === 1 ? 2.45 : perFloor === 2 ? 3.05 : 3.25;
    const moduleWidth = perFloor === 1 ? 1.65 : 1.08;
    const moduleDepth = perFloor === 1 ? 1.65 : perFloor === 2 ? 1.55 : 1.08;
    const moduleHeight = 0.58;
    const buildingHeight = podiumHeight + floorCount * floorStep + 0.28;

    stackMeta.set(stack.id, {
      footprint,
      podiumHeight,
      buildingHeight,
      floorStep,
      perFloor,
      moduleWidth,
      moduleDepth,
      visibleContainerCount: count,
      tierY: baseY,
    });

    members.forEach((container, mIdx) => {
      const floorIndex = Math.floor(mIdx / perFloor);
      const slotIndex = mIdx % perFloor;

      let offsetX = 0;
      let offsetZ = 0;
      if (perFloor === 2) {
        offsetX = slotIndex === 0 ? -0.62 : 0.62;
      } else if (perFloor === 4) {
        offsetX = slotIndex % 2 === 0 ? -0.62 : 0.62;
        offsetZ = slotIndex < 2 ? -0.62 : 0.62;
      }

      const cy = baseY + podiumHeight + floorStep * 0.5 + floorIndex * floorStep;
      const cPos: [number, number, number] = [x + offsetX, cy, z + offsetZ];
      positions.set(container.id, cPos);
      positionedNodes.push({ node: container, position: cPos });
      containerMeta.set(container.id, {
        inStack: true,
        width: moduleWidth,
        depth: moduleDepth,
        height: moduleHeight,
      });
    });
  });

  // Standalone unassigned containers: compact vertical-staggered cluster close to the grid
  const edgeRadius = Math.max(4.8, maxStackDistXZ + 2.2);
  unassigned.forEach((container, idx) => {
    const layer = Math.floor(idx / 6);
    const indexInLayer = idx % 6;
    const countInLayer = Math.min(6, unassigned.length - layer * 6);
    const spread = Math.min(Math.PI * 0.85, Math.max(0.4, (countInLayer - 1) * 0.42));
    const startAngle = Math.PI * 0.12 - spread / 2;
    const angle =
      countInLayer === 1 ? Math.PI * 0.12 : startAngle + (indexInLayer / (countInLayer - 1)) * spread;

    const r = edgeRadius + layer * 1.4;
    const cx = Math.cos(angle) * r;
    const cz = Math.sin(angle) * r;
    const cy = layer * 2.1 + (idx % 2 === 0 ? 0.2 : -1.2);
    const cPos: [number, number, number] = [cx, cy, cz];
    positions.set(container.id, cPos);
    positionedNodes.push({ node: container, position: cPos });
    containerMeta.set(container.id, {
      inStack: false,
      width: 1.05,
      depth: 1.05,
      height: 1.1,
    });
  });

  // Docker Networks: compact sub-surface fiber hub rings directly beneath the Host Citadel
  networkNodes.forEach((net, idx) => {
    const ring = Math.floor(idx / 8);
    const idxInRing = idx % 8;
    const countInRing = Math.min(8, networkNodes.length - ring * 8);
    const netRadius = countInRing <= 1 ? 0 : 2.6 + ring * 1.8;
    const angle = (idxInRing / Math.max(1, countInRing)) * Math.PI * 2 + Math.PI / 6;
    const nx = Math.cos(angle) * netRadius;
    const nz = Math.sin(angle) * netRadius;
    const ny = -2.6 - ring * 1.4;
    const pos: [number, number, number] = [nx, ny, nz];
    positions.set(net.id, pos);
    positionedNodes.push({ node: net, position: pos });
  });

  // Docker Volumes: compact lower storage ring tucked tightly beneath the stack grid (2 layers if dense)
  const volBaseRadius = Math.max(4.6, Math.min(maxStackDistXZ + 0.6, 8.2));
  volumeNodes.forEach((vol, idx) => {
    const layer = Math.floor(idx / 10);
    const idxInLayer = idx % 10;
    const countInLayer = Math.min(10, volumeNodes.length - layer * 10);
    const r = volBaseRadius + layer * 1.65;
    const angle = (idxInLayer / Math.max(1, countInLayer)) * Math.PI * 2 + Math.PI / 5;
    const vx = Math.cos(angle) * r;
    const vz = Math.sin(angle) * r;
    const vy = -4.2 - layer * 1.85;
    const pos: [number, number, number] = [vx, vy, vz];
    positions.set(vol.id, pos);
    positionedNodes.push({ node: vol, position: pos });
  });

  // Compute exact 3D bounding box so camera auto-frames compactly for any cluster size
  let minX = -3;
  let maxX = 3;
  let minY = -2;
  let maxY = 5;
  let minZ = -3;
  let maxZ = 3;

  for (const { node, position } of positionedNodes) {
    const [px, py, pz] = position;
    const extraY =
      node.kind === 'stack'
        ? (stackMeta.get(node.id)?.buildingHeight ?? 2.5) + 1.0
        : node.kind === 'host'
          ? 5.6
          : 1.4;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py + extraY > maxY) maxY = py + extraY;
    if (pz < minZ) minZ = pz;
    if (pz > maxZ) maxZ = pz;
  }

  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const centerZ = (minZ + maxZ) / 2;
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const spanZ = maxZ - minZ;
  const maxSpan = Math.max(spanX, spanY, spanZ, 10);

  const dist = Math.max(13, Math.min(34, maxSpan * 1.05));
  const recommendedCameraPosition: [number, number, number] = [
    centerX + dist * 0.72,
    centerY + dist * 0.45,
    centerZ + dist * 0.85,
  ];

  return {
    positions,
    positionedNodes,
    stackMeta,
    containerMeta,
    boundsCenter: [centerX, centerY, centerZ],
    recommendedCameraPosition,
    maxSpan,
  };
}
