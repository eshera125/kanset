# Sync and Offline Behaviour

## Why Yjs

KanSet uses **Yjs + Hocuspocus** for conflict-free merging. There is no custom operation
log or custom CRDT. A Yjs document stores a task, note, project or workspace, typically
as nested `Y.Map`/`Y.Array`/text values. Offline edits produce Yjs updates that merge
automatically when the client reconnects.

## Document granularity

- `workspace:<id>` — workspace metadata (name, color, memberships in read models).
- `project:<id>` — project metadata, board configuration, custom field enablement.
- `task:<id>` — all task fields, checklists, sticker values and comment references.
- `note:<id>` — note body (TipTap/ProseMirror Y.XmlFragment or Y.Text) and metadata.
- `view:<id>` — saved view definition.
- Small workspace metadata and memberships are also stored relationally for auth checks.

One document per entity makes per-document authorization possible. A client only opens
and caches documents it is allowed to access.

## Team workspace sync

1. On sign-in or workspace open, the client asks the API for the IDs of permitted
   documents (projects, tasks, notes) based on workspace/project roles.
2. The client connects to Hocuspocus over WebSocket and authenticates each document.
   The server checks membership, project role and the task's assignees for the
   `own tasks only` mode. Viewers get a read-only connection.
3. Document updates are exchanged and applied locally. Offline updates are persisted
   locally and sent on reconnect; Yjs merges them automatically.
4. The server persists updates and runs materialization into SQLite read models.
   Automations run after accepted document transactions.

Conflict semantics are Yjs's CRDT semantics: concurrent changes to different map keys
merge; concurrent edits to text merge; the same scalar field resolves by Yjs conflict
resolution. UI can surface a conflict indicator for scalar conflicts when needed.

## Offline storage

- Client persistence uses IndexedDB (one logical store for all permitted Yjs documents).
- The app works offline: open tasks, edit, move cards, add comments, edit notes, create
  tasks. Queued updates are sent when connectivity returns.
- Data is available only for workspaces/projects the user is currently a member of.
- Removing a user from a project/workspace disconnects document sessions and clears
  revoked documents locally at the next sync. The user may have already seen or exported
  data while permitted; revocation cannot erase an external copy.

## Personal workspace E2EE channel

- Personal workspace documents are encrypted on the client before leaving the device.
  The server receives opaque encrypted updates and stores them per document/device.
- Devices merge Yjs updates locally after decryption. The server never holds the key.
- Key hierarchy: random account key (AES-256-GCM), wrapped with a passphrase-derived key
  (Argon2id/PBKDF2) and a one-time recovery key; the server stores only the wrapped key
  record.
- Personal search, filters, views and automations run on the client. The server cannot
  serve personal search, calendar feeds or MCP writes because it cannot read content.
- Attachments in personal workspaces are encrypted client-side in chunks before upload.
- Losing both the passphrase and recovery key means the content cannot be recovered by
  anyone, including the server operator.

## Attachments

- Uploaded via HTTP with permission checks; metadata is referenced in Yjs documents.
- Team workspace files are stored as-is on the server volume (or later S3-compatible
  storage). Personal workspace files are encrypted envelopes.
- Attachment access is checked again on download.

## Per-document ACL and roles

- Hocuspocus `onAuthenticate` validates the token and the document name against current
  memberships and project roles. A read-only connection prevents writes from viewers.
- `own tasks only` mode syncs only task documents where the user is an assignee and
  serves filtered read models for boards/lists.
- Role/membership changes are propagated immediately by closing affected connections.

## Re-seed and restore

- A server restore from backup brings back SQLite plus the file volume.
- If a server is lost without a recent backup, a client with a full local copy of a team
  workspace can re-upload its Yjs documents as a new server state (re-seed). This is an
  explicit admin action and must be audited.
- Personal workspace data can be restored from encrypted backups or from another
  unlocked device; the server cannot decrypt it.

## Convergence and load tests

The server sync integration suite covers offline Yjs edits from multiple clients,
REST changes, reconnect, SQLite materialization and `rebuildAll`. Its smoke scenario
sends 100 edits across ten task documents and checks the SHA-256 of persisted
snapshots. It is a bounded regression check, not a throughput benchmark. The web
sync suite checks multiple IndexedDB edits survive a client restart and reconnect.

Run `npx vitest run apps/server/src/sync/sync.test.ts` and
`npx vitest run apps/web/src/sync/sync.test.ts` in the test environment.
