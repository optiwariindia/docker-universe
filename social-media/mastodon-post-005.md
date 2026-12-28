Docker Universe ships as one image (optiwariindia/docker-universe:latest) with external MongoDB for clean backups and upgrades.

3s polling aggregates into 1-min MongoDB buckets with TTL expiration. Live stats & logs stream over SSE (/api/v1/stream).

Next on the roadmap: dynamic multi-host switching via remote docker-socket-proxy agents over VPN/mTLS, plus in-app user management.

Feedback from fellow self-hosters welcome!

#SelfHosted #Homelab #Docker #DevOps #NodeJS

---
**Suggested Alt Text (for attached screenshot):** Container Detail view showing live CPU and memory Recharts graphs alongside the streaming stdout/stderr log console with search and line-window controls.
