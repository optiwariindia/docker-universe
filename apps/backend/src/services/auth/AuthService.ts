import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { UserProfile, UserRole } from '@docker-universe/shared';
import { isDatabaseConnected } from '../../config/database.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { AppSettingsModel } from '../../models/AppSettings.js';
import { DockerHostModel } from '../../models/DockerHost.js';
import { OidcProviderModel } from '../../models/OidcProvider.js';
import { type UserDocument, UserModel } from '../../models/User.js';
import { UnauthorizedError } from '../../utils/errors.js';
import { setPreferredHostInterface } from '../../utils/hostMetrics.js';
import { encryptSecret } from '../../utils/secretCrypto.js';

function slugifyProviderName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return slug.length >= 2 ? slug : 'sso-provider';
}

export function toUserProfile(userDoc: UserDocument): UserProfile {
  return {
    id: String(userDoc._id),
    username: userDoc.username,
    email: userDoc.email,
    role: userDoc.role,
    authProvider: userDoc.authProvider ?? 'local',
    oidcProvider: userDoc.oidcProvider ?? null,
    isActive: userDoc.isActive,
    lastLoginAt: userDoc.lastLoginAt ? userDoc.lastLoginAt.toISOString() : null,
    createdAt: userDoc.createdAt.toISOString(),
  };
}

export interface JwtTokenPayload {
  sub: string;
  username: string;
  role: UserRole;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, originalHex] = storedHash.split(':');
  if (!salt || !originalHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

export function signAccessToken(payload: JwtTokenPayload): string {
  return jwt.sign(payload, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'],
    issuer: 'docker-universe',
    audience: 'docker-universe-client',
  });
}

export function verifyAccessToken(token: string): JwtTokenPayload {
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET, {
      issuer: 'docker-universe',
      audience: 'docker-universe-client',
    }) as jwt.JwtPayload;

    if (!decoded.sub || !decoded.username || !decoded.role) {
      throw new UnauthorizedError('Invalid token claims');
    }

    return {
      sub: String(decoded.sub),
      username: String(decoded.username),
      role: decoded.role as UserRole,
    };
  } catch {
    throw new UnauthorizedError('Invalid or expired authentication token');
  }
}

export async function bootstrapDatabaseDefaults(): Promise<void> {
  if (!isDatabaseConnected()) return;

  const userCount = await UserModel.countDocuments();
  if (userCount === 0 && env.INITIAL_ADMIN_PASSWORD) {
    await UserModel.create({
      username: env.INITIAL_ADMIN_USERNAME,
      email: env.INITIAL_ADMIN_EMAIL,
      passwordHash: hashPassword(env.INITIAL_ADMIN_PASSWORD),
      role: 'admin',
      isActive: true,
    });
    logger.warn(
      { username: env.INITIAL_ADMIN_USERNAME },
      'Created initial bootstrap admin account. Rotate INITIAL_ADMIN_PASSWORD promptly.',
    );
  }

  const settingsExists = await AppSettingsModel.findOne({ key: 'global' });
  if (!settingsExists) {
    await AppSettingsModel.create({
      key: 'global',
      monitoring: {
        statsIntervalMs: env.POLL_STATS_INTERVAL_MS,
        containersIntervalMs: env.POLL_CONTAINERS_INTERVAL_MS,
        topologyIntervalMs: env.POLL_TOPOLOGY_INTERVAL_MS,
        metricsRetentionDays: env.METRICS_RETENTION_DAYS,
        auditRetentionDays: env.AUDIT_RETENTION_DAYS,
        enable3DByDefault: true,
        defaultLogTailLines: 200,
        preferredHostInterface: env.HOST_NETWORK_INTERFACE || '',
      },
      auth: {
        disableLocalLogin: false,
      },
      updatedBy: 'system',
    });
    setPreferredHostInterface(env.HOST_NETWORK_INTERFACE || null);
  } else if (settingsExists.monitoring?.preferredHostInterface) {
    setPreferredHostInterface(settingsExists.monitoring.preferredHostInterface);
  }

  const defaultHostExists = await DockerHostModel.findOne({ hostId: 'local-docker' });
  if (!defaultHostExists) {
    const mode =
      env.DOCKER_ADAPTER === 'mock'
        ? 'mock'
        : env.DOCKER_HOST
          ? env.DOCKER_TLS_VERIFY === '1'
            ? 'tcp-tls'
            : 'proxy'
          : 'socket';
    const endpoint =
      env.DOCKER_ADAPTER === 'mock'
        ? 'mock://docker-engine'
        : env.DOCKER_HOST || env.DOCKER_SOCKET_PATH;

    await DockerHostModel.create({
      hostId: 'local-docker',
      name: 'Local Docker Engine',
      mode,
      endpoint,
      isDefault: true,
      isEnabled: true,
      readOnly: env.DOCKER_READ_ONLY,
      description: 'Primary configured Docker Engine connection',
    });
  }

  // Optional one-time bootstrap seed from legacy OIDC_* env vars
  const oidcProviderCount = await OidcProviderModel.countDocuments();
  if (
    oidcProviderCount === 0 &&
    env.OIDC_ENABLED &&
    env.OIDC_ISSUER_URL &&
    env.OIDC_CLIENT_ID &&
    env.OIDC_CLIENT_SECRET
  ) {
    const slug = slugifyProviderName(env.OIDC_PROVIDER_NAME);
    await OidcProviderModel.create({
      slug,
      name: env.OIDC_PROVIDER_NAME,
      enabled: true,
      issuerUrl: env.OIDC_ISSUER_URL,
      clientId: env.OIDC_CLIENT_ID,
      clientSecretEncrypted: encryptSecret(env.OIDC_CLIENT_SECRET),
      redirectUri: env.OIDC_REDIRECT_URI || '',
      scopes: env.OIDC_SCOPES || 'openid profile email',
      autoProvision: env.OIDC_AUTO_PROVISION,
      defaultRole: env.OIDC_DEFAULT_ROLE,
      groupsClaim: env.OIDC_GROUPS_CLAIM || 'groups',
      adminGroup: env.OIDC_ADMIN_GROUP || '',
      operatorGroup: env.OIDC_OPERATOR_GROUP || '',
    });
    if (env.OIDC_DISABLE_LOCAL_LOGIN) {
      await AppSettingsModel.findOneAndUpdate(
        { key: 'global' },
        { $set: { 'auth.disableLocalLogin': true, updatedBy: 'system' } },
      );
    }
    logger.info(
      { slug, providerName: env.OIDC_PROVIDER_NAME },
      'Seeded initial OIDC provider from environment variables. Future changes can be made in Settings.',
    );
  }
}

export async function authenticateUser(
  username: string,
  password: string,
): Promise<{ user: UserProfile; token: string }> {
  if (!isDatabaseConnected()) {
    throw new UnauthorizedError('Authentication database is unavailable');
  }

  const userDoc = await UserModel.findOne({ username, isActive: true });
  if (!userDoc || !verifyPassword(password, userDoc.passwordHash)) {
    throw new UnauthorizedError('Invalid username or password');
  }

  userDoc.lastLoginAt = new Date();
  await userDoc.save();

  const user: UserProfile = toUserProfile(userDoc);

  const token = signAccessToken({
    sub: user.id,
    username: user.username,
    role: user.role,
  });

  return { user, token };
}

export async function getUserProfileById(userId: string): Promise<UserProfile | null> {
  if (!isDatabaseConnected()) return null;
  const userDoc = await UserModel.findById(userId);
  if (!userDoc || !userDoc.isActive) return null;

  return toUserProfile(userDoc);
}
