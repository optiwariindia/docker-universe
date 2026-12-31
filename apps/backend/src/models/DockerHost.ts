import mongoose, { type Document, Schema } from 'mongoose';
import type { HostConnectionMode } from '@docker-universe/shared';

export interface DockerHostDocument extends Document {
  hostId: string;
  name: string;
  mode: HostConnectionMode;
  endpoint: string;
  isDefault: boolean;
  isEnabled: boolean;
  readOnly: boolean;
  description: string;
  tlsCaEncrypted?: string;
  tlsCertEncrypted?: string;
  tlsKeyEncrypted?: string;
  agentKeyEncrypted?: string;
  createdAt: Date;
  updatedAt: Date;
}

const dockerHostSchema = new Schema<DockerHostDocument>(
  {
    hostId: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    mode: {
      type: String,
      enum: ['socket', 'proxy', 'tcp-tls', 'agent-direct', 'agent-tunnel', 'mock'],
      required: true,
    },
    endpoint: { type: String, required: true, trim: true },
    isDefault: { type: Boolean, default: false },
    isEnabled: { type: Boolean, default: true },
    readOnly: { type: Boolean, default: true },
    description: { type: String, default: '' },
    tlsCaEncrypted: { type: String, default: '' },
    tlsCertEncrypted: { type: String, default: '' },
    tlsKeyEncrypted: { type: String, default: '' },
    agentKeyEncrypted: { type: String, default: '' },
  },
  { timestamps: true },
);

export const DockerHostModel = mongoose.model<DockerHostDocument>('DockerHost', dockerHostSchema);
