import crypto from 'node:crypto';
import type {
  AuthPublicConfig,
  OidcProviderConfig,
  UserProfile,
  UserRole,
} from '@docker-universe/shared';
import { isDatabaseConnected } from '../../config/database.js';
import { env } from '../../config/env.js';
import { AppSettingsModel } from '../../models/AppSettings.js';
import { type OidcProviderDocument, OidcProviderModel } from '../../models/OidcProvider.js';
import { UserModel } from '../../models/User.js';
import { ForbiddenError, NotFoundError, UnauthorizedError } from '../../utils/errors.js';
import { decryptSecret } from '../../utils/secretCrypto.js';
import { hashPassword, signAccessToken, toUserProfile } from './AuthService.js';

export const OIDC_TX_COOKIE = 'du_oidc_tx';
const DISCOVERY_TTL_MS = 60 * 60 * 1000;
const JWKS_TTL_MS = 60 * 60 * 1000;
const TX_TTL_SECONDS = 10 * 60;
const CLOCK_SKEW_SECONDS = 30;

export interface OidcDiscoveryDocument {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
  jwks_uri: string;
}

export interface OidcTransaction {
  providerSlug: string;
  state: string;
  nonce: string;
  codeVerifier: string;
  exp: number;
}

export interface JwkKey {
  kid?: string;
  kty: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
  crv?: string;
  x?: string;
  y?: string;
}

export interface VerifiedIdTokenClaims {
  sub: string;
  iss: string;
  aud: string | string[];
  exp: number;
  iat?: number;
  nonce?: string;
  email?: string;
  email_verified?: boolean;
  preferred_username?: string;
  name?: string;
  [key: string]: unknown;
}

export interface OidcDiscoveryTestResult {
  ok: true;
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  hasUserinfo: boolean;
  jwksUri: string;
}

const discoveryCache = new Map<string, { expiresAt: number; doc: OidcDiscoveryDocument }>();
const jwksCache = new Map<string, { expiresAt: number; keys: JwkKey[] }>();

function normalizeIssuer(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function invalidateOidcCache(issuerUrl?: string): void {
  if (!issuerUrl) {
    discoveryCache.clear();
    jwksCache.clear();
    return;
  }
  const normalized = normalizeIssuer(issuerUrl);
  const existing = discoveryCache.get(normalized);
  if (existing) {
    jwksCache.delete(existing.doc.jwks_uri);
    discoveryCache.delete(normalized);
  }
}

export function toOidcProviderConfig(doc: OidcProviderDocument): OidcProviderConfig {
  return {
    slug: doc.slug,
    name: doc.name,
    enabled: doc.enabled,
    issuerUrl: doc.issuerUrl,
    clientId: doc.clientId,
    hasClientSecret: Boolean(doc.clientSecretEncrypted),
    redirectUri: doc.redirectUri ?? '',
    scopes: doc.scopes,
    autoProvision: doc.autoProvision,
    defaultRole: doc.defaultRole,
    groupsClaim: doc.groupsClaim,
    adminGroup: doc.adminGroup ?? '',
    operatorGroup: doc.operatorGroup ?? '',
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export function resolveOidcRedirectUri(
  provider: Pick<OidcProviderDocument, 'slug' | 'redirectUri'>,
  fallbackOrigin: string,
): string {
  if (provider.redirectUri && provider.redirectUri.trim()) {
    return provider.redirectUri.trim();
  }
  const origin = fallbackOrigin.replace(/\/+$/, '');
  return `${origin}/api/v1/auth/oidc/${encodeURIComponent(provider.slug)}/callback`;
}

export async function getAuthPublicConfig(): Promise<AuthPublicConfig> {
  if (!isDatabaseConnected()) {
    return { disableLocalLogin: false, oidcProviders: [] };
  }

  const [settings, providers] = await Promise.all([
    AppSettingsModel.findOne({ key: 'global' }).lean(),
    OidcProviderModel.find({ enabled: true }).sort({ name: 1 }).select('slug name').lean(),
  ]);

  const oidcProviders = providers.map((p) => ({ slug: p.slug, name: p.name }));
  const disableLocalLogin =
    oidcProviders.length > 0 && Boolean(settings?.auth?.disableLocalLogin);

  return { disableLocalLogin, oidcProviders };
}

export async function isLocalLoginDisabled(): Promise<boolean> {
  const cfg = await getAuthPublicConfig();
  return cfg.disableLocalLogin;
}

export function createPkceChallenge(verifier: string): string {
  return crypto.createHash('sha256').update(verifier).digest('base64url');
}

export function createOidcTransaction(providerSlug: string): OidcTransaction {
  return {
    providerSlug: providerSlug.trim().toLowerCase(),
    state: crypto.randomBytes(24).toString('base64url'),
    nonce: crypto.randomBytes(24).toString('base64url'),
    codeVerifier: crypto.randomBytes(32).toString('base64url'),
    exp: Math.floor(Date.now() / 1000) + TX_TTL_SECONDS,
  };
}

export function signOidcTransactionCookie(
  tx: OidcTransaction,
  secret = env.JWT_SECRET,
): string {
  const payloadB64 = Buffer.from(JSON.stringify(tx), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function verifyOidcTransactionCookie(
  cookieValue: string | undefined,
  secret = env.JWT_SECRET,
): OidcTransaction {
  if (!cookieValue) {
    throw new UnauthorizedError('Missing OIDC login session cookie. Please try signing in again.');
  }
  const dotIdx = cookieValue.indexOf('.');
  if (dotIdx === -1) {
    throw new UnauthorizedError('Malformed OIDC login session cookie.');
  }

  const payloadB64 = cookieValue.slice(0, dotIdx);
  const sig = cookieValue.slice(dotIdx + 1);
  const expectedSig = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    throw new UnauthorizedError('Invalid OIDC login session signature.');
  }

  const parsed = JSON.parse(
    Buffer.from(payloadB64, 'base64url').toString('utf8'),
  ) as Partial<OidcTransaction>;

  if (
    !parsed.providerSlug ||
    !parsed.state ||
    !parsed.nonce ||
    !parsed.codeVerifier ||
    typeof parsed.exp !== 'number'
  ) {
    throw new UnauthorizedError('Incomplete OIDC login session.');
  }

  if (parsed.exp < Math.floor(Date.now() / 1000)) {
    throw new UnauthorizedError('OIDC login session expired. Please try again.');
  }

  return parsed as OidcTransaction;
}

export function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyJwtWithJwks(
  token: string,
  keys: JwkKey[],
  expected: {
    issuer: string;
    audience: string;
    nonce?: string;
    nowSeconds?: number;
  },
): VerifiedIdTokenClaims {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new UnauthorizedError('Invalid OIDC ID token format.');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  if (!headerB64 || !payloadB64 || !signatureB64) {
    throw new UnauthorizedError('Invalid OIDC ID token segments.');
  }

  const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(
    Buffer.from(payloadB64, 'base64url').toString('utf8'),
  ) as VerifiedIdTokenClaims;

  const alg = header.alg ?? '';
  let hashAlg: 'sha256' | 'sha384' | 'sha512';
  let isEcdsa = false;

  switch (alg) {
    case 'RS256':
      hashAlg = 'sha256';
      break;
    case 'RS384':
      hashAlg = 'sha384';
      break;
    case 'RS512':
      hashAlg = 'sha512';
      break;
    case 'ES256':
      hashAlg = 'sha256';
      isEcdsa = true;
      break;
    case 'ES384':
      hashAlg = 'sha384';
      isEcdsa = true;
      break;
    default:
      throw new UnauthorizedError(`Unsupported OIDC ID token algorithm: '${alg || 'none'}'.`);
  }

  const candidateKeys = header.kid
    ? keys.filter((k) => k.kid === header.kid)
    : keys.filter((k) => !k.use || k.use === 'sig');

  if (candidateKeys.length === 0) {
    throw new UnauthorizedError('No matching signing key found in OIDC JWKS.');
  }

  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
  const signature = Buffer.from(signatureB64, 'base64url');

  let signatureValid = false;
  for (const jwk of candidateKeys) {
    try {
      const publicKey = crypto.createPublicKey({
        key: jwk as crypto.JsonWebKey,
        format: 'jwk',
      });
      const verified = isEcdsa
        ? crypto.verify(
            hashAlg,
            signingInput,
            { key: publicKey, dsaEncoding: 'ieee-p1363' },
            signature,
          )
        : crypto.verify(hashAlg, signingInput, publicKey, signature);

      if (verified) {
        signatureValid = true;
        break;
      }
    } catch {
      // Continue trying remaining candidate keys
    }
  }

  if (!signatureValid) {
    throw new UnauthorizedError('OIDC ID token signature verification failed.');
  }

  const now = expected.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp + CLOCK_SKEW_SECONDS < now) {
    throw new UnauthorizedError('OIDC ID token has expired.');
  }

  if (normalizeIssuer(payload.iss ?? '') !== normalizeIssuer(expected.issuer)) {
    throw new UnauthorizedError('OIDC ID token issuer mismatch.');
  }

  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(expected.audience)) {
    throw new UnauthorizedError('OIDC ID token audience mismatch.');
  }

  if (!payload.sub) {
    throw new UnauthorizedError('OIDC ID token is missing required subject (sub) claim.');
  }

  if (expected.nonce !== undefined) {
    if (!payload.nonce || !safeEqualStrings(payload.nonce, expected.nonce)) {
      throw new UnauthorizedError('OIDC ID token nonce mismatch.');
    }
  }

  return payload;
}

export function mapOidcRole(
  claims: Record<string, unknown>,
  config: {
    groupsClaim: string;
    adminGroup: string;
    operatorGroup: string;
    defaultRole: UserRole;
  },
): UserRole {
  const rawGroups = claims[config.groupsClaim];
  const groups = Array.isArray(rawGroups)
    ? rawGroups.map((g) => String(g))
    : typeof rawGroups === 'string'
      ? [rawGroups]
      : [];

  if (config.adminGroup && groups.includes(config.adminGroup)) {
    return 'admin';
  }
  if (config.operatorGroup && groups.includes(config.operatorGroup)) {
    return 'operator';
  }
  return config.defaultRole;
}

export async function getOidcDiscovery(
  issuerUrl: string,
  forceRefresh = false,
): Promise<OidcDiscoveryDocument> {
  const normalized = normalizeIssuer(issuerUrl);
  const cached = discoveryCache.get(normalized);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.doc;
  }

  const discoveryUrl = `${normalized}/.well-known/openid-configuration`;
  const res = await fetch(discoveryUrl, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new UnauthorizedError(
      `Failed to load OIDC discovery document from ${discoveryUrl} (${res.status}).`,
    );
  }

  const doc = (await res.json()) as OidcDiscoveryDocument;
  if (!doc.issuer || !doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) {
    throw new UnauthorizedError('OIDC discovery document is missing required endpoints.');
  }

  discoveryCache.set(normalized, {
    expiresAt: Date.now() + DISCOVERY_TTL_MS,
    doc,
  });
  return doc;
}

export async function testOidcProviderDiscovery(slug: string): Promise<OidcDiscoveryTestResult> {
  if (!isDatabaseConnected()) {
    throw new UnauthorizedError('Database is unavailable.');
  }
  const provider = await OidcProviderModel.findOne({ slug: slug.toLowerCase() });
  if (!provider) {
    throw new NotFoundError('OIDC provider', slug);
  }

  const doc = await getOidcDiscovery(provider.issuerUrl, true);
  return {
    ok: true,
    issuer: doc.issuer,
    authorizationEndpoint: doc.authorization_endpoint,
    tokenEndpoint: doc.token_endpoint,
    hasUserinfo: Boolean(doc.userinfo_endpoint),
    jwksUri: doc.jwks_uri,
  };
}

async function getJwksKeys(jwksUri: string, forceRefresh = false): Promise<JwkKey[]> {
  const cached = jwksCache.get(jwksUri);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.keys;
  }

  const res = await fetch(jwksUri, { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    throw new UnauthorizedError(`Failed to fetch OIDC JWKS (${res.status}).`);
  }

  const body = (await res.json()) as { keys?: JwkKey[] };
  const keys = body.keys ?? [];
  jwksCache.set(jwksUri, { expiresAt: Date.now() + JWKS_TTL_MS, keys });
  return keys;
}

export async function buildOidcAuthorizationUrl(
  slug: string,
  fallbackOrigin: string,
): Promise<{
  url: string;
  tx: OidcTransaction;
}> {
  if (!isDatabaseConnected()) {
    throw new UnauthorizedError('Authentication database is unavailable.');
  }

  const normalizedSlug = slug.trim().toLowerCase();
  const provider = await OidcProviderModel.findOne({ slug: normalizedSlug });
  if (!provider || !provider.enabled) {
    throw new ForbiddenError(`OIDC provider '${normalizedSlug}' is not available or disabled.`);
  }

  const discovery = await getOidcDiscovery(provider.issuerUrl);
  const tx = createOidcTransaction(normalizedSlug);
  const codeChallenge = createPkceChallenge(tx.codeVerifier);
  const redirectUri = resolveOidcRedirectUri(provider, fallbackOrigin);

  const authUrl = new URL(discovery.authorization_endpoint);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', provider.clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('scope', provider.scopes || 'openid profile email');
  authUrl.searchParams.set('state', tx.state);
  authUrl.searchParams.set('nonce', tx.nonce);
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');

  return { url: authUrl.toString(), tx };
}

function sanitizeUsername(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_.-]/g, '_')
    .slice(0, 56);
  return cleaned.length >= 2 ? cleaned : `sso_${crypto.randomBytes(3).toString('hex')}`;
}

export async function completeOidcCallback(
  slug: string,
  params: {
    code: string;
    state: string;
    txCookieValue: string | undefined;
    fallbackOrigin: string;
  },
): Promise<{ user: UserProfile; token: string; providerName: string }> {
  if (!isDatabaseConnected()) {
    throw new UnauthorizedError('Authentication database is unavailable.');
  }

  const normalizedSlug = slug.trim().toLowerCase();
  const tx = verifyOidcTransactionCookie(params.txCookieValue);

  if (!safeEqualStrings(tx.providerSlug, normalizedSlug)) {
    throw new UnauthorizedError('OIDC login session does not match this identity provider.');
  }
  if (!safeEqualStrings(params.state, tx.state)) {
    throw new UnauthorizedError('Invalid OIDC state parameter.');
  }

  const provider = await OidcProviderModel.findOne({ slug: normalizedSlug });
  if (!provider || !provider.enabled) {
    throw new ForbiddenError(`OIDC provider '${normalizedSlug}' is not available or disabled.`);
  }

  let clientSecret: string;
  try {
    clientSecret = decryptSecret(provider.clientSecretEncrypted);
  } catch {
    throw new UnauthorizedError(
      `Unable to decrypt client secret for provider '${provider.name}'. Re-enter the secret in Settings.`,
    );
  }

  const redirectUri = resolveOidcRedirectUri(provider, params.fallbackOrigin);
  const discovery = await getOidcDiscovery(provider.issuerUrl);
  const tokenBody = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: redirectUri,
    client_id: provider.clientId,
    client_secret: clientSecret,
    code_verifier: tx.codeVerifier,
  });

  const tokenRes = await fetch(discovery.token_endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: tokenBody.toString(),
  });

  if (!tokenRes.ok) {
    throw new UnauthorizedError(`OIDC token exchange failed (${tokenRes.status}).`);
  }

  const tokenJson = (await tokenRes.json()) as {
    id_token?: string;
    access_token?: string;
  };
  if (!tokenJson.id_token) {
    throw new UnauthorizedError('OIDC provider did not return an id_token.');
  }

  let keys = await getJwksKeys(discovery.jwks_uri);
  let claims: VerifiedIdTokenClaims;
  try {
    claims = verifyJwtWithJwks(tokenJson.id_token, keys, {
      issuer: discovery.issuer,
      audience: provider.clientId,
      nonce: tx.nonce,
    });
  } catch {
    // Retry once after refreshing JWKS in case the provider rotated keys
    keys = await getJwksKeys(discovery.jwks_uri, true);
    claims = verifyJwtWithJwks(tokenJson.id_token, keys, {
      issuer: discovery.issuer,
      audience: provider.clientId,
      nonce: tx.nonce,
    });
  }

  const groupsClaim = provider.groupsClaim || 'groups';

  // Enrich claims from userinfo endpoint when email/username/groups are absent in id_token
  const mergedClaims: Record<string, unknown> = { ...claims };
  if (
    discovery.userinfo_endpoint &&
    tokenJson.access_token &&
    (!claims.email || !claims.preferred_username || mergedClaims[groupsClaim] === undefined)
  ) {
    try {
      const uiRes = await fetch(discovery.userinfo_endpoint, {
        headers: {
          Authorization: `Bearer ${tokenJson.access_token}`,
          Accept: 'application/json',
        },
      });
      if (uiRes.ok) {
        const uiData = (await uiRes.json()) as Record<string, unknown>;
        Object.assign(mergedClaims, uiData);
      }
    } catch {
      // Proceed with verified id_token claims if userinfo is unavailable
    }
  }

  const sub = String(mergedClaims.sub ?? claims.sub);
  const rawEmail =
    typeof mergedClaims.email === 'string' ? mergedClaims.email.toLowerCase().trim() : '';
  const emailVerified = mergedClaims.email_verified;

  if (!rawEmail) {
    throw new UnauthorizedError('OIDC account did not provide an email claim.');
  }

  const hasGroupMapping = Boolean(provider.adminGroup || provider.operatorGroup);
  const mappedRole = mapOidcRole(mergedClaims, {
    groupsClaim,
    adminGroup: provider.adminGroup ?? '',
    operatorGroup: provider.operatorGroup ?? '',
    defaultRole: provider.defaultRole,
  });

  let userDoc = await UserModel.findOne({
    authProvider: 'oidc',
    oidcProvider: normalizedSlug,
    oidcSubject: sub,
  });
  if (!userDoc && emailVerified !== false) {
    userDoc = await UserModel.findOne({ email: rawEmail });
  }

  if (userDoc) {
    if (!userDoc.isActive) {
      throw new ForbiddenError('Your account has been disabled by an administrator.');
    }
    userDoc.authProvider = 'oidc';
    userDoc.oidcProvider = normalizedSlug;
    userDoc.oidcSubject = sub;
    if (hasGroupMapping && mergedClaims[groupsClaim] !== undefined) {
      userDoc.role = mappedRole;
    }
    userDoc.lastLoginAt = new Date();
    await userDoc.save();
  } else {
    if (!provider.autoProvision) {
      throw new ForbiddenError(
        `No Docker Universe account exists for this '${provider.name}' identity and auto-provisioning is disabled.`,
      );
    }

    const baseName = sanitizeUsername(
      typeof mergedClaims.preferred_username === 'string'
        ? mergedClaims.preferred_username
        : rawEmail.split('@')[0] ?? 'sso-user',
    );
    let candidateUsername = baseName;
    const collision = await UserModel.findOne({ username: candidateUsername });
    if (collision) {
      candidateUsername = `${baseName.slice(0, 50)}_${crypto.randomBytes(3).toString('hex')}`;
    }

    userDoc = await UserModel.create({
      username: candidateUsername,
      email: rawEmail,
      // Random unguessable hash prevents local password login on SSO-only accounts
      passwordHash: hashPassword(crypto.randomBytes(32).toString('hex')),
      role: mappedRole,
      authProvider: 'oidc',
      oidcProvider: normalizedSlug,
      oidcSubject: sub,
      isActive: true,
      lastLoginAt: new Date(),
    });
  }

  const user = toUserProfile(userDoc);
  const token = signAccessToken({
    sub: user.id,
    username: user.username,
    role: user.role,
  });

  return { user, token, providerName: provider.name };
}
