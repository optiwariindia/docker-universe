import crypto from 'node:crypto';

export const AGENT_KEY_HEADER = 'x-agent-key';
export const AGENT_HOST_HEADER = 'x-agent-id';

export function generateAgentKey(): string {
  return `du_agt_${crypto.randomBytes(32).toString('base64url')}`;
}

export function verifyAgentSharedKey(
  expectedKey: string | undefined | null,
  providedKey: string | undefined | null,
): boolean {
  if (!expectedKey || !providedKey) return false;
  const expectedTrimmed = expectedKey.trim();
  const providedTrimmed = providedKey.trim();
  if (expectedTrimmed.length < 16 || providedTrimmed.length < 16) return false;

  // Hash both sides to fixed 32-byte digests so timingSafeEqual never leaks key length
  const expectedHash = crypto.createHash('sha256').update(expectedTrimmed, 'utf8').digest();
  const providedHash = crypto.createHash('sha256').update(providedTrimmed, 'utf8').digest();
  return crypto.timingSafeEqual(expectedHash, providedHash);
}

export function extractAgentKeyFromHeaders(headers: {
  authorization?: string | string[];
  'x-agent-key'?: string | string[];
}): string | null {
  const direct = headers['x-agent-key'];
  if (typeof direct === 'string' && direct.trim()) {
    return direct.trim();
  }
  const auth = headers.authorization;
  if (typeof auth === 'string') {
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]?.trim()) {
      return match[1].trim();
    }
  }
  return null;
}
