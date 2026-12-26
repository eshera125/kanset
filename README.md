# KanSet

**Local-first, offline-first team task management.** A focused, self-hosted alternative
inspired by YouGile's workflow, with OpenTodo-style offline sync, private workspaces,
notes, places, calendars, and MCP.

> **Status: pre-alpha.** The product specification and repository scaffold are in place.
> The application is not functional yet. See [docs/roadmap.md](docs/roadmap.md).

## Why KanSet

Most team task trackers are server-first: lose the connection and you lose access to your
work. Most local-first tools are single-user or lack real team permissions, calendars,
and automations. KanSet aims to combine:

- **Local-first by default.** Every device keeps a full copy of the workspaces it can
  access. Edits apply locally and merge through Yjs when connectivity returns.
- **Team-ready workspaces.** Personal workspaces are end-to-end encrypted and unreadable
  by the server operator. Team workspaces are shared with granular roles.
- **Focused scope.** Kanban, table, calendar, notes and places. No chats, no CRM, no
  feature maze.
- **Open interfaces.** Remote MCP for assistants, ICS feeds for calendars, export and
  restore.
- **Sustainable open source.** AGPL-3.0, free self-hosting for any number of users, and a
  planned managed Cloud offering.

## v1 scope (target)

- Workspaces: private personal workspace, team workspaces, members, groups, invite links.
- Projects: one board per project, dotpm-style grouping (columns by status or any custom
  field), shared saved views across projects, secondary table/list view.
- Tasks: subtasks to any depth, checklists, rich description with history, tags,
  assignees, responsible, due date/time, priorities, recurrence, templates, attachments,
  comments with authorship, activity history, bulk actions, archive.
- Stickers/custom fields: text, number (with column sums), date, single/multi-select
  with colors/icons, checkbox, link, person; configured per workspace and enabled per
  board.
- Automations: auto-move on complete, auto-complete on drop to done column, auto-archive,
  handoff rules, default/required stickers, on-drop rules.
- Custom project roles with action-level permissions, including "own tasks only".
- Notes: rich markdown, project notes and standalone workspace notes, `[[links]]` and
  backlinks, search and pinning.
- Places: shared workspace locations with address, coordinates and map.
- Calendar: built-in calendar of due tasks plus read-only ICS feeds in both directions.
- MCP: remote HTTP endpoint, read-only by default, opt-in writes with scoped tokens.
- Remote-only encrypted backups to Google Drive with restore and client re-seed.
- Installable PWA with YouGile-inspired visual style and per-project wallpapers.

Out of scope for v1: chats and direct messages, CRM, AI employees, reports/analytics,
Gantt/timeline/dependencies, time tracking, multi-board projects, issue-tracker imports,
webhooks, public SSO/guest seats. See [docs/spec.md](docs/spec.md).

## Architecture at a glance (target)

```text
┌──────────────────────── device ────────────────────────┐
│ React PWA (installable)                                │
│  • Yjs docs per entity (team)                          │
│  • encrypted Yjs sync channel (personal E2EE)          │
│  • IndexedDB persistence, offline-first                │
└───────────────┬────────────────────────────┬───────────┘
                │ Hocuspocus WS + REST/MCP    │ encrypted
                ▼                             ▼
┌──────────────────────── server ─────────────────────────┐
│ Node.js + TypeScript + Hono + Hocuspocus                │
│  • auth, workspaces, roles and document ACL             │
│  • Yjs persistence + materialized SQLite index          │
│  • automations, search, calendar feeds, MCP             │
│  • notes, places, attachments, notifications            │
│  • Google Drive backup worker                           │
└───────────────────────────┬─────────────────────────────┘
                            ▼
                    SQLite + file volume
```

## Repository layout

```text
apps/
  server/          Node/TS API, sync gateway, MCP, jobs
  web/             React + Vite PWA
packages/
  shared/          Shared constants and domain types
docs/              Product spec, architecture and guides
```

## Development

Requirements: Node.js 22+, npm 10+.

```bash
npm install
npm run dev        # placeholder API on :3000 + web on :5173
npm run typecheck
npm test
npm run build
npm run format:check
```

The current web app is a placeholder shell and the server only exposes `/api/health`.
Implementation starts in phase 1 of the [roadmap](docs/roadmap.md).

## Documentation

- [Product specification](docs/spec.md)
- [Decision log](docs/decisions.md)
- [Architecture](docs/architecture.md)
- [Sync and offline behaviour](docs/sync-and-offline.md)
- [Permissions and privacy](docs/permissions-and-privacy.md)
- [Data model](docs/data-model.md)
- [UI guidelines](docs/ui-guidelines.md)
- [Backups and recovery](docs/backups-and-recovery.md)
- [Commercial model](docs/commercial.md)
- [Deployment](docs/deployment.md)
- [Roadmap](docs/roadmap.md)
- [Development guide](docs/development.md)

## License and commercial model

KanSet is licensed under **AGPL-3.0-only**. Self-hosting is free for any number of users.
A paid managed Cloud (single-tenant instances, monthly team plans) is planned to fund
development. There is no separate Pro tier and no feature paywall. See
[docs/commercial.md](docs/commercial.md).

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [development guide](docs/development.md)
before opening an issue or a pull request.
