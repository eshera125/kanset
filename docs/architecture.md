# Architecture

Status: target architecture for v1. Implementation is in progress; see the
[roadmap](roadmap.md).

## Components

```text
React PWA (apps/web)
  ├─ Yjs documents (team workspaces) ── Hocuspocus WS ──┐
  ├─ encrypted Yjs channel (personal) ── REST/WS ───────┤
  └─ REST client (auth, files, MCP settings, calendar)  │
                                                        ▼
Node/TS server (apps/server)
  ├─ Hono HTTP API: auth, workspaces, members, files, calendar feeds, MCP
  ├─ Hocuspocus sync gateway: per-document auth, persistence, live updates
  ├─ Materializer: applies Yjs updates to SQLite read models (team workspaces)
  ├─ Domain services: automations, handoffs, notifications, reminders
  ├─ Google Drive backup worker
  └─ External adapters: SMTP, OSM geocoder, Google OAuth (Drive/Calendar later)
                                                        │
                                                        ▼
                          SQLite (relational data + Yjs update store)
                          File volume (attachments, encrypted spool)
```

## Core decisions

- **Yjs + Hocuspocus** is the only merge engine. No custom CRDT or custom operation log.
- **One Yjs document per entity** (`task:<id>`, `note:<id>`, `project:<id>`, etc.). This
  lets the server authorize each document on connect, implement read-only access and
  enforce the "own tasks only" role by not syncing tasks a user may not see.
- **Team workspaces are server-readable.** A materializer keeps SQLite tables in sync
  with Yjs documents for search, saved views, aggregations, automations, MCP and calendar
  feeds. Yjs remains the source of truth for content.
- **Personal workspaces are end-to-end encrypted.** The client encrypts Yjs updates and
  sends opaque ciphertext through a dedicated sync channel. The server stores and relays
  ciphertext only; it cannot index or search personal content. Personal search and
  filters run locally on the device. Server-side MCP/calendar for personal data is
  unavailable in v1; a local device bridge can be added later.
- **Permissions are checked twice:** at the HTTP/MCP boundary and per document on
  Hocuspocus authentication. Changing membership disconnects affected document sessions;
  clients drop revoked documents from local storage.
- **Automations run on the server** after accepting a valid operation, including
  operations that arrive from offline devices. They are idempotent and auditable.
- **SQLite + a file volume** keep self-hosting lightweight. Cloud instances use the same
  single-service image, isolated per customer (single-tenant).
- **PWA only in v1.** Installable on desktop and mobile; no native wrappers yet.

## Server modules (planned)

```text
apps/server/src/
  auth/            sessions, invitations, password hashing, recovery
  workspaces/      workspaces, members, groups, invites, roles
  projects/        projects, roles, custom fields, saved views
  tasks/           task queries and write commands (team workspaces)
  sync/            Hocuspocus server, document ACL, persistence, E2EE relay
  index/           materializer: Yjs document → SQLite read models
  automations/     rules, handoffs, on-drop, idempotent execution
  notes/           note docs and backlinks
  places/          saved places and geocoding adapter
  calendar/        in-app calendar queries, ICS generation/subscription
  mcp/             remote HTTP MCP server, scoped tokens, audit
  notifications/   in-app and email delivery, reminders
  files/           attachments, quotas, encryption for personal scope
  backups/         Google Drive uploader, encryption, retention, restore jobs
```

## Read models and consistency

- Writes happen in Yjs documents (team) or local encrypted Yjs documents (personal).
  Team document updates are persisted and materialized in the same server-side hook.
- Queries use the SQLite read models. They must be derivable from Yjs documents; if a
  read model is lost it can be rebuilt by replaying document state.
- Automations and MCP writes are normal Yjs document transactions performed with a
  server actor identity, so they show up in activity history and sync like any other
  change.
- Attachments are uploaded via HTTP and referenced from documents; access checks happen
  on download.

## Identity and authorization

- Password accounts plus invite links; optional OIDC/SSO is deferred.
- Workspace roles: `owner`, `admin`, `member`. Project roles are custom permission sets
  attached to a project membership. See [permissions-and-privacy.md](permissions-and-privacy.md).
- MCP uses dedicated tokens scoped to the user and optionally to workspaces/projects;
  write capability requires explicit opt-in at instance and user level.

## External integrations

- **Google Drive backups**: OAuth client configured by the instance admin (Cloud uses
  our shared client). Archives are encrypted before upload with an admin-held passphrase.
- **ICS calendar**: read-only task feed and external calendar subscription; the server
  fetches subscribed calendars and renders them alongside tasks.
- **Places**: server-side geocoding proxy with a configurable provider (OpenStreetMap
  data via Photon/OpenFreeMap-compatible endpoints), switchable off for privacy.
- **MCP**: stateless HTTP JSON-RPC endpoint with bearer token auth.

## Cloud vs self-host

- Same codebase, same image: self-hosted is free and unlimited in users.
- Cloud runs single-tenant managed instances per customer/team, with an abstracted
  billing/entitlements layer (team seats, limits) for monthly plans.
- Personal workspaces remain E2EE on Cloud: the operator cannot read personal content.
- Multi-tenant SaaS is not part of v1.

## Open technical risks

- Running Yjs documents per entity requires efficient local persistence for many
  documents and a safe garbage-collection/compaction strategy.
- E2EE personal sync needs an encrypted update channel that still supports multi-device
  merge, recovery keys and attachments.
- Hocuspocus authentication is evaluated at connection time; role changes must actively
  close affected sessions and revoke offline copies.
- Materializing Yjs into SQLite must handle server restarts, partial writes and rebuilds.
- Automations must remain deterministic when multiple offline devices converge.
