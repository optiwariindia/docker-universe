import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  HostNetworkInterface,
  HostNetworkInterfaceKind,
  PrimaryNetworkSource,
} from '@docker-universe/shared';

const VIRTUAL_INTERFACE_PATTERNS = [
  /^docker\d*$/i,
  /^br-[a-f0-9]+$/i,
  /^veth/i,
  /^virbr/i,
  /^cni/i,
  /^flannel/i,
  /^calico/i,
  /^tunl/i,
  /^kube/i,
  /^vxlan/i,
  /^podman/i,
  /^vet/i,
];

const PHYSICAL_PRIORITY_PATTERNS = [
  /^eth\d+$/i,
  /^en[opsx]/i,
  /^em\d+/i,
  /^bond\d+/i,
  /^wl[a-z0-9]+/i,
  /^wlan\d+/i,
];

export interface ProcNetDevEntry {
  name: string;
  rxBytes: number;
  txBytes: number;
}

export interface ProcNetworkSnapshot {
  source: 'host-proc' | 'proc';
  defaultInterface: string | null;
  devEntries: ProcNetDevEntry[];
  ipv6ByInterface: Record<string, string[]>;
}

export interface ResolvedHostNetworks {
  interfaces: HostNetworkInterface[];
  primaryInterface: string | null;
  primarySource: PrimaryNetworkSource;
  usedHostProc: boolean;
}

export function classifyInterfaceKind(
  name: string,
  internal = false,
): HostNetworkInterfaceKind {
  if (internal || name === 'lo' || name.startsWith('lo:')) {
    return 'loopback';
  }
  if (VIRTUAL_INTERFACE_PATTERNS.some((pattern) => pattern.test(name))) {
    return 'virtual';
  }
  return 'physical';
}

export function parseProcNetRouteDefaultInterface(routeContent: string): string | null {
  const lines = routeContent.split(/\r?\n/).slice(1);
  let bestIface: string | null = null;
  let bestMetric = Number.POSITIVE_INFINITY;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const cols = line.split(/\s+/);
    const iface = cols[0];
    const destination = cols[1];
    const metric = Number(cols[6] ?? 0);

    if (iface && destination === '00000000') {
      const normalizedMetric = Number.isFinite(metric) ? metric : 0;
      if (normalizedMetric < bestMetric) {
        bestMetric = normalizedMetric;
        bestIface = iface;
      }
    }
  }

  return bestIface;
}

export function parseProcNetDev(devContent: string): ProcNetDevEntry[] {
  const lines = devContent.split(/\r?\n/).slice(2);
  const entries: ProcNetDevEntry[] = [];

  for (const rawLine of lines) {
    const colonIdx = rawLine.indexOf(':');
    if (colonIdx === -1) continue;
    const name = rawLine.slice(0, colonIdx).trim();
    if (!name) continue;
    const counters = rawLine
      .slice(colonIdx + 1)
      .trim()
      .split(/\s+/);
    const rxBytes = Number(counters[0] ?? 0);
    const txBytes = Number(counters[8] ?? 0);

    entries.push({
      name,
      rxBytes: Number.isFinite(rxBytes) ? rxBytes : 0,
      txBytes: Number.isFinite(txBytes) ? txBytes : 0,
    });
  }

  return entries;
}

function formatExpandedIpv6(hex32: string): string {
  const groups: string[] = [];
  for (let i = 0; i < 32; i += 4) {
    const g = hex32.slice(i, i + 4).replace(/^0+/, '');
    groups.push(g || '0');
  }
  return groups.join(':');
}

export function parseProcNetIfInet6(inet6Content: string): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const rawLine of inet6Content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const cols = line.split(/\s+/);
    const hexAddr = cols[0];
    const iface = cols[5];
    if (!hexAddr || hexAddr.length !== 32 || !iface) continue;
    const formatted = formatExpandedIpv6(hexAddr.toLowerCase());
    const list = result[iface] ?? [];
    if (!list.includes(formatted)) {
      list.push(formatted);
    }
    result[iface] = list;
  }
  return result;
}

export async function readProcNetworkSnapshot(
  hostProcPath: string,
): Promise<ProcNetworkSnapshot | null> {
  const isMountedHostProc = path.resolve(hostProcPath) !== '/proc';
  // Inside a container with /proc:/host/proc:ro, /host/proc/net resolves to self/net (the container).
  // Reading PID 1's net directory inspects the real host network namespace.
  const candidates = isMountedHostProc
    ? [path.join(hostProcPath, '1', 'net')]
    : [path.join(hostProcPath, 'net')];

  for (const netDir of candidates) {
    try {
      const [devRaw, routeRaw, inet6Raw] = await Promise.all([
        fs.readFile(path.join(netDir, 'dev'), 'utf8'),
        fs.readFile(path.join(netDir, 'route'), 'utf8').catch(() => ''),
        fs.readFile(path.join(netDir, 'if_inet6'), 'utf8').catch(() => ''),
      ]);

      return {
        source: isMountedHostProc ? 'host-proc' : 'proc',
        defaultInterface: routeRaw ? parseProcNetRouteDefaultInterface(routeRaw) : null,
        devEntries: parseProcNetDev(devRaw),
        ipv6ByInterface: inet6Raw ? parseProcNetIfInet6(inet6Raw) : {},
      };
    } catch {
      // Try next candidate or fall back to os.networkInterfaces()
    }
  }

  return null;
}

function pickHeuristicPrimary(interfaces: HostNetworkInterface[]): string | null {
  const physical = interfaces.filter((iface) => iface.kind === 'physical');
  if (physical.length === 0) return null;

  const score = (iface: HostNetworkInterface): number => {
    let s = 0;
    if (iface.name === 'eth0') s += 40;
    else if (PHYSICAL_PRIORITY_PATTERNS.some((p) => p.test(iface.name))) s += 30;
    if (iface.ipv4.length > 0) s += 20;
    if (iface.ipv6.length > 0) s += 5;
    if ((iface.rxBytes ?? 0) + (iface.txBytes ?? 0) > 0) s += 10;
    return s;
  };

  const ranked = [...physical].sort((a, b) => score(b) - score(a));
  return ranked[0]?.name ?? null;
}

function sortInterfaces(interfaces: HostNetworkInterface[]): HostNetworkInterface[] {
  const kindOrder: Record<HostNetworkInterfaceKind, number> = {
    physical: 1,
    virtual: 2,
    loopback: 3,
  };

  return [...interfaces].sort((a, b) => {
    if (a.isPrimary && !b.isPrimary) return -1;
    if (!a.isPrimary && b.isPrimary) return 1;
    const ka = kindOrder[a.kind ?? 'physical'];
    const kb = kindOrder[b.kind ?? 'physical'];
    if (ka !== kb) return ka - kb;
    return a.name.localeCompare(b.name);
  });
}

export function resolveHostNetworkInterfaces(
  osRaw: NodeJS.Dict<os.NetworkInterfaceInfo[]>,
  procSnapshot: ProcNetworkSnapshot | null,
  preferredInterface?: string | null,
): ResolvedHostNetworks {
  const cleanPreferred = preferredInterface?.trim() || null;
  const interfaces: HostNetworkInterface[] = [];
  let usedHostProc = false;

  if (procSnapshot && procSnapshot.source === 'host-proc' && procSnapshot.devEntries.length > 0) {
    // Prefer host PID 1 procfs interfaces so container bridge eth0 is not misrepresented as host eth0
    usedHostProc = true;
    for (const dev of procSnapshot.devEntries) {
      const kind = classifyInterfaceKind(dev.name, dev.name === 'lo');
      interfaces.push({
        name: dev.name,
        ipv4: [],
        ipv6: procSnapshot.ipv6ByInterface[dev.name] ?? [],
        mac: '—',
        internal: kind === 'loopback',
        kind,
        source: 'host-proc',
        rxBytes: dev.rxBytes,
        txBytes: dev.txBytes,
      });
    }
  } else {
    const devMap = new Map((procSnapshot?.devEntries ?? []).map((d) => [d.name, d]));
    for (const [name, addrs] of Object.entries(osRaw)) {
      if (!addrs || addrs.length === 0) continue;
      const ipv4: string[] = [];
      const ipv6: string[] = [];
      let mac = '';
      let internal = true;

      for (const addr of addrs) {
        if (addr.family === 'IPv4') ipv4.push(addr.address);
        if (addr.family === 'IPv6') ipv6.push(addr.address);
        if (addr.mac && addr.mac !== '00:00:00:00:00:00') mac = addr.mac;
        if (!addr.internal) internal = false;
      }

      const dev = devMap.get(name);
      interfaces.push({
        name,
        ipv4,
        ipv6,
        mac: mac || '00:00:00:00:00:00',
        internal,
        kind: classifyInterfaceKind(name, internal),
        source: 'os',
        ...(dev ? { rxBytes: dev.rxBytes, txBytes: dev.txBytes } : {}),
      });
    }
  }

  let primaryInterface: string | null = null;
  let primarySource: PrimaryNetworkSource = 'unknown';

  if (cleanPreferred) {
    primaryInterface = cleanPreferred;
    primarySource = 'manual';
    const existing = interfaces.find((iface) => iface.name === cleanPreferred);
    if (existing) {
      existing.isPrimary = true;
    } else {
      interfaces.push({
        name: cleanPreferred,
        ipv4: [],
        ipv6: [],
        mac: '—',
        internal: false,
        isPrimary: true,
        kind: classifyInterfaceKind(cleanPreferred, false),
        source: 'manual',
      });
    }
  } else if (
    procSnapshot?.defaultInterface &&
    interfaces.some((iface) => iface.name === procSnapshot.defaultInterface)
  ) {
    primaryInterface = procSnapshot.defaultInterface;
    primarySource = 'auto-route';
    const matched = interfaces.find((iface) => iface.name === primaryInterface);
    if (matched) matched.isPrimary = true;
  } else {
    const heuristic = pickHeuristicPrimary(interfaces);
    if (heuristic) {
      primaryInterface = heuristic;
      primarySource = 'auto-heuristic';
      const matched = interfaces.find((iface) => iface.name === heuristic);
      if (matched) matched.isPrimary = true;
    }
  }

  return {
    interfaces: sortInterfaces(interfaces),
    primaryInterface,
    primarySource,
    usedHostProc,
  };
}
