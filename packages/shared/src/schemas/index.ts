import { z } from 'zod';

export const loginSchema = z.object({
  username: z.string().trim().min(2).max(64),
  password: z.string().min(6).max(128),
});

export const containerIdParamSchema = z.object({
  id: z
    .string()
    .trim()
    .min(2)
    .max(128)
    .regex(/^[a-zA-Z0-9_.-]+$/, 'Invalid container identifier'),
});

export const stackNameParamSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_.-]+$/, 'Invalid stack name'),
});

export const networkIdParamSchema = z.object({
  id: z
    .string()
    .trim()
    .min(2)
    .max(128)
    .regex(/^[a-zA-Z0-9_.-]+$/, 'Invalid network identifier'),
});

export const volumeNameParamSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .regex(/^[a-zA-Z0-9_.-]+$/, 'Invalid volume name'),
});

export const containerLogsQuerySchema = z.object({
  tail: z.coerce.number().int().min(10).max(2000).default(200),
  since: z.coerce.number().int().nonnegative().optional(),
  search: z.string().max(200).optional(),
  stream: z.enum(['all', 'stdout', 'stderr']).default('all'),
});

export const containerStatsQuerySchema = z.object({
  hours: z.coerce.number().min(0.25).max(168).default(1),
});

export const containerActionBodySchema = z.object({
  confirm: z.boolean().optional(),
  timeoutSeconds: z.coerce.number().int().min(1).max(120).optional(),
});

export const listContainersQuerySchema = z.object({
  search: z.string().max(128).optional(),
  state: z.enum(['all', 'running', 'stopped', 'paused', 'unhealthy']).default('all'),
  stack: z.string().max(128).optional(),
});

export const eventsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
  type: z.enum(['all', 'container', 'network', 'volume', 'image', 'daemon']).default('all'),
});

export const hostInterfaceNameSchema = z
  .string()
  .trim()
  .max(32, 'Interface name must be 32 characters or fewer')
  .regex(
    /^[a-zA-Z0-9_.:-]*$/,
    'Interface name may only contain letters, numbers, dots, colons, underscores, and hyphens',
  );

export const updateSettingsSchema = z.object({
  monitoring: z.object({
    statsIntervalMs: z.number().int().min(1000).max(60000),
    containersIntervalMs: z.number().int().min(2000).max(120000),
    topologyIntervalMs: z.number().int().min(5000).max(300000),
    metricsRetentionDays: z.number().int().min(1).max(90),
    auditRetentionDays: z.number().int().min(7).max(365),
    enable3DByDefault: z.boolean(),
    defaultLogTailLines: z.number().int().min(50).max(1000),
    preferredHostInterface: hostInterfaceNameSchema.optional(),
  }),
});

export const updateHostNetworkSchema = z.object({
  interfaceName: hostInterfaceNameSchema.nullable(),
});

export const hostConfigIdParamSchema = z.object({
  id: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/, 'Invalid host identifier'),
});

const hostEndpointSchema = z
  .string()
  .trim()
  .max(255)
  .refine(
    (e) =>
      !e ||
      e.startsWith('tcp://') ||
      e.startsWith('http://') ||
      e.startsWith('https://') ||
      e.startsWith('/') ||
      e.startsWith('mock://') ||
      e.startsWith('agent-tunnel://'),
    'Endpoint must start with tcp://, http://, https://, /, agent-tunnel://, or mock://',
  );

const hostModeSchema = z.enum([
  'socket',
  'proxy',
  'tcp-tls',
  'agent-direct',
  'agent-tunnel',
  'mock',
]);

export const createHostConfigSchema = z.object({
  hostId: z
    .string()
    .trim()
    .toLowerCase()
    .min(2)
    .max(48)
    .regex(/^[a-z0-9][a-z0-9-]*$/, 'Host ID must be lowercase letters, numbers, and hyphens')
    .optional(),
  name: z.string().trim().min(2).max(64),
  mode: hostModeSchema,
  endpoint: hostEndpointSchema.optional().default(''),
  readOnly: z.boolean().default(true),
  isEnabled: z.boolean().default(true),
  isDefault: z.boolean().default(false),
  description: z.string().max(255).default(''),
  tlsCaPem: z.string().max(16384).optional(),
  tlsCertPem: z.string().max(16384).optional(),
  tlsKeyPem: z.string().max(16384).optional(),
  agentKey: z.string().trim().max(256).optional(),
});

export const updateHostConfigSchema = z.object({
  name: z.string().trim().min(2).max(64).optional(),
  mode: hostModeSchema.optional(),
  endpoint: hostEndpointSchema.optional(),
  readOnly: z.boolean().optional(),
  isEnabled: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  description: z.string().max(255).optional(),
  tlsCaPem: z.string().max(16384).optional(),
  tlsCertPem: z.string().max(16384).optional(),
  tlsKeyPem: z.string().max(16384).optional(),
  agentKey: z.string().trim().max(256).optional(),
});

export const auditLogsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const userIdParamSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(/^[a-fA-F0-9]{24}$/, 'Invalid user identifier'),
});

export const createUserSchema = z.object({
  username: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-zA-Z0-9_.-]+$/, 'Username may only contain letters, numbers, dots, underscores, and hyphens'),
  email: z.string().trim().email().max(128),
  password: z.string().min(8).max(128),
  role: z.enum(['admin', 'operator', 'viewer']),
  isActive: z.boolean().default(true),
});

export const updateUserSchema = z.object({
  email: z.string().trim().email().max(128).optional(),
  role: z.enum(['admin', 'operator', 'viewer']).optional(),
  isActive: z.boolean().optional(),
  password: z.string().min(8).max(128).optional(),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(6).max(128),
  newPassword: z.string().min(8).max(128),
});

export const imageUpdateBodySchema = z.object({
  imageRef: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .regex(/^[a-zA-Z0-9._/:@-]+$/, 'Invalid Docker image reference'),
  confirm: z.boolean().optional(),
});

export const updateCheckQuerySchema = z.object({
  force: z
    .string()
    .optional()
    .transform((v) => v === 'true' || v === '1'),
});

export const updateConfirmBodySchema = z.object({
  confirm: z.boolean().optional(),
});

export const pruneImagesBodySchema = z.object({
  confirm: z.boolean().optional(),
  danglingOnly: z.boolean().default(true),
});

export const pruneVolumesBodySchema = z.object({
  confirm: z.boolean().optional(),
  confirmPhrase: z.string().trim().optional(),
  names: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(255)
        .regex(/^[a-zA-Z0-9_.-]+$/, 'Invalid volume name'),
    )
    .max(200)
    .optional(),
});

export const deleteVolumeBodySchema = z.object({
  confirm: z.boolean().optional(),
  confirmName: z.string().trim().min(1).max(255).optional(),
});

export const oidcProviderSlugParamSchema = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(2)
    .max(32)
    .regex(/^[a-z0-9][a-z0-9-]*$/, 'Slug must be lowercase letters, numbers, and hyphens'),
});

const oidcProviderBaseSchema = {
  name: z.string().trim().min(2).max(48),
  enabled: z.boolean().default(true),
  issuerUrl: z
    .string()
    .trim()
    .url('Issuer URL must be a valid URL')
    .refine(
      (u) => u.startsWith('https://') || u.startsWith('http://'),
      'Issuer URL must start with https:// or http://',
    ),
  clientId: z.string().trim().min(1).max(255),
  redirectUri: z
    .string()
    .trim()
    .max(512)
    .optional()
    .default('')
    .refine(
      (u) => !u || u.startsWith('https://') || u.startsWith('http://'),
      'Redirect URI must be empty (auto-detected) or a valid http(s) URL',
    ),
  scopes: z.string().trim().min(1).max(255).default('openid profile email'),
  autoProvision: z.boolean().default(true),
  defaultRole: z.enum(['admin', 'operator', 'viewer']).default('viewer'),
  groupsClaim: z.string().trim().max(64).default('groups'),
  adminGroup: z.string().trim().max(128).optional().default(''),
  operatorGroup: z.string().trim().max(128).optional().default(''),
};

export const createOidcProviderSchema = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(2)
    .max(32)
    .regex(/^[a-z0-9][a-z0-9-]*$/, 'Slug must be lowercase letters, numbers, and hyphens'),
  ...oidcProviderBaseSchema,
  clientSecret: z.string().min(1, 'Client secret is required').max(1024),
});

export const updateOidcProviderSchema = z.object({
  name: oidcProviderBaseSchema.name.optional(),
  enabled: z.boolean().optional(),
  issuerUrl: oidcProviderBaseSchema.issuerUrl.optional(),
  clientId: oidcProviderBaseSchema.clientId.optional(),
  clientSecret: z.string().max(1024).optional(),
  redirectUri: oidcProviderBaseSchema.redirectUri.optional(),
  scopes: oidcProviderBaseSchema.scopes.optional(),
  autoProvision: z.boolean().optional(),
  defaultRole: z.enum(['admin', 'operator', 'viewer']).optional(),
  groupsClaim: z.string().trim().max(64).optional(),
  adminGroup: z.string().trim().max(128).optional(),
  operatorGroup: z.string().trim().max(128).optional(),
});

export const updateAuthSettingsSchema = z.object({
  disableLocalLogin: z.boolean(),
});
