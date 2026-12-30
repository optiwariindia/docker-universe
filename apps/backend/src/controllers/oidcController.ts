import type { NextFunction, Request, Response } from 'express';
import { isDatabaseConnected } from '../config/database.js';
import { AppSettingsModel } from '../models/AppSettings.js';
import { OidcProviderModel } from '../models/OidcProvider.js';
import { recordAuditLog } from '../services/auth/AuditService.js';
import {
  getAuthPublicConfig,
  invalidateOidcCache,
  testOidcProviderDiscovery,
  toOidcProviderConfig,
} from '../services/auth/OidcService.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { encryptSecret } from '../utils/secretCrypto.js';

interface CreateOidcProviderBody {
  slug: string;
  name: string;
  enabled: boolean;
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string;
  autoProvision: boolean;
  defaultRole: 'admin' | 'operator' | 'viewer';
  groupsClaim: string;
  adminGroup: string;
  operatorGroup: string;
}

interface UpdateOidcProviderBody {
  name?: string;
  enabled?: boolean;
  issuerUrl?: string;
  clientId?: string;
  clientSecret?: string;
  redirectUri?: string;
  scopes?: string;
  autoProvision?: boolean;
  defaultRole?: 'admin' | 'operator' | 'viewer';
  groupsClaim?: string;
  adminGroup?: string;
  operatorGroup?: string;
}

async function ensureLocalLoginNotLockedOut(actor: string): Promise<boolean> {
  const enabledCount = await OidcProviderModel.countDocuments({ enabled: true });
  if (enabledCount === 0) {
    await AppSettingsModel.findOneAndUpdate(
      { key: 'global' },
      { $set: { 'auth.disableLocalLogin': false, updatedBy: actor } },
      { upsert: true },
    );
    return true;
  }
  return false;
}

export async function listOidcProvidersController(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!isDatabaseConnected()) {
      res.json({ providers: [], authSettings: { disableLocalLogin: false } });
      return;
    }

    const [docs, authConfig] = await Promise.all([
      OidcProviderModel.find().sort({ name: 1 }),
      getAuthPublicConfig(),
    ]);

    res.json({
      providers: docs.map(toOidcProviderConfig),
      authSettings: {
        disableLocalLogin: authConfig.disableLocalLogin,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function createOidcProviderController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!isDatabaseConnected()) {
      throw new AppError('Database is unavailable', 503, 'DB_UNAVAILABLE');
    }

    const body = req.body as CreateOidcProviderBody;
    const slug = body.slug.trim().toLowerCase();

    const existing = await OidcProviderModel.findOne({ slug });
    if (existing) {
      throw new AppError(`OIDC provider with slug '${slug}' already exists`, 409, 'CONFLICT');
    }

    const created = await OidcProviderModel.create({
      slug,
      name: body.name,
      enabled: body.enabled,
      issuerUrl: body.issuerUrl.trim().replace(/\/+$/, ''),
      clientId: body.clientId,
      clientSecretEncrypted: encryptSecret(body.clientSecret),
      redirectUri: body.redirectUri ?? '',
      scopes: body.scopes,
      autoProvision: body.autoProvision,
      defaultRole: body.defaultRole,
      groupsClaim: body.groupsClaim || 'groups',
      adminGroup: body.adminGroup ?? '',
      operatorGroup: body.operatorGroup ?? '',
    });

    invalidateOidcCache(created.issuerUrl);

    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'oidc.provider.create',
        targetType: 'settings',
        targetId: created.slug,
        targetName: created.name,
        status: 'success',
        details: `Added OIDC provider '${created.name}' (${created.slug})`,
        ipAddress: req.ip || '',
      });
    }

    res.status(201).json({ provider: toOidcProviderConfig(created) });
  } catch (err) {
    next(err);
  }
}

export async function updateOidcProviderController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!isDatabaseConnected()) {
      throw new AppError('Database is unavailable', 503, 'DB_UNAVAILABLE');
    }

    const slug = String(req.params.slug).trim().toLowerCase();
    const doc = await OidcProviderModel.findOne({ slug });
    if (!doc) {
      throw new NotFoundError('OIDC provider', slug);
    }

    const body = req.body as UpdateOidcProviderBody;
    const previousIssuer = doc.issuerUrl;

    if (body.name !== undefined) doc.name = body.name;
    if (body.enabled !== undefined) doc.enabled = body.enabled;
    if (body.issuerUrl !== undefined) doc.issuerUrl = body.issuerUrl.trim().replace(/\/+$/, '');
    if (body.clientId !== undefined) doc.clientId = body.clientId;
    if (body.clientSecret !== undefined && body.clientSecret.length > 0) {
      doc.clientSecretEncrypted = encryptSecret(body.clientSecret);
    }
    if (body.redirectUri !== undefined) doc.redirectUri = body.redirectUri;
    if (body.scopes !== undefined) doc.scopes = body.scopes;
    if (body.autoProvision !== undefined) doc.autoProvision = body.autoProvision;
    if (body.defaultRole !== undefined) doc.defaultRole = body.defaultRole;
    if (body.groupsClaim !== undefined) doc.groupsClaim = body.groupsClaim || 'groups';
    if (body.adminGroup !== undefined) doc.adminGroup = body.adminGroup;
    if (body.operatorGroup !== undefined) doc.operatorGroup = body.operatorGroup;

    await doc.save();

    invalidateOidcCache(previousIssuer);
    invalidateOidcCache(doc.issuerUrl);

    const localLoginReenabled = await ensureLocalLoginNotLockedOut(req.user?.username ?? 'admin');

    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'oidc.provider.update',
        targetType: 'settings',
        targetId: doc.slug,
        targetName: doc.name,
        status: 'success',
        details: localLoginReenabled
          ? `Updated OIDC provider '${doc.name}' (${doc.slug}); local login automatically re-enabled because no providers remain active`
          : `Updated OIDC provider '${doc.name}' (${doc.slug})`,
        ipAddress: req.ip || '',
      });
    }

    res.json({
      provider: toOidcProviderConfig(doc),
      localLoginReenabled,
    });
  } catch (err) {
    next(err);
  }
}

export async function deleteOidcProviderController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!isDatabaseConnected()) {
      throw new AppError('Database is unavailable', 503, 'DB_UNAVAILABLE');
    }

    const slug = String(req.params.slug).trim().toLowerCase();
    const deleted = await OidcProviderModel.findOneAndDelete({ slug });
    if (!deleted) {
      throw new NotFoundError('OIDC provider', slug);
    }

    invalidateOidcCache(deleted.issuerUrl);
    const localLoginReenabled = await ensureLocalLoginNotLockedOut(req.user?.username ?? 'admin');

    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'oidc.provider.delete',
        targetType: 'settings',
        targetId: deleted.slug,
        targetName: deleted.name,
        status: 'success',
        details: localLoginReenabled
          ? `Deleted OIDC provider '${deleted.name}' (${deleted.slug}); local login automatically re-enabled`
          : `Deleted OIDC provider '${deleted.name}' (${deleted.slug})`,
        ipAddress: req.ip || '',
      });
    }

    res.json({ deleted: true, slug: deleted.slug, localLoginReenabled });
  } catch (err) {
    next(err);
  }
}

export async function testOidcProviderController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const slug = String(req.params.slug).trim().toLowerCase();
    const result = await testOidcProviderDiscovery(slug);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

export async function updateAuthSettingsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!isDatabaseConnected()) {
      throw new AppError('Database is unavailable', 503, 'DB_UNAVAILABLE');
    }

    const { disableLocalLogin } = req.body as { disableLocalLogin: boolean };
    if (disableLocalLogin) {
      const enabledCount = await OidcProviderModel.countDocuments({ enabled: true });
      if (enabledCount === 0) {
        throw new ValidationError(
          'Cannot disable local password login until at least one OIDC provider is enabled.',
        );
      }
    }

    await AppSettingsModel.findOneAndUpdate(
      { key: 'global' },
      {
        $set: {
          'auth.disableLocalLogin': disableLocalLogin,
          updatedBy: req.user?.username ?? 'admin',
        },
      },
      { upsert: true, new: true },
    );

    if (req.user) {
      await recordAuditLog({
        userId: req.user.sub,
        username: req.user.username,
        role: req.user.role,
        action: 'auth.settings.update',
        targetType: 'settings',
        targetId: 'auth',
        targetName: 'Authentication Settings',
        status: 'success',
        details: `Set disableLocalLogin=${String(disableLocalLogin)}`,
        ipAddress: req.ip || '',
      });
    }

    res.json({ disableLocalLogin });
  } catch (err) {
    next(err);
  }
}
