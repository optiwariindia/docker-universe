import { Router } from 'express';
import {
  auditLogsQuerySchema,
  changePasswordSchema,
  containerActionBodySchema,
  containerIdParamSchema,
  containerLogsQuerySchema,
  containerStatsQuerySchema,
  createHostConfigSchema,
  createOidcProviderSchema,
  createUserSchema,
  deleteVolumeBodySchema,
  eventsQuerySchema,
  hostConfigIdParamSchema,
  imageUpdateBodySchema,
  listContainersQuerySchema,
  loginSchema,
  networkIdParamSchema,
  oidcProviderSlugParamSchema,
  pruneImagesBodySchema,
  pruneVolumesBodySchema,
  stackNameParamSchema,
  updateAuthSettingsSchema,
  updateCheckQuerySchema,
  updateConfirmBodySchema,
  updateHostConfigSchema,
  updateHostNetworkSchema,
  updateOidcProviderSchema,
  updateSettingsSchema,
  updateUserSchema,
  userIdParamSchema,
  volumeNameParamSchema,
} from '@docker-universe/shared';
import {
  createHostConfigController,
  deleteHostConfigController,
  getSettingsController,
  listAuditLogsController,
  listHostConfigsController,
  rotateHostAgentKeyController,
  testHostConfigController,
  updateHostConfigController,
  updateHostNetworkController,
  updateSettingsController,
} from '../controllers/adminController.js';
import {
  authConfigController,
  changePasswordController,
  csrfController,
  loginController,
  logoutController,
  meController,
  oidcCallbackController,
  oidcLoginController,
} from '../controllers/authController.js';
import {
  createOidcProviderController,
  deleteOidcProviderController,
  listOidcProvidersController,
  testOidcProviderController,
  updateAuthSettingsController,
  updateOidcProviderController,
} from '../controllers/oidcController.js';
import {
  createUserController,
  deleteUserController,
  listUsersController,
  updateUserController,
} from '../controllers/userController.js';
import {
  eventsController,
  getContainerDetailController,
  getContainerLogsController,
  getContainerStatsController,
  getNetworkDetailController,
  getStackDetailController,
  getVolumeDetailController,
  healthController,
  hostMetricsController,
  listContainersController,
  listHostsController,
  listImagesController,
  listNetworksController,
  listStacksController,
  listVolumesController,
  makeContainerActionController,
  overviewController,
} from '../controllers/dockerController.js';
import {
  deleteVolumeController,
  listUnusedVolumesController,
  pruneImagesController,
  pruneVolumesController,
} from '../controllers/cleanupController.js';
import {
  checkAllContainerUpdatesController,
  checkContainerUpdateController,
  checkImageUpdatesController,
  checkStackUpdateController,
  updateContainerController,
  updateImageController,
  updateStackController,
} from '../controllers/updateController.js';
import { sseContainerLogsController, sseStreamController } from '../controllers/streamController.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { authRateLimiter, mutationRateLimiter } from '../middleware/rateLimit.js';
import { validateRequest } from '../middleware/validate.js';

export const apiV1Router = Router();

// Public health & CSRF bootstrap
apiV1Router.get('/health', healthController);
apiV1Router.get('/auth/csrf', csrfController);
apiV1Router.get('/auth/config', authConfigController);

// OIDC / SSO Authentication (dynamic multi-provider)
apiV1Router.get(
  '/auth/oidc/:slug/login',
  authRateLimiter,
  validateRequest({ params: oidcProviderSlugParamSchema }),
  oidcLoginController,
);
apiV1Router.get(
  '/auth/oidc/:slug/callback',
  authRateLimiter,
  validateRequest({ params: oidcProviderSlugParamSchema }),
  oidcCallbackController,
);

// OIDC / SSO Provider Management (Admin only — zero restart)
apiV1Router.get(
  '/auth/oidc/providers',
  requireAuth,
  requireRole('admin'),
  listOidcProvidersController,
);
apiV1Router.post(
  '/auth/oidc/providers',
  requireAuth,
  requireRole('admin'),
  mutationRateLimiter,
  validateRequest({ body: createOidcProviderSchema }),
  createOidcProviderController,
);
apiV1Router.patch(
  '/auth/oidc/providers/:slug',
  requireAuth,
  requireRole('admin'),
  mutationRateLimiter,
  validateRequest({ params: oidcProviderSlugParamSchema, body: updateOidcProviderSchema }),
  updateOidcProviderController,
);
apiV1Router.delete(
  '/auth/oidc/providers/:slug',
  requireAuth,
  requireRole('admin'),
  mutationRateLimiter,
  validateRequest({ params: oidcProviderSlugParamSchema }),
  deleteOidcProviderController,
);
apiV1Router.post(
  '/auth/oidc/providers/:slug/test',
  requireAuth,
  requireRole('admin'),
  mutationRateLimiter,
  validateRequest({ params: oidcProviderSlugParamSchema }),
  testOidcProviderController,
);
apiV1Router.patch(
  '/auth/settings',
  requireAuth,
  requireRole('admin'),
  mutationRateLimiter,
  validateRequest({ body: updateAuthSettingsSchema }),
  updateAuthSettingsController,
);

// Authentication
apiV1Router.post(
  '/auth/login',
  authRateLimiter,
  validateRequest({ body: loginSchema }),
  loginController,
);
apiV1Router.post('/auth/logout', requireAuth, logoutController);
apiV1Router.get('/auth/me', requireAuth, meController);
apiV1Router.post(
  '/auth/change-password',
  requireAuth,
  mutationRateLimiter,
  validateRequest({ body: changePasswordSchema }),
  changePasswordController,
);

// User Management (Admin only)
apiV1Router.get('/users', requireAuth, requireRole('admin'), listUsersController);
apiV1Router.post(
  '/users',
  requireAuth,
  requireRole('admin'),
  mutationRateLimiter,
  validateRequest({ body: createUserSchema }),
  createUserController,
);
apiV1Router.patch(
  '/users/:id',
  requireAuth,
  requireRole('admin'),
  mutationRateLimiter,
  validateRequest({ params: userIdParamSchema, body: updateUserSchema }),
  updateUserController,
);
apiV1Router.delete(
  '/users/:id',
  requireAuth,
  requireRole('admin'),
  mutationRateLimiter,
  validateRequest({ params: userIdParamSchema }),
  deleteUserController,
);

// Real-time Server-Sent Events (SSE) streams
apiV1Router.get('/stream', requireAuth, sseStreamController);
apiV1Router.get(
  '/containers/:id/logs/stream',
  requireAuth,
  validateRequest({ params: containerIdParamSchema }),
  sseContainerLogsController,
);

// Monitoring & Discovery (Read-only, requires authenticated user)
apiV1Router.get('/hosts', requireAuth, listHostsController);
apiV1Router.get('/overview', requireAuth, overviewController);
apiV1Router.get('/stacks', requireAuth, listStacksController);
apiV1Router.get(
  '/stacks/:name',
  requireAuth,
  validateRequest({ params: stackNameParamSchema }),
  getStackDetailController,
);
apiV1Router.get(
  '/stacks/:name/updates',
  requireAuth,
  validateRequest({ params: stackNameParamSchema, query: updateCheckQuerySchema }),
  checkStackUpdateController,
);
apiV1Router.post(
  '/stacks/:name/update',
  requireAuth,
  requireRole('admin', 'operator'),
  mutationRateLimiter,
  validateRequest({ params: stackNameParamSchema, body: updateConfirmBodySchema }),
  updateStackController,
);

apiV1Router.get(
  '/containers',
  requireAuth,
  validateRequest({ query: listContainersQuerySchema }),
  listContainersController,
);
apiV1Router.get(
  '/containers/updates',
  requireAuth,
  validateRequest({ query: updateCheckQuerySchema }),
  checkAllContainerUpdatesController,
);
apiV1Router.get(
  '/containers/:id',
  requireAuth,
  validateRequest({ params: containerIdParamSchema }),
  getContainerDetailController,
);
apiV1Router.get(
  '/containers/:id/updates',
  requireAuth,
  validateRequest({ params: containerIdParamSchema, query: updateCheckQuerySchema }),
  checkContainerUpdateController,
);
apiV1Router.post(
  '/containers/:id/update',
  requireAuth,
  requireRole('admin', 'operator'),
  mutationRateLimiter,
  validateRequest({ params: containerIdParamSchema, body: updateConfirmBodySchema }),
  updateContainerController,
);
apiV1Router.get(
  '/containers/:id/stats',
  requireAuth,
  validateRequest({ params: containerIdParamSchema, query: containerStatsQuerySchema }),
  getContainerStatsController,
);
apiV1Router.get(
  '/containers/:id/logs',
  requireAuth,
  validateRequest({ params: containerIdParamSchema, query: containerLogsQuerySchema }),
  getContainerLogsController,
);

// Container Lifecycle Management (Requires operator or admin role + CSRF + rate limit)
apiV1Router.post(
  '/containers/:id/start',
  requireAuth,
  requireRole('admin', 'operator'),
  mutationRateLimiter,
  validateRequest({ params: containerIdParamSchema, body: containerActionBodySchema }),
  makeContainerActionController('start'),
);
apiV1Router.post(
  '/containers/:id/stop',
  requireAuth,
  requireRole('admin', 'operator'),
  mutationRateLimiter,
  validateRequest({ params: containerIdParamSchema, body: containerActionBodySchema }),
  makeContainerActionController('stop'),
);
apiV1Router.post(
  '/containers/:id/restart',
  requireAuth,
  requireRole('admin', 'operator'),
  mutationRateLimiter,
  validateRequest({ params: containerIdParamSchema, body: containerActionBodySchema }),
  makeContainerActionController('restart'),
);
apiV1Router.post(
  '/containers/:id/pause',
  requireAuth,
  requireRole('admin', 'operator'),
  mutationRateLimiter,
  validateRequest({ params: containerIdParamSchema, body: containerActionBodySchema }),
  makeContainerActionController('pause'),
);
apiV1Router.post(
  '/containers/:id/unpause',
  requireAuth,
  requireRole('admin', 'operator'),
  mutationRateLimiter,
  validateRequest({ params: containerIdParamSchema, body: containerActionBodySchema }),
  makeContainerActionController('unpause'),
);

// Networks (Read-only in v1)
apiV1Router.get('/networks', requireAuth, listNetworksController);
apiV1Router.get(
  '/networks/:id',
  requireAuth,
  validateRequest({ params: networkIdParamSchema }),
  getNetworkDetailController,
);

// Volumes (Auto-deletion prohibited; destructive operations require admin + phrase/name safeguard)
apiV1Router.get('/volumes', requireAuth, listVolumesController);
apiV1Router.get('/volumes/unused', requireAuth, listUnusedVolumesController);
apiV1Router.post(
  '/volumes/prune',
  requireAuth,
  requireRole('admin'),
  mutationRateLimiter,
  validateRequest({ body: pruneVolumesBodySchema }),
  pruneVolumesController,
);
apiV1Router.get(
  '/volumes/:name',
  requireAuth,
  validateRequest({ params: volumeNameParamSchema }),
  getVolumeDetailController,
);
apiV1Router.delete(
  '/volumes/:name',
  requireAuth,
  requireRole('admin'),
  mutationRateLimiter,
  validateRequest({ params: volumeNameParamSchema, body: deleteVolumeBodySchema }),
  deleteVolumeController,
);

// Images, Host Metrics & Events
apiV1Router.get('/images', requireAuth, listImagesController);
apiV1Router.get(
  '/images/updates',
  requireAuth,
  validateRequest({ query: updateCheckQuerySchema }),
  checkImageUpdatesController,
);
apiV1Router.post(
  '/images/update',
  requireAuth,
  requireRole('admin', 'operator'),
  mutationRateLimiter,
  validateRequest({ body: imageUpdateBodySchema }),
  updateImageController,
);
apiV1Router.post(
  '/images/prune',
  requireAuth,
  requireRole('admin', 'operator'),
  mutationRateLimiter,
  validateRequest({ body: pruneImagesBodySchema }),
  pruneImagesController,
);
apiV1Router.get('/host/metrics', requireAuth, hostMetricsController);
apiV1Router.patch(
  '/host/network',
  requireAuth,
  requireRole('admin'),
  validateRequest({ body: updateHostNetworkSchema }),
  updateHostNetworkController,
);
apiV1Router.get(
  '/events',
  requireAuth,
  validateRequest({ query: eventsQuerySchema }),
  eventsController,
);

// Settings, Host Configs & Audit Logs
apiV1Router.get('/settings', requireAuth, getSettingsController);
apiV1Router.patch(
  '/settings',
  requireAuth,
  requireRole('admin'),
  validateRequest({ body: updateSettingsSchema }),
  updateSettingsController,
);
apiV1Router.get('/host-configs', requireAuth, listHostConfigsController);
apiV1Router.post(
  '/host-configs',
  requireAuth,
  requireRole('admin'),
  mutationRateLimiter,
  validateRequest({ body: createHostConfigSchema }),
  createHostConfigController,
);
apiV1Router.patch(
  '/host-configs/:id',
  requireAuth,
  requireRole('admin'),
  mutationRateLimiter,
  validateRequest({ params: hostConfigIdParamSchema, body: updateHostConfigSchema }),
  updateHostConfigController,
);
apiV1Router.delete(
  '/host-configs/:id',
  requireAuth,
  requireRole('admin'),
  mutationRateLimiter,
  validateRequest({ params: hostConfigIdParamSchema }),
  deleteHostConfigController,
);
apiV1Router.post(
  '/host-configs/:id/test',
  requireAuth,
  requireRole('admin'),
  mutationRateLimiter,
  validateRequest({ params: hostConfigIdParamSchema }),
  testHostConfigController,
);
apiV1Router.post(
  '/host-configs/:id/rotate-key',
  requireAuth,
  requireRole('admin'),
  mutationRateLimiter,
  validateRequest({ params: hostConfigIdParamSchema }),
  rotateHostAgentKeyController,
);
apiV1Router.get(
  '/audit-logs',
  requireAuth,
  requireRole('admin', 'operator'),
  validateRequest({ query: auditLogsQuerySchema }),
  listAuditLogsController,
);
