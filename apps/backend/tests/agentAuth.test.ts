import { describe, expect, it } from 'vitest';
import {
  extractAgentKeyFromHeaders,
  generateAgentKey,
  verifyAgentSharedKey,
} from '../src/agent/agentAuth.js';
import { executeAgentRpc } from '../src/agent/agentRpcHandler.js';
import { MockDockerAdapter } from '../src/services/docker/MockDockerAdapter.js';

describe('Docker Universe Agent shared-key auth & RPC guards', () => {
  it('generates strong unique prefixed shared keys', () => {
    const k1 = generateAgentKey();
    const k2 = generateAgentKey();
    expect(k1.startsWith('du_agt_')).toBe(true);
    expect(k1.length).toBeGreaterThanOrEqual(40);
    expect(k1).not.toBe(k2);
  });

  it('verifies shared keys in constant time and rejects weak/mismatched values', () => {
    const key = generateAgentKey();
    expect(verifyAgentSharedKey(key, key)).toBe(true);
    expect(verifyAgentSharedKey(key, ` ${key} `)).toBe(true);
    expect(verifyAgentSharedKey(key, `${key}x`)).toBe(false);
    expect(verifyAgentSharedKey(key, 'wrong-key-value-that-is-long-enough')).toBe(false);
    expect(verifyAgentSharedKey('short', 'short')).toBe(false);
    expect(verifyAgentSharedKey(key, '')).toBe(false);
    expect(verifyAgentSharedKey(undefined, key)).toBe(false);
  });

  it('extracts agent key from x-agent-key or Bearer Authorization header', () => {
    expect(extractAgentKeyFromHeaders({ 'x-agent-key': 'my-agent-key-123456' })).toBe(
      'my-agent-key-123456',
    );
    expect(extractAgentKeyFromHeaders({ authorization: 'Bearer bearer-key-123456' })).toBe(
      'bearer-key-123456',
    );
    expect(extractAgentKeyFromHeaders({})).toBeNull();
  });

  it('enforces read-only guard on mutation RPCs while allowing read RPCs', async () => {
    const adapter = new MockDockerAdapter({ hostId: 'edge-1', readOnly: true });

    const pingRes = await executeAgentRpc(adapter, { id: 'r1', method: 'ping' }, true);
    expect(pingRes.ok).toBe(true);
    expect(pingRes.data).toBe(true);

    const stopRes = await executeAgentRpc(
      adapter,
      { id: 'r2', method: 'performContainerAction', params: { id: 'abc', action: 'stop' } },
      true,
    );
    expect(stopRes.ok).toBe(false);
    expect(stopRes.error?.code).toBe('DOCKER_READ_ONLY');
    expect(stopRes.error?.statusCode).toBe(403);

    const pruneRes = await executeAgentRpc(
      adapter,
      { id: 'r3', method: 'pruneUnusedVolumes' },
      true,
    );
    expect(pruneRes.ok).toBe(false);
    expect(pruneRes.error?.code).toBe('DOCKER_READ_ONLY');
  });
});
