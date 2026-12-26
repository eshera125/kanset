# Decision Log

Short record of the product/architecture decisions agreed during discovery. The product
spec is normative; this log explains the reasoning.

| #   | Decision                                                                                                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Build a focused YouGile-inspired clone rather than forking OpenTodo. Reuse OpenTodo's architecture ideas, not its code or AGPL codebase.                                                 |
| D2  | Local-first and offline-first are core requirements: full local copy, offline edits, merge via a ready-made CRDT (Yjs + Hocuspocus).                                                     |
| D3  | One board per project; no multiple boards. Columns are grouped by status or another field (dotpm-style board structure), with drag changing the grouped field.                           |
| D4  | Shared saved views can span a project, its sub-projects, selected projects or a workspace. Query-based summary columns are deferred.                                                     |
| D5  | Views: Kanban primary, table/list secondary, calendar, notes. No Gantt, timeline, dependencies or milestones.                                                                            |
| D6  | Workspaces: Personal plus team workspaces, members/groups/invite links, workspace roles and custom project roles with action flags, including "own tasks only".                          |
| D7  | Personal workspaces are end-to-end encrypted and unreadable by anyone else, including the server owner/admin. Team workspaces are plaintext on the server for server-side features.      |
| D8  | Sharing from a personal workspace is an explicit copy/move of a selected project; remaining personal data stays private.                                                                 |
| D9  | Sync engine: Yjs + Hocuspocus, one Yjs document per entity, per-document authorization and read-only access; encrypted Yjs channel for personal E2EE.                                    |
| D10 | Tech stack: TypeScript monorepo, React + Vite PWA, Node/TS server, SQLite, TipTap, Docker Compose; no native apps in v1.                                                                 |
| D11 | Task model: subtasks to any depth, multiple checklists, rich description with history, tags, multiple assignees + responsible, one due date/time, recurrence, templates, attachments.    |
| D12 | Stickers are typed custom fields scoped to a workspace and enabled per board; types include text, number (sum), date, single/multi-select, checkbox, link, person. No time tracking.     |
| D13 | Automations are server-executed on accepted operations, including offline sync: auto-move/complete/archive, handoff rules, defaults/required stickers, on-drop rules.                    |
| D14 | Comments show author; activity history and undo are included. No chats, direct messages, group chats or video.                                                                           |
| D15 | Notifications are entirely opt-in and off by default: in-app and optional email/SMTP; web push later.                                                                                    |
| D16 | Notes are a rich markdown knowledge base attached to projects or standalone in a workspace, with `[[links]]` and backlinks, no folders.                                                  |
| D17 | Places are shared workspace locations (name/address/coordinates) with a map; tasks reference places; no geofences in v1.                                                                 |
| D18 | Calendar: built-in calendar of due tasks plus read-only ICS feeds in both directions; two-way Google Calendar sync later.                                                                |
| D19 | MCP: remote HTTP, read-only by default, opt-in writes with scoped tokens, audit and no outbound actions. Agent accounts and dev-project agent workflow are deferred.                     |
| D20 | Backups: remote-only to Google Drive in v1, encrypted with an admin-held backup passphrase, retention configurable, no permanent local storage. Restore plus client re-seed.             |
| D21 | License and commercial model: AGPL-3.0, free self-host unlimited users, paid managed Cloud with monthly team plans (single-tenant), no Pro add-on.                                       |
| D22 | UI reference: YouGile-inspired visuals with per-project/board wallpapers, glass panels, compact cards and chips; no copied brand assets; no Unsplash integration in v1.                  |
| D23 | Migration from OpenTodo is a one-off CLI, not a product feature.                                                                                                                         |
| D24 | Deferred: dev-project agent workspace (VibeKanban-like claim/lease), summary query columns, reports, Gantt, time tracking, SSO, guests, issue-tracker sync, webhooks, S3/WebDAV backups. |
| D25 | SQLite driver: built-in `node:sqlite` (DatabaseSync) instead of better-sqlite3; rationale below.                                                                                         |
| D26 | Auth: `crypto.scrypt` password hashing, opaque 32-byte tokens hashed with SHA-256 in DB, httpOnly SameSite=Lax session cookie (plus Bearer header), single-use invite links.             |
| D27 | Workspaces: auto Personal on register; owner manages settings/deletion and all roles, admin manages members (member role only), groups and invites; revocable invites; migration v3.     |

`node:sqlite` `DatabaseSync` requires Node 22+ (CI uses Node 22; unflagged since 22.13), ships
zero native dependencies, needs no `node-gyp`/prebuild or lockfile changes for `npm ci`, and
its types ship with `@types/node`. Trade-offs: marked experimental in Node 22 (API may change
in future Node versions) and no `.transaction()` helper, so migrations use explicit
`BEGIN IMMEDIATE`/`COMMIT`/`ROLLBACK` with a forward-only runner.

## D26: Authentication and invite links

- **Passwords**: `node:crypto` scrypt (N=16384, r=8, p=1, 64-byte key, 16-byte random salt),
  stored as `scrypt$N$r$p$salt$key`; verification uses `timingSafeEqual`. scrypt is built
  into Node (no native dependency or lockfile change) and is a memory-hard KDF.
- **Sessions**: opaque 32-byte random token (`base64url`). Only its SHA-256 hex hash is
  stored in `sessions.token_hash`; plaintext never reaches the database or logs. The token
  is delivered in an httpOnly, SameSite=Lax cookie (`kanset_session`, `Secure` when
  `NODE_ENV=production`, 30-day TTL) and is also accepted via `Authorization: Bearer`.
  Logout deletes the session row and clears the cookie.
- **Invite links**: same token/hash approach (`invites.token_hash` is UNIQUE); plaintext is
  returned only once to the creator. Migration v2 adds `used_at`/`used_by`; acceptance is
  transactional and marks the link used atomically, so it is single-use. Expiry is checked
  against `expires_at`. Only workspace `owner`/`admin` members of a `team` workspace may
  create invites (per `permissions-and-privacy.md`); personal workspaces cannot be invited
  into. Accepted invites insert a `workspace_members` row with the invite role
  (`member`/`admin`).

## D27: Workspaces, roles, groups and invite management

- Registration atomically creates the user's `personal` workspace (`kind=personal`,
  `owner_id` set to the user, plus an `owner` row in `workspace_members`).
- Workspace role matrix: `owner` manages settings/deletion and may assign any role;
  `admin` manages members, groups and invites but may only assign/manage `member` roles
  (no promotion, no editing/removing owners or other admins). The last `owner` cannot be
  demoted or removed; `workspaces.owner_id` is transferred transactionally to another
  owner when the current owner is demoted, removed or leaves.
- Personal workspaces reject member additions, groups and invites. Groups are team-only;
  `group_members` references `workspace_members (workspace_id, user_id)` with
  `ON DELETE CASCADE`, so removing a workspace member also removes their group
  memberships.
- Workspace invite routes reuse the existing hashed-token, single-use flow. Listing
  omits token material; plaintext tokens are returned only on creation. Revocation sets
  `invites.revoked_at` (migration v3), keeping history and making the link unusable
  (`invite_revoked`, 410).
- Migration v3 adds `groups`, `group_members` and `invites.revoked_at`.
