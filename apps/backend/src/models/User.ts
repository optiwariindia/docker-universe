import mongoose, { type Document, Schema } from 'mongoose';
import type { UserRole } from '@docker-universe/shared';

export interface UserDocument extends Document {
  username: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  authProvider: 'local' | 'oidc';
  oidcProvider?: string | null;
  oidcSubject?: string | null;
  isActive: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<UserDocument>(
  {
    username: { type: String, required: true, unique: true, trim: true, minlength: 2, maxlength: 64 },
    email: { type: String, required: true, unique: true, trim: true, lowercase: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ['admin', 'operator', 'viewer'], default: 'viewer', required: true },
    authProvider: { type: String, enum: ['local', 'oidc'], default: 'local' },
    oidcProvider: { type: String, default: null, index: true },
    oidcSubject: { type: String, default: null, index: true },
    isActive: { type: Boolean, default: true },
    lastLoginAt: { type: Date, default: null },
  },
  { timestamps: true },
);

export const UserModel = mongoose.model<UserDocument>('User', userSchema);
