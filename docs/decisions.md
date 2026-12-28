# Decision Log

Short record of the product/architecture decisions agreed during discovery. The product
spec is normative; this log explains the reasoning.

| #   | Decision                                                                                                                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Build a focused YouGile-inspired clone rather than forking OpenTodo. Reuse OpenTodo's architecture ideas, not its code or AGPL codebase.                                                    |
| D2  | Local-first and offline-first are core requirements: full local copy, offline edits, merge via a ready-made CRDT (Yjs + Hocuspocus).                                                        |
| D3  | One board per project; no multiple boards. Columns are grouped by status or another field (dotpm-style board structure), with drag changing the grouped field.                              |
| D4  | Shared saved views can span a project, its sub-projects, selected projects or a workspace. Query-based summary columns are deferred.                                                        |
| D5  | Views: Kanban primary, table/list secondary, calendar, notes. No Gantt, timeline, dependencies or milestones.                                                                               |
| D6  | Workspaces: Personal plus team workspaces, members/groups/invite links, workspace roles and custom project roles with action flags, including "own tasks only".                             |
| D7  | Personal workspaces are end-to-end encrypted and unreadable by anyone else, including the server owner/admin. Team workspaces are plaintext on the server for server-side features.         |
| D8  | Sharing from a personal workspace is an explicit copy/move of a selected project; remaining personal data stays private.                                                                    |
| D9  | Sync engine: Yjs + Hocuspocus, one Yjs document per entity, per-document authorization and read-only access; encrypted Yjs channel for personal E2EE.                                       |
| D10 | Tech stack: TypeScript monorepo, React + Vite PWA, Node/TS server, SQLite, TipTap, Docker Compose; no native apps in v1.                                                                    |
| D11 | Task model: subtasks to any depth, multiple checklists, rich description with history, tags, multiple assignees + responsible, one due date/time, recurrence, templates, attachments.       |
| D12 | Stickers are typed custom fields scoped to a workspace and enabled per board; types include text, number (sum), date, single/multi-select, checkbox, link, person. No time tracking.        |
| D13 | Automations are server-executed on accepted operations, including offline sync: auto-move/complete/archive, handoff rules, defaults/required stickers, on-drop rules.                       |
| D14 | Comments show author; activity history and undo are included. No chats, direct messages, group chats or video.                                                                              |
| D15 | Notifications are entirely opt-in and off by default: in-app and optional email/SMTP; web push later.                                                                                       |
| D16 | Notes are a rich markdown knowledge base attached to projects or standalone in a workspace, with `[[links]]` and backlinks, no folders.                                                     |
| D17 | Places are shared workspace locations (name/address/coordinates) with a map; tasks reference places; no geofences in v1.                                                                    |
| D18 | Calendar: built-in calendar of due tasks plus read-only ICS feeds in both directions; two-way Google Calendar sync later.                                                                   |
| D19 | MCP: remote HTTP, read-only by default, opt-in writes with scoped tokens, audit and no outbound actions. Agent accounts and dev-project agent workflow are deferred.                        |
| D20 | Backups: remote-only to Google Drive in v1, encrypted with an admin-held backup passphrase, retention configurable, no permanent local storage. Restore plus client re-seed.                |
| D21 | License and commercial model: AGPL-3.0, free self-host unlimited users, paid managed Cloud with monthly team plans (single-tenant), no Pro add-on.                                          |
| D22 | UI reference: YouGile-inspired visuals with per-project/board wallpapers, glass panels, compact cards and chips; no copied brand assets; no Unsplash integration in v1.                     |
| D23 | Migration from OpenTodo is a one-off CLI, not a product feature.                                                                                                                            |
| D24 | Deferred: dev-project agent workspace (VibeKanban-like claim/lease), summary query columns, reports, Gantt, time tracking, SSO, guests, issue-tracker sync, webhooks, S3/WebDAV backups.    |
| D25 | SQLite driver: built-in `node:sqlite` (DatabaseSync) instead of better-sqlite3; rationale below.                                                                                            |
| D26 | Auth: `crypto.scrypt` password hashing, opaque 32-byte tokens hashed with SHA-256 in DB, httpOnly SameSite=Lax session cookie (plus Bearer header), single-use invite links.                |
| D27 | Workspaces: auto Personal on register; owner manages settings/deletion and all roles, admin manages members (member role only), groups and invites; revocable invites; migration v3.        |
| D28 | Projects: migration v4 (projects, project_roles, project_members); private by default; per-role permission resolver for own_only; built-in manager/member/viewer presets; migrate v4.       |
| D29 | Tasks: migration v5; lazy default columns; atomic PREFIX-N IDs; role and own_only checks.                                                                                                   |
| D30 | Views: migration v6 (saved_views, columns.hidden); subset multi-project view access; sub-project scope deferred; board move via updateTask; virtual My tasks.                               |
| D31 | Sync: Hocuspocus on `/sync` (HTTP upgrade), per-entity docs, ACL (workspace/project/task, note/view reserved), read-only viewers, own_only, live revocation, persistence hook.              |
| D32 | Phase 1.6b: SQLite Yjs store `yjs_documents` (v7), atomic `BEGIN IMMEDIATE` save+materialize, `SyncMaterializer` mappings and rebuild.                                                      |
| D33 | Phase 1.6c: client sync (`apps/web/src/sync`): Yjs/Hocuspocus provider, IndexedDB offline store, revocation/logout cleanup, status indicator and `/sync` WS proxy.                          |
| D34 | Phase 1.7: PWA shell (zero-dependency Vite SW plugin, hashed precache, `/api`/`/sync` bypass), `[data-theme]` themes, built-in wallpaper presets, basic calendar tab.                       |
| D35 | Phase 2.1: migration v8 custom fields (workspace definitions, per-project enablement/order/overrides, typed task values), Yjs `fieldSettings`/`fieldValues`, `field:<id>` grouping.         |
| D36 | Phase 2.3: migration v9 automation/transfer/on-drop/run storage, shared DTO/validators, REST CRUD, team-only ACL, idempotent run table for engine 2.4; watchers deferred.                   |
| D37 | Phase 2.4: deterministic/idempotent automation engine over REST and Yjs materialization, run listing endpoint, required-field enforcement, auto-archive sweep; rebuildAll skips automation. |
| D38 | Phase 2.6: migration v11 notes/note_links, shared note DTO/wiki parser, REST notes CRUD/search/permissions, `note:<id>` Yjs sync and two-pass backlinks; UI in 2.7.                         |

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

## D28: Project domain, roles and effective permissions

- **Schema (migration v4)**: `projects` stores workspace-scoped metadata (`prefix` unique
  per workspace, normalized uppercase), board settings (`board_default_group_field`,
  `board_done_column_id`) and archive timestamp. `project_roles` stores built-in presets
  (`preset` + `builtin=1`) and custom roles with the seven action flags plus `own_only`.
  `project_members` references exactly one of a workspace user or workspace group via
  composite FKs (`workspace_id` scoped), and references `project_roles` with
  `ON DELETE RESTRICT`.
- **Presets**: created transactionally per project. `manager` has all flags; `member` has
  `view_project`, `edit_tasks`, `comment`; `viewer` has `view_project`. All presets are
  `own_only=false`; preset rows are immutable (`role_immutable`, 403) and cannot be
  deleted. Project deletion explicitly removes members and roles first; a
  `BEFORE DELETE` trigger makes direct/cascade project deletion safe with `RESTRICT`.
- **Privacy**: projects are private by default; the creator receives a direct membership
  with the built-in `manager` preset. Workspace `owner`/`admin` see and manage all
  workspace projects. Other workspace members see only projects where they are direct or
  group members with a role granting `view_project`; invisible projects return
  `project_not_found` (404), never 403.
- **Action mapping**: project metadata/board settings/archive/restore require
  `manage_board`; member and role management plus project deletion require
  `manage_members`. Removing or demoting the last membership holding the built-in
  `manager` preset returns `last_manager` (409). Custom roles in use return
  `role_in_use` (409) on delete.
- **Effective permissions resolver**: `apps/server/src/projects/permissions.ts` resolves
  workspace owner/admin as an implicit all-flags role, then unions direct and group
  project memberships **per role**: `can(flag, isAssigned)` is true only if some effective
  role grants the flag and either is not `own_only` or the task is assigned to the user.
  This avoids OR-of-flags escalation such as `edit_tasks(own_only)` plus `viewer(all)`.
  `projectFlags` covers project-level actions (ignoring `own_only`), while
  `taskFlags.assigned` / `taskFlags.unassigned` expose the per-assignment matrix; the
  `GET /api/projects/:id/permissions` route serializes it for current user.
- **Routes**: workspace-scoped `GET/POST /api/workspaces/:workspaceId/projects`; project
  `GET/PATCH/DELETE /api/projects/:id`, `POST /api/projects/:id/archive`,
  `POST /api/projects/:id/restore`, `GET /api/projects/:id/permissions`; members under
  `/api/projects/:id/members` (`GET/POST`, `PATCH/DELETE /:memberId`); roles under
  `/api/projects/:id/roles` (`GET/POST`, `PATCH/DELETE /:roleId`). Project creation
  auto-derives a valid unique prefix when `prefix` is omitted; explicit invalid prefixes
  return `invalid_input` (400) and duplicates `prefix_taken` (409).
- **Deferred**: tasks/board/UI/Yjs integration; when tasks arrive, task endpoints should
  use `resolveProjectPermissions().can(flag, isAssigned)` (or the serialized `taskFlags`)
  and never combine flags across roles before checking `own_only`.

## D29: Task domain, board columns, tags, comments and activity

- **Schema (migration v5)**: `columns`, `tasks`, `task_assignees`, `checklists`,
  `checklist_items`, `tags`, `task_tags`, `comments` and `activity_events`. All
  workspace-owned rows use workspace-scoped project foreign keys where practical. Tasks
  reference their column with `ON DELETE SET NULL` and their parent with a self-reference;
  service validation enforces same-project columns and acyclic parents.
- **Default columns are lazy**: `ProjectService.createProject` is untouched, so existing
  project tests keep `boardSettings.doneColumnId = null`. The first columns/tasks access
  seeds `To do`, `In progress`, and `Done` (`is_done_column = 1`); if the project has no
  explicit done column yet, `board_done_column_id` is pointed at `Done`.
- **Human-readable IDs**: `project_task_counters(project_id, last_number)` is incremented
  with `INSERT OR IGNORE` + `UPDATE ... last_number + 1` inside the task creation
  `BEGIN IMMEDIATE` transaction. This serializes allocation per project instead of using
  a racy `MAX() + 1`, producing unique sequential `PREFIX-N` values (`KAN-1`, `KAN-2`).
- **Permissions and visibility**: every task lookup resolves project permissions and
  returns `task_not_found` (404) when the task is invisible, including when a role is
  `own_only` and the user is neither an assignee nor the responsible user. Creating a
  task auto-assigns its author when no assignees are supplied (and always keeps the
  author assigned for an `own_only` creator), so authors can immediately read their tasks.
  Editing uses `edit_tasks`, commenting uses `comment`, column CRUD/reorder uses
  `manage_board`, and hard deletion requires `manage_board`; soft deletion archives.
- **Task routes**: `/api/projects/:projectId/columns` (CRUD, `POST /reorder`; delete
  transfers tasks to `moveTo` or the first remaining column), `/api/projects/:projectId/tasks`
  (list filters: `status`/`columnId`, `assignee`/`assigneeId`, `tag`/`tagId`,
  `parent`/`parentId`, `archived`/`includeArchived`, `limit`, `offset`), `/api/tasks/:id`
  (GET/PATCH/DELETE with `?hard=true` for permanent delete), plus task actions
  `/complete`, `/uncomplete`, `/archive`, `/unarchive`. Nested resources live under
  `/api/tasks/:id/checklists`, `/api/tasks/:id/comments`, and `/api/tasks/:id/activity`
  (`/history` alias). Workspace tags live under `/api/workspaces/:workspaceId/tags`.
- **Completion helper**: completing sets `completed_at` and moves the task to the done
  column when one exists; uncompleting clears `completed_at` and moves out of a done
  column when a non-done column exists. This is a direct service behavior, not the
  configurable automation system.
- **Checklists, comments and history**: checklist DTOs include items and
  `progress: { completed, total }`; comments store mentions as a JSON string array and
  track `edited_at`; task create/field changes/completion/archive/checklist/comment
  events are persisted with actor and field changes and exposed via the task activity
  endpoint. Hard-deleting a task sets `activity_events.task_id` to NULL through the FK.

## D30: Board/table views, saved views and My tasks

- **Schema (migration v6)**: adds `columns.hidden` (default `0`) and `saved_views`
  (`id`, `workspace_id`, `scope_kind`, `scope_project_ids` JSON, `kind`, `name`,
  `grouping_field`, `filters` JSON, `sort` JSON, `hidden_columns` JSON, `column_order`
  JSON, `pinned`, `created_by`, `created_at`, `updated_at`), with `CHECK` constraints for
  `scope_kind IN ('project', 'selected_projects', 'workspace')`,
  `kind IN ('board', 'table', 'calendar')` and `pinned IN (0, 1)`. `scope_project_ids`
  is stored as JSON without a join table/FK so stale/deleted IDs are simply filtered out
  against accessible projects on read.
- **Team-only restriction**: views, board grouping/move, cross-project lists and
  `My tasks` operate only on `team` workspaces; personal E2EE workspaces return
  `workspace_not_team` (400) for members and 404 for non-members.
- **Sub-project hierarchy scope deferred**: the spec mentions saved view scope covering
  a project and its sub-projects, but project hierarchy is not modeled in SQLite yet.
  Only `project`, `selected_projects` and `workspace` scopes are implemented in v1.5b;
  sub-project scope is deferred until project trees exist.
- **Multi-project saved view privacy (Subset model)**:
  - **Read** (`GET /api/views/:id`, `GET /api/views/:id/tasks`, workspace/project lists):
    a `workspace` view is visible to all workspace members; a `project` or
    `selected_projects` view is visible when the caller can view at least one project in
    `scope_project_ids`. Returned DTOs strip inaccessible project IDs from both
    `scopeProjectIds` and `filters.projectIds`. In `getViewTasks`, effective task scope
    intersects `scopeProjectIds` with the raw stored `filters.projectIds` so stripping an
    inaccessible filter ID never widens the query.
  - **Create / update / delete**: creating a project/selected-projects view or setting
    `filters.projectIds` requires view access to every referenced project. Updating or
    deleting is allowed for workspace `owner`/`admin`, the creator while retaining view
    access to every project in scope (or any creator for `workspace` scope), or a user
    holding `manage_board` on every project in scope.
- **Board grouping and move**: `GET /api/projects/:projectId/board` reuses
  `projects.board_default_group_field` and `board_done_column_id`. `status` groups by
  persisted `columns` (including `color`, `position`, `isDone`, `hidden`); `priority`,
  `assignee`, `tag` and `responsible` produce dynamic value groups including a `none`
  group. `POST /api/projects/:projectId/board/move` delegates to `TaskService.updateTask`
  so role/`own_only` checks (including preventing an `own_only` editor from unassigning
  themselves), activity history and atomic rollback apply uniformly. For multi-value
  fields (`assignee`, `tag`), passing `from` (or `mode: "swap"`) swaps `from → to`;
  omitting `from` (or passing `mode: "replace"`) replaces the list.
- **Table view and My tasks**: `GET /api/projects/:projectId/tasks`,
  `GET /api/workspaces/:workspaceId/tasks`, `GET /api/views/:id/tasks`,
  `GET /api/me/tasks` and `GET /api/views/my-tasks` share the same filter/sort/pagination
  pipeline (`status`/`columnId`, `priority`, `assignee`, `responsible` including `none`,
  `tag`, `parent`/`root`, `archived`/`includeArchived`, `dueFrom`/`dueTo`, `search`/`q`,
  `projectIds`; sort by `position`, `createdAt`, `updatedAt`, `dueDate` with nulls last,
  `priority`, `title`). Effective `view_project` / `own_only` visibility is enforced per
  project before filtering, sorting and pagination. `My tasks` always restricts to tasks
  where the current user is an assignee or responsible across accessible team projects
  (optionally scoped by `workspaceId`), then applies requested filters (including
  `assignee` and `responsible`).
- **Routes**: `/api/projects/:projectId/board` (+ `/move`),
  `/api/projects/:projectId/views`, `/api/workspaces/:workspaceId/views`,
  `/api/workspaces/:workspaceId/tasks`, `/api/views/:id` (+ `/tasks`), `/api/me/tasks` and
  `/api/views/my-tasks` (registered before `/api/views/:id`).

## D31: Sync gateway — Hocuspocus, per-document ACL and revocation

- **Transport**: `@hocuspocus/server` (`Hocuspocus`) with `ws` `WebSocketServer({ noServer: true })`
  is embedded in the existing Node HTTP server; upgrades on `/sync` are handed to the gateway,
  while the Hono REST API and `createApp` tests remain port-free. `SyncGateway` owns a
  `handleUpgrade` method and an async `destroy`, so tests can attach it to an HTTP server on an
  ephemeral port.
- **Document names**: one Yjs document per entity with prefix routing:
  `workspace:<id>`, `project:<id>`, `task:<id>`, and reserved `note:<id>`/`view:<id>`.
  Invalid prefixes, missing entities and inaccessible documents all fail with the same
  `document_not_found` reason so private IDs are not disclosed. `note:` and `view:` are reserved
  and denied with `document_not_found` in 1.6a (`note:` until the notes store exists; `view:`
  until per-user scope/filter redaction exists — REST saved views continue to work via
  `/api/.../views`).
- **Authentication**: the WebSocket session is authenticated in `onAuthenticate` through
  `AuthService.getUserBySessionToken`, reusing the opaque session cookie/Bearer scheme.
  The gateway prefers the Hocuspocus auth payload or `Authorization`/Cookie headers,
  does not parse tokens from its own query handling, and never logs tokens. Invalid or
  expired sessions fail with `unauthorized`.
- **ACL**: `workspace:<id>` requires workspace membership and allows writes only for workspace
  `owner` (`admin` and `member` get `readOnly = true`); `project:<id>` requires
  project view permission (direct, group, or workspace owner/admin) and write requires
  `!ownOnly && (can("edit_tasks", false) || canProject("manage_board"))` (so `own_only` stays
  read-only on the project document even when combined with `manage_board`); `task:<id>` resolves
  the task's project and checks `can(flag, isAssigned)` where `isAssigned` is assignee or
  responsible. Archived projects (`archived_at IS NOT NULL`) are excluded from `project:` and
  `task:` visibility/permissions. Under `own_only`, a task document
  is visible/writable only when that assignment test passes. Viewer/read-only roles get
  `connectionConfig.readOnly = true` in `onAuthenticate` (and `connection.readOnly = true` on
  live downgrade), so Hocuspocus rejects writes from that connection.
- **Personal/E2EE**: any document in a `personal` workspace is refused with
  `workspace_not_team` for members (and hidden for non-members); the encrypted channel
  arrives in Phase 3.
- **Live revocation**: services share a `ConnectionRegistry`/`SyncAccessRevoker` passed
  through `createApp`. Active connections are registered idempotently on first authorization
  in `beforeHandleMessage` (for Hocuspocus 3.4.4 queued messages emitted before `connected`)
  or in `connected`, using `context.syncConnectionId` returned from `onAuthenticate`, and
  cleaned up in `onDisconnect`; session expiry timers close passive connections at `expires_at`.
  Workspace membership/role changes, group changes, project membership/role edits, role
  flag/`own_only` edits, project archive/delete, view scope/delete (hook retained while `view:`
  stays reserved) and workspace removal close
  only the affected user/document connections. `beforeHandleMessage` re-checks ACL on every
  incoming message as a safety net and downgrades or closes stale read-only/own-only connections.
- **Persistence**: `SyncPersistence` with an in-memory implementation is wired through
  Hocuspocus `onLoadDocument`/`onStoreDocument` as the extension point for Phase 1.6b
  materializer/SQLite read models. No SQLite Yjs store, materializer, client IndexedDB,
  E2EE relay or UI is added in this phase.

## D32: SQLite Yjs store, read-model materializer and rebuild

- **Storage (migration v7)**: table `yjs_documents` with columns
  `document_name TEXT PRIMARY KEY`, `state BLOB NOT NULL`,
  `version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)`, `checksum TEXT NOT NULL`,
  `updated_at TEXT NOT NULL`, plus an index on `updated_at`. `state` is the full Yjs state
  (`Y.encodeStateAsUpdate(document)`), `checksum` is SHA-256 hex of the BLOB, `version`
  increments on every save. `SqliteSyncPersistence` is the default gateway persistence;
  `InMemorySyncPersistence` remains available through the `persistence` option. Loading a
  missing row, a checksum mismatch, a non-BLOB/empty value or invalid Yjs bytes returns
  `null`/is ignored instead of crashing document load. `clear()` removes one or all rows.
- **Atomic save and materialize**: `SqliteSyncPersistence.saveWithCallback` executes the
  `yjs_documents` upsert and the materializer on the same `DatabaseSync` connection inside
  one manual `BEGIN IMMEDIATE`/`COMMIT` transaction (D25); a materialization failure rolls
  back the saved state. The gateway persists on Hocuspocus `onStoreDocument` (default
  `debounce=2000ms`, configurable via `debounce`/`maxDebounce`) and flushes pending dirty
  documents in `destroy()`, so a new gateway instance on the same database reloads state.
  Dirty tracking uses the authenticated writer context (`onChange`): read-only, unauthorized
  and reserved `view:` connections never persist or materialize; the current ACL is
  re-checked before saving. `view:` stays closed in WS ACL and is materialized only by the
  materializer/rebuild API.
- **Canonical Yjs document shapes** (camelCase map keys matching DTO/table fields):
  - `workspace:<id>`: `meta` map with `name`, `color`, `icon`. Only existing **team**
    workspaces are updated; owner/members/groups/invites are never touched.
  - `project:<id>`: `meta` map with `name`, `color`, `icon`, `prefix`,
    `description`, `background`, `archivedAt` (or `archived`),
    `workspaceId`/`boardDefaultGroupField`/`boardDoneColumnId` (for creation/fallbacks); optional
    `board` map with `defaultGroupField`, `doneColumnId`; `columns` Y.Array of maps with `id`,
    `name`, `color`, `position`, `isDoneColumn`, `hidden`; `roles` Y.Array of maps with `id`,
    `name`, `preset` (`manager|member|viewer` or `null`), `flags` (the snake_case permission flags)
    and `ownOnly`; `fieldSettings` Y.Array of maps with `fieldId`, `position`, `visible`,
    `label`, `color`, `icon`, `required`, `showOnCard`. When a shared type is absent its SQLite
    rows are left untouched; when present, its collection is upserted and extra child rows are
    removed (columns by project; custom unreferenced roles only — referenced/builtin roles,
    members and auth rows are preserved so `ON DELETE RESTRICT` and ACL reads stay intact).
    Unknown/foreign/archived `fieldId` entries in `fieldSettings` are skipped (D35).
  - `task:<id>`: `fields` map with `title`, `description`, `columnId` (or `status`),
    `priority`, `dueDate`, `dueTime`, `completedAt`, `archivedAt` (or `archived`),
    `responsible`/`responsibleUserId`, `parentId`, `position` (plus `projectId`, `humanId`,
    `createdBy`, `createdAt` to recreate a missing row); optional `assignees` Y.Array of user
    ids; `tagIds` (or `tags`) Y.Array of tag ids; `checklists` Y.Array of maps with `id`,
    `title`, `position`, nested `items` array/Y.Array of `id`, `title`, `done`, `position`;
    `comments` Y.Array of maps with `id`, `authorId`, `body`, `mentions`, `createdAt`,
    `editedAt`; `fieldValues` Y.Map of `fieldId → typed value` (D35). Base fields upsert `tasks`;
    present child arrays replace/sync `task_assignees`, `task_tags`, `checklists`,
    `checklist_items`, `comments`, `task_field_values` idempotently. Unknown
    user/tag/column/parent/field references or invalid typed values are skipped instead of
    violating FKs or corrupting values.
  - `view:<id>`: `meta` map with `workspaceId`, `scopeKind`, `scopeProjectIds`, `kind`,
    `name`, `groupingField`, `filters`, `sort`, `hiddenColumns`, `columnOrder`, `pinned`,
    `createdBy`. Upserts `saved_views` (team workspace only) with JSON-encoded list/object
    columns.
  - `note:<id>` is not materialized in this phase.
- **Materializer/rebuild API**: `apps/server/src/sync/materializer.ts` exports
  `SyncMaterializer` (also available as `gateway.materializer`) plus `materializeDocument`,
  `rebuildDocument` and `rebuildAll`; gateway exposes `rebuildDocument`/`rebuildAll`.
  `rebuildAll` replays stored `yjs_documents` in `workspace → project → task → view` order
  (per-document savepoint), overwriting derived fields and syncing children idempotently
  without deleting workspaces/projects or auth tables; corrupt/invalid documents are
  reported in `skipped` and do not abort the rest. `rebuildDocument` replays one stored
  document; `materializeDocument` applies an explicit Y.Doc/update (transactional).

## D33: Client sync layer — Hocuspocus provider, IndexedDB and offline-first UI integration

- **Module layout**: `apps/web/src/sync/documents.ts` builds canonical entity document
  names (`workspace:<id>`, `project:<id>`, `task:<id>`, `view:<id>`);
  `apps/web/src/sync/store.ts` implements the local store; `apps/web/src/sync/client.ts`
  owns per-document providers, persistence, status and cleanup.
- **Transport**: each open document gets its own `HocuspocusProviderWebsocket` +
  `@hocuspocus/provider` connection to the server gateway `/sync` (one WebSocket per
  document). The token is supplied through the provider `token` option payload and the
  httpOnly session cookie remains the fallback when no token is available (e.g. after a
  page reload). Separate sockets allow targeted document teardown on revocation instead of
  dropping unrelated documents. Provider backoff is configured with exponential delay,
  jitter and retries; browser `online`/`offline` events disconnect and reconnect the
  sockets explicitly.
- **Local persistence**: a small native IndexedDB adapter is used instead of
  `y-indexeddb` so all documents share one database (`kanset-sync-documents`, object store
  `documents`) that holds the latest full Yjs state (`ArrayBuffer`) per accessible team
  document. Document updates (local offline edits and accepted remote updates) are queued
  in order and saved; opening a document applies its stored state before connecting, so
  offline edits survive reloads and are sent to the gateway on reconnect. Yjs handles
  merging naturally; no custom offline operation queue is maintained.
- **Revocation and logout**: authentication failures (`unauthorized`,
  `document_not_found`, `workspace_not_team`, `forbidden`, `auth_failed`), server close
  code `4403` / close reasons such as `access_revoked`, and explicit document close tear
  down the provider/doc; revocations and auth denials delete that document from IndexedDB.
  Logout (`SyncClient.signOut` / clearing local data) closes all documents and clears the
  entire IndexedDB store. Corrupt local updates are discarded instead of blocking open.
- **UI integration (minimal)**: `App` creates the sync client after authentication, stops
  it when the user becomes unauthenticated, calls `signOut` on logout, and opens
  `project:<id>` while a team project is selected (no board rewrite to Yjs; REST views
  continue to work). `Sidebar` shows an accessible status pill (`Офлайн`,
  `Подключение…`, `Онлайн`, `Синхронизация…`) driven by `SyncStatus`
  (`offline | connecting | connected | syncing`).
- **Dev proxy**: `vite.config.ts` proxies `/sync` to `ws://localhost:3000` with
  `ws: true` and default `changeOrigin: false`, preserving `Origin === Host` so cookie
  authentication passes the gateway same-host check.
- **Tests**: Vitest tests in `apps/web/src/sync/sync.test.ts` use `fake-indexeddb` and an
  ephemeral mock Hocuspocus WebSocket server to cover IndexedDB restart persistence,
  two-client offline merge/reconnect, online/offline status transitions, denial/revocation
  cleanup and logout cleanup. Server-side REST and gateway behavior remain unchanged; no
  document-list endpoint was added because the minimal UI opens the selected project
  document directly.

## D34: PWA shell, themes, wallpapers and basic calendar tab

- **Service worker**: a small Vite plugin in `apps/web/vite.config.ts` runs on build only and
  emits `dist/sw.js` from the emitted bundle plus the static `public/` assets
  (`manifest.webmanifest`, favicon, PNG icons). Precache entries are content-hashed into the
  cache name, static assets are served cache-first, navigation requests fall back to the
  cached `/index.html`, and `/api*`, `/sync*`, non-GET and cross-origin requests bypass the
  service worker entirely. This avoids `vite-plugin-pwa` dependency risk with Vite 8 and
  keeps `package-lock.json` unchanged. Registration happens in `main.tsx` only in production
  builds.
- **Manifest and icons**: `display: standalone`, full name/description/scope/start_url,
  theme/background colors, and PNG icons 192x192, 512x512 plus a maskable 512x512 icon
  generated locally (no uploads, no external services).
- **Themes**: `data-theme="dark" | "light"` on `<html>` drives CSS variables; the
  `prefers-color-scheme` media blocks were replaced by `[data-theme="light"]`. Preference is
  stored in `localStorage` (`kanset.theme`) with `light`/`dark`/`system` options; `system`
  subscribes to the media query, and `meta[name="theme-color"]` is updated with the theme.
- **Wallpapers**: built-in gradient presets are referenced by ID in the existing
  `projects.background` field through `PATCH /api/projects/:id` (`updateProject`, requires
  `manage_board`). No file uploads and no Unsplash. The local "hide wallpapers" toggle is
  persisted in `localStorage` (`kanset.hideWallpaper`); glass panels render over the chosen
  background with `backdrop-filter`.
- **Calendar tab**: a third `calendar` tab next to `board`/`table` renders a month grid
  grouped by `dueDate` with `dueTime` ordering, month navigation and "today", plus an
  unscheduled tasks list; tasks open in the existing `TaskPanel`. It uses the active project
  or a saved calendar view's tasks. Saved calendar creation and ICS feeds are deferred to
  Phase 2.
- **Accessibility and layout**: tabs use `tablist`/`tab`/`tabpanel` with arrow-key navigation;
  dialogs close on Escape; mobile sidebar becomes an off-canvas drawer with a backdrop and
  accessible toggle; `TaskPanel` remains a full-width sheet on narrow screens.

## D35: Phase 2.1 — Custom fields (stickers), board settings, task values and grouping

- **Schema (migration v8)**: `sticker_definitions` (`id`, `workspace_id` FK cascade, `name`
  unique per workspace case-insensitively, `type` CHECK in
  `text|number|date|select|multi_select|checkbox|link|person`, `options` JSON for
  `{id,label,color,icon}`, `created_by`, timestamps, `archived_at`);
  `project_field_settings` (`workspace_id`, `project_id`, `field_id` PK pair, `position`,
  `visible`, `label`/`color`/`icon` overrides, `required`, `show_on_card`, cascades via
  workspace-scoped composite FKs to `projects` and `sticker_definitions`); `task_field_values`
  (`workspace_id`, `task_id` FK cascade, `field_id` workspace-scoped FK cascade, `value` JSON,
  `updated_at`, PK `(task_id, field_id)`). All three are `team`-only in the REST/service layer
  (`workspace_not_team` for members, 404 for non-members).
- **Shared validation**: `packages/shared/src/fields.ts` exports DTOs, `FIELD_TYPES` and
  validators for definitions/options, typed values (`select` one option, `multi_select`
  unique option array, `number` finite, `date` strict calendar ISO date/date-time without
  `Date.parse`, `checkbox` boolean, `link` http(s) URL, `person` id string, `text` trimmed
  with length limit), project setting inputs and task value maps. `views.ts` accepts
  `field:<fieldId>` in `validateBoardGroupField` as an additional `BoardGroupingField` while
  keeping `BoardGroupField` literals intact for existing consumers. Minimal `apps/web` edits
  (`BoardView.tsx` prop type and `view-utils.ts` parameter types plus
  `isCustomFieldGroupField` union-narrowing guards) are a **forced compatibility minimum** for
  `BoardDto.groupBy: BoardGroupingField`: `buildBoardMoveRequest` returns `null` instead of
  issuing a wrong PATCH, and `buildBoardHiddenColumnOptions` lists only active-board groups for
  custom fields. This is type-only/defensive compatibility, not sticker UI; the full
  custom-field board UI is deferred to Phase 2.2.
- **REST routes**: `GET/POST /api/workspaces/:workspaceId/fields` (**all** workspace members
  read; `owner`/`admin` create; personal rejected), `PATCH/DELETE /api/fields/:id`
  (`owner`/`admin`; archive via `archived`, updating `options` cleans/normalizes affected
  `task_field_values` in the same transaction and syncs affected task snapshots, delete
  cascades settings/values),
  `GET/PUT/PATCH /api/projects/:projectId/fields` (`view_project` reads settings filtered to
  same-workspace non-archived fields; `canProject("manage_fields")` enables/reorders/patches
  overrides, `visible`, `required`, `showOnCard`, rejecting unknown/foreign/archived
  fields), `GET/PUT/PATCH /api/tasks/:taskId/fields` (visibility follows the task/`own_only`
  rule; writes require `can("edit_tasks", isAssigned)`; only enabled, non-archived fields of
  the task's workspace are accepted with type/options/workspace-member validation; reads
  validate stored values with the same rules as Yjs/rebuild; `null` clears; PUT replaces,
  PATCH merges). Task and field deletions cascade.
- **Board grouping**: `GET /api/projects/:projectId/board` accepts
  `groupBy=field:<fieldId>` for fields enabled on the board (and project default grouping),
  and `BoardDto.groupBy` uses `BoardGroupingField` directly without casts.
  `select`/`multi_select` produce option groups (with option label/color) plus `none`;
  other types group by stringified values with `none` for missing values; `person` values
  are resolved against current workspace membership so removed members move to `none`. Raw
  option IDs or values equal to `none` or starting with `value:` are escaped with a `value:`
  prefix so group keys never collide with the empty `none` group.
  Disabled/unknown custom fields return 400 `invalid_input`; existing `status`, `priority`,
  `assignee`, `tag`, `responsible` groupings and `own_only`/visibility behavior are unchanged.
- **Yjs materialization and ACL**: `project:<id>` adds a `fieldSettings` Y.Array (maps with
  `fieldId`, `position`, `visible`, overrides, `required`, `showOnCard`); `task:<id>` adds a
  `fieldValues` Y.Map (`fieldId → typed value`). Hydration mirrors read-model rows into
  documents, REST writes call `syncDocumentFromReadModel`, `mergeRestChangesIntoDoc` restores
  unseen REST edits, `normalizeProjectFieldSettings` sanitizes `project:<id>` `fieldSettings`
  before persisting (removing malformed/unknown/foreign/archived/duplicate entries and
  reverting invalid entries to the saved valid project setting, matching REST validation so
  `rebuildAll` matches live materialization), `normalizeTaskFieldValues` sanitizes `task:<id>`
  `fieldValues` before persisting (removing unknown/foreign/archived/disabled/null entries and
  reverting invalid values to the saved valid value so `rebuildAll` matches live
  materialization), and `applyProject`/`applyTask` materialize into
  `project_field_settings`/`task_field_values` (validating `fieldSettings` via
  `validateProjectFieldSettingInput` so `label`/`color`/`icon` limits and normalization match
  REST while skipping invalid entries without deleting valid rows, skipping unknown, foreign,
  archived or invalid field/value pairs, and respecting `project_field_settings` enablement). `rebuildAll`
  replays these shapes. ACL resolves `manage_fields` on project documents:
  `canManageFields` lets a role without `manage_board` write only `fieldSettings`;
  `beforeHandleMessage` rejects field snapshot changes without `manage_fields` (and still
  rejects column/role changes without `manage_board`/`manage_members`). `fieldValues` are
  gated by existing task-document `edit_tasks`/`own_only` ACL. Personal workspaces are not
  materialized.

## D36: Phase 2.3 — Automation settings, transfer/on-drop rules and run storage

- **Scope**: storage, validation and CRUD only. Engine execution is Phase 2.4 and web UI is
  Phase 2.5; no Yjs materializer changes. Automations remain server-executed, deterministic
  and idempotent, with no general visual rule builder: only the fixed settings/rules below.
- **Schema (migration v9)**:
  - Adds `idx_columns_workspace_project_id` (`UNIQUE` on
    `columns(workspace_id, project_id, id)`) so workspace-scoped column references work.
  - `board_automation_settings` (`workspace_id`, `project_id` PK, flags
    `auto_move_on_complete`, `auto_complete_on_drop_to_done`, `auto_archive_completed`,
    `auto_archive_delay_days` 0..3650, `on_create_assignee_mode` `none|author|specific`,
    `on_create_assignee_user_id`, timestamps; project FK cascade). Child tables
    `board_automation_default_fields` and `board_automation_required_fields` (`workspace_id`,
    `project_id`, `field_id`, `position`) reference both workspace-scoped
    `sticker_definitions` and `project_field_settings(project_id, field_id)` with
    `ON DELETE CASCADE`, so fields must be enabled on the board and non-archived.
  - `transfer_rules` (`id`, source `workspace_id`/`project_id`, `target_project_id`,
    `target_column_id`, timestamps; `UNIQUE(workspace_id, project_id, id)`). Source columns
    live in `transfer_rule_source_columns` (`rule_id`, `workspace_id`, `project_id`,
    `column_id`, `position`); target project/column use workspace-scoped FKs (deleting the
    target column deletes the rule). `transfer_rule_add_assignees` and
    `transfer_rule_remove_assignees` reference `workspace_members` with cascade;
    `transfer_rule_field_values` stores `field_id` + JSON `value` (a `null` value clears the
    sticker) with `project_id` referencing the source rule's `project_id` and
    workspace-scoped field cascade (field enablement is validated against
    `target_project_id`).
  - `on_drop_rules` (`id`, `workspace_id`, `project_id`, drop `column_id`, nullable
    `set_column_id`, `due_date`, `due_time`, `assignee_user_id`, timestamps;
    `UNIQUE(project_id, column_id)` allows one rule per column; `UNIQUE(workspace_id,
project_id, id)`). `set_column_id` is `ON DELETE SET NULL` and `BEFORE INSERT`/`BEFORE UPDATE`
    triggers constrain non-null values to the rule's `(workspace_id, project_id)`; drop-column
    deletion deletes the rule. `on_drop_rule_field_values` stores field values with workspace-scoped
    field cascade.
  - `automation_runs` (`id`, `workspace_id`, `project_id`, `idempotency_key` UNIQUE,
    `rule_kind` `board_settings|transfer_rule|on_drop_rule`, `rule_id`, `task_id`,
    `actor_id`, `status` `applied|skipped|failed`, `result` JSON, `created_at`) is prepared
    for the 2.4 engine. `task_id` and `actor_id` are `ON DELETE SET NULL`, and
    `BEFORE INSERT`/`BEFORE UPDATE` triggers constrain non-null `task_id` values to the
    run's `(workspace_id, project_id)`; project deletion cascades. No phase 2.3 endpoint
    writes runs.
- **Defaults**: `DEFAULT_BOARD_AUTOMATION_SETTINGS` keeps existing D29 behavior:
  `autoMoveOnComplete=true` (complete moves to the project's done column),
  `autoCompleteOnDropToDone=false`, `autoArchiveCompleted=false`,
  `autoArchiveDelayDays=0`, empty default/required field lists, `onCreateAssigneeMode="none"`,
  `onCreateAssigneeUserId=null`. Done-column resolution reuses
  `projects.board_done_column_id` / `is_done_column`, not a separate automation column. GET
  lazily creates the settings row with these defaults; PUT replaces omitted fields with
  defaults; PATCH merges current values. Switching `onCreateAssigneeMode` away from
  `specific` clears `onCreateAssigneeUserId`; `specific` requires a current workspace
  member and other modes require `null`. PATCH replaces provided lists/maps wholesale.
- **REST contract** (all under team project path; JSON request bodies are the DTO input
  objects; responses wrap as shown):
  - `GET/PUT/PATCH /api/projects/:projectId/automations/settings` →
    `{ settings: BoardAutomationSettingsDto }`.
  - `GET /api/projects/:projectId/automations/transfer-rules` → `{ rules: TransferRuleDto[] }`;
    `POST` → 201 `{ rule }`; `PATCH/DELETE /:ruleId` → 200 `{ rule }` / `{ ok: true }`.
    Body: `sourceColumnIds`, `targetProjectId`, `targetColumnId`, optional
    `addAssigneeIds`, `removeAssigneeIds`, `fieldValues`.
  - `GET /api/projects/:projectId/automations/on-drop-rules` → `{ rules: OnDropRuleDto[] }`;
    `POST` → 201 `{ rule }`; `PATCH/DELETE /:ruleId` → 200 `{ rule }` / `{ ok: true }`.
    Body: `columnId`, optional nullable `setColumnId`, `dueDate`, `dueTime`,
    `assigneeUserId`, `fieldValues`. On-drop requires at least one action.
  - Rules are returned ordered by `created_at ASC, id ASC`; source columns preserve input
    order; assignee lists are ordered by user id; field value maps are keyed by field id.
  - Separate transfer/on-drop routes were chosen over a single `/rules?kind=` endpoint for
    stronger DTO types.
- **Permissions and errors**: reading settings and rule lists requires `view_project`;
  every mutation requires `canProject("manage_automations")` (so `own_only` does not block
  project-level automation management, while a role without `view_project` is hidden).
  Workspace `owner`/`admin` resolve as all flags; built-in `manager` has
  `manage_automations`; `member`/`viewer` do not. Invisible or foreign projects/rules
  return `project_not_found` (404) / `rule_not_found` (404); personal workspaces return
  `workspace_not_team` (400) for members and 404 for non-members; missing permission returns
  `forbidden` (403); duplicate on-drop column returns `rule_conflict` (409); validation
  failures return `invalid_input` (400).
- **Validation and limits**: shared `packages/shared/src/automations.ts` exposes DTOs,
  enum constants, `DEFAULT_BOARD_AUTOMATION_SETTINGS`, and validators for settings, rules
  and patches (unknown keys rejected, ids trimmed/validated, lists unique and capped at 100
  entries, field value maps capped at 100 entries, delay 0..3650, combined rule cap 100 per
  project across transfer and on-drop rules, 100-char ids). Server service checks same-workspace
  references: source/transfer target
  columns belong to their project, target project is in the same workspace and visible to
  the caller via `view_project`; assignees are workspace members; settings/on-drop fields
  are enabled on the project board and transfer fields on the target board, all
  non-archived; typed values use `validateFieldValue`/`validateFieldOptions` (select option
  membership, multi-select uniqueness, number/date/checkbox/link/text rules) and `person`
  values must be workspace members; due date/time use shared `validateDueDate`/
  `validateDueTime` and a time requires a date; transfer add/remove assignee sets cannot
  overlap; on-drop duplicate columns conflict. Referenced ids from another workspace,
  archived/disabled fields, invalid options/values, non-member assignees and cross-project
  columns fail with 400. PATCH validates the merged result before writing.
- **Cascades**: project deletion removes settings, child lists, transfer/on-drop rules,
  child rows and runs; field deletion removes field references/values/settings lists and
  deletes an on-drop rule if that field was its last action; deleting a source column removes
  its source-row reference and deletes a transfer rule if that column was its last source,
  deleting a transfer target column deletes the rule, deleting an on-drop drop column deletes
  the rule, and deleting `set_column_id` clears it to NULL or deletes the rule if it was the
  last action; settings and on-drop assignees reference `workspace_members` and enforce the
  `on_create_assignee_mode` invariant (`specific` requires non-null user, `none`/`author`
  require null). Removing a workspace member or deleting a user removes transfer assignee
  rows, resets `board_automation_settings` from `specific` to `none`/NULL, and clears
  `on_drop_rules.assignee_user_id` or deletes the rule if it was the last action.
  `BEFORE DELETE` triggers run on parent tables (`columns`, `sticker_definitions`,
  `project_field_settings`, `workspace_members`, `users`) so `PATCH` replacements of child
  rows are unaffected. Disabling a field on a board (`DELETE` from `project_field_settings`
  via `PUT /api/projects/:projectId/fields`) removes target-scoped transfer field values and
  source-board on-drop field values (deleting an on-drop rule if that field was its last
  action) while cascading board default/required settings; archiving a field
  (`AFTER UPDATE OF archived_at` on `sticker_definitions`) cleans default/required lists,
  transfer field values, and on-drop field values (deleting empty on-drop rules).
  `PUT /api/projects/:projectId/fields` upserts retained `project_field_settings` rows and
  deletes only removed ones, so replacing board fields preserves default/required automation
  references for kept fields and cascades away only removed fields.
- **Watchers deferred**: the product has no watchers model yet, so v9 adds no watchers
  table or column and the shared/service layer rejects `watchers` as an unknown input key.
  If watchers arrive with notifications, they can be added as a workspace-scoped child
  table without changing rule storage; 2.4 ignores watchers.
- **Execution boundary**: user references store workspace user ids; the 2.4 engine decides
  whether each action maps to `responsible_user_id`, `task_assignees` or field values
  consistently with D29/task services, and writes one `automation_runs` row per accepted
  automated effect keyed by `idempotency_key`. This phase intentionally does not execute
  settings/rules on task completion, drop, create, transfer, archive or any other operation.

## D37: Phase 2.4 — Automation execution engine, handoff rules and idempotency

- **Engine boundary (option A)**: `apps/server/src/automations/engine.ts` executes
  synchronously inside the same SQLite transaction as the accepted live mutation:
  `TaskService` hooks (create/update/complete/uncomplete and board move via updateTask),
  `SyncMaterializer.applyTask` (including gateway live saves and offline document
  acceptance) and `FieldsService` required-checking. `rebuildAll` and `rebuildDocument`
  call `applyDocument` with `skipAutomations: true`, so replaying stored Yjs documents only
  rebuilds read models and never repeats automation effects or consumes a new `human_id`.
  Forward-only migration v10 adds immutable `task_ref_id` to both `automation_runs` and
  `activity_events` (backfilled from `task_id`, populated on insert by trigger and
  services/engine, never cleared by `ON DELETE SET NULL`, indexed), so run history,
  `taskId` filtering, `own_only` checks, task activity/history endpoints and deduplication
  survive task clears and `rebuildAll` (which also re-links `activity_events.task_id` when
  re-creating a task row). Migration v10 also adds `task_idempotency_keys`
  (`workspace_id`, `task_id`, `action` in `update|complete|uncomplete`, `idempotency_key`,
  `actor_id`, `created_at`) keyed without a strict FK on `task_id` so REST request-level
  idempotency survives task clears and rebuilds.
- **Idempotency and determinism**: every accepted rule action inserts one `automation_runs`
  row with a unique key `<ruleKind>|<ruleId>|<taskId>|<transition>`. Board settings use
  action ids (`on_create_defaults`, `on_create_assignee`, `auto_move_on_complete`,
  `auto_complete_on_drop`, `auto_archive_completed`), with transitions `create` (or
  `create:<transitionId>:` for Yjs creates, storing `transitionId`, `columnId`,
  `createdAt` and `createdBy` in `result`),
  `move:<transitionId>:<fromColumnId>-><toColumnId>`,
  `complete:<transitionId>:<from>-><to>` and `archive:<completedAt>`, where
  `<transitionId>` uniquely identifies the accepted transition (REST `activity_events.id`
  on column moves when no `Idempotency-Key` is sent, `rest:<sha256(Idempotency-Key)>` when
  the header is supplied, optional caller-supplied id, or the deterministic Yjs state
  checksum `yjs:<sha256>`). `PATCH /api/tasks/:id`, `POST /api/tasks/:id/complete` and
  `POST /api/tasks/:id/uncomplete` accept an optional `Idempotency-Key` header (trimmed,
  max 255 chars; blank treated as absent, invalid/too long → `400 invalid_input`) recorded
  in `task_idempotency_keys` inside the same transaction as the mutation; replaying the
  same key for the same workspace/task/action skips the mutation and automations and
  returns the current task (after normal access checks). Without a key, or with a new key,
  repeated transitions receive a new `transitionId` and run again. Repeated delivery of
  the same document state, replay of the same `transitionId`, or rebuild finds the
  existing run (or skips unchanged state) and performs no side effects; a legitimate
  repeat transition `A->B` after returning to `A` receives a new `transitionId` and runs
  again. Runs store `applied`/`skipped`/`failed`
  and a JSON `result`; each run is also reflected in `activity_events` (`task_updated`,
  `task_completed`, `task_archived`) with the triggering `actor_id` (null for the
  scheduled sweep) and an `automation` marker `{ruleKind, ruleId}` in `changes`, plus the
  concrete field changes. Loops are bounded by a max chain depth of 8 and a per-execution
  visited-rule set; repeated rules or exhausted depth stop the chain and record a
  `skipped` `loop_guard` run scoped to `<transitionId>` with
  `reason: loop_detected|max_chain_depth`.
- **Ordering**: completion auto-move happens inside `runTaskCompleted`; entering a column
  runs `auto_complete_on_drop` first (sets `completed_at` only, mutually stable with
  auto-move and never re-runs complete), then the column's `on_drop_rule`, then the
  first matching `transfer_rule` (earliest `created_at, id`). An on-drop `setColumnId`
  enqueues a new transition chain and suppresses the source column's transfer rule for
  that arrival; transfer chains continue in the target project within the same depth/loop
  guard. On-drop `setColumnId`/`dueDate`/`dueTime`/assignee/fieldValues are applied as one
  run. `assignee_user_id` adds the user to `task_assignees` (union); transfer
  `addAssigneeIds`/`removeAssigneeIds` add/remove `task_assignees`; `responsible_user_id`
  is never overwritten by rules.
- **Board settings**:
  - `autoMoveOnComplete`: default true (preserves D29). Complete moves to the resolved
    done column only when enabled; otherwise it only sets `completed_at`. Uncomplete clears
    `completed_at` and moves out of the done column to the existing fallback column, then
    runs the transition chain for the destination. Offline Yjs edits setting/clearing
    `completedAt` invoke the same `runTaskCompleted`/`runTaskUncompleted` logic.
  - `autoCompleteOnDropToDone`: when enabled, entering the resolved done column sets
    `completed_at` (and records `task_completed` + run); already-completed tasks are
    untouched, so auto-move and auto-complete cannot loop.
  - On-create: `TaskService.createTask` and Yjs task creation accept optional
    `fieldValues` (validated like `/tasks/:id/fields`). Default field ids receive
    deterministic type defaults when no value was supplied: `checkbox=false`, `number=0`,
    `multi_select=[]`, `select=first option id`; `text`/`date`/`link`/`person` have no
    implicit value (null). Assignee modes: `none` preserves existing create behavior
    (explicit assignees or `[actor]`, including the own-only self assignment); `author`
    ensures `created_by` is in assignees; `specific` uses the configured workspace member
    as the default assignee and ensures it is present when explicit assignees were sent
    (preserving own-only self visibility regardless of `onCreateAssigneeMode`).
    Configured automation actions produce `on_create_defaults`/`on_create_assignee` runs.
- **Required fields**: the board settings `on_create_required_field_ids` list is enforced
  on create (after defaults and supplied values, any still-missing/null value returns
  `400 invalid_input` and rolls back the task creation) and on clearing: task field
  PATCH/PUT (`PUT` missing a previously filled required field, or explicit `null`) returns
  `invalid_input`. On the Yjs path `normalizeTaskFieldValues` reverts clears of required
  fields to the saved value before persisting, and `syncTaskFieldValues` keeps the saved
  row if a document omits or nulls a required value; new Yjs task creation missing a
  required field is rejected with `applied: false, reason: "required_fields_missing"` and
  rolled back. No task data is deleted. `project_field_settings.required` remains a
  separate display/form flag and is not merged into board required fields.
- **Transfer/handoff**: a transfer rule triggered on entering a source column keeps the
  same task id and `task:<id>` document, allocates a new `human_id` from the target
  project's `project_task_counters`, moves `project_id`/`column_id`, resets the task
  `parent_id` and detaches in-project children, appends position in the target column,
  applies add/remove assignees, removes task field values for fields not enabled on the
  target board, and writes the rule's validated `fieldValues` to the target board. The
  run is inserted under the source project **before** the `project_id` update (satisfying
  the v9 task-project trigger); the activity event is recorded under the target project
  with `projectId`/`humanId`/`status`/`parentId`/`assignees`/`fieldValues` changes and the
  acting user id. If a non-null actor cannot view the target project (including an
  `own_only` target role where the actor is not assigned after transfer),
  the transfer is skipped safely with a `skipped` run
  `{reason: "target_project_inaccessible"}` (no system privilege bypass and no data
  disclosure); system/sweep actions with `actor_id = null` are allowed and audited with a
  null actor. Removed assignees and transferred tasks trigger sync revocations
  (`revokeUserOnTask`/`revokeTask` for task documents); target task fields are hydrated
  into the Yjs document and `project_id`/`human_id` canonical fields are updated.
- **Yjs/offline integration**: `SyncMaterializer.applyTask` invokes the engine inside the
  persistence transaction for task creation, completion changes and column transitions
  (gateway passes the connection user as `automationActorId`). When automation changes
  occur, the gateway hydrates the merged Yjs task document from the read model and
  `SqliteSyncPersistence.saveWithCallback` stores the updated state atomically; direct
  `SyncMaterializer.materializeDocument(Uint8Array)` calls also hydrate and upsert the
  canonical normalized Yjs state into `yjs_documents` inside the same transaction whenever
  `automationsApplied` is true; connected clients receive the diff and later `rebuildAll`
  sees the automated state without re-executing rules. `task:<id>` is updated by REST `syncDocumentFromReadModel` after
  hooks (creating the snapshot with `createIfMissing: true` on task updates, completion,
  archive, automation side effects and auto-archive sweeps so REST changes survive
  `rebuildAll` even when no prior Yjs snapshot existed); transfer also syncs detached
  child task documents with `createIfMissing: true`.
- **Auto-archive sweep**: `AutomationEngine.sweepAutoArchive(now)` /
  `AutomationsService.runScheduledAutomations(now)` scans team projects with
  `auto_archive_completed=1`, archiving completed, non-archived tasks when
  `completed_at + auto_archive_delay_days*24h <= now` (exact boundary inclusive; one ms
  earlier is not archived), writes an applied run keyed `archive:<completedAt>`, records
  `task_archived` with null actor, and the service syncs the task Yjs snapshot so the
  state survives rebuild. Re-running is idempotent (run key/archived state). Only
  `apps/server/src/index.ts` starts a periodic 60s timer; it is `unref()`'d and not
  created by `createApp`, so tests leave no timers.
- **Runs endpoint**: `GET /api/projects/:projectId/automations/runs` (requires
  `view_project`, team project; hidden/foreign projects → 404 `project_not_found`;
  `own_only` callers see only runs for tasks currently assigned to them) accepts
  optional `taskId`, `ruleKind` (`board_settings|transfer_rule|on_drop_rule`), `status`
  (`applied|skipped|failed`), `limit` (default 50, max 100) and `offset`; invalid values
  return `400 invalid_input`. Response: `{ runs: AutomationRunDto[], total, limit, offset }`
  ordered by `created_at ASC, rowid ASC`. `AutomationRunDto` fields match D36
  (`id`, `workspaceId`, `projectId`, `idempotencyKey`, `ruleKind`, `ruleId`, `taskId`,
  `actorId`, `status`, `result`, `createdAt`). Shared exports add
  `AutomationRunListResponse`, `AutomationRunListFilter`,
  `AUTOMATION_RUNS_DEFAULT_LIMIT`, `AUTOMATION_RUNS_MAX_LIMIT`; `CreateTaskRequest` adds
  optional `fieldValues`.
- **Permissions**: all existing management endpoints keep `manage_automations`; the engine
  runs only after an accepted task mutation by a user with `edit_tasks` (or the server sync
  materializer authorized through the same ACL), so `own_only` never bypasses task
  visibility; rule-config permissions are unchanged (`member`/`viewer` cannot manage
  rules).

## D38: Phase 2.6 — Notes, wiki links, `note:<id>` sync and backlinks

- **Migration v11**: adds `notes` (`id`, `workspace_id` FK cascade, nullable
  `project_id` FK to `projects(id)` `ON DELETE SET NULL`, `title`, `body`, `pinned` 0/1,
  `created_by` FK restrict, `created_at`, `updated_at`, `archived_at`; triggers reject a
  `project_id` from another workspace) and `note_links` (`source_note_id` FK cascade,
  `workspace_id` FK cascade, `target_kind` CHECK `note|task|project`, polymorphic
  `target_id`, `raw`, nullable `label`, `position`, `created_at`, PK
  `(source_note_id, target_kind, target_id)`; indexes by target and source/position).
  Deleting a note cascades its outgoing links; `AFTER DELETE` triggers on `notes`,
  `tasks` and `projects` remove incoming links for the polymorphic target. Deleting a
  project keeps its notes as standalone workspace notes (`project_id -> NULL`) and
  refreshes their Yjs snapshots; deleting a workspace cascades notes and links.
  Deleting a team/project/workspace member or archived project still revokes sync
  connections through the existing `SyncAccessRevoker` (note connections carry their
  project id, so `revokeProject`/`revokeUserInProject` also close project notes);
  explicit `revokeNote(noteId)` handles note scope changes and deletion.
- **Wiki links (D16)**: shared pure `parseNoteWikiLinks(body)` recognizes, in order of
  determinism: explicit `[[note:<id>]]`, `[[task:<id>]]`, `[[project:<id>]]`
  (prefix case-insensitive, id trimmed), human task refs `[[KAN-42]]` -> parsed kind
  `task_ref` normalized uppercase, and bare titles `[[Note title]]` -> parsed kind
  `note_title` (whitespace collapsed, matched case-insensitively via
  `noteTitleMatchKey`). Optional labels `[[target|label]]` are kept trimmed (`null` when
  empty). Links across newlines, empty targets and invalid explicit targets are ignored
  or returned as `unresolved`; `\[[` (odd number of backslashes) escapes a link. Results
  are deduplicated by normalized kind+target, keeping first position/raw/label.
  Resolution: explicit note/task/project links resolve to existing rows in the same
  workspace; `task_ref` resolves via `tasks.human_id COLLATE NOCASE` to the task id;
  `note_title` resolves to a non-archived note in the source note's scope (same project
  for project notes, standalone notes for workspace notes), excluding itself, and only
  when exactly one note matches that normalized title (ambiguous => unresolved).
  Unresolved links never fail saves. Only resolved links are persisted in `note_links`
  (unresolved links are not stored), so every link row points at a real same-workspace
  target and maps 1:1 to `NoteLinkDto` (`sourceNoteId`, `workspaceId`, `targetKind`,
  `targetId`, `raw`, `label`, `position`, `createdAt`). Links are recalculated in the
  same transaction on note create/update/materialize; title or scope changes recalc the
  workspace's notes, delete/project/task triggers clear dangling links, and `rebuildAll`
  runs a second pass (`recalculateAllNoteLinks`) after every document is applied so
  cross-note title/id links resolve regardless of document order.
- **REST contract**: `GET/POST /api/workspaces/:workspaceId/notes` (team workspace notes
  visible to the caller: standalone notes plus notes of projects the caller can view;
  optional `projectId` filter narrows to one accessible, non-archived project; POST
  creates a standalone note), `GET/POST /api/projects/:projectId/notes` (project notes;
  `view_project` to read, `edit_tasks`/`manage_board` to create), `GET/PATCH/DELETE
/api/notes/:id` (`PATCH` accepts `title`, `body`, `pinned`, `projectId` string/null to
  move between project and standalone), `GET /api/notes/:id/links` (visible outgoing
  links) and `GET /api/notes/:id/backlinks`, plus `GET /api/tasks/:taskId/backlinks` and
  `GET /api/projects/:projectId/backlinks`. List query supports `q`/`search` (trimmed,
  max 200), `pinned` (`true|false|1|0`), `limit` (default 50, max 100), `offset`; lists
  return `{ notes, total, limit, offset }` sorted `pinned DESC, updated_at DESC, id ASC`,
  excluding archived notes; search is case-insensitive substring over `title`/`body`
  (Unicode/Cyrillic-safe). Single/created responses use `{ note }`, link endpoints
  `{ links }`, delete returns `{ ok: true }`. `archived_at` is synced from Yjs but not
  exposed as a REST archive endpoint. Literal invalid input -> `400 invalid_input`;
  missing/foreign note or project -> `404 note_not_found`/`project_not_found`/
  `task_not_found`; personal workspaces -> `400 workspace_not_team`; workspace endpoints
  follow existing route conventions (missing/foreign workspace `404`, non-member `403`).
- **Permissions**: personal workspaces reject notes (`workspace_not_team`). Project note
  read follows project visibility (`view_project`), including `own_only` roles for read;
  write/delete requires `!ownOnly` plus project `edit_tasks` or `manage_board` (notes are
  shared project content, not task-owned, so `own_only` members are read-only on project
  notes). Standalone workspace note read is allowed for every team workspace member;
  write/delete requires the creator or a workspace `owner`/`admin`. Moving a note to a
  project requires destination write permission; moving a project note to standalone
  requires only source write permission in the same workspace (cross-workspace moves are
  rejected with `project_not_found`). Archived projects hide their notes (`404` REST,
  `document_not_found` sync). Outgoing links, backlinks and lists only return rows whose
  source/target notes, tasks or projects the caller can read.
- **`note:<id>` Yjs form**: canonical document is `Y.Map("meta")` with camelCase keys
  `workspaceId`, `projectId` (nullable), `title`, `pinned` (boolean), `createdBy`,
  `createdAt`, `updatedAt`, `archivedAt` (nullable) plus `Y.Text("body")` for the body
  (chosen over a meta scalar so the 2.7 editor gets CRDT merging). `workspaceId`,
  `createdBy`, `createdAt` and `id` (when present) are immutable: the gateway rejects
  transitions that change them before applying updates (`isNoteImmutableFieldsTransitionAllowed`)
  and normalization restores canonical values on persistence; `applyNote` never
  overwrites workspace/creator/created-at on update. `hydrateDocument` fills meta/body
  from the read model (including REST snapshots), `syncDocumentFromReadModel` supports
  notes (`createIfMissing: true` on REST create/update, deletion removes the snapshot),
  `mergeRestChangesIntoDoc` merges REST meta scalars and body (if the WS baseline body
  matches the current WS body, REST body replaces it; concurrent WS body edits win).
  Materialization upserts `notes` and recalculates `note_links` in the same transaction;
  changing `projectId` returns `noteProjectChanged` so the gateway calls `revokeNote` and
  connected clients re-authorize. `rebuildDocument`/`rebuildAll` replay stored note
  documents; `rebuildAll` orders notes after workspaces/projects/tasks, skips link
  recalculation during the first pass and recalculates all links in a second pass before
  commit. ACL: missing note/foreign non-member/project-invisible/archived project ->
  `document_not_found`; personal workspace -> `workspace_not_team`; viewers and `own_only`
  project members connect read-only; standalone note writers are creator/workspace admin.
- **Shared exports**: `packages/shared/src/notes.ts` adds `NoteDto`, `NoteListResponse`,
  `NoteResponse`, `NoteLinkDto`, `NoteLinksResponse`, `CreateNoteRequest`,
  `UpdateNoteRequest`, `ParsedNoteWikiLink`, `validateNoteTitle`, `validateNoteBody`,
  `validateNotePinned`, `validateNoteSearch`, `validateNoteId`,
  `validateNoteLinkTargetKind`, `parseNoteWikiLinks`, `noteTitleMatchKey`, limit
  constants and `NOTE_LINK_TARGET_KINDS`.

## D39: Phase 2.8 — Places, task locations and geocoder/map proxy

- **Storage (schema v12, forward-only)**: `places` table is team-workspace scoped:
  `id`, `workspace_id` (FK workspaces ON DELETE CASCADE), `name` (trimmed, 1..200),
  `address` (nullable, <=500), `lat`/`lon` (nullable REAL, CHECK ranges [-90, 90] /
  [-180, 180], pair CHECK both-or-neither), `created_by` (FK users RESTRICT),
  `created_at`, `updated_at`, UNIQUE `(workspace_id, id)`. Indexes on `workspace_id`,
  `(workspace_id, created_at, id)` and `created_by`. `tasks` gains nullable `place_id`
  (FK `places(id) ON DELETE SET NULL`), `address` (nullable, <=500), `latitude` (REAL,
  [-90, 90]) and `longitude` (REAL, [-180, 180]) with SQLite column CHECKs plus
  triggers enforcing same-workspace place references and the latitude/longitude
  pair on INSERT/UPDATE (ALTER TABLE cannot add a composite FK, matching the notes
  approach). Places live in SQLite/REST, not in `workspace:<id>` Yjs docs; new team
  members immediately see the same places and referenced tasks.
- **Validation (shared)**: `packages/shared/src/places.ts` adds `PlaceDto` (`lat`/`lon`),
  `CreatePlaceRequest`, `UpdatePlaceRequest`, `PlaceListResponse`, `PlaceResponse`,
  `PlaceTasksResponse`, `MapsConfigDto`, `GeocodeResultDto` (`name`, `address`, `lat`,
  `lon`), `GeocodeSearchResponse`, `GeocodeReverseResponse`, and validators
  `validatePlaceName`, `validatePlaceAddress`, `validateLatitude`,
  `validateLongitude`, `validatePlaceId`, `validateCoordinatePair`,
  `validatePlaceCoordinates`, `validateGeocodeQuery`, `validateGeocodeLimit`,
  `validateGeocodeLatitude`, `validateGeocodeLongitude`. `Task`/`CreateTaskRequest`/
  `UpdateTaskRequest` gain optional `placeId`, `address`, `latitude`, `longitude`
  (optional so existing web literals stay valid); task validators
  `validateTaskPlaceId`, `validateTaskAddress`, `validateTaskCoordinates` treat
  empty/null as cleared and require latitude+longitude together. Latitudes must be
  finite in [-90, 90], longitudes finite in [-180, 180], address <=500 chars.
- **REST contract**: `GET/POST /api/workspaces/:workspaceId/places` (team-only list
  `{ places, total, limit, offset }` sorted `name COLLATE NOCASE, created_at, id`
  with `limit` default 50 max 100 and `offset`; POST returns `{ place }` 201),
  `GET/PATCH/DELETE /api/places/:id` (`{ place }`, delete `{ ok: true }`),
  `GET /api/places/:id/tasks` returns `{ tasks, total, limit, offset }` of visible,
  non-archived tasks in non-archived projects (`place_id` match) using the same
  project visibility and `own_only` assignment rules as task lists; absent/foreign
  place -> `404 place_not_found`, missing workspace -> `404 workspace_not_found`,
  non-member on an existing team workspace -> `403 forbidden`, personal workspace ->
  `400 workspace_not_team`. Any team member may list/read/create places; update and
  delete require the place creator or a workspace `owner`/`admin` (`403 forbidden`
  otherwise). Tasks accept `placeId` (must exist in the same workspace; otherwise
  `404 place_not_found`), ad-hoc `address`, `latitude`/`longitude` in create/patch
  and task DTOs; invalid input -> `400 invalid_input`; changes are recorded in task
  activity (`placeId`, `address`, `latitude`, `longitude`). Task lists and saved
  view filters accept optional `placeId`/`place`. Deleting a place relies on
  `ON DELETE SET NULL`, bumps linked tasks' `updated_at`, and re-syncs each affected
  `task:<id>` snapshot so connected clients observe the cleared reference.
- **Map/geocoder proxy contract**: `GET /api/maps/config` (authenticated) returns
  `{ enabled, geocoderEnabled, tilesUrl }` (`tilesUrl` is `null` while maps are
  disabled; no URLs with secrets are exposed); unauthenticated requests -> `401`.
  `GET /api/geocode/search?q=&limit=` returns `{ results: GeocodeResultDto[] }`;
  `GET /api/geocode/reverse?lat=&lon=` returns `{ result: GeocodeResultDto | null }`.
  All require authentication. Validation: trimmed non-empty `q` <=200, `limit`
  integer 1..20 (default 5), `lat`/`lon` numeric in range; invalid input ->
  `400 invalid_input`. Provider disabled -> `503 maps_disabled`. Upstream
  errors (non-2xx, timeout, oversized body >1 MB, malformed JSON/shape) ->
  `502 geocoder_unavailable` with only `{ error }`, never internal URLs or provider
  details. Browser clients never call the geocoder directly.
- **Geocoder config (env, opt-in)**: `KANSET_GEOCODER_URL` (http/https base URL),
  `KANSET_MAP_TILES_URL` (http/https, may contain `{z}/{x}/{y}` placeholders),
  `KANSET_GEOCODER_PROVIDER` (`photon` default or `nominatim`),
  `KANSET_MAPS_ENABLED` (explicit boolean override; default is enabled only when
  either URL is set, so maps/geocoder are off by default for privacy),
  `KANSET_GEOCODER_TIMEOUT_MS` (default 4000, range 100..30000),
  `KANSET_GEOCODER_CACHE_TTL_MS` (default 300000; 0 disables cache),
  `KANSET_GEOCODER_CACHE_MAX_ENTRIES` (default 200). `geocoderEnabled` is true
  only when maps are enabled and `KANSET_GEOCODER_URL` is set. Invalid values throw
  at startup. The proxy sends `Accept: application/json` and a `KanSet/<version>`
  User-Agent, uses `globalThis.fetch` with `AbortController`, bounds response size,
  normalizes Photon GeoJSON features (lon/lat order) and Nominatim JSON
  (`jsonv2` search/reverse) into `GeocodeResultDto`, and keeps an in-memory TTL
  cache keyed by provider+query+limit (or lat/lon) with simple LRU eviction.
  Photon URLs are built as `<base>/api/?q=...` (search) and `<base>/reverse?...`
  (reverse), accepting a base ending in `/api`; Nominatim uses `<base>/search` and
  `<base>/reverse`.
- **`task:<id>` Yjs form and sync**: canonical camelCase `fields` keys gain
  `placeId` (nullable; alias `place_id`), `address` (nullable), `latitude`
  (nullable number; alias `lat`), `longitude` (nullable number; alias `lon`).
  `hydrateTask` writes all four keys from the read model even when null (including
  REST-created/updated snapshots); `mergeRestChangesIntoDoc` merges them as REST
  scalars; `applyTask` accepts them on insert/update and rebuild, normalizing an
  unknown/foreign `placeId` to `null`, invalid address/coordinates to safe values,
  and incomplete coordinate pairs to ignored/null so FK/CHECK constraints never
  fail a rebuild. Deleting `placeId`/`address`/`latitude`/`longitude` via Yjs
  `fields.delete()` restores the saved SQLite value in `normalizeTaskLocationFields`
  (explicit clearing uses `null`), keeping the live doc, persisted snapshot and
  `rebuildAll` consistent. `deletePlace` triggers FK `SET NULL` and snapshot sync as
  above. Shared `packages/shared` exports all new place/geocoder types and validators.

## D40: Phase 2.10 — Calendar and ICS (server side)

- **Storage (schema v13, forward-only)**: `calendar_feed_tokens` stores `id`,
  `user_id` (FK users ON DELETE CASCADE), `label` (nullable, trimmed 1..200 in app),
  `token_hash` (UNIQUE SHA-256 hex; plaintext is never stored), `created_at`,
  `revoked_at` (nullable) and `last_used_at` (nullable). Indexes on `user_id` and
  `(user_id, created_at, id)`. `calendar_subscriptions` stores `id`, `user_id` (FK
  users ON DELETE CASCADE), `name` (1..200), `url` (1..2000), `color` (nullable
  <=32), `enabled` (0/1, default 1), `created_at`, `updated_at`, with UNIQUE
  `(user_id, url)` and indexes on `user_id` and `(user_id, created_at, id)`.
  Subscriptions are per-user (not workspace-scoped): external calendars belong to
  the personal account and are never shared with workspace members. Active feed
  tokens and subscriptions are limited to 20 per user (`409
feed_token_limit_reached` / `409 subscription_limit_reached`); duplicate feed URLs
  per user return `409 subscription_url_taken`.
- **Feed tokens REST**: `GET /api/calendar/feed-tokens` (auth) returns
  `{ tokens: CalendarFeedTokenDto[] }` newest first; `POST /api/calendar/feed-tokens`
  (auth, `{ label? }`) returns `201 { token, plaintext, feedUrl }` where `plaintext`
  is the only time the opaque token is exposed and `feedUrl` is
  `/api/calendar/feed/<token>.ics`; `DELETE /api/calendar/feed-tokens/:id` (auth,
  own only) sets `revoked_at` idempotently and returns `{ token }`; foreign or
  missing ids return `404 feed_token_not_found`. Tokens are generated with
  `randomBytes(32).toString("base64url")`, stored as SHA-256 hex, and DTOs never
  include plaintext or the hash. `last_used_at` is updated on each successful public
  fetch.
- **Public ICS feed**: `GET /api/calendar/feed/:fileName` (alias
  `GET /api/calendar/feeds/:fileName`) requires no session. `fileName` must be
  `<token>.ics` with a token of 16..200 base64url characters; the token hash is
  looked up with `revoked_at IS NULL`. Unknown, malformed or revoked tokens return
  `404 { error: "feed_not_found" }`; valid tokens return `200` with
  `Content-Type: text/calendar; charset=utf-8`, `Cache-Control: no-store`,
  `X-Content-Type-Options: nosniff`. No CORS headers are added. `?includeArchived=1`
  (or `true`) includes archived tasks/projects; other values return `400
invalid_input`. **Task inclusion rule**: all team-workspace tasks with a non-null
  `due_date` that the token owner may view under `resolveProjectPermissions`
  (`view_project`, respecting `own_only`: assigned via responsible user or
  `task_assignees`); archived tasks and tasks in archived projects are excluded by
  default; completed tasks are included; personal workspaces are never indexed
  (their content is client-encrypted and absent from the server read model), so a
  personal-only user receives a valid empty `VCALENDAR`.
- **ICS semantics**: `UID` is `task:<id>@kanset`; `DTSTAMP` is the service clock;
  `SUMMARY` is `<humanId> <title>`; `DESCRIPTION` joins the task description and a
  `Project: <name>` line; `LOCATION` is the task address; `URL` is omitted. Time
  interpretation: a date-only `dueDate` without `dueTime` becomes an all-day event
  (`DTSTART;VALUE=DATE:<date>`, `DTEND;VALUE=DATE:<date+1day>`); a date-only
  `dueDate` with `dueTime` or a full ISO `dueDate` becomes a timed UTC event
  (`DTSTART`/`DTEND` in `YYYYMMDDTHHmmssZ`) with a 1-hour duration. The server does
  not store per-user time zones, so all timed task events are emitted in UTC.
  Text is escaped (`\\`, `\;`, `\,`, newlines to `\n`), physical lines are folded
  at 75 octets without splitting UTF-8 code points (continuation starts with a
  single space), and every line ends with CRLF.
- **Subscriptions REST**: authenticated, own rows only (foreign/missing ids return
  `404 subscription_not_found`). `GET /api/calendar/subscriptions` returns
  `{ subscriptions }`; `POST` (`{ name, url, color?, enabled? }`) returns `201
{ subscription }`; `PATCH /api/calendar/subscriptions/:id` updates provided
  fields (changing `url` invalidates the in-memory cache entry) and returns
  `{ subscription }`; `DELETE` returns `{ ok: true }`. Validation: trimmed name
  1..200; URL http/https only, <=2000, valid, no embedded credentials; color
  nullable <=32; enabled boolean. `enabled: false` keeps a subscription but skips
  it in `/api/calendar/events`.
- **External fetch safety (SSRF)**: subscriptions are fetched only server-side via
  `safeFetchCalendar` (`apps/server/src/calendar/fetcher.ts`). Hostnames must be
  multi-label public names: `localhost`, `*.localhost`, `*.local`, `*.internal`,
  `metadata`, `metadata.google.internal` and single-label names are rejected.
  Every hop resolves DNS with `lookup(all: true)` and rejects if any address is
  non-public: loopback, RFC1918 private, CGNAT `100.64/10`, link-local
  `169.254/16` (including cloud metadata `169.254.169.254`), `0/8`, documentation,
  multicast/reserved IPv4, IPv6 `::`, `::1`, `fc00::/7`, `fe80::/10`, `ff00::/8`,
  `2001:db8::/32`, IPv4-mapped `::ffff:0:0/96`, NAT64 `64:ff9b::/96` and 6to4
  `2002::/16` embedded IPv4. Redirects use `redirect: "manual"` and are
  re-validated per hop (including protocol, DNS resolution and IP checks, max 5
  hops). Each request has a 5 s overall timeout via `AbortController`, an
  `Accept: text/calendar` and `KanSet/<version>` User-Agent, and a 2 MB response
  cap enforced on `Content-Length` and while streaming the body. All failures are
  reduced to `CalendarFetchError` codes without upstream URLs or bodies; the manual
  refresh endpoint maps them to `502 { error: "calendar_fetch_failed" }`. Fetch and
  DNS lookup implementations are injectable (`CalendarFetchOptions`: `fetchImpl`,
  `lookupImpl`, `timeoutMs`, `maxBytes`, `maxRedirects`) via `createApp` options
  `calendarFetch`, so tests never touch the network.
- **Parsing and caching**: `parseICS` unfolds lines, splits content lines
  (ignoring malformed ones), unescapes text, skips `VALARM` properties, and reads
  `UID`, `SUMMARY`, `DESCRIPTION`, `LOCATION`, `URL`, `DTSTART`, `DTEND`,
  `DURATION`, handling multiple `VEVENT`s, all-day (`VALUE=DATE`, exclusive
  `DTEND`), timed UTC/floating values and `DURATION`; `TZID` parameters are not
  converted (treated as UTC, matching the rest of the server). Missing `DTEND`
  defaults to +1 day (all-day) or +1 hour (timed); missing `SUMMARY` becomes
  `Untitled`; events without a valid `DTSTART` are skipped. Parsed external events
  are cached in memory per subscription id with the stored URL and a 10-minute TTL
  (`CALENDAR_CACHE_TTL_MS`); `refresh=1` on `/api/calendar/events` or `POST
/api/calendar/subscriptions/:id/refresh` forces a refetch.
- **Events REST**: `GET /api/calendar/events?from=&to=&workspaceId=&projectIds=&includeArchived=&refresh=`
  (auth) returns `{ events, from, to, warnings }`. `from`/`to` accept `YYYY-MM-DD`
  or ISO datetime with `Z`/offset; omitted values default to 30 days before and
  60 days after the service clock (date-only); date-only `to` is inclusive (range
  end is the next UTC midnight); invalid formats or an empty/reversed range return
  `400 invalid_input`. `workspaceId` must be a team workspace the caller belongs
  to, otherwise `404 workspace_not_found` (no existence leak); `projectIds` is a
  comma-separated list (max 50). Task events use the same visibility and archive
  rules as the feed: `id: task:<id>`, `kind: "task"`, title `<humanId> <title>`,
  `taskId`/`projectId`/`workspaceId`, project color, task description and address,
  all-day/timed UTC with a 1-hour timed end. External events use `id:
external:<subscriptionId>:<uid|index>`, `kind: "external"`, subscription id and
  color, and event URL; they are filtered by range overlap. A failing or invalid
  external subscription never fails the response: the affected subscription
  contributes no events and a warning `{ subscriptionId, code: "fetch_failed" |
"invalid_feed" }`, while tasks and other subscriptions are still returned.
  Events are sorted by `start` then `id`. `POST
/api/calendar/subscriptions/:id/refresh` returns `{ subscriptionId, events }` for
  the subscription's full parsed feed or `502 calendar_fetch_failed`.
- **Shared exports and DI**: `packages/shared/src/calendar.ts` adds
  `CalendarFeedTokenDto`, `CreateCalendarFeedTokenRequest`,
  `CreateCalendarFeedTokenResponse`, `CalendarFeedTokenListResponse`,
  `CalendarSubscriptionDto`, `CalendarSubscriptionListResponse`,
  `CalendarSubscriptionResponse`, `CalendarSubscriptionRefreshResponse`,
  `CalendarEventDto`, `CalendarSubscriptionWarningDto`, `CalendarEventsResponse`,
  limit constants (`CALENDAR_FEED_TOKENS_MAX_PER_USER`,
  `CALENDAR_SUBSCRIPTIONS_MAX_PER_USER`, length limits, default range days) and
  validators (`validateCalendarFeedTokenLabel`, `validateCalendarSubscriptionName`,
  `validateCalendarSubscriptionUrl`, `validateCalendarSubscriptionColor`,
  `validateCalendarSubscriptionEnabled`, `validateCalendarWorkspaceId`,
  `validateCalendarProjectIds`, `validateCalendarFrom`, `validateCalendarTo`).
  `createApp` wires `CalendarService`/`registerCalendarRoutes` with the injected
  clock and fetch/DNS options. No web UI is added in this phase (2.11).

## D41: Phase 2.12 — Notifications, reminders and opt-in email (server side)

- **Storage (schema v14, forward-only)**: `notification_preferences` is keyed by
  `user_id` (PK, FK users `ON DELETE CASCADE`) with eight 0/1 flags defaulting to `0`
  (`in_app_assignment`, `email_assignment`, `in_app_mention`, `email_mention`,
  `in_app_comment`, `email_comment`, `in_app_due_reminder`, `email_due_reminder`),
  `due_reminder_before_minutes` default `60` with CHECK `0..43200`, and `updated_at`.
  `notifications` stores `id`, `user_id` (FK cascade), nullable `workspace_id`
  (FK workspaces cascade), `project_id` (FK projects `SET NULL`), `task_id` /
  `comment_id` (FK `SET NULL`), `actor_id` (FK users `SET NULL`), `kind` CHECK
  `assignment|mention|comment|due_reminder`, `title` (1..500), `body` (<=5000),
  `data` JSON text default `{}`, `in_app` 0/1 default `1`, `dedupe_key` UNIQUE,
  `read_at`, `email_status` (`pending|sending|sent|failed|skipped`), `email_sent_at`,
  `email_error`, `created_at`, with indexes on `(user_id, created_at DESC, id DESC)`,
  `(user_id, in_app, read_at)` and pending email rows. `task_due_reminders` stores
  `(id, task_id FK cascade, user_id FK cascade, reminder_kind before|at,
due_occurrence, sent_at)` with UNIQUE
  `(user_id, task_id, reminder_kind, due_occurrence)`, giving a durable
  reminder idempotency record beside `notifications.dedupe_key`. Personal workspaces
  are never notified (events are generated only for team-workspace projects/tasks
  whose read model is server-visible).
- **Opt-in by default**: every per-user and per-event channel flag is off until the
  user enables it; a missing `notification_preferences` row behaves as all-off with
  60-minute lead time. `GET /api/me/notifications/preferences` returns defaults
  without writing a row; `PUT` replaces with defaults plus provided fields and
  `PATCH` merges into the existing preferences (lazy insert/upsert on first write).
  Flags require strict JSON booleans and `dueReminderBeforeMinutes` a strict
  integer `0..43200`; other shapes return `400 invalid_input`. All `/api/me/notifications*`
  routes require auth and touch only the caller's rows.
- **Event/channel matrix**: `assignment` -> `in_app_assignment`/`email_assignment`;
  `mention` -> `in_app_mention`/`email_mention`; `comment` ->
  `in_app_comment`/`email_comment`; `due_reminder` (both `before` and `at`) ->
  `in_app_due_reminder`/`email_due_reminder`. A notification row is created when at
  least one enabled channel can deliver it; `in_app=1` makes it visible in the
  in-app feed, while `in_app=0` (email-only) rows are hidden from the feed and
  unread counts but still queued for SMTP. If the email flag is on while SMTP is not
  configured, delivery is skipped (`email_status='skipped'` for in-app rows; an
  email-only row is not created).
- **Recipients**: assignment notifies newly added assignees/responsible users except
  the actor (REST create/update including board moves and automation-added assignees
  on-create/on-drop/transfer, plus live Yjs `applyTask` diffs). Comments notify
  valid mentioned workspace members (existing active users, not the author, invalid
  or non-member mentions ignored) for `mention`, and then notify task assignees,
  responsible and `created_by` except the author and anyone already notified via
  `mention` for that comment; both are generated for REST comments and new Yjs
  comment inserts. Due reminders notify assignees and responsible users only, with
  a preferences row enabling at least one due channel.
- **Dedupe/idempotency**: `dedupe_key` is unique and inserted with `INSERT OR IGNORE`:
  assignment uses `assignment:<taskId>:<userId>:<occurrence>` (create / REST
  activity id / Yjs transition checksum), mention uses
  `mention:<commentId>:<userId>`, comment uses `comment:<commentId>:<userId>`, and
  due reminders use `due_reminder:<taskId>:<userId>:<kind>:<dueOccurrence>`. Yjs
  `applyTask` diffs current against persisted assignees/responsibility, so replaying
  the same state does not re-notify; comment inserts only notify on the insert
  branch. `rebuildAll`/`rebuildDocument` pass `skipNotifications: true` (besides
  `skipAutomations`) so replaying stored Yjs documents never creates notifications.
- **Due reminder semantics (UTC, matching D40)**: the due instant for a full ISO
  `dueDate` is the parsed UTC instant; for date-only `dueDate` + `dueTime` it is
  `Date.UTC(date, time)`; an all-day task (date-only, no `dueTime`) is due at
  `00:00:00Z` of the due date (the D40 all-day start). `runScheduledNotifications(now)`
  scans non-archived, non-completed tasks in non-archived team projects with a due
  date. For each recipient with lead `N`, the `before` reminder is due when
  `N > 0` and `now >= due - N minutes`; the `at` reminder is due when `now >= due`
  (exact boundaries inclusive; overdue sweeps catch up both). Changing the due
  time/date changes `dueOccurrence`, creating a new reminder series while old rows
  remain; repeated sweeps are no-ops. Completed/archived tasks and archived projects
  are ignored. Only `apps/server/src/index.ts` starts a 60s unref timer calling the
  sweep; `createApp` creates no timer.
- **SMTP/email outbox**: `mailer.ts` defines `Mailer` (`enabled`, `send`) with
  `SmtpMailer` lazily loading `nodemailer` (`createTransport`) and
  `DisabledMailer`. Config comes from `SMTP_HOST`, `SMTP_PORT` (default 587,
  `1..65535`), `SMTP_SECURE` (boolean default false), `SMTP_USER` + `SMTP_PASS`
  (both or neither), `SMTP_FROM`; SMTP is disabled when host or from is absent, and
  invalid values throw at startup. Notification writes enqueue `email_status='pending'`
  inside the same synchronous SQLite transaction/outbox; after commit a queued
  microtask flush claims rows atomically (`pending -> sending`), sends plain-text
  mail with a sanitized subject (no CR/LF), records `sent`/`email_sent_at` or
  `failed`/`email_error` (credentials stripped, truncated), and never throws into or
  rolls back the main action. No secrets are logged or returned; `createApp` accepts
  an injected `mailer`/`notifications` service for tests, and the gateway accepts the
  shared notification service for Yjs materialization.
- **REST contract**: `GET/PUT/PATCH /api/me/notifications/preferences`;
  `GET /api/me/notifications?unreadOnly=&limit=&offset=` (defaults 50/max 100,
  unreadOnly boolean/`true|false|1|0`, returns `{ notifications, total, unreadCount }`
  ordered `created_at DESC, id DESC` over `in_app=1`); `PATCH
/api/me/notifications/:id` with `{ read: boolean }` (foreign/missing or hidden
  rows -> `404 notification_not_found`); `POST /api/me/notifications/read-all`
  returns `{ ok: true, unreadCount: 0 }`. `NotificationDto` exposes `id`, `kind`,
  `title`, `body`, `data`, `readAt`, `createdAt`, `emailStatus`. Shared
  `packages/shared/src/notifications.ts` adds the DTOs, constants and strict
  validators (`validateNotificationPreferencesUpdate`, `validateNotificationListQuery`,
  `validateNotificationEditRequest`, flag/kind/minutes validators). No web UI is
  added in this phase (2.13).

## D42: Phase 2.14 — Custom project wallpapers (upload, storage and delivery)

- **Upload contract (raw binary)**: `POST /api/projects/:projectId/wallpaper` accepts a raw
  image body with `Content-Type: image/png | image/jpeg | image/webp` (no multipart
  dependency; the web client sends the `File`/`Blob` directly). Allowed MIME types, the
  5 MiB limit, preset IDs, the `upload:<projectId>` marker and DTO/URL helpers live in
  `packages/shared/src/projects.ts`. The server checks `Content-Length` before reading and
  the actual byte length after reading (`413 wallpaper_too_large`), validates the MIME
  against the PNG/JPEG/WebP magic bytes (`400 wallpaper_type_invalid`), and rejects SVG,
  HTML and empty bodies. The response is `{ project, wallpaper: { url, mime, size,
checksum, updatedAt } }` where `url` is `/api/projects/:id/wallpaper?v=<sha256>`.
- **Storage (schema v15, forward-only)**: `project_wallpapers` is keyed by `project_id`
  (PK, FK projects `ON DELETE CASCADE`) with `storage_key` (UNIQUE), sanitized `filename`,
  `mime` CHECK (`image/png|image/jpeg|image/webp`), `size_bytes > 0`, SHA-256 `checksum`,
  `uploaded_by` (FK users `ON DELETE SET NULL`), `created_at`, `updated_at`. Files live on
  disk under `KANSET_WALLPAPERS_DIR` (default `wallpapers/` next to the database path);
  `createApp` accepts `wallpapersDir` for test injection. File names are random UUIDs with
  a MIME-derived extension (never user filenames), writes are temp-file + atomic rename,
  and reads resolve only safe keys inside the directory (no path traversal).
- **Background field and marker**: `projects.background` remains the string source of
  truth: built-in preset ID (`aurora`, `sunset`, `ocean`, `forest`, `dusk`, `graphite`),
  `upload:<projectId>` marker set only by wallpaper upload, or `null`. Shared
  `validateProjectBackground` accepts presets and valid upload markers, while project
  create/`PATCH` pass `{ allowUploadMarker: false }` so clients cannot forge
  `upload:*`; invalid backgrounds return `400 invalid_input`.
- **Permissions and visibility**: upload/delete require `manage_board`; GET requires
  `view_project`. Hidden or foreign projects return `404 project_not_found` (GET/DELETE
  without wallpaper → `404 wallpaper_not_found`). Visible projects in personal workspaces
  return `400 workspace_not_team`. Upload/delete update `projects.background`/`updated_at`
  and call `syncSnapshot("project:<id>", { createIfMissing: true })` on upload (and
  `syncSnapshot("project:<id>")` on delete) so the Yjs project document carries the marker.
- **Delivery and caching**: `GET /api/projects/:projectId/wallpaper` returns the stored
  bytes with the stored `Content-Type`, `Content-Length`, `X-Content-Type-Options: nosniff`,
  strong `ETag` (`"<checksum>"`), and `Cache-Control: private, no-cache`; only
  `If-None-Match` returns `304` (`Last-Modified`/`If-Modified-Since` are omitted to avoid
  1-second collisions on same-second replacement). The web adds `?v=<checksum>` for cache
  busting (without a checksum the URL has no version) and renders uploaded wallpapers as a
  CSS `background-image` with a theme-aware contrast overlay, falling back to the default
  background on load error and respecting the local hide-wallpaper toggle.
- **Cleanup**: replacing a wallpaper removes the previous file after commit; DELETE removes
  the row/file and resets `projects.background` to `null`; `PATCH` changing background to a
  preset/`null` deletes the stored wallpaper row and file after commit; project deletion
  and workspace deletion remove stored files (missing files are ignored). The web
  `WallpaperPanel` shows the upload section (client-side MIME/extension/size validation,
  preview, confirm-before-delete), gated by `manage_board`.

## D43: Phase 2.15 — PWA installability, update UX and UI polish

- **Service worker lifecycle**: `buildServiceWorkerSource` in `apps/web/vite.config.ts` no
  longer calls `self.skipWaiting()` unconditionally during `install`. It precaches the app
  shell and keeps `clients.claim()` in `activate`, `/api` and `/sync` bypasses, offline
  fallback and versioned cache cleanup, and only skips waiting when it receives a `message`
  of `"SKIP_WAITING"` (string or `{ type: "SKIP_WAITING" }`).
- **PWA logic (`apps/web/src/lib/pwa.ts`)**: `InstallPromptController` manages the deferred
  `beforeinstallprompt` state machine (`unavailable` → `available` → `installed`), calls
  `preventDefault()`, handles `prompt()`/`userChoice` outcomes and `appinstalled`, and stays
  safe when the event is absent. `isStandalone` checks `standalone`, `fullscreen` and
  `minimal-ui` display modes plus `navigator.standalone`; `isIosDevice` covers iPhone/iPad
  and iPadOS desktop UA; `resolveInstallAffordance` picks the native prompt, an iOS hint or
  nothing. `UpdateController` detects waiting/installing workers via `updatefound` and
  `statechange`, activates updates by posting `SKIP_WAITING` and waiting for
  `controllerchange` (then reloading), runs periodic/visibility-triggered
  `registration.update()` checks, and tolerates missing service worker support and update
  errors. `parseStartupView` validates `?view=my-tasks|calendar|notes|places|project`;
  `MANIFEST_SHORTCUTS`/`validateManifestShortcuts` keep manifest shortcuts in sync.
- **Runtime and UI**: `apps/web/src/lib/pwa-runtime.ts` is a small subscribe/snapshot store
  initialized from `main.tsx`; service worker registration runs only in production via
  `registerAppServiceWorker` and ignores unavailable `serviceWorker` or registration errors.
  `manifest.webmanifest` adds shortcuts (Мои задачи, Календарь, Заметки) with existing
  192/512 icons, `display_override: ["standalone", "minimal-ui"]` and
  `prefer_related_applications: false`; `index.html` adds `viewport-fit=cover` and
  `apple-mobile-web-app-status-bar-style`. The app applies the startup view, shows a single
  update banner with «Обновить»/«Позже» and an offline banner (`aria-live`), and the sidebar
  exposes «Установить приложение» only while an install affordance exists (with an
  expandable hint on iOS replaced by native prompt when available). `styles.css` adds
  safe-area insets, `:focus-visible` outlines and a `prefers-reduced-motion` override.
- **Limitations**: no web push notifications, no native/App Store install flow, no runtime
  dependencies (no `vite-plugin-pwa`); installability relies on the browser's
  `beforeinstallprompt` event where supported and on manual Safari instructions on iOS.

## D44: Phase 3.1 — Personal workspace E2EE relay and key management

- **Schema (migration v16, forward-only)**:
  - `encryption_key_records` (`user_id` PK FK users `ON DELETE CASCADE`, `key_version >= 1`,
    `wrapped_account_key`, `passphrase_salt`, `passphrase_iv`, `wrapped_recovery_key`,
    `recovery_salt` and `recovery_iv` as non-empty BLOBs with 12-byte IV CHECKs,
    `passphrase_params`/`recovery_params` JSON text, `created_at`, `updated_at`). One key
    record per user; no key history table.
  - `e2ee_documents` (`workspace_id` FK workspaces `ON DELETE CASCADE`, `doc_name`, PK
    `(workspace_id, doc_name)`, nullable snapshot BLOB `snapshot_ciphertext`, `snapshot_iv`,
    `snapshot_key_version`, `snapshot_checksum`, `snapshot_byte_length`, `snapshot_seq`
    default 0, timestamps). CHECK enforces either an all-NULL snapshot with
    `snapshot_seq = 0` (auto-created on first update) or a complete non-NULL snapshot with a
    12-byte IV, `snapshot_key_version >= 1`, and
    `length(snapshot_ciphertext) = snapshot_byte_length`.
  - `e2ee_document_updates` (`seq INTEGER PRIMARY KEY AUTOINCREMENT`, `workspace_id`,
    `doc_name`, `device_id`, `key_version >= 1`, `ciphertext`/`iv` BLOBs with a 12-byte IV,
    `byte_length`, SHA-256 `checksum`, `created_at`; composite FK to `e2ee_documents`
    `ON DELETE CASCADE`; index on `(workspace_id, doc_name, seq)`).
- **Compaction integrity**: `latestSeq = max(snapshot_seq, MAX(update seq))` is computed per
  document, so pruning `seq <= coveredSeq` never rolls back the document sequence; a new
  update after pruning receives a higher AUTOINCREMENT `seq`. `PUT /snapshot` requires
  `snapshot_seq <= coveredSeq <= latestSeq`, atomically replaces the snapshot and deletes
  only updates with `seq <= coveredSeq`, preserving concurrent updates above `coveredSeq`.
  Documents auto-created by updates start with the all-NULL snapshot invariant
  (`snapshot_seq = 0`). `seq` is global across documents for simplicity; a per-document
  sequence would reduce stored metadata but complicate transaction and locking semantics.
- **Storage without decryption**: wrapped keys, salts, ciphertexts and IVs are accepted and
  returned as strict canonical base64, stored as raw BLOBs (saving the ~33% `TEXT` base64
  overhead), and never decrypted, parsed, indexed or logged. Checksums are SHA-256 hex of
  decoded ciphertext bytes; `byte_length` is the exact decoded byte count. Request bodies
  are capped at 12 MiB before `JSON.parse` (base64 for an 8 MiB snapshot fits); no
  encryption/decryption code is added server-side.
- **Endpoints (all authenticated; `/api/me/e2ee/key` is user-scoped)**:
  - `GET /api/me/e2ee/key` -> `{ keyRecord: EncryptionKeyRecordDto | null }`.
  - `PUT /api/me/e2ee/key` initializes the single key record once (`keyVersion = 1`, all
    wrapped material required), returning `201 { keyRecord }`; an existing record returns
    `409 key_already_exists`.
  - `PATCH /api/me/e2ee/key` requires optimistic `expectedVersion`; `keyVersion ===
expectedVersion` re-wraps the same key version (partial material allowed, at least one
    field required) and `keyVersion === expectedVersion + 1` rotates the account key (all
    material required). Missing record -> `404 key_not_found`; stale expected version ->
    `409 key_version_conflict`; other versions/invalid payloads -> `400 invalid_input`.
  - `GET /api/workspaces/:workspaceId/e2ee/documents` -> metadata-only
    `{ documents: E2eeDocumentSummaryDto[] }` (`docName`, `snapshotSeq`,
    `snapshotByteLength`, `snapshotKeyVersion`, `latestSeq`, `updateCount`, `updatedAt`)
    ordered by `doc_name`.
  - `GET /api/workspaces/:workspaceId/e2ee/documents/:docName` ->
    `{ document: E2eeDocumentStateDto, updates: E2eeDocumentUpdateDto[], latestSeq }`.
    `?sinceSeq=<int>` filters `seq > sinceSeq` (default 0, ascending) and `?limit=<int>`
    defaults to 200, max 500; an absent document -> `404 e2ee_document_not_found`; invalid
    doc name or query -> `400 invalid_input`.
  - `POST /api/workspaces/:workspaceId/e2ee/documents/:docName/updates` body
    `{ deviceId, keyVersion, ciphertext, iv }` (<=1 MiB decoded ciphertext, 12-byte IV,
    strict base64) requires an initialized key record with `1 <= keyVersion <=
record.keyVersion` (missing key -> `409 key_not_initialized`), auto-creates the document
    row inside `BEGIN IMMEDIATE`, computes SHA-256/`byte_length`, and returns
    `201 { update }`.
  - `PUT /api/workspaces/:workspaceId/e2ee/documents/:docName/snapshot` body
    `{ keyVersion, ciphertext, iv, coveredSeq }` (<=8 MiB decoded ciphertext, 12-byte IV)
    requires an existing document, an initialized key with `1 <= keyVersion <=
record.keyVersion`, and `snapshot_seq <= coveredSeq <= latestSeq`; it atomically updates
    the snapshot, prunes covered updates, and returns `{ document, prunedUpdates }`.
  - `DELETE /api/workspaces/:workspaceId/e2ee/documents/:docName` deletes the document and
    cascades updates; absent -> `404 e2ee_document_not_found`, else `{ ok: true }`.
- **Workspace privacy gate**: every workspace E2EE route requires
  `workspace.kind === 'personal'` and `workspace.owner_id === user.id`. Missing or foreign
  workspaces return `404 workspace_not_found` (including foreign team workspaces and
  invalid doc names on foreign workspaces, so existence is not leaked); an owned team
  workspace returns `400 workspace_not_personal`. Existing team sync/ACL
  `workspace_not_team` guards and `apps/web/` are unchanged in this stage.
- **Bounds and limits**: strict base64 and 12-byte AES-GCM IV validators; KDF params are a
  discriminated `PBKDF2-SHA256` (`iterations` 100,000..10,000,000) or `Argon2id`
  (`memoryKiB` 8,192..1,048,576, `iterations` 1..20, `parallelism` 1..16) union; wrapped
  keys are 16..1,024 decoded bytes, salts 8..256 bytes; doc names match
  `^(workspace|project|task|note|view):[A-Za-z0-9_-]{1,128}$`; device ids match
  `[A-Za-z0-9._:-]{1,128}`; sequences and key versions are safe integers (`key_version >=
1`). Per-workspace document count is capped at 5,000 (`409
e2ee_document_limit_reached` for new-document updates); uncompacted updates per document
  are capped at 10,000 (`409 e2ee_update_limit_reached`); both limits leave `PUT /snapshot`
  and `DELETE` unblocked so clients can compact or remove documents at the cap.
- **Threat-model limits** (per `docs/permissions-and-privacy.md`): the server stores only
  ciphertext and wrapped key records and cannot decrypt personal content; admins and the
  operator cannot read it. The web app is server-delivered, so a compromised or malicious
  server could serve modified client code and capture the passphrase/key on next load;
  devices are the trust boundary (local storage holds plaintext on an unlocked device);
  metadata and approximate content lengths are visible; losing both passphrase and
  recovery key makes content unrecoverable; server-side search, calendar feeds, MCP writes
  and automations cannot operate on personal content. No client E2EE UI/crypto or
  attachment encryption is added in this phase.

## D45: Phase 3.2 — Remote HTTP MCP server, scoped tokens, opt-in writes, audit and rate limiting

- **Schema (migrations v17, v18, v19, v20 & v21, forward-only)**:
  - `mcp_user_settings` (`user_id` PK FK users `ON DELETE CASCADE`, `write_enabled` 0/1
    default `0`, `updated_at`). Stores per-user opt-in for MCP write mode.
  - `mcp_tokens` (`id` PK, `user_id` FK users `ON DELETE CASCADE`, `label` <=120 chars,
    `token_hash` UNIQUE 64-char lowercase SHA-256 hex, `scope` CHECK `read | agent` default
    `read`, nullable `workspace_ids` / `project_ids` non-empty JSON string arrays, `metadata`
    JSON object default `{}`, `expires_at`, `created_at`, `revoked_at`, `last_used_at`; index
    on `(user_id, created_at DESC, id DESC)`). Plaintext tokens (`kmcp_<base64url>`) are
    returned once on creation and never stored. Migration v18 adds INSERT/UPDATE triggers
    enforcing hash format and valid JSON shapes, and runtime parsing fails closed (`401`) if
    stored scope JSON is corrupted.
  - `mcp_audit_events` (`id` PK, `user_id` FK users `ON DELETE SET NULL`, `token_id` FK
    `mcp_tokens` `ON DELETE SET NULL`, allowlisted `action`, nullable `target_type`/`target_id`,
    nullable `workspace_id`/`project_id` FK `ON DELETE SET NULL`, `outcome` CHECK
    `allowed | denied | rate_limited | error`, nullable `error_code`, nullable `operation_id`
    (v18), sanitized `metadata` JSON default `{}`, `created_at`; indexes on
    `(user_id, created_at DESC, id DESC)`, `(token_id, created_at DESC, id DESC)`,
    `(created_at DESC)`, and `(operation_id)`).
  - Origin & history attribution columns (v18, v19, v20 & v21):
    - `tasks.due_email_origin` / `tasks.due_email_origin_known` (`0 | 1`),
      `tasks.responsible_origin` / `tasks.responsible_origin_known` (`0 | 1`), and
      `task_assignees.origin` / `task_assignees.origin_known` (`0 | 1`).
    - `activity_events.{source, operation_id, mcp_token_id, source_project_id,
body_source_project_id, mentions_source_project_id}` (where v20 tracks prior-version
      origin independently for `body` and `mentions` on `comment_updated`/`comment_deleted`
      without ever falling back to the creation project when unknown).
    - `comments.{project_id, content_project_id, body_project_id, mentions_project_id}`
      (creation project plus independent last-body-edit and last-mentions-edit provenance).
      Because WebSocket/Yjs clients can partially edit ONLY `body` or ONLY `mentions` while
      leaving `edited_at IS NULL`, migrations never treat `edited_at IS NULL` as proof of both
      fields or copy `comments.project_id` blindly. Instead, for tasks with transfer or
      multi-project history, migrations verify `body_project_id` and `mentions_project_id`
      **separately** against `activity_events` (`$.body.to` for `body`, `$.mentions.to` for
      `mentions`) both when `edited_at IS NULL` (matching `comment_created`) and when
      `edited_at IS NOT NULL` (matching `comment_updated` / prior events in
      `[comments.created_at, comments.edited_at]`), leaving any unproven field `NULL`
      (**fail-closed**). Forward-only corrective migration v21 (`mcp_comment_field_origin_repair`)
      repairs already-upgraded v20 databases by re-proving transferred-task `comments`
      independently and clearing `activity_events.{source_project_id, body_source_project_id,
mentions_source_project_id}` to `NULL` on transferred-task `comment_updated` /
      `comment_deleted` rows (including events written after upgrading to v20) so MCP fails
      closed without leaking prior-project text or mentions.
- **Token management & settings REST API** (strictly session-cookie authenticated via
  `requireCookieUser`; Bearer tokens — both session and MCP — are rejected with `401` on all
  `/api/mcp/*` management routes, never falling back to `Authorization`, and responses send
  `Cache-Control: no-store`):
  - `GET /api/mcp/settings` -> `{ settings: { instanceWriteEnabled, userWriteEnabled,
effectiveWriteEnabled, updatedAt } }`.
  - `PATCH /api/mcp/settings` (`{ writeEnabled: boolean }`, unknown keys rejected with `400`)
    atomically updates user-level write opt-in and writes `settings:updated` audit in a single
    SQLite transaction.
  - `GET /api/mcp/tokens` lists the caller's tokens (metadata only; never returns secrets or
    hashes).
  - `POST /api/mcp/tokens` atomically creates a `read` (default) or `agent` token and audits
    `token:created` in one SQLite transaction, with strict key allowlist (`label`, `scope`,
    `workspaceIds`, `projectIds`, `metadata`, `expiresAt`, `expiresInDays`; unknown keys such
    as `projectId`/`workspaceId` return `400 invalid_input`; max 50 active tokens per user).
    Scope restrictions are validated against accessible `team` workspaces/projects (personal
    workspaces return `400 workspace_not_team`; foreign workspaces/projects return
    `404 *_not_found`; mismatched `projectIds` outside `workspaceIds` return
    `400 invalid_input`). Returns `201 { token, plaintext }`.
  - `DELETE /api/mcp/tokens/:id` idempotently revokes the caller's token (`revoked_at`) and
    audits `token:revoked` in one SQLite transaction, resetting in-memory rate-limit buckets
    only after commit.
  - `GET /api/mcp/audit` lists the caller's own audit events with optional `tokenId`,
    `outcome`, `limit` (default 50, max 200), and `offset`.
- **Stateless HTTP JSON-RPC 2.0 endpoint (`POST /api/mcp`)**:
  - Validates `Origin` before reading the request body (missing `Origin` allowed for
    non-browser clients; same-origin and explicit `KANSET_MCP_ALLOWED_ORIGINS` allowed; other
    origins return `403 origin_not_allowed`).
  - Authenticates strictly via `Authorization: Bearer kmcp_...` against `mcp_tokens` (session
    tokens/cookies are rejected with `401`; non-POST returns `405 Allow: POST`).
  - **Pre-body quota & streaming limits**: consumes 1 request rate-limit unit BEFORE reading
    the request stream (so oversized `413` and timed-out `408` bodies spend quota); for valid
    JSON-RPC batches of length `N > 1`, consumes only `N - 1` additional units so batches are
    charged `N` without double-charging. Streaming body reader enforces the 1 MiB byte cap
    incrementally (`413` without buffering unbounded streams) and `KANSET_MCP_BODY_TIMEOUT_MS`
    (default `10000`, `408`). Token validity, user status, and write opt-in are re-verified
    after async body read and again inside write transactions (closing mid-flight
    revocation/expiry/opt-out TOCTOU). `last_used_at` is updated only after an accepted request
    (never on `401`/`403`/`408`/`413`/`429`/`400`, including write rate-limit `429`).
  - Implements MCP Streamable HTTP `2025-03-26`: `initialize` (requiring `protocolVersion`,
    `capabilities`, and `clientInfo.{name,version}`), `ping`, `tools/list`, `tools/call`,
    JSON-RPC 2.0 batching (max 20 items; empty arrays, oversized batches, and batched
    `initialize` rejected with `400 -32600`; notification-only batches return `202` empty
    body), strict integer/string `RequestId` (rejecting `null` and non-integers), silent `202`
    empty-body handling for notifications even with invalid `params`, strict `inputSchema`
    validation on `tools/call` arguments (rejecting unknown keys, wrong types, invalid enum
    values, and out-of-range numbers with JSON-RPC `-32602` before write rate limiting or
    domain execution), and standard JSON-RPC errors (`-32700`, `-32600`, `-32601`, `-32602`,
    `-32003` write disabled, `-32029` rate limited).
  - **Read tools (purely read-only, default)**: `list_workspaces`, `list_projects`,
    `get_project`, `list_tasks`, `get_task`, `list_notes`, `get_note` with filters and
    pagination. `get_project` and `list_tasks` use pure read-only queries
    (`listColumnsReadOnly`/`listTasksReadOnly`) and never call `ensureDefaultColumns()`, so
    read calls never mutate SQLite or Yjs snapshots. Never exposes membership, role, invite,
    settings, token, or E2EE management tools.
  - **Write tools (triple opt-in, atomic)**: `create_task`, `update_task`, `complete_task`,
    `uncomplete_task`, `archive_task`, `unarchive_task`, `add_comment` are listed in
    `tools/list` and callable ONLY when ALL three gates are active: instance config
    `KANSET_MCP_WRITE_ENABLED=true` (default `false`), user `mcp_user_settings.write_enabled`
    (`false` by default), and token `scope = 'agent'`. Every write executes task/comment
    mutation, automations, `activity_events` (`source='mcp'`, `operation_id`, `mcp_token_id`),
    Yjs snapshot sync (throwing `SyncSnapshotError` on corrupted snapshot / checksum mismatch),
    and `mcp_audit_events` (`operation_id`, actual final `workspace_id`/`project_id`) in a
    single SQLite transaction — any failure (including audit failure or corrupted Yjs snapshot)
    rolls back the entire write. Responses include
    `{ ..., attribution: { userId, tokenId, tokenLabel, operationId } }`; hard-delete tools
    are omitted.
- **Zero outbound network actions (including scheduled reminders & Yjs rebuilds)**:
  - The MCP module uses a dedicated `TaskService` wired to a `NotificationService` with
    `DisabledMailer`, ensuring immediate MCP writes never send SMTP emails or enqueue
    `email_status='pending'` rows, and never invoke external HTTP fetches or geocoders.
  - Background `NotificationService.runScheduledNotifications()` requires both `origin = 'user'`
    AND `origin_known = 1` on `tasks.due_email_origin`, `tasks.responsible_origin`, and
    `task_assignees.origin`, suppressing due-reminder emails for MCP-driven tasks/assignees AND
    for tasks with unknown origin (such as legacy Yjs snapshots rebuilt from scratch).
  - `SyncMaterializer` persists server-managed origin metadata (`dueEmailOrigin`,
    `responsibleOrigin`, `assigneeOrigins`, `commentOrigins` with `{ projectId, bodyProjectId,
mentionsProjectId }`, and `commentOriginsVersion: 2`) inside a client-immutable
    `serverOrigin` Y.Map on `task:<id>` snapshots, preserving origins across live WS sync,
    `rebuildDocument`, and full wipe + `rebuildAll`. During in-place `rebuildDocument`
    (without deleting SQLite rows) on legacy v19 or unversioned pre-v21 snapshots, confirmed
    SQLite `project_id`/`body_project_id`/`mentions_project_id` labels are preserved whenever
    comment content matches (never overwritten with synthesized `NULL`s and never falling back
    to v19's single `contentProjectId`), while full-wipe rebuilds from legacy/unversioned
    snapshots fail closed to `*_origin_known = 0` / `NULL` comment provenance. In
    `SyncGateway.persistDocument`, right after `applyDocument` inside the same
    `saveWithCallback` SQLite transaction, `syncTaskServerOriginFromReadModel` synchronizes
    `serverOrigin` from SQLite into the merged Y.Doc before writing `yjs_documents` and pushes
    the resulting diff back to the open Hocuspocus `document` and `acceptedDocumentStates`, so
    concurrent live WS edits across multiple open clients never overwrite MCP origins with
    stale pre-MCP `serverOrigin` state.
- **ACL, automation scope, transferred-task history, and personal E2EE isolation**:
  - User workspace/project roles and `own_only` rules are evaluated dynamically on every tool
    call; foreign or `own_only`-hidden entities return `*_not_found` (anti-enumeration), while
    accessible team entities outside token `workspaceIds`/`projectIds` return `scope_forbidden`
    (and project-scoped tokens cannot read standalone workspace notes).
  - **Automations scope guard & transfer field history**: MCP write calls pass
    `assertTargetScope` into `TaskService` and `AutomationEngine`; every transfer-rule hop
    (including intermediate bounces like `P1 -> P2 -> P1`) and every child task detached during
    transfer is checked for user permissions and token scope BEFORE mutating data, rolling back
    the whole transaction on any out-of-scope target without leaking target DTOs or writing
    runs/history. When a transfer rule drops source-only custom field values, `AutomationEngine`
    records their previous values in `changes.fieldValues.from` (with `null` in `to`) so
    authorized users can restore them from history.
  - **Transferred-task history & comments**: `TaskService` and `SyncMaterializer` update
    `comments.body_project_id` ONLY when `body` actually changes and
    `comments.mentions_project_id` ONLY when `mentions` actually changes, and record prior
    `body_source_project_id` / `mentions_source_project_id` independently on `comment_updated`
    / `comment_deleted` (never falling back to `comments.project_id` when unknown). `get_task`
    filters `comments` against all three columns (`project_id`, `body_project_id`,
    `mentions_project_id`, excluding any comment with a `NULL` or inaccessible project),
    filters `activity` to authorized projects, redacts prior-project source values on
    cross-project transfers (`projectId.from`, `humanId.from`, `status.from`, `parentId.from`,
    `description.from`, `title.from`, `fieldValues.from`, `null` tombstones in
    `fieldValues.to`, `assignees.from`, `tags.from`, prior `automation.to.ruleId`), and
    independently redacts `changes.body.from` (against `body_source_project_id`) and
    `changes.mentions.from` (against `mentions_source_project_id`) on `comment_updated` /
    `comment_deleted` whenever the corresponding field source project is `NULL` or
    inaccessible.
  - **Personal E2EE & audit hygiene**: personal workspaces (`kind='personal'`) are excluded
    from `list_workspaces`, rejected with `workspace_not_team` for owners and
    `workspace_not_found` for other users/admins, and never accessed or written by MCP.
    `recordAuditEvent` enforces an explicit action allowlist (mapping untrusted JSON-RPC
    methods to `rpc:unknown`) and strips secrets, content keys, untrusted IDs on errors/429,
    and any personal workspace/entity IDs.
- **Rate limiting & config**: `McpRateLimiter` enforces per-token sliding-window request and
  write quotas configured via `KANSET_MCP_RATE_LIMIT_WINDOW_MS` (default `60000`),
  `KANSET_MCP_RATE_LIMIT_MAX_REQUESTS` (default `120`), and
  `KANSET_MCP_RATE_LIMIT_MAX_WRITES` (default `30`), returning HTTP `429` with `Retry-After`
  and JSON-RPC `-32029` while auditing `outcome='rate_limited'`. `McpRateLimiter` is
  in-memory and scoped to a single server process (matching KanSet's single-node SQLite
  architecture; multi-node deployments require sticky routing or a shared store). Agent
  accounts, routines, dev-project claim/lease workflows, and web UI remain out of scope (see
  D19/D24).

## D46: Google Drive backup execution

- Phase 3.3 uses a single-process synchronous SQLite and volume snapshot, encrypted with
  scrypt-derived AES-256-GCM before resumable Google Drive upload. The admin supplies a
  Drive OAuth refresh token and a separately held passphrase via a protected file.
- Migration v22 records job status only. Schedule, retention and credentials are instance
  configuration. Retention acts after upload confirmation; restore is an OS administrator
  CLI that authenticates before parsing and writes only to a new directory.
- Abrupt process termination requires manual cleanup of private temporary spool remnants;
  external concurrent writers are unsupported.
- Migration v23 records volume paths so later missing or changed volumes fail closed.
- Migration v24 adds a renewable owner lease and expiry so the scheduler can recover a
  stale job. Synchronous capture must finish before the lease expires.

## D47: Client re-seed recovery

Phase 3.4 provides an explicit owner-only team workspace recovery operation. The client
collects locally stored documents with workspace and project ownership checks; the server
validates ownership again before applying them. Submitted document states replace the
server states rather than merging stale server history into the recovered state. Task
`serverOrigin` is stripped fail-closed because clients cannot establish server provenance.
The server reconciles `project_task_counters` with recovered task IDs without decreasing
existing counters. Migration v25 records audit and idempotency information; a repeated
identical request is safe, while a different request with the same key is rejected.
After commit, active workspace sync connections are revoked.

Personal E2EE recovery is a separate ciphertext-only operation through the key and
relay endpoints, from an unlocked device or encrypted backup. It never uses the team
re-seed endpoint or sends plaintext. Relay sequence numbers belong to the destination;
a snapshot is restored with covered sequence zero so uploaded updates are retained.
This requires an update to create the document and fails if an existing snapshot has
already advanced. Existing keys require explicit opt-in and should be checked by the
operator before continuing.

## D48: Phase 3.5 — One-off OpenTodo migration CLI

- **Scope**: standalone admin CLI (`apps/server/src/migration/opentodo-cli.ts`, built to
  `apps/server/dist/migration/opentodo-cli.js`) for migrating the initial team from an
  `opentodo-export` v1 JSON bundle into a local KanSet SQLite database (`spec.md` §18, D1/D23).
  No REST endpoints, no web UI, no outbound network calls, no automations, and no SMTP emails.
- **Validation (`opentodo-schema.ts`)**: bounded bundle size (`50 MiB`) and entity counts;
  reuses `@kanset/shared` field validators; rejects duplicate `externalId`s, duplicate tag
  names/project prefixes/member emails, dangling cross-references, cross-project/self parents,
  parent cycles, and invalid dates/timestamps/priorities/prefixes with structured errors.
- **Importer (`opentodo-importer.ts`)**: requires an active `--owner-email` and either
  `--create-workspace` or an existing `team` `--workspace-id` owned by that user (personal E2EE
  workspaces rejected fail-closed with `workspace_not_team`). Maps members by normalized email
  (adding mapped users to `workspace_members` as `member`) with clean fallbacks and warnings
  for unmapped assignees/authors. Default `--dry-run` opens the DB read-only (zero writes);
  `--apply` runs inside a single `BEGIN IMMEDIATE` transaction with full rollback on error.
- **Idempotency & consistency**: derives deterministic SHA-256 UUIDs scoped by `(workspaceId,
entityKind, externalId)` and reuses existing workspace tags by case-insensitive name. Creates
  built-in `manager`/`member`/`viewer` project roles, owner `manager` membership, default
  `To do`/`In progress`/`Done` columns when absent, tasks in topological parent-first order with
  sequential `PREFIX-N` IDs synced into `project_task_counters`, fail-closed origin flags
  (`*_origin_known = 0`), full comment provenance, `note_links` via
  `recalculateWorkspaceNoteLinks`, and canonical `yjs_documents` snapshots via
  `SyncMaterializer.syncDocumentFromReadModel` so REST, sync, and `rebuildAll()` stay consistent.
- **Docs**: workflow, format, limits, and security rules live in
  [opentodo-migration.md](opentodo-migration.md).

## D49: Phase 4.1 — Single-tenant Cloud deployment, static web serving and provisioning CLI

- **Server edition config**: `loadServerConfig()` adds optional `webDistDir`
  (`KANSET_WEB_DIST_DIR`, resolved when non-empty), `edition` (`KANSET_EDITION`,
  default `self_hosted` or `cloud`) and `tenantId` (`KANSET_TENANT_ID`). Tenant ids are
  strictly validated against `^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$`; a tenant id is
  optional for `self_hosted` but required for `cloud`. Invalid values fail at startup.
- **Readiness**: `GET /api/ready` runs `SELECT 1` against SQLite and returns
  `200 { status: "ready", edition, tenantId }`, or `503 { status: "unavailable" }`
  when the database is missing or fails. `GET /api/health` keeps its existing
  `{ name, version, status: "ok" }` contract for liveness checks.
- **Static PWA serving (`static.ts`)**: when `webDistDir` contains `index.html` (and a
  realpath-contained index), `GET`/`HEAD` requests serve built assets with strict path
  canonicalization: `path.resolve` plus `realpathSync` containment blocks `..`, encoded
  traversal, null bytes, backslashes and symlinks escaping the dist directory. MIME
  types cover html/js/css/svg/png/webmanifest/json/ico/woff2/map; all responses send
  `X-Content-Type-Options: nosniff`. `/assets/*` is cached
  `public, max-age=31536000, immutable`; `index.html`, `sw.js` and
  `manifest.webmanifest` are `no-cache`. Missing non-file frontend routes fall back to
  `index.html`; missing asset/file requests return 404. `/api/*` and `/sync` are never
  intercepted; unknown `/api/*` routes return `404 { error: "not_found" }`. When
  `webDistDir` is unset (or has no `index.html`), `GET /` keeps the legacy text response.
- **Graceful shutdown**: `index.ts` handles `SIGTERM`/`SIGINT` behind an idempotent
  guard, clears automation/notification/backup sweep timers, stops the HTTP server,
  awaits `gateway.destroy()` and closes SQLite. Container `stop_grace_period` allows the
  shutdown to finish.
- **Container packaging**: multi-stage `Dockerfile` (`node:22-slim`) runs `npm ci` and
  builds server + web, then copies production dependencies and build output into a lean
  runtime running as non-root `node` with `NODE_ENV=production`,
  `KANSET_WEB_DIST_DIR=/app/apps/web/dist`, `/var/lib/kanset` paths, `EXPOSE 3000` and a
  healthcheck against `http://127.0.0.1:3000/api/health`. `docker-compose.yml` is the
  self-hosted single service with persistent `kanset-data` volume, `.env`, healthcheck,
  `no-new-privileges:true` and single-process note per D46. `.dockerignore` excludes
  dependencies, Git metadata, builds, data, secrets and local artifacts; `.env.example`
  documents the new variables.
- **Cloud provisioning (`cloud/provision.ts`, `cloud/cli.ts`)**: pure local deterministic
  bundle generator/validator with no network calls and no hardcoded secrets.
  `provisionSingleTenantInstance()` validates strict tenant id and strict lowercase
  hostname, port/image/backup schedule, refuses an existing output directory unless
  `overwrite: true`, and writes `tenant-manifest.json` (deterministic unique
  `backupInstanceId`, `edition: "cloud"`, tenant/domain, volume paths, image, port,
  `createdAt`), `.env.template` (mode `0600`, `KANSET_EDITION=cloud`, tenant and backup
  ids, container paths, empty secret placeholders) and an isolated
  `docker-compose.yml` (`kanset-<tenantId>`, isolated named volume,
  `no-new-privileges:true`, healthcheck). `validateTenantBundle()` checks
  manifest/env/compose consistency, single-service/volume isolation and rejects
  non-empty secret values or mismatched tenant/backup ids. The CLI entrypoint
  (`dist/cloud/cli.js`) exposes `provision --tenant <id> --domain <host> --out <dir> [--port N] [--image IMG] [--overwrite] [--json]` and `validate <dir> [--json]`.
- **Tests and docs**: `config.test.ts` covers edition/tenant validation and `/api/ready`;
  `static.test.ts` covers MIME/cache headers, SPA fallback, `/api/*`/`/sync` exclusion,
  traversal and symlink escapes; `cloud.test.ts` covers bundle creation/validation,
  invalid inputs, overwrite protection, secret-leak rejection and CLI parsing/execution.
  [deployment.md](deployment.md) documents Compose, static serving, readiness, shutdown
  and the provisioning workflow. No web UI, billing layer or multi-tenant SaaS
  infrastructure is added in this stage.

## D50: Phase 4.2 — Abstract billing and entitlements layer

Cloud uses a provider snapshot with monthly team plan limits. The static provider is
configured through environment variables; no payment SDK or price is built in. Seat
and wallpaper storage checks run inside write transactions. Canceled and suspended
subscriptions block these writes while preserving reads and personal E2EE. Self-hosted
remains unlimited and has no feature gates. No payment credentials are stored in SQLite.

## D52: Phase 4.3c — REST request origin protection

Unsafe REST requests check a supplied Origin against the public Host, including its port,
before route handling. This supports TLS termination without trusting forwarded headers.
Requests without Origin remain available to non-browser clients, but Fetch Metadata identifying
another site or sibling origin is rejected. Bearer-only requests without a session cookie are
exempt except on login and registration; cookie authentication takes precedence over Bearer.
The Bearer-only MCP protocol endpoint retains its own Origin policy. The reverse proxy must
validate and preserve the public Host and prevent direct access to the backend. The check is
host-based, so HTTPS enforcement and secure cookies remain deployment responsibilities.
