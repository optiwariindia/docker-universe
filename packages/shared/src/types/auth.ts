import type { HostConnectionMode } from './agent.js';

export type UserRole = 'admin' | 'operator' | 'viewer';

export type AuthProvider = 'local' | 'oidc';

export interface UserProfile {
  id: string;
  username: string;
  email: string;
  role: UserRole;
  authProvider?: AuthProvider;
  oidcProvider?: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface OidcPublicProvider {
  slug: string;
  name: string;
}

export interface AuthPublicConfig {
  disableLocalLogin: boolean;
  oidcProviders: OidcPublicProvider[];
}

export interface OidcProviderConfig {
  slug: string;
  name: string;
  enabled: boolean;
  issuerUrl: string;
  clientId: string;
  hasClientSecret: boolean;
  redirectUri: string;
  scopes: string;
  autoProvision: boolean;
  defaultRole: UserRole;
  groupsClaim: string;
  adminGroup: string;
  operatorGroup: string;
  createdAt: string;
  updatedAt: string;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface AuthResponse {
  user: UserProfile;
  csrfToken: string;
}

export interface CreateUserRequest {
  username: string;
  email: string;
  password: string;
  role: UserRole;
  isActive?: boolean;
}

export interface UpdateUserRequest {
  email?: string;
  role?: UserRole;
  isActive?: boolean;
  password?: string;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

export interface AuditLogEntry {
  id: string;
  userId: string;
  username: string;
  role: UserRole;
  action: string;
  targetType: 'container' | 'host' | 'settings' | 'auth' | 'user';
  targetId: string;
  targetName: string;
  hostId: string;
  status: 'success' | 'failure';
  details: string;
  ipAddress: string;
  timestamp: string;
}

export interface MonitoringPreferences {
  statsIntervalMs: number;
  containersIntervalMs: number;
  topologyIntervalMs: number;
  metricsRetentionDays: number;
  auditRetentionDays: number;
  enable3DByDefault: boolean;
  defaultLogTailLines: number;
  preferredHostInterface?: string;
}

export interface AppSettings {
  id: string;
  monitoring: MonitoringPreferences;
  updatedAt: string;
  updatedBy: string;
}

export interface HostConfigItem {
  id: string;
  name: string;
  mode: HostConnectionMode;
  endpoint: string;
  isDefault: boolean;
  isEnabled: boolean;
  readOnly: boolean;
  hasTlsCerts?: boolean;
  hasAgentKey?: boolean;
  tunnelConnected?: boolean;
  description: string;
  createdAt: string;
  updatedAt: string;
}
