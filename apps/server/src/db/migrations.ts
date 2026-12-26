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
  {
    version: 4,
    name: "projects_roles_and_members",
    sql: `
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        color TEXT,
        icon TEXT,
        prefix TEXT NOT NULL COLLATE NOCASE,
        description TEXT,
        background TEXT,
        archived_at TEXT,
        board_default_group_field TEXT NOT NULL DEFAULT 'status',
        board_done_column_id TEXT,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW},
        UNIQUE (workspace_id, prefix),
        UNIQUE (workspace_id, id)
      );

      CREATE INDEX idx_projects_workspace_id ON projects (workspace_id);
      CREATE INDEX idx_projects_workspace_archived ON projects (workspace_id, archived_at);

      CREATE TABLE project_roles (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL COLLATE NOCASE,
        preset TEXT CHECK (preset IN ('manager', 'member', 'viewer')),
        builtin INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0, 1)),
        view_project INTEGER NOT NULL DEFAULT 0 CHECK (view_project IN (0, 1)),
        edit_tasks INTEGER NOT NULL DEFAULT 0 CHECK (edit_tasks IN (0, 1)),
        manage_board INTEGER NOT NULL DEFAULT 0 CHECK (manage_board IN (0, 1)),
        manage_fields INTEGER NOT NULL DEFAULT 0 CHECK (manage_fields IN (0, 1)),
        manage_automations INTEGER NOT NULL DEFAULT 0 CHECK (manage_automations IN (0, 1)),
        manage_members INTEGER NOT NULL DEFAULT 0 CHECK (manage_members IN (0, 1)),
        comment INTEGER NOT NULL DEFAULT 0 CHECK (comment IN (0, 1)),
        own_only INTEGER NOT NULL DEFAULT 0 CHECK (own_only IN (0, 1)),
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW},
        UNIQUE (project_id, id),
        UNIQUE (project_id, name),
        FOREIGN KEY (workspace_id, project_id)
          REFERENCES projects (workspace_id, id) ON DELETE CASCADE,
        CHECK ((builtin = 1 AND preset IS NOT NULL) OR (builtin = 0 AND preset IS NULL))
      );

      CREATE INDEX idx_project_roles_project_id ON project_roles (project_id);
      CREATE INDEX idx_project_roles_workspace_id ON project_roles (workspace_id);
      CREATE UNIQUE INDEX idx_project_roles_project_preset
        ON project_roles (project_id, preset) WHERE preset IS NOT NULL;

      CREATE TABLE project_members (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        user_id TEXT,
        group_id TEXT,
        role_id TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW},
        CHECK (
          (user_id IS NOT NULL AND group_id IS NULL) OR
          (user_id IS NULL AND group_id IS NOT NULL)
        ),
        FOREIGN KEY (workspace_id, project_id)
          REFERENCES projects (workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, user_id)
          REFERENCES workspace_members (workspace_id, user_id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, group_id)
          REFERENCES groups (workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY (project_id, role_id)
          REFERENCES project_roles (project_id, id) ON DELETE RESTRICT
      );

      CREATE UNIQUE INDEX idx_project_members_project_user
        ON project_members (project_id, user_id) WHERE user_id IS NOT NULL;
      CREATE UNIQUE INDEX idx_project_members_project_group
        ON project_members (project_id, group_id) WHERE group_id IS NOT NULL;
      CREATE INDEX idx_project_members_workspace_id ON project_members (workspace_id);
      CREATE INDEX idx_project_members_role_id ON project_members (role_id);

      CREATE TRIGGER trg_projects_delete_children
      BEFORE DELETE ON projects
      BEGIN
        DELETE FROM project_members WHERE project_id = OLD.id;
        DELETE FROM project_roles WHERE project_id = OLD.id;
      END;
    `,
  },
  {
    version: 5,
    name: "tasks_board_tags_comments_and_activity",
    sql: `
      CREATE TABLE columns (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL,
        color TEXT,
        position INTEGER NOT NULL DEFAULT 0,
        is_done_column INTEGER NOT NULL DEFAULT 0 CHECK (is_done_column IN (0, 1)),
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW},
        UNIQUE (project_id, id),
        FOREIGN KEY (workspace_id, project_id)
          REFERENCES projects (workspace_id, id) ON DELETE CASCADE
      );

      CREATE INDEX idx_columns_project_position ON columns (project_id, position);

      CREATE TABLE project_task_counters (
        project_id TEXT PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
        last_number INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        human_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        column_id TEXT REFERENCES columns (id) ON DELETE SET NULL,
        priority TEXT NOT NULL DEFAULT 'none'
          CHECK (priority IN ('none', 'low', 'medium', 'high', 'urgent')),
        due_date TEXT,
        due_time TEXT,
        completed_at TEXT,
        archived_at TEXT,
        created_by TEXT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
        responsible_user_id TEXT REFERENCES users (id) ON DELETE SET NULL,
        parent_id TEXT REFERENCES tasks (id) ON DELETE SET NULL,
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW},
        UNIQUE (project_id, human_id),
        UNIQUE (project_id, id),
        FOREIGN KEY (workspace_id, project_id)
          REFERENCES projects (workspace_id, id) ON DELETE CASCADE
      );

      CREATE INDEX idx_tasks_project_column ON tasks (project_id, column_id, position);
      CREATE INDEX idx_tasks_project_parent ON tasks (project_id, parent_id);
      CREATE INDEX idx_tasks_project_archived ON tasks (project_id, archived_at);
      CREATE INDEX idx_tasks_responsible ON tasks (responsible_user_id);

      CREATE TABLE task_assignees (
        task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        PRIMARY KEY (task_id, user_id)
      );

      CREATE INDEX idx_task_assignees_user_id ON task_assignees (user_id);

      CREATE TABLE checklists (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW},
        UNIQUE (task_id, id)
      );

      CREATE INDEX idx_checklists_task_position ON checklists (task_id, position);

      CREATE TABLE checklist_items (
        id TEXT PRIMARY KEY,
        checklist_id TEXT NOT NULL,
        task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW},
        FOREIGN KEY (task_id, checklist_id)
          REFERENCES checklists (task_id, id) ON DELETE CASCADE
      );

      CREATE INDEX idx_checklist_items_checklist_position
        ON checklist_items (checklist_id, position);
      CREATE INDEX idx_checklist_items_task_id ON checklist_items (task_id);

      CREATE TABLE tags (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
        name TEXT NOT NULL COLLATE NOCASE,
        color TEXT,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW},
        UNIQUE (workspace_id, name),
        UNIQUE (workspace_id, id)
      );

      CREATE INDEX idx_tags_workspace_id ON tags (workspace_id);

      CREATE TABLE task_tags (
        task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
        tag_id TEXT NOT NULL REFERENCES tags (id) ON DELETE CASCADE,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        PRIMARY KEY (task_id, tag_id)
      );

      CREATE INDEX idx_task_tags_tag_id ON task_tags (tag_id);

      CREATE TABLE comments (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
        author_id TEXT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
        body TEXT NOT NULL,
        mentions TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT ${NOW},
        edited_at TEXT
      );

      CREATE INDEX idx_comments_task_created ON comments (task_id, created_at);

      CREATE TABLE activity_events (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        task_id TEXT REFERENCES tasks (id) ON DELETE SET NULL,
        actor_id TEXT REFERENCES users (id) ON DELETE SET NULL,
        type TEXT NOT NULL,
        changes TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT ${NOW},
        FOREIGN KEY (workspace_id, project_id)
          REFERENCES projects (workspace_id, id) ON DELETE CASCADE
      );

      CREATE INDEX idx_activity_events_task_created
        ON activity_events (task_id, created_at);
      CREATE INDEX idx_activity_events_project_created
        ON activity_events (project_id, created_at);
    `,
  },
  {
    version: 6,
    name: "saved_views_and_column_visibility",
    sql: `
      ALTER TABLE columns ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;

      CREATE TABLE saved_views (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
        scope_kind TEXT NOT NULL CHECK (scope_kind IN ('project', 'selected_projects', 'workspace')),
        scope_project_ids TEXT NOT NULL DEFAULT '[]',
        kind TEXT NOT NULL CHECK (kind IN ('board', 'table', 'calendar')),
        name TEXT NOT NULL,
        grouping_field TEXT,
        filters TEXT NOT NULL DEFAULT '{}',
        sort TEXT NOT NULL DEFAULT '[]',
        hidden_columns TEXT NOT NULL DEFAULT '[]',
        column_order TEXT NOT NULL DEFAULT '[]',
        pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
        created_by TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW}
      );

      CREATE INDEX idx_saved_views_workspace_id ON saved_views (workspace_id);
      CREATE INDEX idx_saved_views_workspace_pinned
        ON saved_views (workspace_id, pinned DESC, created_at ASC);
      CREATE INDEX idx_saved_views_created_by ON saved_views (created_by);
    `,
  },
  {
    version: 7,
    name: "yjs_document_store",
    sql: `
      CREATE TABLE yjs_documents (
        document_name TEXT PRIMARY KEY,
        state BLOB NOT NULL,
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        checksum TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT ${NOW}
      );

      CREATE INDEX idx_yjs_documents_updated_at ON yjs_documents (updated_at);
    `,
  },
  {
    version: 8,
    name: "custom_fields_and_task_values",
    sql: `
      CREATE TABLE sticker_definitions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
        name TEXT NOT NULL COLLATE NOCASE,
        type TEXT NOT NULL CHECK (
          type IN ('text', 'number', 'date', 'select', 'multi_select', 'checkbox', 'link', 'person')
        ),
        options TEXT NOT NULL DEFAULT '[]',
        created_by TEXT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW},
        archived_at TEXT,
        UNIQUE (workspace_id, name),
        UNIQUE (workspace_id, id)
      );

      CREATE INDEX idx_sticker_definitions_workspace_id ON sticker_definitions (workspace_id);

      CREATE TABLE project_field_settings (
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        field_id TEXT NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        visible INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1)),
        label TEXT,
        color TEXT,
        icon TEXT,
        required INTEGER NOT NULL DEFAULT 0 CHECK (required IN (0, 1)),
        show_on_card INTEGER NOT NULL DEFAULT 1 CHECK (show_on_card IN (0, 1)),
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW},
        PRIMARY KEY (project_id, field_id),
        FOREIGN KEY (workspace_id, project_id)
          REFERENCES projects (workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, field_id)
          REFERENCES sticker_definitions (workspace_id, id) ON DELETE CASCADE
      );

      CREATE INDEX idx_project_field_settings_project_position
        ON project_field_settings (project_id, position);
      CREATE INDEX idx_project_field_settings_field_id ON project_field_settings (field_id);

      CREATE UNIQUE INDEX idx_tasks_workspace_id_id ON tasks (workspace_id, id);

      CREATE TABLE task_field_values (
        workspace_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        field_id TEXT NOT NULL,
        value TEXT NOT NULL DEFAULT 'null',
        updated_at TEXT NOT NULL DEFAULT ${NOW},
        PRIMARY KEY (task_id, field_id),
        FOREIGN KEY (workspace_id, task_id)
          REFERENCES tasks (workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, field_id)
          REFERENCES sticker_definitions (workspace_id, id) ON DELETE CASCADE
      );

      CREATE INDEX idx_task_field_values_field_id ON task_field_values (field_id);
      CREATE INDEX idx_task_field_values_workspace_task
        ON task_field_values (workspace_id, task_id);
    `,
  },
];
