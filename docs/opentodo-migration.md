# OpenTodo Migration CLI (One-off)

Standalone administrator CLI for migrating the initial team from an OpenTodo JSON export bundle
into a local KanSet SQLite database (`docs/spec.md` §18, `docs/decisions.md` D1/D23/D48).

This is **not** a product feature: there are no REST endpoints, no web UI, no outbound network
requests, no automations, and no SMTP emails.

## Prerequisites

- Built server bundle: `npm run build -w @kanset/server` (emits
  `apps/server/dist/migration/opentodo-cli.js`).
- Existing active KanSet user matching `--owner-email`.
- Local SQLite database file (defaults to `KANSET_DATABASE_PATH` or `./data/kanset.db`).

## Usage

Dry-run is the **safe default** and opens an existing SQLite database in read-only mode (zero
writes):

```bash
node apps/server/dist/migration/opentodo-cli.js \
  --input /secure/path/opentodo-export.json \
  --owner-email owner@example.test \
  --create-workspace \
  --db ./data/kanset.db
```

Apply inside a single `BEGIN IMMEDIATE` transaction (rolls back completely on any error):

```bash
node apps/server/dist/migration/opentodo-cli.js \
  --input /secure/path/opentodo-export.json \
  --owner-email owner@example.test \
  --workspace-id <team-workspace-id> \
  --db ./data/kanset.db \
  --apply \
  --json
```

### Flags

| Flag                   | Description                                                                    |
| ---------------------- | ------------------------------------------------------------------------------ |
| `--input <file.json>`  | Required. Path to the export bundle JSON file (regular file, max 50 MiB).      |
| `--owner-email <mail>` | Required. Email of an active KanSet user who owns (or will own) the workspace. |
| `--workspace-id <id>`  | Target existing `team` workspace where `--owner-email` is an `owner`.          |
| `--create-workspace`   | Create a new `team` workspace owned by `--owner-email`.                        |
| `--db <sqlite-path>`   | Optional. SQLite database path (defaults to `loadDatabaseConfig().path`).      |
| `--dry-run`            | Validate and print planned counts/warnings without DB writes (default).        |
| `--apply`              | Mutate the database inside a single `BEGIN IMMEDIATE` transaction.             |
| `--json`               | Output machine-readable JSON to stdout (or sanitized error JSON to stderr).    |
| `--help`, `-h`         | Print usage text and exit `0`.                                                 |

`--workspace-id` and `--create-workspace` are mutually exclusive (exactly one is required).
`--dry-run` and `--apply` are mutually exclusive.

## Export Format (`opentodo-export` v1)

```json
{
  "format": "opentodo-export",
  "version": 1,
  "workspace": { "name": "Team", "color": "#336699", "icon": "rocket" },
  "members": [{ "externalId": "m-1", "email": "alice@example.test", "displayName": "Alice" }],
  "tags": [{ "externalId": "t-1", "name": "Backend", "color": "#00aa88" }],
  "projects": [
    {
      "externalId": "p-1",
      "name": "Core",
      "prefix": "CORE",
      "description": "Optional description",
      "color": null,
      "icon": null,
      "archivedAt": null,
      "columns": [
        { "externalId": "c-1", "name": "To do", "color": null, "position": 0, "isDone": false },
        { "externalId": "c-2", "name": "Done", "color": null, "position": 1, "isDone": true }
      ]
    }
  ],
  "tasks": [
    {
      "externalId": "task-1",
      "projectExternalId": "p-1",
      "parentExternalId": null,
      "columnExternalId": "c-1",
      "title": "Sample task",
      "description": "",
      "priority": "medium",
      "dueDate": "2026-08-15",
      "dueTime": "14:30",
      "completedAt": null,
      "archivedAt": null,
      "position": 0,
      "createdByExternalId": "m-1",
      "createdAt": "2026-06-01T08:00:00.000Z",
      "updatedAt": "2026-06-01T08:00:00.000Z",
      "assigneeExternalIds": ["m-1"],
      "responsibleExternalId": "m-1",
      "tagExternalIds": ["t-1"],
      "checklists": [
        {
          "externalId": "cl-1",
          "title": "Checks",
          "position": 0,
          "items": [{ "externalId": "ci-1", "title": "Verify", "done": false, "position": 0 }]
        }
      ],
      "comments": [
        {
          "externalId": "cm-1",
          "authorExternalId": "m-1",
          "body": "Comment text",
          "createdAt": "2026-06-02T09:00:00.000Z",
          "editedAt": null
        }
      ]
    }
  ],
  "notes": [
    {
      "externalId": "n-1",
      "projectExternalId": "p-1",
      "title": "Notes",
      "body": "Links to [[CORE-1]].",
      "pinned": false,
      "createdByExternalId": "m-1",
      "createdAt": "2026-06-03T10:00:00.000Z",
      "updatedAt": "2026-06-03T10:00:00.000Z",
      "archivedAt": null
    }
  ]
}
```

### Validation & Limits

- Max bundle size: `50 MiB` (checked before reading full file and before `JSON.parse`).
- Max entity counts: `1,000` members, `1,000` tags, `500` projects, `100` columns/project,
  `50,000` tasks, `50` checklists/task, `200` items/checklist, `2,000` comments/task, `10,000`
  notes.
- Enforces unique `externalId`s within each collection, unique case-insensitive tag names and
  explicit project prefixes, and unique normalized member emails.
- Rejects dangling references (`projectExternalId`, `columnExternalId`, `parentExternalId`,
  `tagExternalIds`, note `projectExternalId`), cross-project parents, self-parents, and cyclic
  `parentExternalId` chains.
- Strictly validates ISO dates/timestamps, priorities, and project prefixes.

## Member Mapping & Fallbacks

- `members[].email` is normalized and matched against active KanSet users.
- Matched users are added to the target `team` workspace as `member` if not already present.
- Unmapped `assigneeExternalIds` / `responsibleExternalId` entries are omitted with structured
  warnings.
- Unmapped task/comment/note author references fall back to the workspace owner with warnings.
- Imported tasks and assignees are written with fail-closed origin flags (`*_origin_known = 0`)
  so scheduled due-reminder emails do not treat migrated data as live user edits.

## Idempotency & Workspace Safety

- Personal E2EE workspaces are rejected fail-closed (`workspace_not_team`).
- Entity IDs are derived deterministically via SHA-256 from `(workspaceId, entityKind,
externalId)`, so re-running `--apply` against the same `--workspace-id` skips existing
  projects, columns, tags (also matched by name), tasks, checklists, checklist items, comments,
  and notes without creating duplicates.
- When `--create-workspace` is used, record the returned `workspaceId` for any subsequent
  idempotent re-run.
- After inserting rows, the importer updates `project_task_counters`, recalculates workspace
  `note_links`, and hydrates canonical `yjs_documents` snapshots (with SHA-256 checksums) so
  REST APIs, Hocuspocus sync clients, and `SyncMaterializer.rebuildAll()` work immediately.

## Security

- Never commit export bundles, user email lists, tokens, passwords, or SQLite database files to
  the repository.
- Run against a backup copy first and inspect the `--dry-run --json` report before using
  `--apply`.
- Error messages are sanitized and never print secrets or raw file contents.
