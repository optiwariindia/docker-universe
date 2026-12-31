import dotenv from 'dotenv';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const agentEnvSchema = z.object({
  AGENT_MODE: z.enum(['direct', 'tunnel', 'both']).default('tunnel'),
  AGENT_HOST_ID: z
    .string()
    .trim()
    .toLowerCase()
    .min(2)
    .max(48)
    .regex(/^[a-z0-9][a-z0-9-]*$/, 'AGENT_HOST_ID must be lowercase letters, numbers, and hyphens'),
  AGENT_NAME: z.string().trim().min(2).max(64).default(os.hostname() || 'Remote Docker Node'),
  AGENT_KEY: z.string().trim().min(16, 'AGENT_KEY must be at least 16 characters'),
  AGENT_SERVER_URL: z.string().trim().optional().default(''),
  AGENT_PORT: z.coerce.number().int().min(1).max(65535).default(9443),
  AGENT_BIND_HOST: z.string().trim().default('0.0.0.0'),
  AGENT_READ_ONLY: z
    .string()
    .optional()
    .transform((v) => v !== 'false'),
  DOCKER_SOCKET_PATH: z.string().trim().default('/var/run/docker.sock'),
  HOST_PROC_PATH: z.string().trim().default('/proc'),
});

export type AgentEnvConfig = z.infer<typeof agentEnvSchema>;

export function loadAgentEnv(): AgentEnvConfig {
  const parsed = agentEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    console.error('Invalid agent configuration:', parsed.error.flatten().fieldErrors);
    process.exit(1);
  }

  const data = parsed.data;
  if ((data.AGENT_MODE === 'tunnel' || data.AGENT_MODE === 'both') && !data.AGENT_SERVER_URL) {
    console.error(
      `FATAL: AGENT_MODE=${data.AGENT_MODE} requires AGENT_SERVER_URL (e.g. https://universe.example.com).`,
    );
    process.exit(1);
  }

  return data;
}
