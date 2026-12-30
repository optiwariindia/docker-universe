import { describe, expect, it } from 'vitest';
import {
  classifyInterfaceKind,
  parseProcNetDev,
  parseProcNetIfInet6,
  parseProcNetRouteDefaultInterface,
  resolveHostNetworkInterfaces,
} from '../src/utils/hostNetwork.js';

describe('hostNetwork utilities', () => {
  it('classifies physical, docker/virtual, and loopback interfaces', () => {
    expect(classifyInterfaceKind('eth0', false)).toBe('physical');
    expect(classifyInterfaceKind('enp3s0', false)).toBe('physical');
    expect(classifyInterfaceKind('ens18', false)).toBe('physical');
    expect(classifyInterfaceKind('docker0', false)).toBe('virtual');
    expect(classifyInterfaceKind('br-a1b2c3d4e5f6', false)).toBe('virtual');
    expect(classifyInterfaceKind('veth91ab23cd', false)).toBe('virtual');
    expect(classifyInterfaceKind('lo', true)).toBe('loopback');
  });

  it('picks the lowest-metric default route interface from /proc/net/route', () => {
    const sample = [
      'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT',
      'docker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0',
      'wlan0\t00000000\t0101A8C0\t0003\t0\t0\t600\t00000000\t0\t0\t0',
      'eth0\t00000000\t0101A8C0\t0003\t0\t0\t100\t00000000\t0\t0\t0',
    ].join('\n');

    expect(parseProcNetRouteDefaultInterface(sample)).toBe('eth0');
    expect(parseProcNetRouteDefaultInterface('Iface\tDestination\nlo\t0000007F')).toBeNull();
  });

  it('parses rx/tx counters from /proc/net/dev and ipv6 addresses from /proc/net/if_inet6', () => {
    const devSample = [
      'Inter-|   Receive                                                |  Transmit',
      ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed',
      '    lo: 1234       10    0    0    0     0          0         0     1234      10    0    0    0     0       0          0',
      '  eth0: 987654     100   0    0    0     0          0         0   456789      80    0    0    0     0       0          0',
    ].join('\n');

    const dev = parseProcNetDev(devSample);
    expect(dev).toEqual([
      { name: 'lo', rxBytes: 1234, txBytes: 1234 },
      { name: 'eth0', rxBytes: 987654, txBytes: 456789 },
    ]);

    const inet6Sample =
      'fe8000000000000002155dfffe123456 02 40 20 80     eth0';
    expect(parseProcNetIfInet6(inet6Sample)).toEqual({
      eth0: ['fe80:0:0:0:215:5dff:fe12:3456'],
    });
  });

  it('prefers host PID 1 procfs interfaces and auto-selects default route over container eth0', () => {
    const resolved = resolveHostNetworkInterfaces(
      {
        eth0: [
          {
            address: '172.18.0.2',
            netmask: '255.255.0.0',
            family: 'IPv4',
            mac: '02:42:ac:12:00:02',
            internal: false,
            cidr: '172.18.0.2/16',
          },
        ],
      },
      {
        source: 'host-proc',
        defaultInterface: 'enp3s0',
        devEntries: [
          { name: 'lo', rxBytes: 0, txBytes: 0 },
          { name: 'docker0', rxBytes: 100, txBytes: 100 },
          { name: 'enp3s0', rxBytes: 50000, txBytes: 30000 },
        ],
        ipv6ByInterface: {
          enp3s0: ['fe80:0:0:0:1:2:3:4'],
        },
      },
    );

    expect(resolved.usedHostProc).toBe(true);
    expect(resolved.primaryInterface).toBe('enp3s0');
    expect(resolved.primarySource).toBe('auto-route');
    expect(resolved.interfaces[0]?.name).toBe('enp3s0');
    expect(resolved.interfaces[0]?.isPrimary).toBe(true);
    expect(resolved.interfaces[0]?.source).toBe('host-proc');
    // Does not leak container bridge IP 172.18.0.2 onto host interface
    expect(resolved.interfaces[0]?.ipv4).toEqual([]);
  });

  it('honors manual preferredHostInterface even when interface is not auto-discovered', () => {
    const resolved = resolveHostNetworkInterfaces(
      {
        lo: [
          {
            address: '127.0.0.1',
            netmask: '255.0.0.0',
            family: 'IPv4',
            mac: '00:00:00:00:00:00',
            internal: true,
            cidr: '127.0.0.1/8',
          },
        ],
      },
      null,
      'eth0',
    );

    expect(resolved.primaryInterface).toBe('eth0');
    expect(resolved.primarySource).toBe('manual');
    expect(resolved.interfaces[0]).toMatchObject({
      name: 'eth0',
      isPrimary: true,
      source: 'manual',
      kind: 'physical',
    });
  });
});
