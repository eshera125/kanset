# Deployment

Status: target deployment model; container packaging will be added during phase 1.

## Self-hosted

- Single Node.js service (`apps/server` serves API and built web assets) with SQLite and
  an attachments volume.
- Docker Compose is the supported deployment path (one service + volume), behind a
  reverse proxy (Caddy/Traefik) for TLS.
- Configuration via environment variables or an `.env` file:
  - public URL, port, database path, attachments path;
  - session/secret keys;
  - optional SMTP settings;
  - optional Google OAuth client for Drive backups;
  - maps/geocoder provider settings;
  - backup schedule/retention and optional backup passphrase setup flow.
- Health endpoint: `GET /api/health`.
- Self-hosted instances have no user limit.

## Cloud

- Managed single-tenant instances using the same image.
- A control plane (separate deployment, later) provisions one instance per customer,
  stores billing account/entitlements, and exposes team/seat limits via an abstract
  billing provider.
- Personal workspace E2EE keys stay on client devices; the operator cannot decrypt them.
- Backups go to Google Drive using our OAuth client, encrypted with a per-instance
  backup passphrase held by the operator.

## Upgrade and migration

- Schema and Yjs document migrations must be forward-only and tested.
- Backups before upgrades; restore drill documented.
- No secrets or backup passphrases stored only inside the server.

## Not in v1

- Kubernetes/Helm charts, multi-tenant SaaS infrastructure, multi-region replication.

The optional Google Drive backup scheduler and administrator-only restore CLI are
configured as described in [Backups and Recovery](backups-and-recovery.md). Run only one
server process per SQLite database and file volume; protect OAuth credentials and the
separate recovery passphrase file.
