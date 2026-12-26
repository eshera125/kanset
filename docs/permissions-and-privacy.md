# Permissions and Privacy

## Tenancy model

- **Personal workspace**: one per account (plus any additional private workspaces). E2EE,
  unreadable by other users and by the instance admin/server operator.
- **Team workspace**: shared space with members, groups and invite links. Content is
  plaintext on the server so server-side features work.
- Projects live inside a workspace. A project is private until shared with workspace
  members/groups.

## Workspace roles

| Capability                       | Owner | Admin | Member                 |
| -------------------------------- | ----- | ----- | ---------------------- |
| Manage workspace settings/delete | Yes   | No    | No                     |
| Manage members and groups        | Yes   | Yes   | No                     |
| Create projects                  | Yes   | Yes   | Yes*                   |
| Invite links                     | Yes   | Yes   | No                     |
| View workspace projects          | Yes   | Yes   | Per project membership |

\* Configurable by workspace policy; default allows members to create private projects.

## Project roles

- Built-in presets: `manager`, `member`, `viewer`, plus custom roles with action flags.
- Flags include: view project, edit tasks, manage board/columns, manage stickers/fields,
  manage automations, manage members, comment, and visibility mode:
  - **All tasks** — can see every task in the project.
  - **Own tasks only** — can see and edit only tasks assigned to them.
- Default is project-level; per-column or per-task ACLs are not part of v1.
- Sharing a project adds a member or group with a role. Custom roles are defined per
  project.

## Personal workspace privacy (E2EE)

Requirement: **no one else may read a personal workspace**, including the instance owner
or server administrator.

Design:

- Content is encrypted on the user's device before sync. The server stores ciphertext and
  a wrapped key record only.
- Public metadata remains visible (counts, timestamps, structure). Task titles, notes,
  comments, places, attachments and other human-written content are encrypted.
- Server-side MCP, calendar feeds, search and automations cannot read personal content.
  Local search/filter/views work on decrypted local data. A local MCP bridge can be
  added later if needed.
- Team workspaces are plaintext on the server by design; their members can read them,
  and the server operates on them for search, automations, calendar and MCP.

Honest threat-model limits:

- The web app is delivered by the server. A compromised or malicious server could serve
  modified client code and capture the passphrase/key on next load. Installed PWA code
  signing checks are desirable but not a complete guarantee on the web.
- Devices are the trust boundary: local storage contains plaintext on an unlocked device.
- Metadata and approximate content lengths are visible.
- Lost passphrase and recovery key means unrecoverable content.

See [sync-and-offline.md](sync-and-offline.md) for the encrypted channel and
[spec.md](spec.md) for scope.

## Sharing and moving projects

- Moving/sharing a project from Personal to a team workspace is an explicit user action.
- The selected project is copied/re-encrypted into the team scope; other personal data
  stays encrypted.
- The user can delete the personal copy after transfer; the team copy belongs to the
  team workspace.
- Removing a member drops the project/tasks from their devices on the next sync, but
  cannot erase data they already exported.

## MCP and agent tokens

- Read tools by default; write tools require instance-level owner opt-in, user-level
  opt-in, and a dedicated `agent` token.
- Tokens are scoped to a user and optionally to workspaces/projects; they obey the same
  roles as the user.
- No tool changes memberships, settings, tokens or encryption. No outbound network
  actions.
- Writes are attributed to the token/actor, visible in history and audit, reversible
  through history/trash.
- Agent accounts, routines and dev-project claim/lease are deferred.

## Admin abilities and limits

- Instance/workspace admins manage accounts, memberships, projects, settings and
  deactivation.
- Admins cannot read E2EE personal workspace content through the UI, database, backups
  or APIs.
- Admins can deactivate an account or delete it (after transferring ownership rules),
  but deactivation never exposes personal content.
