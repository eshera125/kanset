# Backups and Recovery

## Requirements

- No permanent local backup storage on the server (disk space is constrained).
- Encrypted remote backups with configurable retention.
- Restore onto a fresh server and re-seed from a client when possible.

## v1 target: Google Drive

- Backup target is Google Drive via OAuth.
  - Cloud instances use our shared OAuth client.
  - Self-hosted admins configure their own Google OAuth client ID/secret.
- Each backup job uploads an archive containing:
  - a consistent SQLite snapshot;
  - the attachments file volume;
  - metadata about schema version and backup timestamp.
- The archive is encrypted with a backup passphrase. The passphrase is set by the
  administrator and must be held outside the server (password manager, printed recovery
  sheet, etc.). If only the server stores it, losing the server would make backups
  unusable.
- Temporary streaming/spool files are allowed during a backup but are deleted after
  upload; no backup archive remains on the server disk.
- Configurable schedule and retention; Google Drive upload uses resumable/chunked uploads.
- Personal workspace content is already E2EE ciphertext. Team workspace content is
  encrypted inside the backup archive.

## Restore

1. Provision a clean instance of the same KanSet version.
2. Configure the Google OAuth client and provide the backup passphrase.
3. Restore the latest archive from Google Drive via the CLI/admin flow (download,
   decrypt, restore SQLite and attachments).
4. Clients reconnect and re-sync from the restored server.

Restore is written to a new database/file volume first so a failed restore does not
destroy the current state.

## Re-seed from a client

If backups are older than the latest offline edits, a client that still holds a full
local copy of a team workspace can upload its documents as a fresh server state. This is
an explicit, audited owner action. On an unlocked client, collect the workspace and its
locally available project, task, note and view documents, then submit them to
`POST /api/workspaces/:workspaceId/reseed` with `confirm: true`, a reason and a unique
idempotency key. Only the owner of a team workspace may perform this operation. The
server checks ownership and references, replaces submitted document states rather than
merging them, strips untrusted task `serverOrigin` provenance, and revokes active sync
connections after commit. Retry the identical request with the same key; reusing the
key for different data is rejected. Review completed operations with
`GET /api/workspaces/:workspaceId/reseed/audit`.

Personal E2EE content requires an unlocked device or an encrypted backup and uses only
the existing E2EE key and ciphertext relay routes, never the team re-seed endpoint.
Restore the wrapped key, then encrypted updates and snapshots; no plaintext is sent.
An existing key is rejected unless explicitly allowed. A snapshot needs at least one
update to create its relay document. Sequence numbers are server-specific, so the
client retains uploaded updates by setting the restored snapshot's covered sequence to
zero; an existing newer snapshot can cause the relay to reject this operation. Relay
uploads are not atomic and failures may require manual recovery.

## Not in v1

- S3-compatible storage, WebDAV, and local folder backup targets.
- Automatic multi-provider replication.
- Backup passphrase recovery (there is no server-side backdoor).

## Phase 3.3 server operation

Backups are disabled unless `KANSET_BACKUP_INTERVAL_HOURS` is set. Configure a Google
OAuth client with Drive API enabled and authorize it for the `drive.file` scope with
**offline access**. Supply the resulting refresh token, client ID and client secret
through the service's protected environment. Each installation needs a unique stable
`KANSET_BACKUP_INSTANCE_ID`; changing it makes existing backups invisible to this
installation. Keep the passphrase in a protected file and separately in a password
manager or recovery sheet. Losing it makes the archives unrecoverable.

```
KANSET_BACKUP_INTERVAL_HOURS=24
KANSET_BACKUP_RETENTION=7
KANSET_BACKUP_INSTANCE_ID=replace-with-a-unique-stable-id
KANSET_GOOGLE_CLIENT_ID=...
KANSET_GOOGLE_CLIENT_SECRET=...
KANSET_GOOGLE_REFRESH_TOKEN=...
KANSET_BACKUP_PASSPHRASE_FILE=/run/secrets/kanset-backup-passphrase
KANSET_ATTACHMENTS_DIR=/var/lib/kanset/attachments
KANSET_WALLPAPERS_DIR=/var/lib/kanset/wallpapers
```

Only an instance administrator with access to the service credentials, passphrase and
server filesystem can operate the backup CLI. Do not expose these values to workspace
admins, client applications, logs or source control. The scheduler checks once a minute
and starts the first backup on its next check; subsequent starts are spaced by the
configured interval. Schema v22 stores status and the last remote ID, never credentials
or passphrases. The latest status is in the single `backup_job` row. A failed upload
never triggers retention; after a successful upload and a confirming Drive listing,
oldest scoped backups are deleted until the configured count remains.
Each Google OAuth or Drive request, including its response body, has a 60-second timeout;
each Drive operation has a one-hour deadline, and listings are limited to 100 pages. If
an upload receives HTTP 401, the worker refreshes its access token and queries the
resumable session before continuing.

The snapshot uses SQLite `VACUUM INTO` and captures attachments and wallpapers while the
server event loop is blocked. Run exactly **one** KanSet server process against a given
SQLite database and its volumes; external writers to the database or volumes are not
coordinated. The configured volume directories must not contain the temporary directory.
On a new installation started with backups enabled, the server creates empty volume
directories and records their paths in schema v23. On an existing installation, create
the directories before enabling backups. Once recorded, a missing or changed volume fails
closed. After a restore to different paths, an administrator must review the restored
volumes and update the `backup_volumes` paths before enabling backups.
Large volumes block the server during capture and need temporary disk space. Files and
SQLite are encrypted using AES-256-GCM with a fresh salt and nonce; scrypt derives the
key. Temporary directories are private and removed on completion or ordinary errors.
A lease is renewed once a minute and expires after 15 minutes; the scheduler retries an
expired or legacy running job. Synchronous capture blocks renewal, so it must finish within
the lease period. A forced termination or machine crash can leave `kanset-backup-*` or
`kanset-download-*` directories under the process temporary directory, including a
plaintext SQLite snapshot or authenticated restore staging data. After stopping all
KanSet processes, an administrator must remove those remnants before restarting the
scheduler.

## Restore drill

Build the same or a newer compatible KanSet version. Set the same Drive OAuth settings,
instance ID and passphrase-file path in the administrator's environment, including
`KANSET_BACKUP_INTERVAL_HOURS` (the CLI does not start the scheduler). Then run:

```
node apps/server/dist/backups/cli.js list
node apps/server/dist/backups/cli.js restore BACKUP_ID /absolute/path/to/new-restore-directory
```

The destination must not exist. The CLI downloads only an archive belonging to the
configured Drive scope, verifies the authentication tag before interpreting its contents,
checks paths and SQLite integrity, and creates a new directory containing
`database.sqlite`, `attachments/`, and `wallpapers/`. Stop the service and configure a
fresh instance to use those paths only after inspecting the restore. No existing database
or volume is replaced by the command. Older unversioned notification-origin snapshots
are treated conservatively by the sync materializer; independently validate historical
v19 recovery before enabling mail. This flow does not implement client re-seeding.

### Drill checklist

- Record the version, backup ID and drill time. Use an isolated instance and a destination
  that does not exist; keep the live database and volumes untouched.
- Confirm that the passphrase is available independently of the server. List the scoped
  backups and restore one using the commands above. Never put credentials or the
  passphrase in the drill record.
- Check that `database.sqlite`, `attachments/`, and `wallpapers/` are present. Verify
  SQLite integrity, apply migrations with the compatible server version and confirm a
  second migration run applies nothing. Compare representative attachment and wallpaper
  bytes against the originals.
- Start the isolated instance with the restored paths. Sign in and check a representative
  workspace, project, tasks and wallpaper through the application. The current server
  has no attachment download API, so inspect attachment files directly.
- In the isolated drill, verify that a wrong passphrase, a corrupted archive and an
  existing destination are rejected and leave the live data intact. Record the results,
  gaps and recovery time; investigate failures before relying on the backup.
- Before enabling backups on the restored instance, review and update the registered
  `backup_volumes` paths as described above. Cutover is a separate administrator action.
