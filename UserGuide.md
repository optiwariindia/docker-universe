# Docker Universe — DevOps Deployment & Operations Guide

This guide covers deploying, securing, operating, and troubleshooting **Docker Universe** in a production environment.

---

## 1. Architecture Overview

Docker Universe monitors Docker Engine resources (Compose stacks, standalone containers, networks, volumes, images, events, logs) and host metrics, exposing a web UI with both **3D topology / server rack views** and **2D fallback views**.

| Component | Purpose | Notes |
| --- | --- | --- |
| `optiwariindia/docker-universe` | Combined single-container image (Node.js 24 + Express backend serving merged Vite React build from `apps/backend/public`) | Port `4000`, non-root `USER node`, SPA fallback for non-API `GET` routes |
| **MongoDB 8.x** *(external)* | Stores users, app settings, host configs, aggregated historical metrics (TTL), and audit logs (TTL) | Intentionally kept outside the application image; Docker resources remain sourced live from Docker Engine |
| **Docker Engine API** | Read/control Docker resources via `dockerode` | Unix socket (`/var/run/docker.sock`), `docker-socket-proxy` (`tcp://...:2375`), or mTLS (`tcp://...:2376`) |
| **Real-time Streaming** | Live stats, overview, events, and container logs | Uses **Server-Sent Events (SSE)** at `/api/v1/stream` and `/api/v1/containers/:id/logs/stream` (`X-Accel-Buffering: no`, 20s keepalive); Socket.IO server also present at `/socket.io/` |
| **Reverse Proxy (TLS)** | HTTPS termination & routing (Nginx Proxy Manager / Nginx / Traefik / Caddy) | Do **not** expose port `4000` or MongoDB `27017` directly to the internet |

> **Current single-host note:** The backend runtime currently manages one configured Docker Engine connection (`DOCKER_SOCKET_PATH` or `DOCKER_HOST`) per instance. See [Section 3.3](#33-connecting-to-a-remote-docker-host) for pointing an instance at a remote host.

---

## 2. Prerequisites

- Linux host with **Docker Engine** and **Docker Compose v2** (`docker compose version`)
- **External MongoDB 7/8** reachable over a private network (with authentication enabled for production)
- **Domain name + TLS certificate** (e.g. via Nginx Proxy Manager / Let's Encrypt)
- **`openssl`** for generating a strong `JWT_SECRET`
- If mounting `/var/run/docker.sock` directly: host `docker` group GID:
  ```bash
  getent group docker | cut -d: -f3
  ```

---

## 3. Deployment Options

### 3.1 Option A — Recommended: Combined Single Image + External MongoDB

Create a dedicated directory on your server (e.g. `/opt/docker-universe`) with a `.env` file and `docker-compose.yml`:

#### `.env`
```env
NODE_ENV=production
PORT=4000
LOG_LEVEL=info

# External MongoDB (enable auth in production)
MONGODB_URI=mongodb://du_user:STRONG_DB_PASSWORD@mongodb:27017/docker_universe?authSource=docker_universe

# Public HTTPS URL (comma-separated if multiple origins)
CORS_ORIGIN=https://universe.example.com

# Generate with: openssl rand -hex 32 (MUST NOT contain "change-me" in production)
JWT_SECRET=REPLACE_WITH_OPENSSL_RAND_HEX_32
JWT_EXPIRES_IN=8h
COOKIE_SECURE=true
COOKIE_SAME_SITE=lax

# Bootstrap admin account (created ONLY if the users collection is empty)
INITIAL_ADMIN_USERNAME=admin
INITIAL_ADMIN_EMAIL=admin@example.com
INITIAL_ADMIN_PASSWORD=REPLACE_WITH_STRONG_PASSWORD

# Docker connection (direct local socket)
DOCKER_ADAPTER=dockerode
DOCKER_SOCKET_PATH=/var/run/docker.sock
DOCKER_HOST=
DOCKER_READ_ONLY=false
DOCKER_GID=982

# Host metrics source inside container
HOST_PROC_PATH=/host/proc

# Polling & MongoDB TTL retention
POLL_STATS_INTERVAL_MS=3000
POLL_CONTAINERS_INTERVAL_MS=10000
POLL_TOPOLOGY_INTERVAL_MS=30000
METRICS_AGGREGATION_INTERVAL_MS=60000
METRICS_RETENTION_DAYS=7
AUDIT_RETENTION_DAYS=90
```

#### `docker-compose.yml`
```yaml
services:
  docker-universe:
    image: optiwariindia/docker-universe:latest
    container_name: docker-universe
    restart: unless-stopped
    env_file:
      - .env
    volumes:
      # Use :ro only if combined with DOCKER_READ_ONLY=true (or switch to socket-proxy in Section 3.2)
      - /var/run/docker.sock:/var/run/docker.sock
      - /proc:/host/proc:ro
    # Required so the non-root `node` user inside the image can read /var/run/docker.sock
    group_add:
      - "${DOCKER_GID:-982}"
    security_opt:
      - no-new-privileges:true
    networks:
      - universe_internal
      - proxy_net
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1:${PORT:-4000}/api/v1/health || exit 1"]
      interval: 20s
      timeout: 5s
      retries: 3
      start_period: 20s

networks:
  universe_internal:
    external: true
    # Ensure MongoDB is attached to this internal network
  proxy_net:
    external: true
    # Shared network with Nginx Proxy Manager / reverse proxy
```

Launch:
```bash
docker compose pull
docker compose up -d
docker compose ps
docker compose logs -f docker-universe
```

> **Security tip:** For first-time local testing without HTTPS, you can bind `- "127.0.0.1:4000:4000"` and temporarily set `COOKIE_SECURE=false` + `CORS_ORIGIN=http://localhost:4000`. Switch both back to HTTPS values once behind your reverse proxy.

---

### 3.2 Option B — Read-Only Monitoring via Docker Socket Proxy (Safest)

To ensure Docker Universe **cannot** modify, exec into, or delete anything on the host, place `tecnativa/docker-socket-proxy` in front of `/var/run/docker.sock`:

```yaml
services:
  docker-socket-proxy:
    image: tecnativa/docker-socket-proxy:0.3.0
    container_name: docker-universe-socket-proxy
    restart: unless-stopped
    privileged: false
    read_only: true
    environment:
      CONTAINERS: 1
      NETWORKS: 1
      VOLUMES: 1
      IMAGES: 1
      INFO: 1
      VERSION: 1
      EVENTS: 1
      PING: 1
      POST: 0
      DELETE: 0
      EXEC: 0
      AUTH: 0
      SECRETS: 0
      SWARM: 0
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
    networks:
      - universe_internal
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1:2375/_ping || exit 1"]
      interval: 20s
      timeout: 5s
      retries: 3
```

Then in `docker-universe`:
1. **Remove** the `/var/run/docker.sock` volume mount and `group_add`.
2. Set in `.env`:
   ```env
   DOCKER_HOST=tcp://docker-socket-proxy:2375
   DOCKER_SOCKET_PATH=
   DOCKER_READ_ONLY=true
   ```

> **Documented limitation:** With `POST=0` and `DOCKER_READ_ONLY=true`, all monitoring features (stacks, containers, 3D views, networks, volumes, images, logs, events) work, while container lifecycle actions (`start`, `stop`, `restart`, `pause`, `unpause`) intentionally return HTTP `403 DOCKER_READ_ONLY`.

---

### 3.3 Connecting Additional / Remote Docker Hosts (Multi-Server & Agent)

Docker Universe supports **multiple simultaneous Docker hosts** managed dynamically from **Settings → Configured Docker Hosts → Add Server** (zero restart). Switch between servers anytime using the **host selector** in the top navigation bar.

#### Option 1: Docker Universe Agent — Reverse Tunnel (`agent-tunnel`, best for NAT/firewalls)
No inbound ports needed on the remote server! The agent initiates an outbound WebSocket connection to `wss://<your-universe-domain>/agent` (authenticated via shared key) and reports **real remote OS metrics** (`/proc`, disk, uptime, NICs), Docker events, and live logs.
1. In **Settings → Configured Docker Hosts → Add Server**, select **`agent-tunnel`** and leave **Shared Key** blank to auto-generate one.
2. Copy the one-time `docker run` or `docker-compose.yml` snippet shown after saving and run it on the remote server.
3. Ensure **Websockets Support** is enabled on your reverse proxy (e.g., Nginx Proxy Manager) for `/socket.io/`.

#### Option 2: Docker Universe Agent — Direct Pull (`agent-direct`, private network/VPN)
When Docker Universe can reach the remote server directly over LAN/VPN:
1. Select **`agent-direct`**, enter endpoint `http://<REMOTE_IP>:9443` (or HTTPS via proxy), and leave **Shared Key** blank to auto-generate one.
2. Run the generated agent snippet on the remote host (bind port `9443` strictly to your private/VPN interface).

Build the standalone agent image anytime from the repo root:
```bash
docker build -f Dockerfile.agent -t optiwariindia/docker-universe-agent:latest .
```

> **Agent security notes:** Shared keys are AES-256-GCM encrypted in MongoDB, verified with constant-time SHA-256 comparison, and can be rotated anytime with the **Key** button in Settings. Keep `AGENT_READ_ONLY=true` and mount `/var/run/docker.sock:ro` on monitoring-only nodes.

#### Option 3: `docker-socket-proxy` or Mutual TLS (no Docker Universe agent)
Never expose unauthenticated port `2375` to the public internet. Use one of:

1. **Private VPN (Tailscale / WireGuard) + `docker-socket-proxy`:**
   - Run `docker-socket-proxy` on the remote server bound **only** to its private/VPN IP (`<VPN_IP>:2375:2375`, `POST=0` for read-only monitoring).
   - Add it in **Settings → Configured Docker Hosts → Add Server** with mode `proxy` and endpoint `tcp://<VPN_IP>:2375`, then click **Test**.
2. **Mutual TLS (mTLS on port `2376`):**
   - Enable TLS verification on the remote Docker daemon (`ca.pem`, `cert.pem`, `key.pem`).
   - Add it in **Settings → Configured Docker Hosts → Add Server** with mode `tcp-tls`, endpoint `tcp://<REMOTE_HOST>:2376`, and paste the PEM certs (encrypted at rest with AES-256-GCM using `JWT_SECRET`).
   - Alternatively, for a single primary host via `.env`, mount certs read-only (`/certs:ro`) and set `DOCKER_HOST=tcp://<REMOTE_HOST>:2376`, `DOCKER_SOCKET_PATH=`, `DOCKER_TLS_VERIFY=1`, `DOCKER_CERT_PATH=/certs`.

> **Note on host metrics for proxy/mTLS hosts:** `docker-socket-proxy` and raw Docker TCP API do not expose remote OS metrics; host CPU/RAM/disk/uptime come from the local machine running Docker Universe. Use **Docker Universe Agent** (`agent-tunnel` or `agent-direct`) for true remote OS metrics.

---

### 3.4 Option C — Building the Combined Image from Source

From the repository root:

```bash
# Build combined image via root Dockerfile
docker build -t optiwariindia/docker-universe:latest .

# Or using the compose service defined in the repo
docker compose build docker-universe
docker compose push docker-universe
```

For multi-architecture builds (`amd64` + `arm64`):
```bash
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  -t optiwariindia/docker-universe:latest \
  --push \
  .
```

> The repository's [docker-compose.yml](./docker-compose.yml) contains both the legacy split services (`backend` + `frontend`) and the combined `docker-universe` service. Run **only one** deployment model in production, not both simultaneously.

---

## 4. Environment Variables Reference

Values are validated at startup with Zod in `apps/backend/src/config/env.ts`. Invalid values cause an immediate exit with field errors logged.

| Variable | Default | Required (Prod) | Description |
| --- | --- | --- | --- |
| `NODE_ENV` | `development` | Yes (`production`) | Runtime mode. Production enforces strict `JWT_SECRET` check and hides internal stack traces. |
| `PORT` | `4000` | No | HTTP listen port for the combined server. |
| `LOG_LEVEL` | `info` | No | Pino log level (`fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`). |
| `MONGODB_URI` | `mongodb://localhost:27017/docker_universe` | Yes | External MongoDB connection string. Production exits if MongoDB is unreachable at startup. |
| `CORS_ORIGIN` | `http://localhost:5173,http://localhost:8080` | Yes | Comma-separated list of allowed frontend origins (must match exact `https://` URL). |
| `JWT_SECRET` | dev fallback | **Yes** | Signing key (≥ 16 chars; use 32+ random bytes). Startup fails in production if it contains `change-me`. |
| `JWT_EXPIRES_IN` | `8h` | No | JWT session lifetime. |
| `COOKIE_SECURE` | `false` | Yes (`true` behind HTTPS) | Marks auth and CSRF cookies `Secure`. |
| `COOKIE_SAME_SITE` | `lax` | No | `lax`, `strict`, or `none`. |
| `RATE_LIMIT_WINDOW_MS` | `60000` | No | General API rate-limit window (ms). |
| `RATE_LIMIT_MAX` | `180` | No | Max API requests per IP per window. |
| `INITIAL_ADMIN_USERNAME` | `admin` | First boot | Seeded only when MongoDB `users` collection is empty. |
| `INITIAL_ADMIN_EMAIL` | `admin@docker-universe.local` | First boot | Email for bootstrap admin account. |
| `INITIAL_ADMIN_PASSWORD` | `ChangeMeNow!123` | First boot | Set a strong password for initial boot, then remove/clear it after verifying login. |
| `DOCKER_ADAPTER` | `dockerode` | No | `dockerode` (real Docker Engine) or `mock` (simulated dev data). |
| `DOCKER_SOCKET_PATH` | `/var/run/docker.sock` | If not using `DOCKER_HOST` | Unix socket path to Docker Engine. |
| `DOCKER_HOST` | *(empty)* | If using proxy/mTLS | e.g. `tcp://docker-socket-proxy:2375` or `tcp://host:2376`. Overrides socket path. |
| `DOCKER_TLS_VERIFY` | `0` | For mTLS | Set to `1` to enable HTTPS client-cert authentication with `DOCKER_HOST`. |
| `DOCKER_CERT_PATH` | *(empty)* | For mTLS | Directory containing `ca.pem`, `cert.pem`, and `key.pem`. |
| `DOCKER_READ_ONLY` | `false` | Recommended (`true` with RO proxy) | Blocks all container mutations at the adapter level with HTTP `403`. |
| `HOST_PROC_PATH` | `/proc` | No | Set to `/host/proc` when mounting `/proc:/host/proc:ro`. |
| `POLL_STATS_INTERVAL_MS` | `3000` | No | Container & host stats polling interval (`1000`–`60000` ms). |
| `POLL_CONTAINERS_INTERVAL_MS` | `10000` | No | Container inventory polling interval (`2000`–`120000` ms). |
| `POLL_TOPOLOGY_INTERVAL_MS` | `30000` | No | Stacks, networks, volumes & overview polling interval (`5000`–`300000` ms). |
| `METRICS_AGGREGATION_INTERVAL_MS` | `60000` | No | Interval to flush aggregated metric buckets to MongoDB. |
| `METRICS_RETENTION_DAYS` | `7` | No | TTL retention for aggregated metrics (`1`–`90` days). |
| `AUDIT_RETENTION_DAYS` | `90` | No | TTL retention for audit logs (`7`–`365` days). |

---

## 5. Reverse Proxy Configuration

### 5.1 Nginx Proxy Manager (NPM)

1. Attach `docker-universe` to the same Docker network as NPM (`proxy_net`).
2. Create a **Proxy Host**:
   - **Domain Names:** `universe.example.com`
   - **Scheme:** `http`
   - **Forward Hostname / IP:** `docker-universe`
   - **Forward Port:** `4000`
   - **Block Common Exploits:** ON
   - **Websockets Support:** ON
3. **SSL Tab:** Request Let's Encrypt certificate, enable **Force SSL** and **HTTP/2 Support**.
4. **Advanced Tab (CRITICAL for live SSE metrics & log streaming):** Disable response buffering for the SSE routes so updates arrive in real time instead of hanging:
   ```nginx
   location ~ ^/api/v1/(stream|containers/[^/]+/logs/stream)$ {
       proxy_pass http://docker-universe:4000;
       proxy_http_version 1.1;
       proxy_set_header Connection "";
       proxy_set_header Host $host;
       proxy_set_header X-Real-IP $remote_addr;
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
       proxy_set_header X-Forwarded-Proto $scheme;
       proxy_buffering off;
       proxy_cache off;
       chunked_transfer_encoding off;
       proxy_read_timeout 3600s;
   }
   ```

### 5.2 Standard Nginx Reference

See [infrastructure/docker/nginx.conf](./infrastructure/docker/nginx.conf) for the complete reference block covering SSE unbuffered proxying, `/api/`, `/socket.io/`, and security headers (change upstream `backend:4000` to `docker-universe:4000` when using the combined image).

---

## 6. Security & Access Control Checklist

- **Authentication:** `HttpOnly` JWT cookie (`du_access_token`). Set `COOKIE_SECURE=true` in production.
- **CSRF Protection:** Double-submit cookie (`du_csrf_token`) matched against `X-CSRF-Token` header on all state-changing routes (except initial `/api/v1/auth/login`).
- **RBAC Roles:**
  - `viewer` — read-only monitoring across all pages and logs
  - `operator` — monitoring + container actions (`start`, `stop`, `restart`, `pause`, `unpause`, confirmation required)
  - `admin` — operator rights + global monitoring settings (`PATCH /api/v1/settings`)
- **Secrets Masking:** Environment variables matching keys such as `PASSWORD`, `SECRET`, `TOKEN`, `KEY`, `AUTH`, `DSN`, `DATABASE_URL`, `MONGO_URI` and embedded URL credentials are automatically masked before reaching the browser.
- **Network & Volume Safety:** Network management is strictly read-only in v1; volumes are never deleted automatically.
- **Post-Install Hygiene:**
  - Log in with the bootstrap admin account and confirm access works.
  - Remove `INITIAL_ADMIN_PASSWORD` from `.env` (or rotate it) once the account is persisted in MongoDB.
  - Restrict host firewall so only ports `80`/`443` (reverse proxy) are publicly reachable — keep `4000`, `2375`, and `27017` private.
  - Note: There is currently no in-app user management UI; additional `viewer`/`operator` accounts can be managed directly in MongoDB if required.

---

### 6.1 Enabling OIDC / SSO (Multiple Dynamic Providers, Zero Restart)

Docker Universe supports **multiple simultaneous OpenID Connect providers** (Authentik, Keycloak, Authelia, Okta, Google, Entra ID, Dex, etc.) configured dynamically in MongoDB — **no `.env` edits or container restarts required**. Each flow uses **Authorization Code + PKCE (`S256`)**, JWKS signature verification (`RS256`/`RS384`/`RS512`/`ES256`/`ES384`), signed `HttpOnly` transaction state cookies bound to the provider slug, nonce checking, optional group-to-role mapping, and auto-provisioning.

Client secrets are encrypted at rest with **AES-256-GCM** using a key derived from `JWT_SECRET` and are never returned to the browser.

1. Choose a short URL slug for each provider (e.g., `authentik`, `keycloak`, `google`).
2. Register a confidential OIDC application in your identity provider with:
   - **Redirect URI:** `https://universe.example.com/api/v1/auth/oidc/<slug>/callback`
   - **Scopes:** `openid profile email` *(plus `groups` if mapping roles)*
3. In Docker Universe, open **Settings → OIDC / SSO Identity Providers → Add Provider**:
   - Enter **Display Name**, **Slug**, **Issuer URL**, **Client ID**, and **Client Secret**.
   - Leave **Redirect URI Override** blank to auto-detect from the request origin, or enter the exact URL registered with your IdP.
   - Optionally configure **Default Role**, **Groups Claim**, **Admin Group**, **Operator Group**, and **Auto-provision**.
4. Click **Test** on the provider row to verify `.well-known/openid-configuration` discovery immediately.
5. Each enabled provider appears automatically as a button on the login screen.
6. Enable **Disable Local Password Login (SSO-only)** only after confirming an admin can sign in via SSO. (Disabling or deleting the last active provider automatically re-enables local login to prevent lockout.)

> **Optional one-time bootstrap seed:** Legacy `OIDC_*` variables in `.env` are still accepted strictly to seed the first provider on a fresh database when no providers exist in MongoDB yet. All subsequent edits should be made in **Settings**.

> **Important:** Keep `JWT_SECRET` stable across restarts — rotating `JWT_SECRET` makes previously encrypted provider client secrets unreadable until re-entered in **Settings**.

#### 6.1.1 Authentik Setup Walkthrough

1. **Create a Provider in Authentik** (**Admin → Applications → Providers → Create → OAuth2/OpenID Provider**):
   - **Name:** `Docker Universe`
   - **Client type:** `Confidential`
   - **Redirect URIs / Origins:** `https://universe.example.com/api/v1/auth/oidc/authentik/callback` *(replace `universe.example.com` with your domain and `authentik` with the slug you use below)*
   - **Signing Key:** Select an RSA signing key (e.g., `authentik Self-signed Certificate` — `RS256` supported)
   - **Scopes:** `openid`, `email`, `profile` *(include `groups` if mapping roles from Authentik groups)*
   - Save and copy the generated **Client ID** and **Client Secret**.
2. **Create an Application in Authentik** (**Applications → Applications → Create**):
   - **Name:** `Docker Universe`
   - **Slug:** `docker-universe`
   - **Provider:** Select the `Docker Universe` provider created above.
   - Copy the **OpenID Configuration Issuer** URL from the provider page (typically `https://auth.example.com/application/o/docker-universe/`).
3. **Add the Provider in Docker Universe** (**Settings → OIDC / SSO Identity Providers → Add Provider** — zero restart):
   - **Display Name:** `Authentik`
   - **Slug:** `authentik`
   - **Issuer URL:** `https://auth.example.com/application/o/docker-universe/` *(with or without trailing slash)*
   - **Client ID / Client Secret:** Paste values from Authentik *(secret is encrypted with AES-256-GCM in MongoDB)*
   - **Redirect URI Override:** Leave blank to auto-detect, or set `https://universe.example.com/api/v1/auth/oidc/authentik/callback`
   - **Scopes:** `openid profile email groups` *(or `openid profile email` if not using groups)*
   - **Default Role:** `viewer` *(recommended)*
   - **Groups Claim:** `groups`
   - **Admin Group:** e.g., `docker-universe-admins` *(optional exact Authentik group name)*
   - **Operator Group:** e.g., `docker-universe-operators` *(optional exact Authentik group name)*
   - **Auto-provision new users:** Enabled
4. **Test & Verify:**
   - Click **Test** on the provider row to confirm `.well-known/openid-configuration` discovery succeeds.
   - Log out, verify **Sign in with Authentik** appears on `/login`, and test logging in with an admin account before turning on **SSO-Only Mode**.
   - Ensure `COOKIE_SECURE=true` and matching `CORS_ORIGIN` when running behind HTTPS/Nginx Proxy Manager.
   - Every Authentik user must provide an `email` claim. If an existing local account shares the verified email, it links automatically.

---

## 7. Database Operations & Backups

- MongoDB stores `users`, `appsettings`, `dockerhosts`, `metricsnapshots`, and `auditlogs`.
- Raw 3-second polling samples are aggregated into 1-minute buckets before persistence and automatically expired via MongoDB TTL indexes (`expiresAt`), keeping storage bounded.
- Schedule regular backups on the MongoDB host:
  ```bash
  mongodump --uri="$MONGODB_URI" --archive=/backups/docker-universe-$(date +%F).gz --gzip
  ```
- Restore if needed:
  ```bash
  mongorestore --uri="$MONGODB_URI" --archive=/backups/docker-universe-YYYY-MM-DD.gz --gzip --drop
  ```

---

## 8. Post-Deploy Verification

Run these checks after deployment:

1. **Health endpoint:**
   ```bash
   curl -fsS https://universe.example.com/api/v1/health
   ```
   Confirm response shows:
   - `"status": "ok"`
   - `"databaseConnected": true`
   - `"docker": { "connected": true, "adapter": "dockerode" }`
2. **UI smoke test:**
   - Sign in → verify **Overview** 3D topology loads (and toggle **2D Table Fallback**).
   - Open **Stacks** → verify **3D Rack View** and **Card View** toggle cleanly.
   - Open a running container → confirm **Resources** updates live without reloading, **Configuration** masks sensitive env vars, and **Logs** streams live lines.
   - Check **Host Monitoring** values match your host (`HOST_PROC_PATH=/host/proc`).
   - If writable mode is enabled, test a safe restart on a non-critical container and verify the entry appears under **Settings → Audit Log**.
3. **External exposure check:** Confirm ports `4000`, `2375`, and `27017` are **not** accessible from outside the host/VPN.

---

## 9. Routine Upgrades & Rollback

```bash
cd /opt/docker-universe

# Upgrade to latest image
docker compose pull docker-universe
docker compose up -d docker-universe
docker compose logs -f --tail=100 docker-universe
```

To roll back, pin the previous image tag (e.g. `optiwariindia/docker-universe:<previous-tag>`) in `docker-compose.yml` and run `docker compose up -d docker-universe`.

---

## 10. Troubleshooting

| Symptom | Likely Cause | Fix |
| --- | --- | --- |
| Container exits immediately with `FATAL: JWT_SECRET must be set...` | `JWT_SECRET` still contains `change-me` in `NODE_ENV=production` | Generate a random key (`openssl rand -hex 32`) and update `.env`. |
| Container exits with `Cannot start in production without MongoDB connection` | Wrong `MONGODB_URI`, auth error, or network isolation | Verify MongoDB is running, reachable on `universe_internal`, and credentials/`authSource` are valid. |
| Health check shows `docker.connected: false` or `EACCES` | Non-root `node` user lacks read/write permission on `/var/run/docker.sock` | Check host GID (`getent group docker | cut -d: -f3`) and set `DOCKER_GID` + `group_add`, or switch to `docker-socket-proxy`. |
| Login succeeds then redirects back to `/login` | `COOKIE_SECURE=true` accessed over plain `http://`, or `CORS_ORIGIN` mismatch | Serve over HTTPS with exact matching `CORS_ORIGIN`, or temporarily set `COOKIE_SECURE=false` for local HTTP testing. |
| `403 Missing/Invalid CSRF verification token` on actions | Proxy stripping cookies/headers or stale browser tab | Ensure cookies and `X-CSRF-Token` header pass through proxy untouched; refresh page to obtain a new CSRF cookie. |
| `403 DOCKER_READ_ONLY` when clicking Start/Stop/Restart | `DOCKER_READ_ONLY=true` or read-only `docker-socket-proxy` (`POST=0`) | Expected behavior in read-only monitoring mode. Use a protected writable host/proxy only if lifecycle control is required. |
| Live stats / log streaming stall behind reverse proxy | Proxy response buffering enabled on SSE endpoints | Add `proxy_buffering off; proxy_cache off; chunked_transfer_encoding off; proxy_read_timeout 3600s;` for `/api/v1/stream` and `/api/v1/containers/*/logs/stream`. |
| 3D view shows blank or falls back to 2D/cards | Headless browser, GPU acceleration disabled, or WebGL blocked | Expected graceful fallback; enable hardware acceleration or use the **2D Table Fallback** / **Card View** toggles. |
| Volume size shows `Unavailable` | Docker `volume inspect` does not report byte sizes without running `system df` | Intentional — Docker Universe does not misreport container writable-layer sizes as volume consumption. |
