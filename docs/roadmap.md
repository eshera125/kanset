# Roadmap

No dates; milestones are ordered by dependency. A milestone is done when its scope works
end-to-end and is covered by tests.

## Phase 0 — Discovery and scaffold (done)

- Product discovery and decision log.
- Specification and architecture docs.
- AGPL-3.0 license, public repository, README, docs.
- TypeScript monorepo scaffold, placeholder web/server, CI.

## Phase 1 — Core local-first workspace

- Auth: accounts, sessions, invite links, workspace membership.
- Workspaces: Personal + team, members, groups, workspace roles.
- Projects and custom project roles (including `own tasks only`).
- Tasks, subtasks, checklists, tags, assignees, due dates, comments, activity history.
- One Kanban board per project with field-based columns, drag-to-change, column
  visibility/order; table view; shared saved views across projects.
- Yjs + Hocuspocus sync gateway, per-document authorization, offline IndexedDB storage.
- SQLite read models/materializer for team workspaces.
- Basic PWA shell and visual foundation.

## Phase 2 — Team workflow

- Sticker definitions and custom fields with board enablement/order/colors/icons.
- Automations and handoff rules (server-side, idempotent).
- Notes: rich markdown editor, project/workspace notes, links and backlinks.
- Places: shared workspace places, map/geocoder behind server proxy.
- Calendar: in-app calendar and ICS feeds.
- Notifications (opt-in, off by default) and due reminders.
- PWA installability, wallpapers and UI polish.

## Phase 3 — Privacy, integrations and recovery

- Personal workspace E2EE channel and key management (passphrase + recovery key).
- MCP endpoint with read tools, opt-in write tokens, scopes and audit.
- Google Drive remote-only backups, encryption, retention, restore CLI.
- Client re-seed after server loss.
- One-off OpenTodo migration CLI for the initial team.

## Phase 4 — Cloud and hardening

- Single-tenant Cloud deployment and provisioning.
- Abstract billing/entitlements layer for monthly team plans.
- Security review, backup restore drills, load/offline convergence tests.

## Later (post-v1)

- Dev-project agent workflow (claim/lease, PR links, GitHub issue sync).
- Query-based summary columns, reports/analytics.
- Gantt/timeline/dependencies, time tracking/timers.
- SSO/OIDC, guest seats, webhooks, issue-tracker imports, S3/WebDAV backups.
- Native wrappers, multi-tenant SaaS.
