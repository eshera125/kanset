export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";

export const migrations: readonly Migration[] = [
  {
    version: 1,
    name: "initial_schema",
    sql: `
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'disabled')),
        created_at TEXT NOT NULL DEFAULT ${NOW}
      );

      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        device_label TEXT,
        last_seen_at TEXT,
        expires_at TEXT,
        created_at TEXT NOT NULL DEFAULT ${NOW}
      );

      CREATE INDEX idx_sessions_user_id ON sessions (user_id);

      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        color TEXT,
        icon TEXT,
        kind TEXT NOT NULL CHECK (kind IN ('personal', 'team')),
        owner_id TEXT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL DEFAULT ${NOW}
      );

      CREATE INDEX idx_workspaces_owner_id ON workspaces (owner_id);

      CREATE TABLE workspace_members (
        workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
        created_at TEXT NOT NULL DEFAULT ${NOW},
        PRIMARY KEY (workspace_id, user_id)
      );

      CREATE INDEX idx_workspace_members_user_id ON workspace_members (user_id);

      CREATE TABLE invites (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
        expires_at TEXT NOT NULL,
        created_by TEXT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL DEFAULT ${NOW}
      );

      CREATE INDEX idx_invites_workspace_id ON invites (workspace_id);
    `,
  },
  {
    version: 2,
    name: "invite_single_use",
    sql: `
      ALTER TABLE invites ADD COLUMN used_at TEXT;
      ALTER TABLE invites ADD COLUMN used_by TEXT REFERENCES users (id) ON DELETE SET NULL;
    `,
  },
  {
    version: 3,
    name: "workspace_groups_and_invite_revocation",
    sql: `
      ALTER TABLE invites ADD COLUMN revoked_at TEXT;

      CREATE TABLE groups (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        UNIQUE (workspace_id, id)
      );

      CREATE INDEX idx_groups_workspace_id ON groups (workspace_id);

      CREATE TABLE group_members (
        group_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        PRIMARY KEY (group_id, user_id),
        FOREIGN KEY (workspace_id, group_id)
          REFERENCES groups (workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, user_id)
          REFERENCES workspace_members (workspace_id, user_id) ON DELETE CASCADE
      );

      CREATE INDEX idx_group_members_workspace_user ON group_members (workspace_id, user_id);
    `,
  },
];
