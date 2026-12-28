Self-hosting a Docker UI shouldn't mean weakening your host's security.

Docker Universe includes:
• Read-only docker-socket-proxy mode (POST=0, DELETE=0, EXEC=0, SECRETS=0 → actions return 403)
• HttpOnly JWT cookies + double-submit CSRF + rate limiting
• RBAC (viewer/operator/admin) + confirmation modals + audit logs
• Backend env/URL secret masking
• Read-only networks & no auto volume delete

#ContainerSecurity #DevSecOps #Docker #SelfHosted #Linux

---
**Suggested Alt Text (for attached screenshot):** Container Configuration tab showing environment variables with sensitive keys like tokens, passwords, and connection URLs masked before rendering.
