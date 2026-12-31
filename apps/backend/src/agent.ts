import { loadAgentEnv } from './agent/agentConfig.js';
import { startAgentDirectServer, type AgentDirectServerHandle } from './agent/agentDirectServer.js';
import { startAgentTunnelClient, type AgentTunnelClientHandle } from './agent/agentTunnelClient.js';
import { logger } from './config/logger.js';
import { DockerodeAdapter } from './services/docker/DockerodeAdapter.js';

function startAgent(): void {
  const cfg = loadAgentEnv();

  const adapter = new DockerodeAdapter({
    hostId: cfg.AGENT_HOST_ID,
    name: cfg.AGENT_NAME,
    mode: 'socket',
    endpoint: cfg.DOCKER_SOCKET_PATH,
    readOnly: cfg.AGENT_READ_ONLY,
  });

  logger.info(
    {
      hostId: cfg.AGENT_HOST_ID,
      name: cfg.AGENT_NAME,
      mode: cfg.AGENT_MODE,
      readOnly: cfg.AGENT_READ_ONLY,
      dockerSocket: cfg.DOCKER_SOCKET_PATH,
      hostProcPath: cfg.HOST_PROC_PATH,
    },
    'Starting Docker Universe Agent',
  );

  let directHandle: AgentDirectServerHandle | null = null;
  let tunnelHandle: AgentTunnelClientHandle | null = null;

  if (cfg.AGENT_MODE === 'direct' || cfg.AGENT_MODE === 'both') {
    directHandle = startAgentDirectServer({
      adapter,
      hostId: cfg.AGENT_HOST_ID,
      agentKey: cfg.AGENT_KEY,
      readOnly: cfg.AGENT_READ_ONLY,
      bindHost: cfg.AGENT_BIND_HOST,
      port: cfg.AGENT_PORT,
    });
  }

  if (cfg.AGENT_MODE === 'tunnel' || cfg.AGENT_MODE === 'both') {
    tunnelHandle = startAgentTunnelClient({
      adapter,
      hostId: cfg.AGENT_HOST_ID,
      name: cfg.AGENT_NAME,
      agentKey: cfg.AGENT_KEY,
      serverUrl: cfg.AGENT_SERVER_URL,
      readOnly: cfg.AGENT_READ_ONLY,
    });
  }

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Docker Universe Agent shutting down');
    tunnelHandle?.close();
    await directHandle?.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

startAgent();
