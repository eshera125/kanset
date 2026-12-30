export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
  readonly foreignKeysOff?: boolean;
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
  {
    version: 9,
    name: "automations_and_handoffs",
    sql: `
      CREATE UNIQUE INDEX idx_columns_workspace_project_id
        ON columns (workspace_id, project_id, id);

      CREATE TABLE board_automation_settings (
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        auto_move_on_complete INTEGER NOT NULL DEFAULT 1
          CHECK (auto_move_on_complete IN (0, 1)),
        auto_complete_on_drop_to_done INTEGER NOT NULL DEFAULT 0
          CHECK (auto_complete_on_drop_to_done IN (0, 1)),
        auto_archive_completed INTEGER NOT NULL DEFAULT 0
          CHECK (auto_archive_completed IN (0, 1)),
        auto_archive_delay_days INTEGER NOT NULL DEFAULT 0
          CHECK (auto_archive_delay_days BETWEEN 0 AND 3650),
        on_create_assignee_mode TEXT NOT NULL DEFAULT 'none'
          CHECK (on_create_assignee_mode IN ('none', 'author', 'specific')),
        on_create_assignee_user_id TEXT,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW},
        PRIMARY KEY (project_id),
        CHECK (
          (on_create_assignee_mode = 'specific' AND on_create_assignee_user_id IS NOT NULL)
          OR (on_create_assignee_mode IN ('none', 'author') AND on_create_assignee_user_id IS NULL)
        ),
        FOREIGN KEY (workspace_id, project_id)
          REFERENCES projects (workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, on_create_assignee_user_id)
          REFERENCES workspace_members (workspace_id, user_id)
      );

      CREATE INDEX idx_board_automation_settings_workspace_id
        ON board_automation_settings (workspace_id);

      CREATE TABLE board_automation_default_fields (
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        field_id TEXT NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (project_id, field_id),
        FOREIGN KEY (workspace_id, project_id)
          REFERENCES projects (workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, field_id)
          REFERENCES sticker_definitions (workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY (project_id, field_id)
          REFERENCES project_field_settings (project_id, field_id) ON DELETE CASCADE
      );

      CREATE TABLE board_automation_required_fields (
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        field_id TEXT NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (project_id, field_id),
        FOREIGN KEY (workspace_id, project_id)
          REFERENCES projects (workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, field_id)
          REFERENCES sticker_definitions (workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY (project_id, field_id)
          REFERENCES project_field_settings (project_id, field_id) ON DELETE CASCADE
      );

      CREATE TABLE transfer_rules (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        target_project_id TEXT NOT NULL,
        target_column_id TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW},
        UNIQUE (workspace_id, project_id, id),
        FOREIGN KEY (workspace_id, project_id)
          REFERENCES projects (workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, target_project_id)
          REFERENCES projects (workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, target_project_id, target_column_id)
          REFERENCES columns (workspace_id, project_id, id) ON DELETE CASCADE
      );

      CREATE INDEX idx_transfer_rules_project_id ON transfer_rules (project_id);
      CREATE INDEX idx_transfer_rules_target_project_id
        ON transfer_rules (target_project_id);

      CREATE TABLE transfer_rule_source_columns (
        rule_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        column_id TEXT NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (rule_id, column_id),
        FOREIGN KEY (workspace_id, project_id, rule_id)
          REFERENCES transfer_rules (workspace_id, project_id, id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, project_id, column_id)
          REFERENCES columns (workspace_id, project_id, id) ON DELETE CASCADE
      );

      CREATE TABLE transfer_rule_add_assignees (
        rule_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        PRIMARY KEY (rule_id, user_id),
        FOREIGN KEY (workspace_id, project_id, rule_id)
          REFERENCES transfer_rules (workspace_id, project_id, id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, user_id)
          REFERENCES workspace_members (workspace_id, user_id) ON DELETE CASCADE
      );

      CREATE TABLE transfer_rule_remove_assignees (
        rule_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        PRIMARY KEY (rule_id, user_id),
        FOREIGN KEY (workspace_id, project_id, rule_id)
          REFERENCES transfer_rules (workspace_id, project_id, id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, user_id)
          REFERENCES workspace_members (workspace_id, user_id) ON DELETE CASCADE
      );

      CREATE TABLE transfer_rule_field_values (
        rule_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        field_id TEXT NOT NULL,
        value TEXT NOT NULL DEFAULT 'null',
        PRIMARY KEY (rule_id, field_id),
        FOREIGN KEY (workspace_id, project_id, rule_id)
          REFERENCES transfer_rules (workspace_id, project_id, id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, field_id)
          REFERENCES sticker_definitions (workspace_id, id) ON DELETE CASCADE
      );

      CREATE TABLE on_drop_rules (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        column_id TEXT NOT NULL,
        set_column_id TEXT REFERENCES columns (id) ON DELETE SET NULL,
        due_date TEXT,
        due_time TEXT,
        assignee_user_id TEXT,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW},
        UNIQUE (workspace_id, project_id, id),
        UNIQUE (project_id, column_id),
        FOREIGN KEY (workspace_id, project_id)
          REFERENCES projects (workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, project_id, column_id)
          REFERENCES columns (workspace_id, project_id, id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, assignee_user_id)
          REFERENCES workspace_members (workspace_id, user_id)
      );

      CREATE INDEX idx_on_drop_rules_project_id ON on_drop_rules (project_id);

      CREATE TRIGGER trg_on_drop_rules_check_set_column_insert
      BEFORE INSERT ON on_drop_rules
      WHEN NEW.set_column_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM columns
        WHERE id = NEW.set_column_id
          AND workspace_id = NEW.workspace_id
          AND project_id = NEW.project_id
      )
      BEGIN
        SELECT RAISE(ABORT, 'FOREIGN KEY constraint failed');
      END;

      CREATE TRIGGER trg_on_drop_rules_check_set_column_update
      BEFORE UPDATE OF workspace_id, project_id, set_column_id ON on_drop_rules
      WHEN NEW.set_column_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM columns
        WHERE id = NEW.set_column_id
          AND workspace_id = NEW.workspace_id
          AND project_id = NEW.project_id
      )
      BEGIN
        SELECT RAISE(ABORT, 'FOREIGN KEY constraint failed');
      END;

      CREATE TABLE on_drop_rule_field_values (
        rule_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        field_id TEXT NOT NULL,
        value TEXT NOT NULL DEFAULT 'null',
        PRIMARY KEY (rule_id, field_id),
        FOREIGN KEY (workspace_id, project_id, rule_id)
          REFERENCES on_drop_rules (workspace_id, project_id, id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, field_id)
          REFERENCES sticker_definitions (workspace_id, id) ON DELETE CASCADE
      );

      CREATE TABLE automation_runs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        rule_kind TEXT NOT NULL CHECK (
          rule_kind IN ('board_settings', 'transfer_rule', 'on_drop_rule')
        ),
        rule_id TEXT,
        task_id TEXT REFERENCES tasks (id) ON DELETE SET NULL,
        actor_id TEXT REFERENCES users (id) ON DELETE SET NULL,
        status TEXT NOT NULL CHECK (status IN ('applied', 'skipped', 'failed')),
        result TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT ${NOW},
        FOREIGN KEY (workspace_id, project_id)
          REFERENCES projects (workspace_id, id) ON DELETE CASCADE
      );

      CREATE INDEX idx_automation_runs_project_created
        ON automation_runs (project_id, created_at);
      CREATE INDEX idx_automation_runs_task_id ON automation_runs (task_id);

      CREATE TRIGGER trg_automation_runs_check_task_insert
      BEFORE INSERT ON automation_runs
      WHEN NEW.task_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM tasks
        WHERE id = NEW.task_id
          AND workspace_id = NEW.workspace_id
          AND project_id = NEW.project_id
      )
      BEGIN
        SELECT RAISE(ABORT, 'FOREIGN KEY constraint failed');
      END;

      CREATE TRIGGER trg_automation_runs_check_task_update
      BEFORE UPDATE OF workspace_id, project_id, task_id ON automation_runs
      WHEN NEW.task_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM tasks
        WHERE id = NEW.task_id
          AND workspace_id = NEW.workspace_id
          AND project_id = NEW.project_id
      )
      BEGIN
        SELECT RAISE(ABORT, 'FOREIGN KEY constraint failed');
      END;

      CREATE TRIGGER trg_columns_cleanup_automations
      BEFORE DELETE ON columns
      BEGIN
        DELETE FROM transfer_rules
        WHERE workspace_id = OLD.workspace_id
          AND project_id = OLD.project_id
          AND id IN (
            SELECT rule_id FROM transfer_rule_source_columns
            WHERE column_id = OLD.id
          )
          AND NOT EXISTS (
            SELECT 1 FROM transfer_rule_source_columns s
            WHERE s.rule_id = transfer_rules.id
              AND s.column_id != OLD.id
          );

        DELETE FROM on_drop_rules
        WHERE workspace_id = OLD.workspace_id
          AND project_id = OLD.project_id
          AND set_column_id = OLD.id
          AND due_date IS NULL
          AND due_time IS NULL
          AND assignee_user_id IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM on_drop_rule_field_values fv
            WHERE fv.rule_id = on_drop_rules.id
          );
      END;

      CREATE TRIGGER trg_sticker_definitions_cleanup_automations
      BEFORE DELETE ON sticker_definitions
      BEGIN
        DELETE FROM on_drop_rules
        WHERE workspace_id = OLD.workspace_id
          AND set_column_id IS NULL
          AND due_date IS NULL
          AND due_time IS NULL
          AND assignee_user_id IS NULL
          AND id IN (
            SELECT rule_id FROM on_drop_rule_field_values
            WHERE field_id = OLD.id
          )
          AND NOT EXISTS (
            SELECT 1 FROM on_drop_rule_field_values fv
            WHERE fv.rule_id = on_drop_rules.id
              AND fv.field_id != OLD.id
          );
      END;

      CREATE TRIGGER trg_project_field_settings_cleanup_automations
      BEFORE DELETE ON project_field_settings
      BEGIN
        DELETE FROM transfer_rule_field_values
        WHERE workspace_id = OLD.workspace_id
          AND field_id = OLD.field_id
          AND rule_id IN (
            SELECT id FROM transfer_rules
            WHERE workspace_id = OLD.workspace_id
              AND target_project_id = OLD.project_id
          );

        DELETE FROM on_drop_rules
        WHERE workspace_id = OLD.workspace_id
          AND project_id = OLD.project_id
          AND set_column_id IS NULL
          AND due_date IS NULL
          AND due_time IS NULL
          AND assignee_user_id IS NULL
          AND id IN (
            SELECT rule_id FROM on_drop_rule_field_values
            WHERE workspace_id = OLD.workspace_id
              AND project_id = OLD.project_id
              AND field_id = OLD.field_id
          )
          AND NOT EXISTS (
            SELECT 1 FROM on_drop_rule_field_values fv
            WHERE fv.rule_id = on_drop_rules.id
              AND fv.field_id != OLD.field_id
          );

        DELETE FROM on_drop_rule_field_values
        WHERE workspace_id = OLD.workspace_id
          AND project_id = OLD.project_id
          AND field_id = OLD.field_id;
      END;

      CREATE TRIGGER trg_sticker_definitions_archive_cleanup_automations
      AFTER UPDATE OF archived_at ON sticker_definitions
      WHEN NEW.archived_at IS NOT NULL
      BEGIN
        DELETE FROM board_automation_default_fields
        WHERE workspace_id = NEW.workspace_id
          AND field_id = NEW.id;

        DELETE FROM board_automation_required_fields
        WHERE workspace_id = NEW.workspace_id
          AND field_id = NEW.id;

        DELETE FROM transfer_rule_field_values
        WHERE workspace_id = NEW.workspace_id
          AND field_id = NEW.id;

        DELETE FROM on_drop_rules
        WHERE workspace_id = NEW.workspace_id
          AND set_column_id IS NULL
          AND due_date IS NULL
          AND due_time IS NULL
          AND assignee_user_id IS NULL
          AND id IN (
            SELECT rule_id FROM on_drop_rule_field_values
            WHERE workspace_id = NEW.workspace_id
              AND field_id = NEW.id
          )
          AND NOT EXISTS (
            SELECT 1 FROM on_drop_rule_field_values fv
            WHERE fv.rule_id = on_drop_rules.id
              AND fv.field_id != NEW.id
          );

        DELETE FROM on_drop_rule_field_values
        WHERE workspace_id = NEW.workspace_id
          AND field_id = NEW.id;
      END;

      CREATE TRIGGER trg_workspace_members_cleanup_automations
      BEFORE DELETE ON workspace_members
      BEGIN
        UPDATE board_automation_settings
        SET on_create_assignee_mode = 'none',
            on_create_assignee_user_id = NULL
        WHERE workspace_id = OLD.workspace_id
          AND on_create_assignee_user_id = OLD.user_id;

        DELETE FROM transfer_rule_field_values
        WHERE workspace_id = OLD.workspace_id
          AND value = json_quote(OLD.user_id)
          AND field_id IN (
            SELECT id FROM sticker_definitions
            WHERE workspace_id = OLD.workspace_id
              AND type = 'person'
          );

        DELETE FROM on_drop_rules
        WHERE workspace_id = OLD.workspace_id
          AND assignee_user_id = OLD.user_id
          AND set_column_id IS NULL
          AND due_date IS NULL
          AND due_time IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM on_drop_rule_field_values fv
            WHERE fv.rule_id = on_drop_rules.id
          );

        DELETE FROM on_drop_rules
        WHERE workspace_id = OLD.workspace_id
          AND set_column_id IS NULL
          AND due_date IS NULL
          AND due_time IS NULL
          AND (assignee_user_id IS NULL OR assignee_user_id = OLD.user_id)
          AND id IN (
            SELECT fv.rule_id FROM on_drop_rule_field_values fv
            JOIN sticker_definitions f
              ON f.id = fv.field_id
              AND f.workspace_id = fv.workspace_id
            WHERE fv.workspace_id = OLD.workspace_id
              AND f.type = 'person'
              AND fv.value = json_quote(OLD.user_id)
          )
          AND NOT EXISTS (
            SELECT 1 FROM on_drop_rule_field_values fv2
            WHERE fv2.rule_id = on_drop_rules.id
              AND NOT (
                fv2.value = json_quote(OLD.user_id)
                AND fv2.field_id IN (
                  SELECT f2.id FROM sticker_definitions f2
                  WHERE f2.workspace_id = OLD.workspace_id
                    AND f2.type = 'person'
                )
              )
          );

        DELETE FROM on_drop_rule_field_values
        WHERE workspace_id = OLD.workspace_id
          AND value = json_quote(OLD.user_id)
          AND field_id IN (
            SELECT id FROM sticker_definitions
            WHERE workspace_id = OLD.workspace_id
              AND type = 'person'
          );

        UPDATE on_drop_rules
        SET assignee_user_id = NULL
        WHERE workspace_id = OLD.workspace_id
          AND assignee_user_id = OLD.user_id;
      END;

      CREATE TRIGGER trg_users_cleanup_automations
      BEFORE DELETE ON users
      BEGIN
        UPDATE board_automation_settings
        SET on_create_assignee_mode = 'none',
            on_create_assignee_user_id = NULL
        WHERE on_create_assignee_user_id = OLD.id;

        DELETE FROM on_drop_rules
        WHERE assignee_user_id = OLD.id
          AND set_column_id IS NULL
          AND due_date IS NULL
          AND due_time IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM on_drop_rule_field_values fv
            WHERE fv.rule_id = on_drop_rules.id
          );

        UPDATE on_drop_rules
        SET assignee_user_id = NULL
        WHERE assignee_user_id = OLD.id;
      END;
    `,
  },
  {
    version: 10,
    name: "automation_runs_task_ref_id",
    sql: `
      ALTER TABLE automation_runs ADD COLUMN task_ref_id TEXT;

      UPDATE automation_runs
      SET task_ref_id = task_id
      WHERE task_ref_id IS NULL AND task_id IS NOT NULL;

      CREATE INDEX idx_automation_runs_task_ref_id
        ON automation_runs (task_ref_id);

      CREATE TRIGGER trg_automation_runs_set_task_ref_insert
      AFTER INSERT ON automation_runs
      WHEN NEW.task_ref_id IS NULL AND NEW.task_id IS NOT NULL
      BEGIN
        UPDATE automation_runs
        SET task_ref_id = NEW.task_id
        WHERE id = NEW.id;
      END;

      CREATE TRIGGER trg_automation_runs_immutable_task_ref_update
      BEFORE UPDATE OF task_ref_id ON automation_runs
      WHEN OLD.task_ref_id IS NOT NULL AND NEW.task_ref_id IS NOT OLD.task_ref_id
      BEGIN
        SELECT RAISE(ABORT, 'automation_runs.task_ref_id is immutable');
      END;

      ALTER TABLE activity_events ADD COLUMN task_ref_id TEXT;

      UPDATE activity_events
      SET task_ref_id = task_id
      WHERE task_ref_id IS NULL AND task_id IS NOT NULL;

      CREATE INDEX idx_activity_events_task_ref_created
        ON activity_events (task_ref_id, created_at);

      CREATE TRIGGER trg_activity_events_set_task_ref_insert
      AFTER INSERT ON activity_events
      WHEN NEW.task_ref_id IS NULL AND NEW.task_id IS NOT NULL
      BEGIN
        UPDATE activity_events
        SET task_ref_id = NEW.task_id
        WHERE id = NEW.id;
      END;

      CREATE TRIGGER trg_activity_events_immutable_task_ref_update
      BEFORE UPDATE OF task_ref_id ON activity_events
      WHEN OLD.task_ref_id IS NOT NULL AND NEW.task_ref_id IS NOT OLD.task_ref_id
      BEGIN
        SELECT RAISE(ABORT, 'activity_events.task_ref_id is immutable');
      END;

      CREATE TABLE task_idempotency_keys (
        workspace_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        action TEXT NOT NULL CHECK (action IN ('update', 'complete', 'uncomplete')),
        idempotency_key TEXT NOT NULL,
        actor_id TEXT REFERENCES users (id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        PRIMARY KEY (workspace_id, task_id, action, idempotency_key),
        FOREIGN KEY (workspace_id)
          REFERENCES workspaces (id) ON DELETE CASCADE
      );
    `,
  },
  {
    version: 11,
    name: "notes_and_note_links",
    sql: `
      CREATE TABLE notes (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
        project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL DEFAULT '',
        pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
        created_by TEXT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW},
        archived_at TEXT,
        UNIQUE (workspace_id, id)
      );

      CREATE INDEX idx_notes_workspace_project ON notes (workspace_id, project_id);
      CREATE INDEX idx_notes_workspace_pinned ON notes (workspace_id, pinned DESC, updated_at DESC);
      CREATE INDEX idx_notes_workspace_archived ON notes (workspace_id, archived_at);
      CREATE INDEX idx_notes_project_id ON notes (project_id);
      CREATE INDEX idx_notes_created_by ON notes (created_by);

      CREATE TRIGGER trg_notes_check_project_insert
      BEFORE INSERT ON notes
      WHEN NEW.project_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM projects
        WHERE id = NEW.project_id AND workspace_id = NEW.workspace_id
      )
      BEGIN
        SELECT RAISE(ABORT, 'FOREIGN KEY constraint failed');
      END;

      CREATE TRIGGER trg_notes_check_project_update
      BEFORE UPDATE OF workspace_id, project_id ON notes
      WHEN NEW.project_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM projects
        WHERE id = NEW.project_id AND workspace_id = NEW.workspace_id
      )
      BEGIN
        SELECT RAISE(ABORT, 'FOREIGN KEY constraint failed');
      END;

      CREATE TABLE note_links (
        source_note_id TEXT NOT NULL REFERENCES notes (id) ON DELETE CASCADE,
        workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
        target_kind TEXT NOT NULL CHECK (target_kind IN ('note', 'task', 'project')),
        target_id TEXT NOT NULL,
        raw TEXT NOT NULL,
        label TEXT,
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        PRIMARY KEY (source_note_id, target_kind, target_id)
      );

      CREATE INDEX idx_note_links_target
        ON note_links (workspace_id, target_kind, target_id);
      CREATE INDEX idx_note_links_source_position ON note_links (source_note_id, position);

      CREATE TRIGGER trg_notes_cleanup_incoming_links
      AFTER DELETE ON notes
      BEGIN
        DELETE FROM note_links
        WHERE workspace_id = OLD.workspace_id
          AND target_kind = 'note'
          AND target_id = OLD.id;
      END;

      CREATE TRIGGER trg_tasks_cleanup_note_links
      AFTER DELETE ON tasks
      BEGIN
        DELETE FROM note_links
        WHERE workspace_id = OLD.workspace_id
          AND target_kind = 'task'
          AND target_id = OLD.id;
      END;

      CREATE TRIGGER trg_projects_cleanup_note_links
      AFTER DELETE ON projects
      BEGIN
        DELETE FROM note_links
        WHERE workspace_id = OLD.workspace_id
          AND target_kind = 'project'
          AND target_id = OLD.id;
      END;
    `,
  },
  {
    version: 12,
    name: "places_and_task_locations",
    sql: `
      CREATE TABLE places (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
        address TEXT CHECK (address IS NULL OR length(address) <= 500),
        lat REAL CHECK (lat IS NULL OR (lat >= -90 AND lat <= 90)),
        lon REAL CHECK (lon IS NULL OR (lon >= -180 AND lon <= 180)),
        created_by TEXT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW},
        CHECK ((lat IS NULL AND lon IS NULL) OR (lat IS NOT NULL AND lon IS NOT NULL)),
        UNIQUE (workspace_id, id)
      );

      CREATE INDEX idx_places_workspace_id ON places (workspace_id);
      CREATE INDEX idx_places_workspace_created ON places (workspace_id, created_at, id);
      CREATE INDEX idx_places_created_by ON places (created_by);

      ALTER TABLE tasks ADD COLUMN place_id TEXT REFERENCES places (id) ON DELETE SET NULL;
      ALTER TABLE tasks ADD COLUMN address TEXT
        CHECK (address IS NULL OR length(address) <= 500);
      ALTER TABLE tasks ADD COLUMN latitude REAL
        CHECK (latitude IS NULL OR (latitude >= -90 AND latitude <= 90));
      ALTER TABLE tasks ADD COLUMN longitude REAL
        CHECK (longitude IS NULL OR (longitude >= -180 AND longitude <= 180));

      CREATE INDEX idx_tasks_place_id ON tasks (place_id);

      CREATE TRIGGER trg_tasks_check_place_insert
      BEFORE INSERT ON tasks
      WHEN NEW.place_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM places WHERE id = NEW.place_id AND workspace_id = NEW.workspace_id
      )
      BEGIN
        SELECT RAISE(ABORT, 'FOREIGN KEY constraint failed');
      END;

      CREATE TRIGGER trg_tasks_check_place_update
      BEFORE UPDATE OF workspace_id, place_id ON tasks
      WHEN NEW.place_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM places WHERE id = NEW.place_id AND workspace_id = NEW.workspace_id
      )
      BEGIN
        SELECT RAISE(ABORT, 'FOREIGN KEY constraint failed');
      END;

      CREATE TRIGGER trg_places_check_workspace_update
      BEFORE UPDATE OF workspace_id ON places
      WHEN NEW.workspace_id <> OLD.workspace_id AND EXISTS (
        SELECT 1 FROM tasks WHERE place_id = OLD.id AND workspace_id <> NEW.workspace_id
      )
      BEGIN
        SELECT RAISE(ABORT, 'FOREIGN KEY constraint failed');
      END;

      CREATE TRIGGER trg_tasks_check_coordinates_insert
      BEFORE INSERT ON tasks
      WHEN (NEW.latitude IS NULL) <> (NEW.longitude IS NULL)
      BEGIN
        SELECT RAISE(ABORT, 'tasks latitude and longitude must be set together');
      END;

      CREATE TRIGGER trg_tasks_check_coordinates_update
      BEFORE UPDATE OF latitude, longitude ON tasks
      WHEN (NEW.latitude IS NULL) <> (NEW.longitude IS NULL)
      BEGIN
        SELECT RAISE(ABORT, 'tasks latitude and longitude must be set together');
      END;
    `,
  },
  {
    version: 13,
    name: "calendar_feed_tokens_and_subscriptions",
    sql: `
      CREATE TABLE calendar_feed_tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        label TEXT CHECK (label IS NULL OR length(label) BETWEEN 1 AND 200),
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        revoked_at TEXT,
        last_used_at TEXT
      );

      CREATE INDEX idx_calendar_feed_tokens_user_id
        ON calendar_feed_tokens (user_id);
      CREATE INDEX idx_calendar_feed_tokens_user_created
        ON calendar_feed_tokens (user_id, created_at, id);

      CREATE TABLE calendar_subscriptions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
        url TEXT NOT NULL CHECK (length(url) BETWEEN 1 AND 2000),
        color TEXT CHECK (color IS NULL OR length(color) <= 32),
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW},
        UNIQUE (user_id, url)
      );

      CREATE INDEX idx_calendar_subscriptions_user_id
        ON calendar_subscriptions (user_id);
      CREATE INDEX idx_calendar_subscriptions_user_created
        ON calendar_subscriptions (user_id, created_at, id);
    `,
  },
  {
    version: 14,
    name: "notifications_and_reminders",
    sql: `
      CREATE TABLE notification_preferences (
        user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
        in_app_assignment INTEGER NOT NULL DEFAULT 0 CHECK (in_app_assignment IN (0, 1)),
        email_assignment INTEGER NOT NULL DEFAULT 0 CHECK (email_assignment IN (0, 1)),
        in_app_mention INTEGER NOT NULL DEFAULT 0 CHECK (in_app_mention IN (0, 1)),
        email_mention INTEGER NOT NULL DEFAULT 0 CHECK (email_mention IN (0, 1)),
        in_app_comment INTEGER NOT NULL DEFAULT 0 CHECK (in_app_comment IN (0, 1)),
        email_comment INTEGER NOT NULL DEFAULT 0 CHECK (email_comment IN (0, 1)),
        in_app_due_reminder INTEGER NOT NULL DEFAULT 0 CHECK (in_app_due_reminder IN (0, 1)),
        email_due_reminder INTEGER NOT NULL DEFAULT 0 CHECK (email_due_reminder IN (0, 1)),
        due_reminder_before_minutes INTEGER NOT NULL DEFAULT 60
          CHECK (due_reminder_before_minutes BETWEEN 0 AND 43200),
        updated_at TEXT NOT NULL DEFAULT ${NOW}
      );

      CREATE TABLE notifications (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        workspace_id TEXT REFERENCES workspaces (id) ON DELETE CASCADE,
        project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
        task_id TEXT REFERENCES tasks (id) ON DELETE SET NULL,
        comment_id TEXT REFERENCES comments (id) ON DELETE SET NULL,
        actor_id TEXT REFERENCES users (id) ON DELETE SET NULL,
        kind TEXT NOT NULL CHECK (kind IN ('assignment', 'mention', 'comment', 'due_reminder')),
        title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
        body TEXT NOT NULL CHECK (length(body) <= 5000),
        data TEXT NOT NULL DEFAULT '{}',
        in_app INTEGER NOT NULL DEFAULT 1 CHECK (in_app IN (0, 1)),
        dedupe_key TEXT NOT NULL UNIQUE,
        read_at TEXT,
        email_status TEXT CHECK (
          email_status IS NULL OR email_status IN ('pending', 'sending', 'sent', 'failed', 'skipped')
        ),
        email_sent_at TEXT,
        email_error TEXT,
        created_at TEXT NOT NULL DEFAULT ${NOW}
      );

      CREATE INDEX idx_notifications_user_created
        ON notifications (user_id, created_at DESC, id DESC);
      CREATE INDEX idx_notifications_user_in_app_read
        ON notifications (user_id, in_app, read_at);
      CREATE INDEX idx_notifications_pending_email
        ON notifications (email_status)
        WHERE email_status = 'pending';

      CREATE TABLE task_due_reminders (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        reminder_kind TEXT NOT NULL CHECK (reminder_kind IN ('before', 'at')),
        due_occurrence TEXT NOT NULL,
        sent_at TEXT NOT NULL DEFAULT ${NOW},
        UNIQUE (user_id, task_id, reminder_kind, due_occurrence)
      );

      CREATE INDEX idx_task_due_reminders_task_id ON task_due_reminders (task_id);
      CREATE INDEX idx_task_due_reminders_user_id ON task_due_reminders (user_id);
    `,
  },
  {
    version: 15,
    name: "project_wallpapers",
    sql: `
      CREATE TABLE project_wallpapers (
        project_id TEXT PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
        storage_key TEXT NOT NULL UNIQUE,
        filename TEXT NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
        mime TEXT NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
        size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
        checksum TEXT NOT NULL CHECK (length(checksum) BETWEEN 1 AND 128),
        uploaded_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW}
      );
    `,
  },
  {
    version: 16,
    name: "personal_e2ee_relay",
    sql: `
      CREATE TABLE encryption_key_records (
        user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
        key_version INTEGER NOT NULL CHECK (key_version >= 1),
        wrapped_account_key BLOB NOT NULL CHECK (
          typeof(wrapped_account_key) = 'blob' AND length(wrapped_account_key) > 0
        ),
        passphrase_salt BLOB NOT NULL CHECK (
          typeof(passphrase_salt) = 'blob' AND length(passphrase_salt) > 0
        ),
        passphrase_params TEXT NOT NULL CHECK (
          typeof(passphrase_params) = 'text' AND length(passphrase_params) > 0
        ),
        passphrase_iv BLOB NOT NULL CHECK (
          typeof(passphrase_iv) = 'blob' AND length(passphrase_iv) = 12
        ),
        wrapped_recovery_key BLOB NOT NULL CHECK (
          typeof(wrapped_recovery_key) = 'blob' AND length(wrapped_recovery_key) > 0
        ),
        recovery_salt BLOB NOT NULL CHECK (
          typeof(recovery_salt) = 'blob' AND length(recovery_salt) > 0
        ),
        recovery_params TEXT NOT NULL CHECK (
          typeof(recovery_params) = 'text' AND length(recovery_params) > 0
        ),
        recovery_iv BLOB NOT NULL CHECK (
          typeof(recovery_iv) = 'blob' AND length(recovery_iv) = 12
        ),
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW}
      );

      CREATE TABLE e2ee_documents (
        workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
        doc_name TEXT NOT NULL CHECK (length(doc_name) BETWEEN 1 AND 256),
        snapshot_ciphertext BLOB,
        snapshot_iv BLOB,
        snapshot_key_version INTEGER,
        snapshot_checksum TEXT,
        snapshot_byte_length INTEGER,
        snapshot_seq INTEGER NOT NULL DEFAULT 0 CHECK (snapshot_seq >= 0),
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW},
        PRIMARY KEY (workspace_id, doc_name),
        CHECK (
          (
            snapshot_seq = 0 AND
            snapshot_ciphertext IS NULL AND
            snapshot_iv IS NULL AND
            snapshot_key_version IS NULL AND
            snapshot_checksum IS NULL AND
            snapshot_byte_length IS NULL
          ) OR (
            snapshot_seq >= 0 AND
            snapshot_ciphertext IS NOT NULL AND
            typeof(snapshot_ciphertext) = 'blob' AND
            snapshot_iv IS NOT NULL AND
            typeof(snapshot_iv) = 'blob' AND
            length(snapshot_iv) = 12 AND
            snapshot_key_version IS NOT NULL AND
            snapshot_key_version >= 1 AND
            snapshot_checksum IS NOT NULL AND
            typeof(snapshot_checksum) = 'text' AND
            length(snapshot_checksum) > 0 AND
            snapshot_byte_length IS NOT NULL AND
            snapshot_byte_length > 0 AND
            length(snapshot_ciphertext) = snapshot_byte_length
          )
        )
      );

      CREATE TABLE e2ee_document_updates (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id TEXT NOT NULL,
        doc_name TEXT NOT NULL,
        device_id TEXT NOT NULL CHECK (length(device_id) BETWEEN 1 AND 128),
        key_version INTEGER NOT NULL CHECK (key_version >= 1),
        ciphertext BLOB NOT NULL CHECK (
          typeof(ciphertext) = 'blob' AND length(ciphertext) > 0
        ),
        iv BLOB NOT NULL CHECK (typeof(iv) = 'blob' AND length(iv) = 12),
        byte_length INTEGER NOT NULL CHECK (byte_length > 0),
        checksum TEXT NOT NULL CHECK (
          typeof(checksum) = 'text' AND length(checksum) > 0
        ),
        created_at TEXT NOT NULL DEFAULT ${NOW},
        CHECK (length(ciphertext) = byte_length),
        FOREIGN KEY (workspace_id, doc_name)
          REFERENCES e2ee_documents (workspace_id, doc_name) ON DELETE CASCADE
      );

      CREATE INDEX idx_e2ee_document_updates_workspace_doc_seq
        ON e2ee_document_updates (workspace_id, doc_name, seq);
    `,
  },
  {
    version: 17,
    name: "mcp_tokens_and_audit",
    sql: `
      CREATE TABLE mcp_user_settings (
        user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
        write_enabled INTEGER NOT NULL DEFAULT 0 CHECK (write_enabled IN (0, 1)),
        updated_at TEXT NOT NULL DEFAULT ${NOW}
      );

      CREATE TABLE mcp_tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        label TEXT NOT NULL DEFAULT '' CHECK (length(label) <= 120),
        token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
        scope TEXT NOT NULL DEFAULT 'read' CHECK (scope IN ('read', 'agent')),
        workspace_ids TEXT CHECK (
          workspace_ids IS NULL OR (typeof(workspace_ids) = 'text' AND length(workspace_ids) >= 2)
        ),
        project_ids TEXT CHECK (
          project_ids IS NULL OR (typeof(project_ids) = 'text' AND length(project_ids) >= 2)
        ),
        metadata TEXT NOT NULL DEFAULT '{}' CHECK (
          typeof(metadata) = 'text' AND length(metadata) BETWEEN 2 AND 4000
        ),
        expires_at TEXT,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        revoked_at TEXT,
        last_used_at TEXT
      );

      CREATE INDEX idx_mcp_tokens_user_created
        ON mcp_tokens (user_id, created_at DESC, id DESC);

      CREATE TABLE mcp_audit_events (
        id TEXT PRIMARY KEY,
        user_id TEXT REFERENCES users (id) ON DELETE SET NULL,
        token_id TEXT REFERENCES mcp_tokens (id) ON DELETE SET NULL,
        action TEXT NOT NULL CHECK (length(action) BETWEEN 1 AND 120),
        target_type TEXT CHECK (
          target_type IS NULL OR length(target_type) BETWEEN 1 AND 64
        ),
        target_id TEXT CHECK (
          target_id IS NULL OR length(target_id) BETWEEN 1 AND 128
        ),
        workspace_id TEXT REFERENCES workspaces (id) ON DELETE SET NULL,
        project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('allowed', 'denied', 'rate_limited', 'error')),
        error_code TEXT CHECK (
          error_code IS NULL OR length(error_code) BETWEEN 1 AND 64
        ),
        metadata TEXT NOT NULL DEFAULT '{}' CHECK (
          typeof(metadata) = 'text' AND length(metadata) BETWEEN 2 AND 4000
        ),
        created_at TEXT NOT NULL DEFAULT ${NOW}
      );

      CREATE INDEX idx_mcp_audit_events_user_created
        ON mcp_audit_events (user_id, created_at DESC, id DESC);
      CREATE INDEX idx_mcp_audit_events_token_created
        ON mcp_audit_events (token_id, created_at DESC, id DESC);
      CREATE INDEX idx_mcp_audit_events_created
        ON mcp_audit_events (created_at DESC);
    `,
  },
  {
    version: 18,
    name: "mcp_hardening_and_origin",
    sql: `
      ALTER TABLE tasks
        ADD COLUMN due_email_origin TEXT NOT NULL DEFAULT 'user'
        CHECK (due_email_origin IN ('user', 'mcp'));

      ALTER TABLE tasks
        ADD COLUMN responsible_origin TEXT NOT NULL DEFAULT 'user'
        CHECK (responsible_origin IN ('user', 'mcp'));

      ALTER TABLE task_assignees
        ADD COLUMN origin TEXT NOT NULL DEFAULT 'user'
        CHECK (origin IN ('user', 'mcp'));

      ALTER TABLE activity_events
        ADD COLUMN source TEXT NOT NULL DEFAULT 'user'
        CHECK (source IN ('user', 'mcp'));

      ALTER TABLE activity_events
        ADD COLUMN operation_id TEXT
        CHECK (operation_id IS NULL OR length(operation_id) BETWEEN 1 AND 128);

      ALTER TABLE activity_events
        ADD COLUMN mcp_token_id TEXT REFERENCES mcp_tokens (id) ON DELETE SET NULL;

      CREATE INDEX idx_activity_events_operation_id
        ON activity_events (operation_id);

      ALTER TABLE mcp_audit_events
        ADD COLUMN operation_id TEXT
        CHECK (operation_id IS NULL OR length(operation_id) BETWEEN 1 AND 128);

      CREATE INDEX idx_mcp_audit_events_operation_id
        ON mcp_audit_events (operation_id);

      ALTER TABLE comments
        ADD COLUMN project_id TEXT REFERENCES projects (id) ON DELETE SET NULL;

      UPDATE comments
      SET project_id = (
        SELECT tasks.project_id FROM tasks WHERE tasks.id = comments.task_id
      )
      WHERE project_id IS NULL;

      CREATE INDEX idx_comments_task_project
        ON comments (task_id, project_id);

      CREATE TRIGGER trg_mcp_tokens_validate_insert
      BEFORE INSERT ON mcp_tokens
      FOR EACH ROW
      BEGIN
        SELECT CASE
          WHEN length(NEW.token_hash) != 64 OR NEW.token_hash GLOB '*[^0-9a-f]*' THEN
            RAISE(ABORT, 'invalid_mcp_token_hash')
          WHEN NEW.workspace_ids IS NOT NULL AND (
            json_valid(NEW.workspace_ids) = 0 OR
            json_type(NEW.workspace_ids) != 'array' OR
            json_array_length(NEW.workspace_ids) < 1 OR
            json_array_length(NEW.workspace_ids) > 100 OR
            EXISTS (
              SELECT 1 FROM json_each(NEW.workspace_ids)
              WHERE type != 'text' OR length(trim(value)) = 0 OR length(value) > 128
            )
          ) THEN
            RAISE(ABORT, 'invalid_mcp_workspace_ids')
          WHEN NEW.project_ids IS NOT NULL AND (
            json_valid(NEW.project_ids) = 0 OR
            json_type(NEW.project_ids) != 'array' OR
            json_array_length(NEW.project_ids) < 1 OR
            json_array_length(NEW.project_ids) > 100 OR
            EXISTS (
              SELECT 1 FROM json_each(NEW.project_ids)
              WHERE type != 'text' OR length(trim(value)) = 0 OR length(value) > 128
            )
          ) THEN
            RAISE(ABORT, 'invalid_mcp_project_ids')
          WHEN json_valid(NEW.metadata) = 0 OR json_type(NEW.metadata) != 'object' THEN
            RAISE(ABORT, 'invalid_mcp_metadata')
        END;
      END;

      CREATE TRIGGER trg_mcp_tokens_validate_update
      BEFORE UPDATE ON mcp_tokens
      FOR EACH ROW
      BEGIN
        SELECT CASE
          WHEN length(NEW.token_hash) != 64 OR NEW.token_hash GLOB '*[^0-9a-f]*' THEN
            RAISE(ABORT, 'invalid_mcp_token_hash')
          WHEN NEW.workspace_ids IS NOT NULL AND (
            json_valid(NEW.workspace_ids) = 0 OR
            json_type(NEW.workspace_ids) != 'array' OR
            json_array_length(NEW.workspace_ids) < 1 OR
            json_array_length(NEW.workspace_ids) > 100 OR
            EXISTS (
              SELECT 1 FROM json_each(NEW.workspace_ids)
              WHERE type != 'text' OR length(trim(value)) = 0 OR length(value) > 128
            )
          ) THEN
            RAISE(ABORT, 'invalid_mcp_workspace_ids')
          WHEN NEW.project_ids IS NOT NULL AND (
            json_valid(NEW.project_ids) = 0 OR
            json_type(NEW.project_ids) != 'array' OR
            json_array_length(NEW.project_ids) < 1 OR
            json_array_length(NEW.project_ids) > 100 OR
            EXISTS (
              SELECT 1 FROM json_each(NEW.project_ids)
              WHERE type != 'text' OR length(trim(value)) = 0 OR length(value) > 128
            )
          ) THEN
            RAISE(ABORT, 'invalid_mcp_project_ids')
          WHEN json_valid(NEW.metadata) = 0 OR json_type(NEW.metadata) != 'object' THEN
            RAISE(ABORT, 'invalid_mcp_metadata')
        END;
      END;
    `,
  },
  {
    version: 19,
    name: "mcp_comment_and_rebuild_origin_hardening",
    sql: `
      ALTER TABLE comments
        ADD COLUMN content_project_id TEXT REFERENCES projects (id) ON DELETE SET NULL;

      ALTER TABLE activity_events
        ADD COLUMN source_project_id TEXT REFERENCES projects (id) ON DELETE SET NULL;

      CREATE INDEX idx_activity_events_source_project
        ON activity_events (task_ref_id, source_project_id);

      ALTER TABLE tasks
        ADD COLUMN due_email_origin_known INTEGER NOT NULL DEFAULT 1
        CHECK (due_email_origin_known IN (0, 1));

      ALTER TABLE tasks
        ADD COLUMN responsible_origin_known INTEGER NOT NULL DEFAULT 1
        CHECK (responsible_origin_known IN (0, 1));

      ALTER TABLE task_assignees
        ADD COLUMN origin_known INTEGER NOT NULL DEFAULT 1
        CHECK (origin_known IN (0, 1));

      -- Discard v18's blind task-project backfill for any task with transfer or multi-project history.
      UPDATE comments
      SET project_id = NULL,
          content_project_id = NULL
      WHERE EXISTS (
        SELECT 1 FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND (
            ae.project_id != (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id)
            OR (
              json_valid(ae.changes) = 1
              AND json_extract(ae.changes, '$.projectId') IS NOT NULL
            )
          )
      ) OR EXISTS (
        SELECT 1 FROM automation_runs ar
        WHERE ar.task_id = comments.task_id
          AND ar.rule_kind = 'transfer_rule'
          AND ar.status = 'applied'
      );

      -- For tasks that have never moved across projects, current task project is provable.
      UPDATE comments
      SET project_id = COALESCE(
            project_id,
            (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id)
          ),
          content_project_id = COALESCE(
            project_id,
            (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id)
          )
      WHERE NOT EXISTS (
        SELECT 1 FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND (
            ae.project_id != (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id)
            OR (
              json_valid(ae.changes) = 1
              AND json_extract(ae.changes, '$.projectId') IS NOT NULL
            )
          )
      ) AND NOT EXISTS (
        SELECT 1 FROM automation_runs ar
        WHERE ar.task_id = comments.task_id
          AND ar.rule_kind = 'transfer_rule'
          AND ar.status = 'applied'
      );

      -- For transferred tasks, reconstruct comment originating project ONLY when uniquely provable
      -- from matching comment_created activity events; otherwise leave project_id NULL (unknown).
      UPDATE comments
      SET project_id = (
        SELECT CASE
          WHEN COUNT(DISTINCT ae.project_id) = 1 THEN MIN(ae.project_id)
          ELSE NULL
        END
        FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND ae.type = 'comment_created'
          AND ae.actor_id = comments.author_id
          AND ae.created_at = comments.created_at
          AND (
            comments.edited_at IS NOT NULL
            OR (
              json_valid(ae.changes) = 1
              AND json_extract(ae.changes, '$.body') IS NOT NULL
              AND json_extract(ae.changes, '$.body.to') = comments.body
              AND json_extract(ae.changes, '$.mentions') IS NOT NULL
              AND json_type(ae.changes, '$.mentions.to') = 'array'
              AND json_valid(comments.mentions) = 1
              AND json(json_extract(ae.changes, '$.mentions.to')) = json(comments.mentions)
            )
          )
      )
      WHERE project_id IS NULL;

      -- Unedited comments share their originating creation project (or NULL if unknown).
      UPDATE comments
      SET content_project_id = project_id
      WHERE edited_at IS NULL
        AND content_project_id IS NULL;

      -- Edited comments on transferred tasks reconstruct content_project_id only when uniquely provable.
      UPDATE comments
      SET content_project_id = (
        SELECT CASE
          WHEN COUNT(DISTINCT ae.project_id) = 1 THEN MIN(ae.project_id)
          ELSE NULL
        END
        FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND ae.type = 'comment_updated'
          AND ae.actor_id = comments.author_id
          AND ae.created_at = comments.edited_at
          AND (
            json_valid(ae.changes) = 0
            OR json_extract(ae.changes, '$.body') IS NULL
            OR json_extract(ae.changes, '$.body.to') = comments.body
          )
      )
      WHERE edited_at IS NOT NULL
        AND content_project_id IS NULL;

      -- Creation events always originate in their own project.
      UPDATE activity_events
      SET source_project_id = project_id
      WHERE type = 'comment_created'
        AND source_project_id IS NULL;

      -- For comment_updated / comment_deleted on tasks that never moved across projects,
      -- the prior comment version reliably originated in the same project.
      -- For transferred tasks, leave source_project_id NULL (unproven -> redacted in MCP).
      UPDATE activity_events
      SET source_project_id = project_id
      WHERE type IN ('comment_updated', 'comment_deleted')
        AND source_project_id IS NULL
        AND task_ref_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM activity_events other
          WHERE other.task_ref_id = activity_events.task_ref_id
            AND (
              other.project_id != activity_events.project_id
              OR (
                json_valid(other.changes) = 1
                AND json_extract(other.changes, '$.projectId') IS NOT NULL
              )
            )
        )
        AND NOT EXISTS (
          SELECT 1 FROM automation_runs ar
          WHERE ar.task_id = activity_events.task_ref_id
            AND ar.rule_kind = 'transfer_rule'
            AND ar.status = 'applied'
        );
    `,
  },
  {
    version: 20,
    name: "mcp_comment_field_origin_hardening",
    sql: `
      ALTER TABLE comments
        ADD COLUMN body_project_id TEXT REFERENCES projects (id) ON DELETE SET NULL;

      ALTER TABLE comments
        ADD COLUMN mentions_project_id TEXT REFERENCES projects (id) ON DELETE SET NULL;

      CREATE INDEX idx_comments_field_projects
        ON comments (task_id, project_id, body_project_id, mentions_project_id);

      ALTER TABLE activity_events
        ADD COLUMN body_source_project_id TEXT REFERENCES projects (id) ON DELETE SET NULL;

      ALTER TABLE activity_events
        ADD COLUMN mentions_source_project_id TEXT REFERENCES projects (id) ON DELETE SET NULL;

      CREATE INDEX idx_activity_events_field_sources
        ON activity_events (task_ref_id, body_source_project_id, mentions_source_project_id);

      -- For tasks that have never moved across projects, all comment fields reliably belong
      -- to the task's single project.
      UPDATE comments
      SET project_id = COALESCE(
            project_id,
            (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id)
          ),
          body_project_id = COALESCE(
            project_id,
            (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id)
          ),
          mentions_project_id = COALESCE(
            project_id,
            (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id)
          ),
          content_project_id = COALESCE(
            project_id,
            (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id)
          )
      WHERE NOT EXISTS (
        SELECT 1 FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND (
            ae.project_id != (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id)
            OR (
              json_valid(ae.changes) = 1
              AND json_extract(ae.changes, '$.projectId') IS NOT NULL
            )
          )
      ) AND NOT EXISTS (
        SELECT 1 FROM automation_runs ar
        WHERE ar.task_id = comments.task_id
          AND ar.rule_kind = 'transfer_rule'
          AND ar.status = 'applied'
      );

      -- For tasks with transfer or multi-project history, discard v19's single content_project_id
      -- so body and mentions provenance are reconstructed independently without cross-contamination.
      UPDATE comments
      SET body_project_id = NULL,
          mentions_project_id = NULL,
          content_project_id = NULL
      WHERE EXISTS (
        SELECT 1 FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND (
            ae.project_id != (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id)
            OR (
              json_valid(ae.changes) = 1
              AND json_extract(ae.changes, '$.projectId') IS NOT NULL
            )
          )
      ) OR EXISTS (
        SELECT 1 FROM automation_runs ar
        WHERE ar.task_id = comments.task_id
          AND ar.rule_kind = 'transfer_rule'
          AND ar.status = 'applied'
      );

      -- For transferred-task comments with edited_at IS NULL (which may still have been partially
      -- edited via WebSocket/Yjs without setting edited_at), prove body_project_id and
      -- mentions_project_id independently from matching comment_created activity events; leave
      -- any unproven field NULL (fail-closed).
      UPDATE comments
      SET body_project_id = (
        SELECT CASE
          WHEN COUNT(DISTINCT ae.project_id) = 1 THEN MIN(ae.project_id)
          ELSE NULL
        END
        FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND ae.type = 'comment_created'
          AND ae.actor_id = comments.author_id
          AND ae.created_at = comments.created_at
          AND json_valid(ae.changes) = 1
          AND json_extract(ae.changes, '$.body') IS NOT NULL
          AND json_extract(ae.changes, '$.body.to') = comments.body
      )
      WHERE edited_at IS NULL
        AND body_project_id IS NULL;

      UPDATE comments
      SET mentions_project_id = (
        SELECT CASE
          WHEN COUNT(DISTINCT ae.project_id) = 1 THEN MIN(ae.project_id)
          ELSE NULL
        END
        FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND ae.type = 'comment_created'
          AND ae.actor_id = comments.author_id
          AND ae.created_at = comments.created_at
          AND json_valid(ae.changes) = 1
          AND json_extract(ae.changes, '$.mentions') IS NOT NULL
          AND json_type(ae.changes, '$.mentions.to') = 'array'
          AND json_valid(comments.mentions) = 1
          AND json(json_extract(ae.changes, '$.mentions.to')) = json(comments.mentions)
      )
      WHERE edited_at IS NULL
        AND mentions_project_id IS NULL;

      -- Edited comments on transferred tasks: reconstruct body_project_id ONLY from events that
      -- actually wrote $.body (first the edit at edited_at, otherwise uniquely provable prior
      -- body-writing events when edited_at was a mentions-only edit).
      UPDATE comments
      SET body_project_id = (
        SELECT CASE
          WHEN COUNT(DISTINCT ae.project_id) = 1 THEN MIN(ae.project_id)
          ELSE NULL
        END
        FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND ae.type = 'comment_updated'
          AND ae.actor_id = comments.author_id
          AND ae.created_at = comments.edited_at
          AND json_valid(ae.changes) = 1
          AND json_extract(ae.changes, '$.body') IS NOT NULL
          AND json_extract(ae.changes, '$.body.to') = comments.body
      )
      WHERE edited_at IS NOT NULL
        AND body_project_id IS NULL;

      UPDATE comments
      SET body_project_id = (
        SELECT CASE
          WHEN COUNT(DISTINCT ae.project_id) = 1
            AND SUM(
              CASE
                WHEN ae.actor_id = comments.author_id THEN 1
                ELSE 0
              END
            ) >= 1
            THEN MIN(ae.project_id)
          ELSE NULL
        END
        FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND ae.type IN ('comment_created', 'comment_updated')
          AND ae.created_at >= comments.created_at
          AND ae.created_at <= comments.edited_at
          AND json_valid(ae.changes) = 1
          AND json_extract(ae.changes, '$.body') IS NOT NULL
          AND json_extract(ae.changes, '$.body.to') = comments.body
      )
      WHERE edited_at IS NOT NULL
        AND body_project_id IS NULL
        AND EXISTS (
          SELECT 1 FROM activity_events ev
          WHERE ev.task_ref_id = comments.task_id
            AND ev.type = 'comment_updated'
            AND ev.actor_id = comments.author_id
            AND ev.created_at = comments.edited_at
            AND json_valid(ev.changes) = 1
            AND json_extract(ev.changes, '$.body') IS NULL
        );

      -- Edited comments on transferred tasks: reconstruct mentions_project_id ONLY from events that
      -- actually wrote $.mentions (first the edit at edited_at, otherwise uniquely provable prior
      -- mentions-writing events when edited_at was a body-only edit).
      UPDATE comments
      SET mentions_project_id = (
        SELECT CASE
          WHEN COUNT(DISTINCT ae.project_id) = 1 THEN MIN(ae.project_id)
          ELSE NULL
        END
        FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND ae.type = 'comment_updated'
          AND ae.actor_id = comments.author_id
          AND ae.created_at = comments.edited_at
          AND json_valid(ae.changes) = 1
          AND json_extract(ae.changes, '$.mentions') IS NOT NULL
          AND json_type(ae.changes, '$.mentions.to') = 'array'
          AND json_valid(comments.mentions) = 1
          AND json(json_extract(ae.changes, '$.mentions.to')) = json(comments.mentions)
      )
      WHERE edited_at IS NOT NULL
        AND mentions_project_id IS NULL;

      UPDATE comments
      SET mentions_project_id = (
        SELECT CASE
          WHEN COUNT(DISTINCT ae.project_id) = 1
            AND SUM(
              CASE
                WHEN ae.actor_id = comments.author_id THEN 1
                ELSE 0
              END
            ) >= 1
            THEN MIN(ae.project_id)
          ELSE NULL
        END
        FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND ae.type IN ('comment_created', 'comment_updated')
          AND ae.created_at >= comments.created_at
          AND ae.created_at <= comments.edited_at
          AND json_valid(ae.changes) = 1
          AND json_extract(ae.changes, '$.mentions') IS NOT NULL
          AND json_type(ae.changes, '$.mentions.to') = 'array'
          AND json_valid(comments.mentions) = 1
          AND json(json_extract(ae.changes, '$.mentions.to')) = json(comments.mentions)
      )
      WHERE edited_at IS NOT NULL
        AND mentions_project_id IS NULL
        AND EXISTS (
          SELECT 1 FROM activity_events ev
          WHERE ev.task_ref_id = comments.task_id
            AND ev.type = 'comment_updated'
            AND ev.actor_id = comments.author_id
            AND ev.created_at = comments.edited_at
            AND json_valid(ev.changes) = 1
            AND json_extract(ev.changes, '$.mentions') IS NULL
        );

      -- Keep legacy content_project_id aligned only when both fields share a proven project.
      UPDATE comments
      SET content_project_id = CASE
        WHEN body_project_id IS NOT NULL AND body_project_id = mentions_project_id
          THEN body_project_id
        ELSE NULL
      END
      WHERE content_project_id IS NULL;

      -- Creation events always originate in their own project for both body and mentions.
      UPDATE activity_events
      SET body_source_project_id = project_id,
          mentions_source_project_id = project_id,
          source_project_id = project_id
      WHERE type = 'comment_created';

      -- For comment_updated / comment_deleted on tasks that never moved across projects,
      -- both prior body and prior mentions reliably originated in the same project.
      UPDATE activity_events
      SET body_source_project_id = project_id,
          mentions_source_project_id = project_id,
          source_project_id = project_id
      WHERE type IN ('comment_updated', 'comment_deleted')
        AND task_ref_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM activity_events other
          WHERE other.task_ref_id = activity_events.task_ref_id
            AND (
              other.project_id != activity_events.project_id
              OR (
                json_valid(other.changes) = 1
                AND json_extract(other.changes, '$.projectId') IS NOT NULL
              )
            )
        )
        AND NOT EXISTS (
          SELECT 1 FROM automation_runs ar
          WHERE ar.task_id = activity_events.task_ref_id
            AND ar.rule_kind = 'transfer_rule'
            AND ar.status = 'applied'
        );

      -- For transferred tasks, clear legacy v19 single source_project_id on comment_updated /
      -- comment_deleted so unproven prior body/mentions values fail closed in MCP.
      UPDATE activity_events
      SET source_project_id = NULL,
          body_source_project_id = NULL,
          mentions_source_project_id = NULL
      WHERE type IN ('comment_updated', 'comment_deleted')
        AND task_ref_id IS NOT NULL
        AND (
          EXISTS (
            SELECT 1 FROM activity_events other
            WHERE other.task_ref_id = activity_events.task_ref_id
              AND (
                other.project_id != activity_events.project_id
                OR (
                  json_valid(other.changes) = 1
                  AND json_extract(other.changes, '$.projectId') IS NOT NULL
                )
              )
          )
          OR EXISTS (
            SELECT 1 FROM automation_runs ar
            WHERE (ar.task_id = activity_events.task_ref_id OR ar.task_ref_id = activity_events.task_ref_id)
              AND ar.rule_kind = 'transfer_rule'
              AND ar.status = 'applied'
          )
        );
    `,
  },
  {
    version: 21,
    name: "mcp_comment_field_origin_repair",
    sql: `
      -- Forward-only repair for already-upgraded v20 databases where migration 20 treated
      -- edited_at IS NULL as proof for both body_project_id and mentions_project_id (which
      -- missed partial WebSocket/Yjs edits leaving edited_at NULL) and where subsequent
      -- TaskService updates/deletes could have copied those erroneous labels into activity_events.

      -- 1) For tasks that have never moved across projects, ensure all comment field labels
      --    belong to the task's single project.
      UPDATE comments
      SET project_id = COALESCE(
            project_id,
            (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id)
          ),
          body_project_id = COALESCE(
            body_project_id,
            project_id,
            (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id)
          ),
          mentions_project_id = COALESCE(
            mentions_project_id,
            project_id,
            (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id)
          ),
          content_project_id = COALESCE(
            content_project_id,
            project_id,
            (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id)
          )
      WHERE NOT EXISTS (
        SELECT 1 FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND (
            ae.project_id != (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id)
            OR (
              json_valid(ae.changes) = 1
              AND json_extract(ae.changes, '$.projectId') IS NOT NULL
            )
          )
      ) AND NOT EXISTS (
        SELECT 1 FROM automation_runs ar
        WHERE (ar.task_id = comments.task_id OR ar.task_ref_id = comments.task_id)
          AND ar.rule_kind = 'transfer_rule'
          AND ar.status = 'applied'
      ) AND NOT EXISTS (
        SELECT 1 FROM comments other_c
        WHERE other_c.task_id = comments.task_id
          AND (
            (other_c.project_id IS NOT NULL AND other_c.project_id != (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id))
            OR (other_c.body_project_id IS NOT NULL AND other_c.body_project_id != (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id))
            OR (other_c.mentions_project_id IS NOT NULL AND other_c.mentions_project_id != (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id))
          )
      );

      -- 2) For tasks with transfer or multi-project history, discard potentially polluted v20
      --    body_project_id, mentions_project_id, and content_project_id labels and re-prove each
      --    field independently (including when edited_at IS NULL).
      UPDATE comments
      SET body_project_id = NULL,
          mentions_project_id = NULL,
          content_project_id = NULL
      WHERE EXISTS (
        SELECT 1 FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND (
            ae.project_id != (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id)
            OR (
              json_valid(ae.changes) = 1
              AND json_extract(ae.changes, '$.projectId') IS NOT NULL
            )
          )
      ) OR EXISTS (
        SELECT 1 FROM automation_runs ar
        WHERE (ar.task_id = comments.task_id OR ar.task_ref_id = comments.task_id)
          AND ar.rule_kind = 'transfer_rule'
          AND ar.status = 'applied'
      ) OR EXISTS (
        SELECT 1 FROM comments other_c
        WHERE other_c.task_id = comments.task_id
          AND (
            (other_c.project_id IS NOT NULL AND other_c.project_id != (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id))
            OR (other_c.body_project_id IS NOT NULL AND other_c.body_project_id != (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id))
            OR (other_c.mentions_project_id IS NOT NULL AND other_c.mentions_project_id != (SELECT t.project_id FROM tasks t WHERE t.id = comments.task_id))
          )
      );

      -- 2a) Comments with edited_at IS NULL on transferred tasks: independently prove body_project_id
      --     and mentions_project_id ONLY from matching comment_created events; leave unproven fields NULL.
      UPDATE comments
      SET body_project_id = (
        SELECT CASE
          WHEN COUNT(DISTINCT ae.project_id) = 1 THEN MIN(ae.project_id)
          ELSE NULL
        END
        FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND ae.type = 'comment_created'
          AND ae.actor_id = comments.author_id
          AND ae.created_at = comments.created_at
          AND json_valid(ae.changes) = 1
          AND json_extract(ae.changes, '$.body') IS NOT NULL
          AND json_extract(ae.changes, '$.body.to') = comments.body
      )
      WHERE edited_at IS NULL
        AND body_project_id IS NULL;

      UPDATE comments
      SET mentions_project_id = (
        SELECT CASE
          WHEN COUNT(DISTINCT ae.project_id) = 1 THEN MIN(ae.project_id)
          ELSE NULL
        END
        FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND ae.type = 'comment_created'
          AND ae.actor_id = comments.author_id
          AND ae.created_at = comments.created_at
          AND json_valid(ae.changes) = 1
          AND json_extract(ae.changes, '$.mentions') IS NOT NULL
          AND json_type(ae.changes, '$.mentions.to') = 'array'
          AND json_valid(comments.mentions) = 1
          AND json(json_extract(ae.changes, '$.mentions.to')) = json(comments.mentions)
      )
      WHERE edited_at IS NULL
        AND mentions_project_id IS NULL;

      -- 2b) Comments with edited_at IS NOT NULL on transferred tasks: independently prove
      --     body_project_id from events that actually wrote $.body.
      UPDATE comments
      SET body_project_id = (
        SELECT CASE
          WHEN COUNT(DISTINCT ae.project_id) = 1 THEN MIN(ae.project_id)
          ELSE NULL
        END
        FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND ae.type = 'comment_updated'
          AND ae.actor_id = comments.author_id
          AND ae.created_at = comments.edited_at
          AND json_valid(ae.changes) = 1
          AND json_extract(ae.changes, '$.body') IS NOT NULL
          AND json_extract(ae.changes, '$.body.to') = comments.body
      )
      WHERE edited_at IS NOT NULL
        AND body_project_id IS NULL;

      UPDATE comments
      SET body_project_id = (
        SELECT CASE
          WHEN COUNT(DISTINCT ae.project_id) = 1
            AND SUM(
              CASE
                WHEN ae.actor_id = comments.author_id THEN 1
                ELSE 0
              END
            ) >= 1
            THEN MIN(ae.project_id)
          ELSE NULL
        END
        FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND ae.type IN ('comment_created', 'comment_updated')
          AND ae.created_at >= comments.created_at
          AND ae.created_at <= comments.edited_at
          AND json_valid(ae.changes) = 1
          AND json_extract(ae.changes, '$.body') IS NOT NULL
          AND json_extract(ae.changes, '$.body.to') = comments.body
      )
      WHERE edited_at IS NOT NULL
        AND body_project_id IS NULL
        AND EXISTS (
          SELECT 1 FROM activity_events ev
          WHERE ev.task_ref_id = comments.task_id
            AND ev.type = 'comment_updated'
            AND ev.actor_id = comments.author_id
            AND ev.created_at = comments.edited_at
            AND json_valid(ev.changes) = 1
            AND json_extract(ev.changes, '$.body') IS NULL
        );

      -- 2c) Comments with edited_at IS NOT NULL on transferred tasks: independently prove
      --     mentions_project_id from events that actually wrote $.mentions.
      UPDATE comments
      SET mentions_project_id = (
        SELECT CASE
          WHEN COUNT(DISTINCT ae.project_id) = 1 THEN MIN(ae.project_id)
          ELSE NULL
        END
        FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND ae.type = 'comment_updated'
          AND ae.actor_id = comments.author_id
          AND ae.created_at = comments.edited_at
          AND json_valid(ae.changes) = 1
          AND json_extract(ae.changes, '$.mentions') IS NOT NULL
          AND json_type(ae.changes, '$.mentions.to') = 'array'
          AND json_valid(comments.mentions) = 1
          AND json(json_extract(ae.changes, '$.mentions.to')) = json(comments.mentions)
      )
      WHERE edited_at IS NOT NULL
        AND mentions_project_id IS NULL;

      UPDATE comments
      SET mentions_project_id = (
        SELECT CASE
          WHEN COUNT(DISTINCT ae.project_id) = 1
            AND SUM(
              CASE
                WHEN ae.actor_id = comments.author_id THEN 1
                ELSE 0
              END
            ) >= 1
            THEN MIN(ae.project_id)
          ELSE NULL
        END
        FROM activity_events ae
        WHERE ae.task_ref_id = comments.task_id
          AND ae.type IN ('comment_created', 'comment_updated')
          AND ae.created_at >= comments.created_at
          AND ae.created_at <= comments.edited_at
          AND json_valid(ae.changes) = 1
          AND json_extract(ae.changes, '$.mentions') IS NOT NULL
          AND json_type(ae.changes, '$.mentions.to') = 'array'
          AND json_valid(comments.mentions) = 1
          AND json(json_extract(ae.changes, '$.mentions.to')) = json(comments.mentions)
      )
      WHERE edited_at IS NOT NULL
        AND mentions_project_id IS NULL
        AND EXISTS (
          SELECT 1 FROM activity_events ev
          WHERE ev.task_ref_id = comments.task_id
            AND ev.type = 'comment_updated'
            AND ev.actor_id = comments.author_id
            AND ev.created_at = comments.edited_at
            AND json_valid(ev.changes) = 1
            AND json_extract(ev.changes, '$.mentions') IS NULL
        );

      -- Keep legacy content_project_id aligned only when both fields share a proven project.
      UPDATE comments
      SET content_project_id = CASE
        WHEN body_project_id IS NOT NULL AND body_project_id = mentions_project_id
          THEN body_project_id
        ELSE NULL
      END
      WHERE content_project_id IS NULL;

      -- 3) Ensure comment_created events carry their own project as source.
      UPDATE activity_events
      SET body_source_project_id = project_id,
          mentions_source_project_id = project_id,
          source_project_id = project_id
      WHERE type = 'comment_created';

      -- 4) For comment_updated / comment_deleted on transferred tasks, clear potentially polluted
      --    v20 source labels (which TaskService could have copied from erroneous v20 comment
      --    labels) so unproven prior body/mentions values fail closed in MCP.
      UPDATE activity_events
      SET source_project_id = NULL,
          body_source_project_id = NULL,
          mentions_source_project_id = NULL
      WHERE type IN ('comment_updated', 'comment_deleted')
        AND task_ref_id IS NOT NULL
        AND (
          EXISTS (
            SELECT 1 FROM activity_events other
            WHERE other.task_ref_id = activity_events.task_ref_id
              AND (
                other.project_id != activity_events.project_id
                OR (
                  json_valid(other.changes) = 1
                  AND json_extract(other.changes, '$.projectId') IS NOT NULL
                )
              )
          )
          OR EXISTS (
            SELECT 1 FROM automation_runs ar
            WHERE (ar.task_id = activity_events.task_ref_id OR ar.task_ref_id = activity_events.task_ref_id)
              AND ar.rule_kind = 'transfer_rule'
              AND ar.status = 'applied'
          )
        );
    `,
  },
  {
    version: 22,
    name: "backup_job",
    sql: `
      CREATE TABLE backup_job (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        last_status TEXT NOT NULL DEFAULT 'never' CHECK (last_status IN ('never', 'running', 'success', 'failed')),
        last_started_at TEXT,
        last_finished_at TEXT,
        last_backup_id TEXT,
        last_error TEXT
      );
      INSERT INTO backup_job (id) VALUES (1);
    `,
  },
  {
    version: 23,
    name: "backup_volume_registry",
    sql: `CREATE TABLE backup_volumes (kind TEXT PRIMARY KEY, path TEXT NOT NULL);`,
  },
  {
    version: 24,
    name: "backup_job_lease",
    sql: `
      ALTER TABLE backup_job ADD COLUMN lease_owner TEXT;
      ALTER TABLE backup_job ADD COLUMN lease_expires_at TEXT;
    `,
  },
  {
    version: 25,
    name: "reseed_operations",
    sql: `
      CREATE TABLE reseed_operations (
        operation_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        actor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        idempotency_key TEXT NOT NULL,
        request_digest TEXT NOT NULL CHECK(length(request_digest) = 64),
        reason TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK(outcome IN ('completed')),
        document_count INTEGER NOT NULL CHECK(document_count >= 1),
        created_at TEXT NOT NULL,
        completed_at TEXT NOT NULL,
        UNIQUE(workspace_id, idempotency_key)
      );
      CREATE INDEX idx_reseed_operations_workspace_created
        ON reseed_operations (workspace_id, created_at DESC, operation_id DESC);
    `,
  },
  {
    version: 26,
    name: "instance_entitlements",
    sql: `
      CREATE TABLE instance_entitlements (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        plan_id TEXT NOT NULL,
        billing_cycle TEXT NOT NULL CHECK (billing_cycle IN ('monthly')),
        status TEXT NOT NULL CHECK (status IN ('active', 'trialing', 'past_due', 'canceled', 'suspended')),
        seat_limit INTEGER CHECK (seat_limit IS NULL OR seat_limit >= 1),
        storage_limit_bytes INTEGER CHECK (storage_limit_bytes IS NULL OR storage_limit_bytes >= 0),
        current_period_end TEXT,
        provider TEXT NOT NULL,
        external_subscription_id TEXT,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 27,
    name: "workspace_wallpapers",
    sql: `
      ALTER TABLE workspaces ADD COLUMN background TEXT;
      CREATE TABLE workspace_wallpapers (
        workspace_id TEXT PRIMARY KEY REFERENCES workspaces (id) ON DELETE CASCADE,
        storage_key TEXT NOT NULL UNIQUE,
        filename TEXT NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
        mime TEXT NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
        size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
        checksum TEXT NOT NULL CHECK (length(checksum) BETWEEN 1 AND 128),
        uploaded_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW}
      );
    `,
  },
  {
    version: 28,
    name: "field_definition_appearance",
    sql: `
      ALTER TABLE sticker_definitions ADD COLUMN color TEXT;
      ALTER TABLE sticker_definitions ADD COLUMN icon TEXT;
    `,
  },
  {
    version: 29,
    name: "invite_project_binding",
    sql: `
      ALTER TABLE invites ADD COLUMN project_id TEXT REFERENCES projects (id) ON DELETE SET NULL;
      ALTER TABLE invites ADD COLUMN project_role_id TEXT REFERENCES project_roles (id) ON DELETE SET NULL;
      CREATE INDEX idx_invites_project_id ON invites (project_id);
    `,
  },
  {
    version: 30,
    name: "localize_legacy_default_columns",
    sql: `
      UPDATE columns
      SET name = CASE name
          WHEN 'To do' THEN 'К выполнению'
          WHEN 'In progress' THEN 'В работе'
          WHEN 'Done' THEN 'Готово'
        END,
        updated_at = ${NOW}
      WHERE (
          name = 'To do'
          AND NOT EXISTS (
            SELECT 1 FROM columns AS existing
            WHERE existing.project_id = columns.project_id AND existing.name = 'К выполнению'
          )
        )
        OR (
          name = 'In progress'
          AND NOT EXISTS (
            SELECT 1 FROM columns AS existing
            WHERE existing.project_id = columns.project_id AND existing.name = 'В работе'
          )
        )
        OR (
          name = 'Done'
          AND NOT EXISTS (
            SELECT 1 FROM columns AS existing
            WHERE existing.project_id = columns.project_id AND existing.name = 'Готово'
          )
        );
    `,
  },
  {
    version: 31,
    name: "user_wallpapers",
    sql: `
      ALTER TABLE users ADD COLUMN background TEXT;
      CREATE TABLE user_wallpapers (
        user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
        storage_key TEXT NOT NULL UNIQUE,
        filename TEXT NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
        mime TEXT NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
        size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
        checksum TEXT NOT NULL CHECK (length(checksum) BETWEEN 1 AND 128),
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW}
      );
    `,
  },
  {
    version: 32,
    name: "guest_workspace_role",
    foreignKeysOff: true,
    sql: `
      CREATE TABLE workspace_members_new (
        workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member', 'guest')),
        created_at TEXT NOT NULL DEFAULT ${NOW},
        PRIMARY KEY (workspace_id, user_id)
      );

      INSERT INTO workspace_members_new (workspace_id, user_id, role, created_at)
      SELECT workspace_id, user_id, role, created_at FROM workspace_members;

      DROP TABLE workspace_members;
      ALTER TABLE workspace_members_new RENAME TO workspace_members;

      CREATE INDEX idx_workspace_members_user_id ON workspace_members (user_id);

      CREATE TRIGGER trg_workspace_members_cleanup_automations
      BEFORE DELETE ON workspace_members
      BEGIN
        UPDATE board_automation_settings
        SET on_create_assignee_mode = 'none',
            on_create_assignee_user_id = NULL
        WHERE workspace_id = OLD.workspace_id
          AND on_create_assignee_user_id = OLD.user_id;

        DELETE FROM transfer_rule_field_values
        WHERE workspace_id = OLD.workspace_id
          AND value = json_quote(OLD.user_id)
          AND field_id IN (
            SELECT id FROM sticker_definitions
            WHERE workspace_id = OLD.workspace_id
              AND type = 'person'
          );

        DELETE FROM on_drop_rules
        WHERE workspace_id = OLD.workspace_id
          AND assignee_user_id = OLD.user_id
          AND set_column_id IS NULL
          AND due_date IS NULL
          AND due_time IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM on_drop_rule_field_values fv
            WHERE fv.rule_id = on_drop_rules.id
          );

        DELETE FROM on_drop_rules
        WHERE workspace_id = OLD.workspace_id
          AND set_column_id IS NULL
          AND due_date IS NULL
          AND due_time IS NULL
          AND (assignee_user_id IS NULL OR assignee_user_id = OLD.user_id)
          AND id IN (
            SELECT fv.rule_id FROM on_drop_rule_field_values fv
            JOIN sticker_definitions f
              ON f.id = fv.field_id
              AND f.workspace_id = fv.workspace_id
            WHERE fv.workspace_id = OLD.workspace_id
              AND f.type = 'person'
              AND fv.value = json_quote(OLD.user_id)
          )
          AND NOT EXISTS (
            SELECT 1 FROM on_drop_rule_field_values fv2
            WHERE fv2.rule_id = on_drop_rules.id
              AND NOT (
                fv2.value = json_quote(OLD.user_id)
                AND fv2.field_id IN (
                  SELECT f2.id FROM sticker_definitions f2
                  WHERE f2.workspace_id = OLD.workspace_id
                    AND f2.type = 'person'
                )
              )
          );

        DELETE FROM on_drop_rule_field_values
        WHERE workspace_id = OLD.workspace_id
          AND value = json_quote(OLD.user_id)
          AND field_id IN (
            SELECT id FROM sticker_definitions
            WHERE workspace_id = OLD.workspace_id
              AND type = 'person'
          );

        UPDATE on_drop_rules
        SET assignee_user_id = NULL
        WHERE workspace_id = OLD.workspace_id
          AND assignee_user_id = OLD.user_id;
      END;

      CREATE TABLE invites_new (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL DEFAULT 'member'
          CHECK (role IN ('owner', 'admin', 'member', 'guest')),
        expires_at TEXT NOT NULL,
        created_by TEXT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        used_at TEXT,
        used_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        revoked_at TEXT,
        project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
        project_role_id TEXT REFERENCES project_roles (id) ON DELETE SET NULL
      );

      INSERT INTO invites_new (
        id, workspace_id, token_hash, role, expires_at, created_by, created_at,
        used_at, used_by, revoked_at, project_id, project_role_id
      )
      SELECT
        id, workspace_id, token_hash, role, expires_at, created_by, created_at,
        used_at, used_by, revoked_at, project_id, project_role_id
      FROM invites;

      DROP TABLE invites;
      ALTER TABLE invites_new RENAME TO invites;

      CREATE INDEX idx_invites_workspace_id ON invites (workspace_id);
      CREATE INDEX idx_invites_project_id ON invites (project_id);
    `,
  },
  {
    version: 33,
    name: "task_color",
    sql: `
      ALTER TABLE tasks ADD COLUMN color TEXT;
    `,
  },
  {
    version: 34,
    name: "task_pinned",
    sql: `
      ALTER TABLE tasks
        ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1));
    `,
  },
  {
    version: 35,
    name: "task_covers",
    sql: `
      CREATE TABLE task_covers (
        task_id TEXT PRIMARY KEY REFERENCES tasks (id) ON DELETE CASCADE,
        storage_key TEXT NOT NULL UNIQUE,
        filename TEXT NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
        mime TEXT NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
        size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
        checksum TEXT NOT NULL CHECK (length(checksum) BETWEEN 1 AND 128),
        uploaded_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW}
      );
    `,
  },
  {
    version: 36,
    name: "task_mirror",
    sql: `
      ALTER TABLE tasks
        ADD COLUMN mirror_of_task_id TEXT REFERENCES tasks (id) ON DELETE SET NULL;
      CREATE INDEX idx_tasks_mirror_of_task_id ON tasks (mirror_of_task_id);
    `,
  },
  {
    version: 37,
    name: "shared_task_covers",
    sql: `
      CREATE TABLE task_cover_refs (
        storage_key TEXT PRIMARY KEY,
        ref_count INTEGER NOT NULL CHECK (ref_count > 0),
        created_at TEXT NOT NULL DEFAULT ${NOW}
      );
      CREATE TABLE task_cover_assets (
        task_id TEXT PRIMARY KEY REFERENCES tasks (id) ON DELETE CASCADE,
        storage_key TEXT NOT NULL,
        filename TEXT NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
        mime TEXT NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
        size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
        checksum TEXT NOT NULL CHECK (length(checksum) BETWEEN 1 AND 128),
        uploaded_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW}
      );
      INSERT INTO task_cover_assets (
        task_id, storage_key, filename, mime, size_bytes, checksum, uploaded_by,
        created_at, updated_at
      )
      SELECT
        task_id, storage_key, filename, mime, size_bytes, checksum, uploaded_by,
        created_at, updated_at
      FROM task_covers;
      INSERT INTO task_cover_refs (storage_key, ref_count)
      SELECT storage_key, COUNT(*) FROM task_cover_assets GROUP BY storage_key;
      CREATE INDEX idx_task_cover_assets_storage_key ON task_cover_assets (storage_key);
      CREATE TRIGGER task_cover_assets_ref_insert AFTER INSERT ON task_cover_assets
      BEGIN
        INSERT INTO task_cover_refs (storage_key, ref_count)
        VALUES (NEW.storage_key, 1)
        ON CONFLICT(storage_key) DO UPDATE SET ref_count = ref_count + 1;
      END;
      CREATE TRIGGER task_cover_assets_ref_update AFTER UPDATE OF storage_key ON task_cover_assets
      WHEN OLD.storage_key IS NOT NEW.storage_key
      BEGIN
        DELETE FROM task_cover_refs
        WHERE storage_key = OLD.storage_key AND ref_count <= 1;
        UPDATE task_cover_refs SET ref_count = ref_count - 1
        WHERE storage_key = OLD.storage_key;
        INSERT INTO task_cover_refs (storage_key, ref_count)
        VALUES (NEW.storage_key, 1)
        ON CONFLICT(storage_key) DO UPDATE SET ref_count = ref_count + 1;
      END;
      CREATE TRIGGER task_cover_assets_ref_delete AFTER DELETE ON task_cover_assets
      BEGIN
        DELETE FROM task_cover_refs
        WHERE storage_key = OLD.storage_key AND ref_count <= 1;
        UPDATE task_cover_refs SET ref_count = ref_count - 1
        WHERE storage_key = OLD.storage_key;
      END;
    `,
  },
  {
    version: 38,
    name: "clear_legacy_done_column_color",
    sql: `
      UPDATE columns SET color = NULL
      WHERE is_done_column = 1 AND color = '#22c55e';
    `,
  },
];
