# KanSet Product Specification (v1)

Status: agreed during product discovery; pre-alpha. This document is the source of truth
for scope. Implementation details live in the linked docs.

## 1. Vision

KanSet is a self-hosted, local-first team task manager that feels like a focused clone of
YouGile's workflow, while working offline and keeping private personal spaces truly
private. It is built to grow with a team, to be extended by assistants through MCP, and
to sustain itself commercially through a managed Cloud offering.

## 2. Tenancy and workspaces

- An account can belong to multiple workspaces and has a default **Personal** workspace.
- Additional **team workspaces** can be created. Each workspace owns its projects,
  labels, custom fields, places, views and members.
- Workspace membership: `owner`, `admin`, `member`; groups and invite links.
- Projects are private until explicitly shared with workspace members or groups.
- **Personal workspaces are end-to-end encrypted** and unreadable by anyone else,
  including the server operator/instance admin. Their content is encrypted on the client;
  the server stores ciphertext. Metadata (rough counts, timestamps) remains visible.
- Team workspaces are plaintext on the server so that server-side search, automations,
  calendar feeds and MCP work.
- Sharing from a personal workspace is an explicit action: the selected project is
  copied/moved into the team scope. Remaining personal data stays encrypted and private.
- Projects can be moved between workspaces by their owner.

## 3. Projects and board structure

- `workspace → projects → one board per project`. Multiple boards per project are not
  supported.
- Board columns are grouped by a field: `status` by default, or priority, assignee, tag,
  task type or any custom field. Dragging a card to another column changes that field.
- Columns can be reordered and hidden. Column colors and task order are configurable.
- Tasks have human-readable IDs with a project prefix (e.g. `KAN-42`).
- Board structure follows dotpm's board model, not its storage internals.

## 4. Views

- Primary view: Kanban board.
- Secondary views: table/list (bulk edit, filters, sorting) and calendar.
- No Gantt, timeline, dependencies or milestones in v1.
- Saved views: named combination of filter, sort, grouping, hidden columns and scope.
  Scope can be a project, its sub-projects, selected projects, or the whole workspace.
  Saved views are shared according to permissions.
- Cross-project summary columns driven by arbitrary filter queries (YouGile "сводки") are
  deferred to phase 2.
- Personal "My tasks" view shows tasks assigned to the current user across accessible
  projects.

## 5. Tasks

- Fields: title, rich description (history/restore), status, priority, due date with
  optional time, multiple assignees, responsible user, tags, project, parent task,
  stickers/custom fields, attachments.
- Subtasks to any depth. Multiple checklists per task, with progress.
- Recurring tasks with simple rules (daily/weekly/monthly and next occurrences).
- Task templates.
- Duplicate, archive, bulk actions (move, assign, set stickers, complete, archive,
  delete when permitted).
- Comments with visible author, mentions, and per-task activity history.
- Single `due` date/time; separate `start`, `deadline` and `someday` fields are not part
  of v1.
- No task chats and no chat subscriptions; comments replace conversations.

## 6. Stickers / custom fields

- Stickers are the visible chip representation of task fields.
- System stickers: assignees, due date, priority, recurrence, comments/attachments count.
- Custom stickers are typed field definitions scoped to a workspace and enabled per
  board with order, label, color and icon.
- Types: text, number (optional sum per column), date, single-select, multi-select,
  checkbox, link, person.
- Time tracking, stopwatch and countdown timers are not part of v1.

## 7. Automations and handoffs

Server-executed when an accepted operation arrives, including operations synced from an
offline device. Idempotent and deterministic. No general visual rule builder in v1.

- Auto-move to a configured done column when a task is completed.
- Auto-complete when a task is dropped into a configured done column.
- Auto-archive completed tasks (optionally after a delay).
- Handoff/transfer rules: from selected columns, move to a target board/column and
  add/remove assignees and stickers, adjust watchers.
- On create: default and required stickers, auto-assign to author or a specific user.
- On-drop rules per column (e.g. set status, stickers, due date, assignee).

## 8. Notifications

- Every notification is optional and off by default.
- Per-user toggles for event types and channels: in-app, optional email via SMTP.
- Events: assignment, mention, comment, due reminders (at due and before due).
- Web push is deferred.

## 9. Notes

- Rich markdown editor; notes can be attached to a project (many per project) or kept as
  standalone notes in a workspace.
- Sharing follows the project/workspace scope.
- Wiki-style links between notes, tasks and projects, with backlinks; search and pinning.
- No folder hierarchy; projects and labels organize notes.

## 10. Places

- Shared workspace places: name, address, coordinates.
- Tasks can reference a place; a task can also carry an ad-hoc address/coordinates.
- Map and address geocoding via a server-side OpenStreetMap-compatible provider, so maps
  can be disabled and privacy is controllable.
- New team members see the same saved places and linked tasks.
- Geofence/location reminders are not part of v1.

## 11. Calendar and ICS

- Built-in calendar showing due tasks across accessible projects/workspaces.
- Read-only ICS feeds:
  - subscribe to external Google/Outlook/other iCal calendars next to tasks;
  - publish a personal task feed that can be subscribed to from Google Calendar.
- Two-way Google Calendar OAuth sync is deferred to a later phase.

## 12. MCP

- Remote HTTP MCP endpoint with read tools by default.
- Write tools only with explicit instance-level and user-level opt-in and a dedicated
  token; tokens are scoped to the user and optionally to workspaces/projects.
- Every write is attributed, rate-limited, audited and reversible through history/trash.
- No outbound network actions (no webhooks, email or external requests from tools).
- Agent accounts, routines and the dev-project agent workflow (claim/lease, PR links)
  are deferred.

## 13. Permissions and privacy

- Workspace roles plus custom project roles with action flags and an "own tasks only"
  visibility/editing mode.
- Permissions at project/board level; per-column/per-task ACLs are not part of v1.
- Personal workspace E2EE as described in section 2 and
  [permissions-and-privacy.md](permissions-and-privacy.md).
- Server operators can deactivate accounts and manage memberships, but cannot read
  personal workspace content.

## 14. Backups and recovery

- Remote-only backups in v1. No permanent local backup storage on the server.
- Backup target: Google Drive via OAuth (Cloud uses our OAuth client; self-host admins
  configure their own client credentials).
- Backups contain a SQLite snapshot and attachments, encrypted with a backup passphrase
  held by the administrator outside the server.
- Configurable schedule and retention; temporary streaming/spool files are removed after
  upload.
- Restore CLI/admin flow plus client re-seed (a client with a full local copy can
  repopulate a fresh server).
- S3-compatible/WebDAV and local folder targets are deferred.

## 15. Out of scope for v1

Chats/messenger (personal, group, task chat, video, voting), CRM, Campus/AI employees,
a separate wiki/knowledge base (notes replace it), mirror tasks/columns, reports and
analytics, "time in columns", Gantt/timeline/dependencies/milestones, time tracking and
timers, multiple boards per project, email-to-task, GitHub/GitLab issue import, webhooks,
query-based summary columns, SSO and guest seats.

## 16. Commercial model

- License: AGPL-3.0-only; all code public, including any Cloud-specific code.
- Free self-hosted edition with no user limit and no feature paywall.
- Paid Cloud: managed single-tenant instances, monthly team plans (pricing to be decided
  later), abstract billing provider and team/seat limits built in from the start.
- No separate Pro add-on tier.

## 17. UI direction

Visual reference is YouGile (inspiration only, no brand assets): per-project/board
wallpapers from a built-in gallery or upload, translucent glass panels and sidebar,
compact cards with sticker chips, project tree in the sidebar, view tabs at the top,
light/dark themes. See [ui-guidelines.md](ui-guidelines.md).

## 18. Migration

Importing from OpenTodo is a one-off migration CLI for the initial team, not a product
feature. Generic CSV import may be added later.
