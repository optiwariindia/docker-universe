# Stop Reading Docker Tables. Start Walking Through Your Infrastructure.

When something breaks on a Docker host running 30+ containers, you don't think in rows of container IDs.

You think in **relationships**: which Compose stack owns this service, which bridge network connects these two containers, which persistent volume is mounted where, and what else gets impacted if you hit restart.

Yet most Docker tools hand you a spreadsheet.

I built **Docker Universe** to solve that mental-model gap—combining **real-time Docker Engine discovery**, **two interactive 3D views** (plus accessible 2D fallbacks), and **security-first defaults** in a single self-hosted container.

---

## The Problem with Flat Dashboards

Modern self-hosted servers and production Docker hosts rarely run a single app. They run multiple Compose stacks, standalone utility containers, internal networks, and critical database volumes side by side.

With traditional workflows, engineers run into four recurring friction points:

1. **The Flat-Table Blind Spot:** `docker ps`, `docker network ls`, and tabbed web UIs split containers, networks, and volumes into separate lists. You have to reconstruct the topology in your head every time you debug.
2. **Hidden Blast Radius:** Restarting a container without immediately seeing its shared networks, mounted volumes, or unhealthy neighbors turns small fixes into avoidable outages.
3. **Heavy Observability Overhead:** Getting live CPU/RAM charts, Docker events, and container logs often means stitching together Prometheus, cAdvisor, Loki, and Grafana—just to understand one host.
4. **All-or-Nothing Security:** Too many quick dashboards encourage mounting `/var/run/docker.sock` read/write with unmasked environment variables, weak CSRF protection, or risky one-click deletes on networks and volumes.

---

## 3D for Clarity, Not Eye Candy

A common (and fair) criticism of 3D dashboards is: *"Cool demo, but I still need to get work done."*

Docker Universe treats 3D as a **spatial debugging tool**—not a gimmick—with two distinct views:

### 1. Compact Multi-Tier 3D Overview
Instead of spreading containers across a giant, unreadable flat circle, the Overview arranges Compose stacks around the central Host Citadel across **upper, main, and lower vertical tiers**. Networks live on a compact sub-surface fiber ring and volumes sit tucked beneath the grid—so even dense hosts stay readable in one camera frame.

### 2. Data Center 3D Server Rack View
Inside **Stacks**, every Compose project becomes a **19-inch server rack cabinet** (with an amber-accented **Standalone Rack** for unassigned containers running outside Compose):

- **Containers = Server Blades** with rack ears, live **CPU & RAM LED meter bars**, health status LEDs, drive bays, and **dual cooling fans** whose speed scales with live CPU usage.
- **Networks = Separate Switch Devices** on the left wing (cyan for bridge, violet for internal).
- **Volumes = Separate NAS / Storage Array Devices** on the right wing (amber hot-swap drive bays).
- **Wires = Curved 3D Patch Cables** linking every server blade to its actual switches and storage arrays. Hover any rack, server, switch, or volume to **light up its connected cables** and dim the rest.

### 3. Instant 2D & Card Fallbacks
Every 3D screen has a one-click **2D Table / Card View** toggle—and wraps the WebGL canvas in an ErrorBoundary that falls back gracefully on headless or low-power devices.

---

## Live Telemetry & Honest Metrics

- **Real-time Server-Sent Events (SSE):** Live CPU/RAM telemetry, container inventory, Docker lifecycle events, and bounded container log streaming arrive via `/api/v1/stream` and `/api/v1/containers/:id/logs/stream`—no manual refreshing and no aggressive polling bursts flooding Docker Engine.
- **Host vs. Container Clarity:** Host OS CPU, memory, disk, uptime, and network interfaces are read separately from container metrics (via `HOST_PROC_PATH=/host/proc` in containers).
- **No Misleading Volume Sizes:** Docker's `volume inspect` does not return byte sizes without running `system df`. Rather than misreporting container writable-layer sizes as volume disk consumption, Docker Universe explicitly displays `Unavailable`.
- **Bounded Historical Storage:** 3-second polling samples are aggregated into **1-minute MongoDB buckets with TTL expiration** (`METRICS_RETENTION_DAYS`), so your metrics DB doesn't grow forever.

---

## Security-First by Design

Connecting a web app to Docker Engine is high-stakes. Docker Universe builds guardrails in from day one:

- **Read-Only Docker Socket Proxy Mode:** Run `tecnativa/docker-socket-proxy` with `POST=0`, `DELETE=0`, `EXEC=0`, and `SECRETS=0` alongside `DOCKER_READ_ONLY=true`. Every monitoring view works; container mutations explicitly return `403 DOCKER_READ_ONLY`.
- **Hardened Auth & RBAC:** `HttpOnly` JWT cookies (`du_access_token`), `Secure` flag behind HTTPS, double-submit **CSRF protection** (`du_csrf_token` + `X-CSRF-Token`), rate limiting, Zod request validation, and three roles: `viewer`, `operator`, and `admin`.
- **Audit Logging:** Every login, logout, settings change, and container lifecycle action (`start`, `stop`, `restart`, `pause`, `unpause`) is persisted with TTL retention.
- **Automatic Secret Masking:** Sensitive environment variable keys (`PASSWORD`, `SECRET`, `TOKEN`, `KEY`, `AUTH`, `DSN`, `DATABASE_URL`, `MONGO_URI`, etc.) and embedded URL credentials are masked before reaching the browser.
- **Destructive-Action Safeguards:** Network management is strictly **read-only** in v1, volumes are **never auto-deleted**, and disruptive container actions (`stop`, `restart`, `pause`) require explicit confirmation.

---

## How Docker Universe Compares

| Tool | Primary Strength | How Docker Universe Differs |
| --- | --- | --- |
| **Portainer** | Full admin panel (Swarm, K8s, Compose editor, registries) | Portainer is form- and table-first. Docker Universe focuses on **spatial topology, wired server racks, and safe observability**. |
| **Dockge** | Lightweight `compose.yaml` file editor | Dockge focuses on editing Compose stacks. Docker Universe **auto-discovers** Compose projects *and* unassigned standalone containers with live wiring. |
| **Dozzle** | Fast, minimal real-time log viewer | Dozzle focuses purely on logs. Docker Universe combines **bounded live SSE log streaming** with stack health, metrics, topology, and guarded actions. |
| **cAdvisor + Grafana** | Deep historical analytics & custom dashboards | Heavy to set up and weak at resource navigation. Docker Universe deploys as **one combined container + external MongoDB** with zero dashboard authoring. |
| **lazydocker** | Crisp terminal TUI for local dev | Terminal-local and text-only. Docker Universe delivers a **browser-based, RBAC-protected, audit-logged** shared view behind HTTPS. |

---

## Deploy in Minutes

Docker Universe ships as a **single multi-stage Node.js 24 image** (`optiwariindia/docker-universe`) that merges the React frontend into the Express backend, keeping **MongoDB completely external** for clean backups and upgrades:

```bash
docker pull optiwariindia/docker-universe:latest
```

Follow the step-by-step deployment, Nginx Proxy Manager (including unbuffered SSE settings), and read-only socket proxy instructions in [`UserGuide.md`](../UserGuide.md).

---

## What's Next

The current release manages one Docker Engine connection per instance. Next on the roadmap:

- Dynamic **multi-host switching** using lightweight remote `docker-socket-proxy` agents over private VPN/mTLS
- In-app **user & role management** UI

If you manage Docker hosts in production or homelabs, I'd love to hear what helps you debug fastest—and what you'd want to see wired up next in 3D.
