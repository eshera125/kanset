# Deployment

Status: Phase 4.1 adds single-tenant Cloud deployment packaging, Docker/Compose
packaging, static PWA asset serving, readiness checks and graceful shutdown.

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
  - backup schedule/retention and optional backup passphrase setup flow;
  - `KANSET_WEB_DIST_DIR`, `KANSET_EDITION` (`self_hosted` default or `cloud`) and
    `KANSET_TENANT_ID` (required and strictly validated for `cloud`).
- Health endpoint: `GET /api/health`. Readiness endpoint: `GET /api/ready`.
- Self-hosted instances have no user limit.

### Docker Compose (self-hosted)

The repository root contains a multi-stage `Dockerfile` (`node:22-slim`) and
`docker-compose.yml` for one self-hosted service plus one persistent volume:

1. Copy `.env.example` to `.env` and adjust the non-secret configuration.
2. Build and start:

   ```bash
   docker compose up -d --build
   ```

3. The container runs as the non-root `node` user with `NODE_ENV=production`,
   `KANSET_WEB_DIST_DIR=/app/apps/web/dist`, and `/var/lib/kanset` holding the SQLite
   database, attachments and wallpapers. The named volume `kanset-data` is mounted there;
   keep it across upgrades and restores.
4. `KANSET_HOST_PORT` selects the host port (default 3000) mapped to container port 3000. Put the service behind a TLS reverse proxy.
5. The container healthcheck calls `http://127.0.0.1:3000/api/health`; Compose also sets
   `security_opt: [no-new-privileges:true]` and a 30-second stop grace period.

The `Dockerfile` runs `npm ci` and builds `@kanset/server` and `@kanset/web` in the
builder stage, then copies only the server/web build output and production dependencies
into the runtime stage. Run exactly **one** KanSet server process per SQLite database and
file volume (D46); external concurrent writers are unsupported. The Compose service
should be the only process mounted to that volume.

### Static web assets

When `KANSET_WEB_DIST_DIR` is configured and contains `index.html`, the server serves the
built PWA on `GET`/`HEAD`:

- Files are resolved with `path.resolve` and `realpathSync` containment inside the web
  dist directory. Traversal (`..`, encoded traversal), null bytes and symlinks escaping
  the directory are rejected.
- MIME types cover html, js, css, svg, png, webmanifest, json, ico, woff2 and map files.
  Responses include `X-Content-Type-Options: nosniff`.
- `/assets/*` uses `Cache-Control: public, max-age=31536000, immutable`;
  `index.html`, `sw.js` and `manifest.webmanifest` use `Cache-Control: no-cache`.
- Non-file frontend routes fall back to `index.html` for SPA navigation.
- `/api/*` and `/sync` are never served by static assets. Unknown `/api/*` routes return
  `404 {"error":"not_found"}`.
- When `KANSET_WEB_DIST_DIR` is unset or `index.html` is missing, `GET /` keeps the legacy
  text response.

### Readiness and graceful shutdown

- `GET /api/health` remains the lightweight liveness response:
  `{"name":"KanSet","version":"0.0.0","status":"ok"}`.
- `GET /api/ready` checks SQLite with `SELECT 1` and returns
  `200 {"status":"ready","edition":"self_hosted|cloud","tenantId":<string|null>}`.
  Missing or failing SQLite returns `503 {"status":"unavailable"}`.
- `SIGTERM` and `SIGINT` trigger an idempotent graceful shutdown: sweep timers are
  cleared, the HTTP server stops accepting requests, `gateway.destroy()` flushes and
  closes sync connections, and the SQLite connection is closed before exit.

## Cloud

- Managed **single-tenant** instances using the same image and build.
- A control plane (separate deployment, later) provisions one instance per customer,
  stores billing account/entitlements, and exposes team/seat limits via an abstract
  billing provider.
- Personal workspace E2EE keys stay on client devices; the operator cannot decrypt them.
- Backups go to Google Drive using our OAuth client, encrypted with a per-instance
  backup passphrase held by the operator.

### Single-tenant provisioning CLI

Build the server first (`npm run build`), which emits `apps/server/dist/cloud/cli.js`.
The CLI is a pure local bundle generator/validator: it makes no network calls and never
creates or embeds real secrets.

```bash
node apps/server/dist/cloud/cli.js provision \
  --tenant acme --domain app.acme.example --out ./deploy/acme \
  [--port 3000] [--image kanset/server:latest] [--overwrite] [--json]

node apps/server/dist/cloud/cli.js validate ./deploy/acme [--json]
```

`provision` validates the strict tenant id (`^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$`) and
strict lowercase hostname, refuses an existing output directory unless `--overwrite` is
given, and writes an isolated bundle:

- `tenant-manifest.json`: `edition: "cloud"`, `tenantId`, `domain`, deterministic unique
  `backupInstanceId`, container volume paths, image, port and `createdAt`;
- `.env.template` (mode `0600`): `KANSET_EDITION=cloud`, `KANSET_TENANT_ID`,
  `KANSET_BACKUP_INSTANCE_ID`, container paths and empty operator secret placeholders;
- `docker-compose.yml`: isolated service `kanset-<tenantId>`, isolated named volume,
  `no-new-privileges:true` and a healthcheck.

`validate` checks manifest/compose/`.env.template` consistency, single-tenant isolation
flags, tenant and backup instance ids, and rejects bundles containing non-empty secret
values. For deployment, copy `.env.template` to `.env` (`chmod 600`), fill the operator
secrets in your secret store or protected env, then run `docker compose up -d` in the
bundle directory. Use `--json` for machine-readable output.

Provider configuration (for example `KANSET_GOOGLE_CLIENT_ID`, client secret and refresh
token) belongs only in the protected deployment environment, never in the bundle or
repository. Backup passphrases stay in operator-held files and recovery records.

## Upgrade and migration

- Schema and Yjs document migrations must be forward-only and tested.
- Backups before upgrades; restore drill documented.
- No secrets or backup passphrases stored only inside the server.
- Replace the image and restart the single service; migrations run on startup. Keep the
  `/var/lib/kanset` volume and stop the old process before starting the new one.

## Not in v1

- Kubernetes/Helm charts, multi-tenant SaaS infrastructure, multi-region replication.

The optional Google Drive backup scheduler and administrator-only restore CLI are
configured as described in [Backups and Recovery](backups-and-recovery.md). Run only one
server process per SQLite database and file volume; protect OAuth credentials and the
separate recovery passphrase file.
