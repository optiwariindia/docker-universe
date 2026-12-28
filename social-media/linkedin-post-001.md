When a Docker host running 30+ containers starts misbehaving, nobody thinks in spreadsheets.

You think in relationships:
- Which Compose stack owns this container?
- Which bridge network connects these services?
- Which database volume is mounted where?
- What else is affected if I restart it?

Most Docker UIs still scatter those answers across separate tabs and flat tables.

That's why I built **Docker Universe** — a self-hosted Docker monitoring and management platform that turns live Docker Engine data into an interactive **3D infrastructure view** and **3D data center server rack bay**, backed by accessible 2D/card fallbacks.

Highlights:
• Automatic Compose stack discovery + separate Unassigned Containers section
• Real-time SSE updates & live container log streaming
• Security-first defaults: read-only `docker-socket-proxy` mode, `HttpOnly` JWT + CSRF, RBAC, audit logs, and automatic env secret masking
• Ships as one combined Node.js 24 image (`optiwariindia/docker-universe`) with external MongoDB

If you run Docker in production or homelab environments, how do you map your stack topology today?

#Docker #DevOps #SRE #SelfHosted #Containers #CloudNative #Observability #Infrastructure
