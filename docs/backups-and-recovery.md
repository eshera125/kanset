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
an explicit, audited admin action. Personal E2EE content can only be restored from an
unlocked device or an encrypted backup.

## Not in v1

- S3-compatible storage, WebDAV, and local folder backup targets.
- Automatic multi-provider replication.
- Backup passphrase recovery (there is no server-side backdoor).
