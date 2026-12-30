import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { HostMetrics } from '@docker-universe/shared';
import { env } from '../config/env.js';
import { readProcNetworkSnapshot, resolveHostNetworkInterfaces } from './hostNetwork.js';

interface CpuSample {
  idle: number;
  total: number;
}

let previousCpuSample: CpuSample | null = null;
let preferredHostInterfaceOverride: string | null = env.HOST_NETWORK_INTERFACE || null;

export function setPreferredHostInterface(interfaceName: string | null | undefined): void {
  const cleaned = interfaceName?.trim();
  preferredHostInterfaceOverride = cleaned && cleaned.length > 0 ? cleaned : null;
}

export function getPreferredHostInterface(): string | null {
  return preferredHostInterfaceOverride;
}

async function readProcCpuSample(): Promise<CpuSample | null> {
  try {
    const statPath = path.join(env.HOST_PROC_PATH, 'stat');
    const content = await fs.readFile(statPath, 'utf8');
    const firstLine = content.split('\n')[0];
    if (!firstLine || !firstLine.startsWith('cpu ')) return null;
    const parts = firstLine
      .trim()
      .split(/\s+/)
      .slice(1)
      .map((val) => Number(val) || 0);
    const idle = (parts[3] ?? 0) + (parts[4] ?? 0);
    const total = parts.reduce((acc, v) => acc + v, 0);
    return { idle, total };
  } catch {
    return null;
  }
}

function readOsCpuSample(): CpuSample {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total +=
      cpu.times.user +
      cpu.times.nice +
      cpu.times.sys +
      cpu.times.irq +
      cpu.times.idle;
  }
  return { idle, total };
}

async function getHostCpuUsagePercent(): Promise<number> {
  const current = (await readProcCpuSample()) ?? readOsCpuSample();
  if (!previousCpuSample) {
    previousCpuSample = current;
    const load1m = os.loadavg()[0] ?? 0;
    const cores = Math.max(1, os.cpus().length);
    return Number(Math.min(100, (load1m / cores) * 100).toFixed(2));
  }

  const totalDelta = current.total - previousCpuSample.total;
  const idleDelta = current.idle - previousCpuSample.idle;
  previousCpuSample = current;

  if (totalDelta <= 0) return 0;
  const busy = Math.max(0, totalDelta - idleDelta);
  return Number(Math.min(100, (busy / totalDelta) * 100).toFixed(2));
}

async function getHostMemoryStats(): Promise<{
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  usagePercent: number;
}> {
  try {
    const meminfoPath = path.join(env.HOST_PROC_PATH, 'meminfo');
    const content = await fs.readFile(meminfoPath, 'utf8');
    const memTotalMatch = content.match(/^MemTotal:\s+(\d+)\s+kB$/m);
    const memAvailMatch = content.match(/^MemAvailable:\s+(\d+)\s+kB$/m);

    if (memTotalMatch && memAvailMatch) {
      const totalBytes = Number(memTotalMatch[1]) * 1024;
      const availableBytes = Number(memAvailMatch[1]) * 1024;
      const usedBytes = Math.max(0, totalBytes - availableBytes);
      const usagePercent =
        totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(2)) : 0;
      return { totalBytes, usedBytes, availableBytes, usagePercent };
    }
  } catch {
    // Fallback to Node os memory metrics below
  }

  const totalBytes = os.totalmem();
  const availableBytes = os.freemem();
  const usedBytes = Math.max(0, totalBytes - availableBytes);
  const usagePercent =
    totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(2)) : 0;
  return { totalBytes, usedBytes, availableBytes, usagePercent };
}

async function getHostDiskStats(mountPath = '/'): Promise<{
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  usagePercent: number;
  mountPath: string;
}> {
  try {
    const stats = await fs.statfs(mountPath);
    const blockSize = Number(stats.bsize);
    const totalBytes = Number(stats.blocks) * blockSize;
    const availableBytes = Number(stats.bavail) * blockSize;
    const freeBytes = Number(stats.bfree) * blockSize;
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const usagePercent =
      totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(2)) : 0;
    return {
      totalBytes,
      usedBytes,
      availableBytes,
      usagePercent,
      mountPath,
    };
  } catch {
    return {
      totalBytes: 0,
      usedBytes: 0,
      availableBytes: 0,
      usagePercent: 0,
      mountPath,
    };
  }
}

async function getHostUptimeSeconds(): Promise<number> {
  try {
    const uptimePath = path.join(env.HOST_PROC_PATH, 'uptime');
    const content = await fs.readFile(uptimePath, 'utf8');
    const first = Number(content.trim().split(/\s+/)[0]);
    if (!Number.isNaN(first) && first >= 0) {
      return Math.floor(first);
    }
  } catch {
    // Fallback to os.uptime()
  }
  return Math.floor(os.uptime());
}

export interface DockerEngineMetadata {
  dockerVersion: string;
  dockerApiVersion: string;
  kernelVersion: string;
  operatingSystem: string;
  architecture: string;
  hostname?: string;
}

export async function collectHostMetrics(
  hostId: string,
  dockerMeta: DockerEngineMetadata,
): Promise<HostMetrics> {
  const [cpuUsagePercent, mem, disk, uptimeSeconds, procNet] = await Promise.all([
    getHostCpuUsagePercent(),
    getHostMemoryStats(),
    getHostDiskStats('/'),
    getHostUptimeSeconds(),
    readProcNetworkSnapshot(env.HOST_PROC_PATH),
  ]);

  const resolvedNet = resolveHostNetworkInterfaces(
    os.networkInterfaces(),
    procNet,
    preferredHostInterfaceOverride,
  );

  const load = os.loadavg();
  const loadAverage: [number, number, number] = [
    Number((load[0] ?? 0).toFixed(2)),
    Number((load[1] ?? 0).toFixed(2)),
    Number((load[2] ?? 0).toFixed(2)),
  ];

  const netNote = resolvedNet.usedHostProc
    ? ` Host interfaces and IPv4 addresses read from ${env.HOST_PROC_PATH}/1/net (fib_trie + route).`
    : env.HOST_PROC_PATH !== '/proc'
      ? ' Container bridge namespace detected for interfaces; select/specify the primary host interface manually if needed.'
      : '';

  const procNote =
    env.HOST_PROC_PATH !== '/proc'
      ? `Host CPU/RAM/uptime read from mounted ${env.HOST_PROC_PATH}; disk capacity measured on host root filesystem (separate from container writable layers).${netNote}`
      : `Host CPU/RAM/disk measured at host OS level (clearly separated from Docker container writable layers).${netNote}`;

  return {
    hostId,
    hostname: dockerMeta.hostname || os.hostname(),
    timestamp: new Date().toISOString(),
    cpuUsagePercent,
    cpuCores: os.cpus().length,
    loadAverage,
    memoryTotalBytes: mem.totalBytes,
    memoryUsedBytes: mem.usedBytes,
    memoryAvailableBytes: mem.availableBytes,
    memoryUsagePercent: mem.usagePercent,
    diskTotalBytes: disk.totalBytes,
    diskUsedBytes: disk.usedBytes,
    diskAvailableBytes: disk.availableBytes,
    diskUsagePercent: disk.usagePercent,
    diskMountPath: disk.mountPath,
    uptimeSeconds,
    networkInterfaces: resolvedNet.interfaces,
    primaryNetworkInterface: resolvedNet.primaryInterface,
    primaryNetworkSource: resolvedNet.primarySource,
    dockerVersion: dockerMeta.dockerVersion,
    dockerApiVersion: dockerMeta.dockerApiVersion,
    kernelVersion: dockerMeta.kernelVersion || os.release(),
    operatingSystem: dockerMeta.operatingSystem || `${os.type()} ${os.release()}`,
    architecture: dockerMeta.architecture || os.arch(),
    metricsSourceNote: procNote,
  };
}
