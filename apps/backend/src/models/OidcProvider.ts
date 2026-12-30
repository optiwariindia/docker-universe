import mongoose, { type Document, Schema } from 'mongoose';
import type { UserRole } from '@docker-universe/shared';

export interface OidcProviderDocument extends Document {
  slug: string;
  name: string;
  enabled: boolean;
  issuerUrl: string;
  clientId: string;
  clientSecretEncrypted: string;
  redirectUri: string;
  scopes: string;
  autoProvision: boolean;
  defaultRole: UserRole;
  groupsClaim: string;
  adminGroup: string;
  operatorGroup: string;
  createdAt: Date;
  updatedAt: Date;
}

const oidcProviderSchema = new Schema<OidcProviderDocument>(
  {
    slug: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
      minlength: 2,
      maxlength: 32,
    },
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 48 },
    enabled: { type: Boolean, default: true },
    issuerUrl: { type: String, required: true, trim: true },
    clientId: { type: String, required: true, trim: true },
    clientSecretEncrypted: { type: String, required: true },
    redirectUri: { type: String, default: '', trim: true },
    scopes: { type: String, default: 'openid profile email', trim: true },
    autoProvision: { type: Boolean, default: true },
    defaultRole: { type: String, enum: ['admin', 'operator', 'viewer'], default: 'viewer' },
    groupsClaim: { type: String, default: 'groups', trim: true },
    adminGroup: { type: String, default: '', trim: true },
    operatorGroup: { type: String, default: '', trim: true },
  },
  { timestamps: true },
);

export const OidcProviderModel = mongoose.model<OidcProviderDocument>(
  'OidcProvider',
  oidcProviderSchema,
);
