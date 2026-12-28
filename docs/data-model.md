# Data Model

Status: conceptual model for v1. Tables are materialized in SQLite for team workspaces;
Yjs documents are the source of truth for content. Personal workspace content is
encrypted on the client.

## Core entities

### Account and sessions

- `User`: id, email, display name, password hash, state (active/disabled), created_at.
- `Session`: token/session record, device label, last_seen.
- `EncryptionKeyRecord` (personal E2EE): wrapped account key, passphrase salt/params,
  wrapped recovery key; server cannot decrypt.

### Workspaces

- `Workspace`: id, name, color, icon, kind (`personal` | `team`), owner, created_at.
- `WorkspaceMember`: workspace_id, user_id, role (`owner` | `admin` | `member`).
- `Group`: workspace_id, name, members.
- `Invite`: workspace_id, token hash, role, expires_at, created_by.

### Projects and views

- `Project`: workspace_id, name, color, icon, prefix (task ID), description, archived_at,
  background (preset ID or `upload:<projectId>` marker), board settings (default group
  field, done column).
- `ProjectWallpaper`: project_id (PK), storage_key, filename, mime (`image/png`,
  `image/jpeg`, `image/webp`), size_bytes, checksum, uploaded_by, timestamps; file lives
  under `KANSET_WALLPAPERS_DIR` (see D42).
- `ProjectMember`: project_id, user_id or group_id, role_id.
- `ProjectRole`: project_id, name, permission flags, `own_only` visibility mode.
- `SavedView`: workspace/project scope, kind (`board` | `table` | `calendar`), grouping
  field, filters, sort, hidden columns, column order, pinned; shared visibility follows
  scope permissions; `My tasks` is a virtual personal view.

### Tasks

- `Task`: id, project_id, human_id (`KAN-42`), title, description, status (column id),
  priority, due_date, due_time (optional), completed_at, archived_at, created_by,
  assignees (with `origin`: `user` | `mcp` and `origin_known`: `0 | 1`), responsible (with
  `responsible_origin` and `responsible_origin_known`), `due_email_origin` (`user` | `mcp`)
  and `due_email_origin_known` (`0 | 1`, suppresses scheduled due emails for MCP-driven or
  unknown-origin tasks), parent_id, place_id (optional), ad-hoc address/latitude/longitude,
  position, created_at, updated_at.
- `Column`: project_id, name, color, position, is_done_column.
- `Checklist` / `ChecklistItem`: task_id, title, done, position.
- `TaskFieldValue`: task_id, field_id, value (typed).
- `StickerDefinition` / custom field: workspace-scoped: id, name, type (`text`, `number`,
  `date`, `select`, `multi_select`, `checkbox`, `link`, `person`), options (label/color/
  icon), visible_on_boards with order.
- `Tag`: workspace_id, name, color; tasks reference tag ids.
- `RecurrenceRule`: task_id, rule, next_occurrence; occurrences spawn tasks.
- `TaskTemplate`: workspace/project scoped defaults.
- `Comment`: task_id, project_id (originating project at creation; `NULL` when unproven on
  legacy transferred tasks), body_project_id (project of last body edit; `NULL` when
  unproven), mentions_project_id (project of last mentions edit; `NULL` when unproven),
  content_project_id (legacy aligned provenance column), author_id, body, mentions,
  created_at, edited_at.
- `Attachment`: task/comment id, name, mime, size, sha256, storage key, encrypted flag.
- `ActivityEvent`: task/project id, actor, field changes (including prior/deleted custom
  field values on transfer rules), source (`user` | `mcp`), operation_id, mcp_token_id,
  body_source_project_id / mentions_source_project_id (independent originating projects of
  prior comment body and mentions on `comment_updated`/`comment_deleted`, `NULL` when
  unproven), source_project_id (legacy aligned source column), timestamp; powers history,
  MCP write correlation, redaction, and undo.
- `Place`: workspace_id, name, address, lat, lon, created_by.
- `Reminder`: task_id, user_id, offset/at, dismissed_at (personal per user).
- `Notification`: user_id, kind, task/comment reference, read_at (personal).

### Notes

- `Note`: workspace_id, project_id (optional), title, body doc, labels (optional), pinned,
  created_by, timestamps.
- Links/backlinks are derived from note bodies (`[[...]]`).

### Automations

- `BoardAutomationSetting`: per-project/board flags (auto-move on complete,
  auto-complete on drop, auto-archive, auto-assign, required stickers).
- `TransferRule`: source columns, target project/column, add/remove assignees/stickers,
  watchers.
- `OnDropRule`: column drop actions (status, stickers, due, assignee).
- Custom rule builder is not part of v1.

### Calendar, MCP, backups

- `CalendarFeedToken`: user_id, token hash, created_at, revoked_at.
- `McpUserSetting`: user_id (PK), write_enabled (opt-in flag, default false), updated_at.
- `McpToken`: id, user_id, label, token_hash (64-char lowercase SHA-256 hex, plaintext
  shown once), scope (`read` | `agent`), optional workspace_ids / project_ids non-empty
  JSON string arrays (trigger-validated), metadata JSON object, expires_at, created_at,
  revoked_at, last_used_at.
- `McpAuditEvent`: id, user_id, token_id, allowlisted action, target_type, target_id,
  workspace_id, project_id, outcome (`allowed` | `denied` | `rate_limited` | `error`),
  error_code, operation_id (links to `activity_events`), sanitized metadata JSON,
  created_at; never stores secrets, task/comment bodies, untrusted method strings, or
  personal E2EE workspace identifiers/content (see D45).
- `BackupJob`: target (`google_drive`), schedule, retention, last status, passphrase
  verifier; no backup content stored locally.

## Mapping to Yjs documents

| Document         | Content                                                                                                  | SQLite read model (team only)                  |
| ---------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `project:<id>`   | project metadata, board config, field visibility                                                         | projects, columns, project_roles               |
| `task:<id>`      | task fields, checklists, sticker values, comments, attachments refs, client-immutable `serverOrigin` map | tasks, checklists, task_field_values, comments |
| `note:<id>`      | note body and metadata                                                                                   | notes, note_links                              |
| `view:<id>`      | saved view definition                                                                                    | saved_views                                    |
| `workspace:<id>` | workspace settings and links                                                                             | workspaces, members, groups                    |

Team `places` are stored in SQLite and exposed over REST (not inside `workspace:<id>` Yjs
documents); tasks carry `placeId`, `address`, `latitude` and `longitude` in `task:<id>`.

Personal workspace documents use the same Yjs shapes but are stored as ciphertext only;
no server read models exist for them.

Phase 3.4 migration v25 adds `reseed_operations`: operation ID, workspace and actor
foreign keys, idempotency key, SHA-256 request digest, reason, completed outcome,
document count and timestamps. The workspace/key pair is unique; an index orders
workspace audit records by creation time and operation ID. Workspace deletion cascades
to its operations, while actor deletion is restricted.

Phase 3.3 migration v22 stores a single `backup_job` status record. The schedule and
retention are instance configuration; OAuth credentials and the backup passphrase are
not stored in SQLite. Retention is applied only after a successful Drive upload.
Migration v23 records the configured backup volume paths to detect missing or changed
volumes on subsequent starts. Migration v24 adds the backup lease owner and expiry for
interrupted-job recovery.

Phase 4.2 migration v26 adds the single-row `instance_entitlements` table. It records
plan, monthly cycle, subscription status, optional seat and storage limits, period end,
provider, external subscription ID and update time. Payment credentials are never stored.
