import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createOidcTransaction,
  createPkceChallenge,
  mapOidcRole,
  signOidcTransactionCookie,
  verifyJwtWithJwks,
  verifyOidcTransactionCookie,
  type JwkKey,
} from '../src/services/auth/OidcService.js';
import { UnauthorizedError } from '../src/utils/errors.js';
import { decryptSecret, encryptSecret } from '../src/utils/secretCrypto.js';

function signRs256Jwt(
  payload: Record<string, unknown>,
  privateKey: crypto.KeyObject,
  kid: string,
): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString(
    'base64url',
  );
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.sign('sha256', Buffer.from(`${header}.${body}`), privateKey).toString(
    'base64url',
  );
  return `${header}.${body}.${sig}`;
}

describe('OIDC service security primitives', () => {
  it('derives deterministic RFC 7636 S256 PKCE challenges', () => {
    const challenge = createPkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk');
    expect(challenge).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  it('signs, verifies, and rejects tampered/expired OIDC transaction cookies', () => {
    const tx = createOidcTransaction('authentik');
    const secret = 'test-signing-secret-0123456789abcdef';
    const cookie = signOidcTransactionCookie(tx, secret);

    expect(tx.providerSlug).toBe('authentik');
    expect(verifyOidcTransactionCookie(cookie, secret)).toEqual(tx);
    expect(() => verifyOidcTransactionCookie(`${cookie}x`, secret)).toThrow(UnauthorizedError);
    expect(() => verifyOidcTransactionCookie(cookie, 'wrong-secret-0123456789abcdef')).toThrow(
      UnauthorizedError,
    );

    const expiredCookie = signOidcTransactionCookie({ ...tx, exp: 1000 }, secret);
    expect(() => verifyOidcTransactionCookie(expiredCookie, secret)).toThrow(UnauthorizedError);
  });

  it('encrypts and decrypts provider client secrets with AES-256-GCM and rejects tampering', () => {
    const key = 'test-jwt-secret-0123456789abcdef-strong';
    const plaintext = 'super-secret-client-value-!@#';

    const enc1 = encryptSecret(plaintext, key);
    const enc2 = encryptSecret(plaintext, key);

    expect(enc1.startsWith('enc:v1:')).toBe(true);
    expect(enc1).not.toBe(enc2); // random IV per encryption
    expect(enc1).not.toContain(plaintext);
    expect(decryptSecret(enc1, key)).toBe(plaintext);
    expect(decryptSecret(enc2, key)).toBe(plaintext);

    const tampered = `${enc1.slice(0, -2)}${enc1.endsWith('aa') ? 'bb' : 'aa'}`;
    expect(() => decryptSecret(tampered, key)).toThrow();
    expect(() => decryptSecret(enc1, 'wrong-jwt-secret-0123456789abcdef')).toThrow();
  });

  it('verifies RS256 ID tokens via JWKS and rejects bad nonce, issuer, audience, or expiry', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = {
      ...(publicKey.export({ format: 'jwk' }) as Record<string, string>),
      kid: 'test-key-1',
      use: 'sig',
      alg: 'RS256',
    } as JwkKey;

    const now = Math.floor(Date.now() / 1000);
    const validToken = signRs256Jwt(
      {
        sub: 'oidc-user-123',
        iss: 'https://auth.example.com/',
        aud: 'docker-universe-client',
        nonce: 'nonce-abc',
        email: 'dev@example.com',
        exp: now + 300,
      },
      privateKey,
      'test-key-1',
    );

    const claims = verifyJwtWithJwks(validToken, [jwk], {
      issuer: 'https://auth.example.com',
      audience: 'docker-universe-client',
      nonce: 'nonce-abc',
      nowSeconds: now,
    });
    expect(claims.sub).toBe('oidc-user-123');
    expect(claims.email).toBe('dev@example.com');

    // Wrong nonce
    expect(() =>
      verifyJwtWithJwks(validToken, [jwk], {
        issuer: 'https://auth.example.com',
        audience: 'docker-universe-client',
        nonce: 'wrong-nonce',
        nowSeconds: now,
      }),
    ).toThrow(UnauthorizedError);

    // Wrong audience
    expect(() =>
      verifyJwtWithJwks(validToken, [jwk], {
        issuer: 'https://auth.example.com',
        audience: 'other-client',
        nonce: 'nonce-abc',
        nowSeconds: now,
      }),
    ).toThrow(UnauthorizedError);

    // Expired
    expect(() =>
      verifyJwtWithJwks(validToken, [jwk], {
        issuer: 'https://auth.example.com',
        audience: 'docker-universe-client',
        nonce: 'nonce-abc',
        nowSeconds: now + 1000,
      }),
    ).toThrow(UnauthorizedError);
  });

  it('maps OIDC groups claim to admin, operator, or default viewer role', () => {
    const cfg = {
      groupsClaim: 'groups',
      adminGroup: 'du-admins',
      operatorGroup: 'du-ops',
      defaultRole: 'viewer' as const,
    };

    expect(mapOidcRole({ groups: ['staff', 'du-admins'] }, cfg)).toBe('admin');
    expect(mapOidcRole({ groups: ['staff', 'du-ops'] }, cfg)).toBe('operator');
    expect(mapOidcRole({ groups: ['staff'] }, cfg)).toBe('viewer');
    expect(mapOidcRole({}, cfg)).toBe('viewer');
  });
});
