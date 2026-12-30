import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { ACCESS_TOKEN_COOKIE } from '../middleware/auth.js';
import {
  CSRF_COOKIE_NAME,
  generateCsrfToken,
  setCsrfCookie,
} from '../middleware/csrf.js';
import { recordAuditLog } from '../services/auth/AuditService.js';
import { authenticateUser, getUserProfileById } from '../services/auth/AuthService.js';
import {
  buildOidcAuthorizationUrl,
  completeOidcCallback,
  getAuthPublicConfig,
  isLocalLoginDisabled,
  OIDC_TX_COOKIE,
  signOidcTransactionCookie,
} from '../services/auth/OidcService.js';
import { changeOwnPassword } from '../services/auth/UserService.js';
import { ForbiddenError, UnauthorizedError } from '../utils/errors.js';

function getRequestOrigin(req: Request): string {
  const host = req.get('host') || `localhost:${env.PORT}`;
  return `${req.protocol}://${host}`;
}

export async function authConfigController(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const config = await getAuthPublicConfig();
    res.json(config);
  } catch (err) {
    next(err);
  }
}

export async function loginController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (await isLocalLoginDisabled()) {
      throw new ForbiddenError('Local password login is disabled. Please sign in with SSO.');
    }

    const { username, password } = req.body as { username: string; password: string };
    const { user, token } = await authenticateUser(username, password);

    const csrfToken = generateCsrfToken();

    res.cookie(ACCESS_TOKEN_COOKIE, token, {
      httpOnly: true,
      secure: env.COOKIE_SECURE,
      sameSite: env.COOKIE_SAME_SITE,
      path: '/',
      maxAge: 8 * 60 * 60 * 1000,
    });
    setCsrfCookie(res, csrfToken);

    await recordAuditLog({
      userId: user.id,
      username: user.username,
      role: user.role,
      action: 'auth.login',
      targetType: 'auth',
      targetId: user.id,
      targetName: user.username,
      status: 'success',
      details: 'User logged in',
      ipAddress: req.ip || '',
    });

    res.json({ user, csrfToken });
  } catch (err) {
    next(err);
  }
}

export async function oidcLoginController(
  req: Request,
  res: Response,
): Promise<void> {
  try {
    const slug = String(req.params.slug ?? '').trim().toLowerCase();
    const { url, tx } = await buildOidcAuthorizationUrl(slug, getRequestOrigin(req));
    const signedCookie = signOidcTransactionCookie(tx);

    res.cookie(OIDC_TX_COOKIE, signedCookie, {
      httpOnly: true,
      secure: env.COOKIE_SECURE,
      sameSite: 'lax',
      path: '/api/v1/auth/oidc',
      maxAge: 10 * 60 * 1000,
    });

    res.redirect(302, url);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to start SSO login';
    res.redirect(302, `/login?error=${encodeURIComponent(msg)}`);
  }
}

export async function oidcCallbackController(
  req: Request,
  res: Response,
): Promise<void> {
  const txCookieValue = req.cookies?.[OIDC_TX_COOKIE] as string | undefined;
  res.clearCookie(OIDC_TX_COOKIE, { path: '/api/v1/auth/oidc' });

  const idpError = req.query.error_description ?? req.query.error;
  if (idpError) {
    res.redirect(302, `/login?error=${encodeURIComponent(String(idpError))}`);
    return;
  }

  const slug = String(req.params.slug ?? '').trim().toLowerCase();
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';

  if (!code || !state) {
    res.redirect(302, '/login?error=Missing+authorization+code+or+state');
    return;
  }

  try {
    const { user, token, providerName } = await completeOidcCallback(slug, {
      code,
      state,
      txCookieValue,
      fallbackOrigin: getRequestOrigin(req),
    });

    const csrfToken = generateCsrfToken();

    res.cookie(ACCESS_TOKEN_COOKIE, token, {
      httpOnly: true,
      secure: env.COOKIE_SECURE,
      sameSite: env.COOKIE_SAME_SITE,
      path: '/',
      maxAge: 8 * 60 * 60 * 1000,
    });
    setCsrfCookie(res, csrfToken);

    await recordAuditLog({
      userId: user.id,
      username: user.username,
      role: user.role,
      action: 'auth.oidc_login',
      targetType: 'auth',
      targetId: user.id,
      targetName: user.username,
      status: 'success',
      details: `User logged in via OIDC (${providerName} / ${slug})`,
      ipAddress: req.ip || '',
    });

    res.redirect(302, '/');
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'OIDC authentication failed';
    res.redirect(302, `/login?error=${encodeURIComponent(msg)}`);
  }
}

export async function logoutController(req: Request, res: Response): Promise<void> {
  if (req.user) {
    await recordAuditLog({
      userId: req.user.sub,
      username: req.user.username,
      role: req.user.role,
      action: 'auth.logout',
      targetType: 'auth',
      targetId: req.user.sub,
      targetName: req.user.username,
      status: 'success',
      details: 'User logged out',
      ipAddress: req.ip || '',
    });
  }

  res.clearCookie(ACCESS_TOKEN_COOKIE, { path: '/' });
  res.clearCookie(CSRF_COOKIE_NAME, { path: '/' });
  res.json({ ok: true });
}

export async function meController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new UnauthorizedError();
    }
    const user = await getUserProfileById(req.user.sub);
    if (!user) {
      throw new UnauthorizedError('User session no longer active');
    }

    let csrfToken = req.cookies?.[CSRF_COOKIE_NAME] as string | undefined;
    if (!csrfToken) {
      csrfToken = generateCsrfToken();
      setCsrfCookie(res, csrfToken);
    }

    res.json({ user, csrfToken });
  } catch (err) {
    next(err);
  }
}

export function csrfController(req: Request, res: Response): void {
  const existing = req.cookies?.[CSRF_COOKIE_NAME] as string | undefined;
  const csrfToken = existing || generateCsrfToken();
  if (!existing) {
    setCsrfCookie(res, csrfToken);
  }
  res.json({ csrfToken });
}

export async function changePasswordController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new UnauthorizedError();
    }
    const { currentPassword, newPassword } = req.body as {
      currentPassword: string;
      newPassword: string;
    };
    await changeOwnPassword(req.user.sub, currentPassword, newPassword);

    await recordAuditLog({
      userId: req.user.sub,
      username: req.user.username,
      role: req.user.role,
      action: 'auth.password_change',
      targetType: 'auth',
      targetId: req.user.sub,
      targetName: req.user.username,
      status: 'success',
      details: 'User changed own password',
      ipAddress: req.ip || '',
    });

    res.json({ updated: true });
  } catch (err) {
    next(err);
  }
}
