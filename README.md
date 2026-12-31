# Docker Universe — 3D Docker Infrastructure Dashboard

**Docker Universe** is a full-stack Docker infrastructure monitoring and management platform featuring an interactive 3D WebGL topology visualizer, automatic Docker Compose stack discovery, real-time container & host telemetry via Socket.IO, live log streaming, MongoDB metric aggregation, and hardened RBAC/CSRF security.

## Project Structure

```text
docker-universe/
├── apps/
│   ├── frontend/           # React + Vite + Tailwind + Three.js / R3F + Recharts + TanStack Query
│   └── backend/            # Node.js 24 + Express + TypeScript + Dockerode + Socket.IO + Mongoose
├── packages/
│   └── shared/             # Shared TypeScript types, Zod schemas, secret masking & formatters
├── infrastructure/
│   └── docker/             # Nginx reverse proxy & SPA configuration
├── docs/                   # Architecture, Security, Deployment, and API documentation
├── docker-compose.yml      # Production Compose stack (MongoDB, optional Socket Proxy, Backend, Frontend)
├── Dockerfile              # Combined single-image build (Backend + merged Frontend SPA)
├── Dockerfile.agent        # Standalone remote host agent image (Direct & Reverse Tunnel)
├── UserGuide.md            # DevOps deployment, OIDC/Authentik, and multi-host guide
├── .env.example
├── eslint.config.mjs
├── package.json
└── tsconfig.base.json
```

## Quick Start (Local Development)

1. Install dependencies from the monorepo root (Node.js 24+ required):
   ```bash
   npm install
   ```
2. Copy environment configuration:
   ```bash
   cp .env.example .env
   ```
3. Start MongoDB (or use Docker):
   ```bash
   docker compose up -d mongodb
   ```
4. Build the shared workspace package and run development servers:
   ```bash
   npm run build -w @docker-universe/shared
   npm run dev
   ```
   - Frontend: `http://localhost:5173`
   - Backend API: `http://localhost:4000/api/v1/health`
   - Default bootstrap credentials (from `.env.example`): `admin` / `ChangeMeNow!123` (change immediately!).

   > To develop the UI on a machine without Docker Engine access, set `DOCKER_ADAPTER=mock` in `.env` to use the clearly separated `MockDockerAdapter`.

## Production Deployment (Docker Compose)

```bash
cp .env.example .env
# Edit .env and set a strong JWT_SECRET and INITIAL_ADMIN_PASSWORD
docker compose up -d --build
```

For Nginx Proxy Manager setup and read-only `docker-socket-proxy` hardening, see [UserGuide.md](UserGuide.md), [docs/deployment.md](docs/deployment.md), and [docs/security.md](docs/security.md).

## Remote Host Agent (`optiwariindia/docker-universe-agent`)

Docker Universe supports monitoring and managing **multiple remote servers** from a single dashboard using a lightweight dual-mode agent that also collects true remote OS-level host metrics (`/proc`, disk, uptime, NICs).

### Build & Push the Agent Image to Docker Hub

```bash
# Single-arch build & push
docker build -f Dockerfile.agent -t optiwariindia/docker-universe-agent:latest .
docker push optiwariindia/docker-universe-agent:latest

# Or multi-arch (amd64 + arm64)
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  -f Dockerfile.agent \
  -t optiwariindia/docker-universe-agent:latest \
  --push \
  .
```

### Step 1: Register the Server in Docker Universe

1. Open **Settings → Configured Docker Hosts → Add Server**.
2. Enter a **Display Name** (e.g., `Edge Node 1`) and optional **Host ID** slug (e.g., `edge-node-1`).
3. Choose the connection mode:
   - **`agent-tunnel`** — Remote server is behind NAT/firewall/proxy (agent connects *outbound* to Docker Universe; zero open inbound ports on the remote host).
   - **`agent-direct`** — Backend can reach the remote server over LAN/VPN (enter endpoint such as `http://10.0.0.12:9443`).
4. Leave **Shared Key** blank to auto-generate a strong key (`du_agt_...`).
5. Save and copy the **one-time `AGENT_KEY`** (or the generated `docker run` / `docker-compose.yml` snippet) from the popup.

### Step 2: Run the Agent on the Remote Server

#### Option A — Reverse Tunnel (`agent-tunnel`, behind NAT/firewall)

```bash
docker run -d --name docker-universe-agent --restart unless-stopped \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -v /proc:/host/proc:ro \
  -e AGENT_MODE=tunnel \
  -e AGENT_SERVER_URL=https://universe.example.com \
  -e AGENT_HOST_ID=edge-node-1 \
  -e AGENT_NAME="Edge Node 1" \
  -e AGENT_KEY="<your-shared-key>" \
  -e AGENT_READ_ONLY=true \
  -e HOST_PROC_PATH=/host/proc \
  optiwariindia/docker-universe-agent:latest
```

`docker-compose.yml`:

```yaml
services:
  docker-universe-agent:
    image: optiwariindia/docker-universe-agent:latest
    container_name: docker-universe-agent
    restart: unless-stopped
    environment:
      AGENT_MODE: tunnel
      AGENT_SERVER_URL: https://universe.example.com
      AGENT_HOST_ID: edge-node-1
      AGENT_NAME: "Edge Node 1"
      AGENT_KEY: "<your-shared-key>"
      AGENT_READ_ONLY: "true"
      HOST_PROC_PATH: /host/proc
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
      - /proc:/host/proc:ro
```

> **Reverse proxy note:** Make sure **Websockets Support** is enabled on your proxy (e.g., Nginx Proxy Manager) for `/socket.io/` so the agent tunnel connects to `/agent`.

#### Option B — Direct Pull (`agent-direct`, private LAN/VPN)

```bash
docker run -d --name docker-universe-agent --restart unless-stopped \
  -p 10.0.0.12:9443:9443 \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -v /proc:/host/proc:ro \
  -e AGENT_MODE=direct \
  -e AGENT_PORT=9443 \
  -e AGENT_HOST_ID=edge-node-1 \
  -e AGENT_NAME="Edge Node 1" \
  -e AGENT_KEY="<your-shared-key>" \
  -e AGENT_READ_ONLY=true \
  -e HOST_PROC_PATH=/host/proc \
  optiwariindia/docker-universe-agent:latest
```

*(Bind port `9443` strictly to your private/VPN interface — never expose it unencrypted to the public internet.)*

### Agent Environment Variables

| Variable | Default | Required | Description |
| --- | --- | --- | --- |
| `AGENT_MODE` | `tunnel` | Yes | `tunnel`, `direct`, or `both`. |
| `AGENT_HOST_ID` | — | Yes | Unique lowercase slug matching the host configured in **Settings**. |
| `AGENT_NAME` | hostname | No | Display name reported to Docker Universe. |
| `AGENT_KEY` | — | Yes | Shared secret (≥ 16 chars) generated in Settings. |
| `AGENT_SERVER_URL` | — | For `tunnel`/`both` | Base URL of Docker Universe (e.g., `https://universe.example.com`). |
| `AGENT_PORT` | `9443` | No | Listening port for `direct` mode. |
| `AGENT_BIND_HOST` | `0.0.0.0` | No | Bind address inside the container for `direct` mode. |
| `AGENT_READ_ONLY` | `true` | No | Blocks all mutating RPC actions on the agent side even if requested remotely. |
| `DOCKER_SOCKET_PATH` | `/var/run/docker.sock` | No | Path to Docker Engine socket inside the agent container. |
| `HOST_PROC_PATH` | `/proc` | No | Set to `/host/proc` when mounting `/proc:/host/proc:ro` for remote host OS metrics. |

### Agent Security Notes

- Shared keys are encrypted at rest in MongoDB with **AES-256-GCM** (using `JWT_SECRET`) and verified via constant-time SHA-256 comparison.
- Rotate a compromised key anytime with the **Key** button on the host row in **Settings → Configured Docker Hosts** (active tunnel disconnects immediately with zero restart).
- Keep `AGENT_READ_ONLY=true` and mount `/var/run/docker.sock:ro` on monitoring-only nodes. To allow container actions/updates, set `AGENT_READ_ONLY=false`, remove `:ro` from the socket mount, and uncheck **Read-only monitoring mode** in Settings.

## Quality Checks & Tests

```bash
npm run typecheck
npm run lint
npm run test
npm run build
```

## Acceptance Criteria Checklist

- [x] Connects to real Docker Engine via `dockerode` (Unix socket, proxy, or TLS TCP) + isolated `MockDockerAdapter` for dev/CI
- [x] Automatically discovers Docker Compose stacks via `com.docker.compose.project`
- [x] Discovers and separates standalone containers under **Unassigned Containers**
- [x] Displays live container states, health checks, CPU%, RAM usage/limit, Network RX/TX, and Block I/O
- [x] Displays container network connections and volume mounts
- [x] Interactive 3D topology (`Host`, `Compose Stacks`, `Containers`, `Networks`, `Volumes`) with hover inspection, camera controls, click-through navigation, and accessible 2D fallback
- [x] Real-time Socket.IO updates, live container log streaming with bounded windows, and Docker Engine events
- [x] Guarded container actions (`start`, `stop`, `restart`, `pause`, `unpause`) with confirmation modal, RBAC, CSRF, rate limiting, and MongoDB audit logging
- [x] Secret masking for environment variables and read-only network / volume-safe defaults
- [x] Multi-stage Node 24 Dockerfiles + Docker Compose + Nginx Proxy Manager configuration
