Shipping a self-hosted monitoring platform shouldn't require managing five containers just to run the dashboard.

**Docker Universe** packages the backend API and compiled React 3D frontend into a single multi-stage Node.js 24 image:

`optiwariindia/docker-universe:latest`

Key deployment choices for DevOps teams:
• **External MongoDB** — keeps state, aggregated metrics (TTL), and audit logs cleanly separated from app upgrades
• **Live SSE streaming** — real-time stats and container logs via `/api/v1/stream` and `/api/v1/containers/:id/logs/stream` (with unbuffered Nginx Proxy Manager config documented)
• **Full `UserGuide.md`** — covers direct socket GID setup, read-only `docker-socket-proxy` deployment, mTLS/VPN remote hosts, backups, and troubleshooting

Currently, each instance monitors one Docker Engine endpoint. Next on the roadmap: **dynamic multi-host switching** powered by lightweight remote `docker-socket-proxy` agents and an in-app user management UI.

If you give it a spin, I'd genuinely value feedback from production and homelab operators—what would make your daily debugging easier?

#Docker #DevOps #PlatformEngineering #SelfHosted #SRE #Homelab #Linux
