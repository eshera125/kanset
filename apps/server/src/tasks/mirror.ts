import type { DatabaseSync } from "node:sqlite";
import type { MirrorContentPatch } from "../automations/engine";
import { resolveProjectPermissions } from "../projects/permissions";

export interface MirrorPeerRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly project_id: string;
  readonly title: string;
  readonly description: string;
  readonly priority: string;
  readonly due_date: string | null;
  readonly due_time: string | null;
  readonly color: string | null;
  readonly responsible_user_id: string | null;
  readonly mirror_of_task_id: string | null;
}

export interface MirrorTaskSnapshot extends MirrorPeerRow {
  readonly assignees: readonly string[];
  readonly tags: readonly string[];
  readonly fieldValues: Readonly<Record<string, unknown>>;
  readonly enabledFieldIds?: readonly string[];
}

export type MirrorActivityChanges = Record<string, { from: unknown; to: unknown }>;

export interface ApplyMirrorContentPatchInput {
  readonly db: DatabaseSync;
  readonly peers: readonly MirrorPeerRow[];
  readonly source: Pick<MirrorPeerRow, "project_id" | "workspace_id">;
  readonly patch: MirrorContentPatch;
  readonly timestamp: string;
  readonly assigneeOrigin?: "user" | "mcp";
  readonly filterAssigneesByWorkspace?: boolean;
  readonly filterTagsByWorkspace?: boolean;
  readonly removedAssignedUsers?: { taskId: string; userId: string }[];
  readonly recordActivity?: (peer: MirrorPeerRow, changes: MirrorActivityChanges) => void;
  readonly validateFieldValues: (
    taskId: string,
    entries: readonly { fieldId: string; value: unknown }[],
  ) => void;
}

const MIRROR_PEER_SELECT =
  "SELECT id, workspace_id, project_id, title, description, priority, due_date, due_time, " +
  "color, responsible_user_id, mirror_of_task_id FROM tasks ";

export function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();
  for (let index = 0; index < sortedLeft.length; index += 1) {
    if (sortedLeft[index] !== sortedRight[index]) {
      return false;
    }
  }
  return true;
}

export function mirrorValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  if (typeof left !== typeof right || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) {
      return false;
    }
    for (let index = 0; index < left.length; index += 1) {
      if (!mirrorValuesEqual(left[index], right[index])) {
        return false;
      }
    }
    return true;
  }
  if (
    typeof left === "object" &&
    typeof right === "object" &&
    !Array.isArray(left) &&
    !Array.isArray(right)
  ) {
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const leftKeys = Object.keys(leftRecord);
    const rightKeys = Object.keys(rightRecord);
    if (leftKeys.length !== rightKeys.length) {
      return false;
    }
    return leftKeys.every(
      (key) => key in rightRecord && mirrorValuesEqual(leftRecord[key], rightRecord[key]),
    );
  }
  return false;
}

function loadMirrorAssigneeIds(db: DatabaseSync, taskId: string): string[] {
  return (
    db
      .prepare(
        "SELECT user_id FROM task_assignees WHERE task_id = ? ORDER BY created_at ASC, user_id ASC",
      )
      .all(taskId) as unknown as { user_id: string }[]
  ).map((row) => row.user_id);
}

function loadMirrorTagIds(db: DatabaseSync, taskId: string): string[] {
  return (
    db
      .prepare(
        "SELECT tt.tag_id FROM task_tags tt JOIN tags t ON t.id = tt.tag_id " +
          "WHERE tt.task_id = ? AND t.workspace_id = (SELECT workspace_id FROM tasks WHERE id = ?) " +
          "ORDER BY t.name COLLATE NOCASE ASC, t.id ASC",
      )
      .all(taskId, taskId) as unknown as { tag_id: string }[]
  ).map((row) => row.tag_id);
}

export function isMirrorFieldAvailable(
  db: DatabaseSync,
  source: Pick<MirrorPeerRow, "project_id" | "workspace_id">,
  target: Pick<MirrorPeerRow, "project_id" | "workspace_id">,
  fieldId: string,
): boolean {
  if (source.workspace_id !== target.workspace_id) {
    return false;
  }
  return (
    db
      .prepare(
        "SELECT 1 AS ok FROM project_field_settings s " +
          "JOIN sticker_definitions f ON f.id = s.field_id AND f.workspace_id = s.workspace_id " +
          "JOIN project_field_settings target ON target.field_id = f.id " +
          "AND target.workspace_id = f.workspace_id " +
          "WHERE s.project_id = ? AND target.project_id = ? AND s.field_id = ? " +
          "AND f.workspace_id = ? AND f.archived_at IS NULL",
      )
      .get(source.project_id, target.project_id, fieldId, source.workspace_id) !== undefined
  );
}

function isUserAssignedToTask(
  db: DatabaseSync,
  row: Pick<MirrorPeerRow, "id" | "responsible_user_id">,
  userId: string,
): boolean {
  if (row.responsible_user_id === userId) {
    return true;
  }
  return (
    db
      .prepare("SELECT 1 AS assigned FROM task_assignees WHERE task_id = ? AND user_id = ?")
      .get(row.id, userId) !== undefined
  );
}

export function getMirrorGroupTaskRows(db: DatabaseSync, taskId: string): MirrorPeerRow[] {
  const getById = db.prepare(`${MIRROR_PEER_SELECT}WHERE id = ?`);
  const taskRow = getById.get(taskId) as unknown as MirrorPeerRow | undefined;
  if (!taskRow) {
    return [];
  }
  let root = taskRow;
  if (taskRow.mirror_of_task_id !== null) {
    root =
      (getById.get(taskRow.mirror_of_task_id) as unknown as MirrorPeerRow | undefined) ?? taskRow;
  }
  if (root.mirror_of_task_id !== null) {
    const nextRoot = getById.get(root.mirror_of_task_id) as unknown as MirrorPeerRow | undefined;
    if (nextRoot) {
      root = nextRoot;
    }
  }
  const mirrors = db
    .prepare(`${MIRROR_PEER_SELECT}WHERE mirror_of_task_id = ? ORDER BY created_at ASC, id ASC`)
    .all(root.id) as unknown as MirrorPeerRow[];
  const seen = new Set<string>();
  const group: MirrorPeerRow[] = [];
  for (const row of [root, ...mirrors]) {
    if (!seen.has(row.id)) {
      seen.add(row.id);
      group.push(row);
    }
  }
  if (!seen.has(taskRow.id)) {
    group.push(taskRow);
  }
  return group;
}

export function canActorsEditMirrorGroups(
  db: DatabaseSync,
  taskIds: readonly string[],
  actorIds: readonly string[],
  expectedWorkspaceId: string,
): boolean {
  if (actorIds.length === 0) {
    return false;
  }
  const tasks = new Map<string, MirrorPeerRow>();
  for (const taskId of taskIds) {
    for (const row of getMirrorGroupTaskRows(db, taskId)) {
      if (!tasks.has(row.id)) {
        tasks.set(row.id, row);
      }
    }
  }
  for (const row of tasks.values()) {
    if (row.workspace_id !== expectedWorkspaceId) {
      return false;
    }
    for (const actorId of actorIds) {
      const permissions = resolveProjectPermissions({
        db,
        projectId: row.project_id,
        userId: actorId,
      });
      const assigned = isUserAssignedToTask(db, row, actorId);
      if (
        !permissions ||
        !permissions.can("view_project", assigned) ||
        !permissions.can("edit_tasks", assigned)
      ) {
        return false;
      }
    }
  }
  return true;
}

export function buildMirrorContentPatch(
  previous: MirrorTaskSnapshot | null,
  current: MirrorTaskSnapshot,
): MirrorContentPatch {
  if (previous === null) {
    const fieldValues: Record<string, unknown> = {};
    const fieldKeys = current.enabledFieldIds ?? Object.keys(current.fieldValues);
    for (const fieldId of fieldKeys) {
      const value = current.fieldValues[fieldId];
      fieldValues[fieldId] = value === undefined ? null : value;
    }
    return {
      title: current.title,
      description: current.description,
      priority: current.priority,
      dueDate: current.due_date,
      dueTime: current.due_time,
      color: current.color,
      responsible: current.responsible_user_id,
      assignees: [...current.assignees],
      tagIds: [...current.tags],
      ...(Object.keys(fieldValues).length > 0 ? { fieldValues } : {}),
    };
  }

  const patch: { -readonly [K in keyof MirrorContentPatch]: MirrorContentPatch[K] } = {};
  if (previous.title !== current.title) {
    patch.title = current.title;
  }
  if (previous.description !== current.description) {
    patch.description = current.description;
  }
  if (previous.priority !== current.priority) {
    patch.priority = current.priority;
  }
  if (previous.due_date !== current.due_date) {
    patch.dueDate = current.due_date;
  }
  if (previous.due_time !== current.due_time) {
    patch.dueTime = current.due_time;
  }
  if (previous.color !== current.color) {
    patch.color = current.color;
  }
  if (previous.responsible_user_id !== current.responsible_user_id) {
    patch.responsible = current.responsible_user_id;
  }
  if (!sameStringSet(previous.assignees, current.assignees)) {
    patch.assignees = [...current.assignees];
  }
  if (!sameStringSet(previous.tags, current.tags)) {
    patch.tagIds = [...current.tags];
  }
  const enabledSet =
    current.enabledFieldIds !== undefined ? new Set(current.enabledFieldIds) : null;
  const changedFieldValues: Record<string, unknown> = {};
  const fieldKeys = new Set([
    ...Object.keys(previous.fieldValues),
    ...Object.keys(current.fieldValues),
  ]);
  for (const fieldId of fieldKeys) {
    if (enabledSet !== null && !enabledSet.has(fieldId)) {
      continue;
    }
    const prevValue = previous.fieldValues[fieldId];
    const nextValue = current.fieldValues[fieldId];
    if (!mirrorValuesEqual(prevValue, nextValue)) {
      changedFieldValues[fieldId] = nextValue === undefined ? null : nextValue;
    }
  }
  if (Object.keys(changedFieldValues).length > 0) {
    patch.fieldValues = changedFieldValues;
  }
  return patch;
}

export function applyMirrorContentPatch(input: ApplyMirrorContentPatchInput): string[] {
  const {
    db,
    peers,
    source,
    patch,
    timestamp,
    assigneeOrigin = "user",
    filterAssigneesByWorkspace = true,
    filterTagsByWorkspace = true,
    removedAssignedUsers,
    recordActivity,
    validateFieldValues,
  } = input;
  if (peers.length === 0) {
    return [];
  }

  for (const peer of peers) {
    const entries = Object.entries(patch.fieldValues ?? {})
      .filter(([fieldId]) => isMirrorFieldAvailable(db, source, peer, fieldId))
      .map(([fieldId, value]) => ({ fieldId, value }));
    validateFieldValues(peer.id, entries);
  }

  const isMember = db.prepare(
    "SELECT 1 AS member FROM workspace_members WHERE workspace_id = ? AND user_id = ?",
  );
  const tagExists = db.prepare("SELECT 1 AS ok FROM tags WHERE id = ? AND workspace_id = ?");
  const loadExistingAssignees = db.prepare(
    "SELECT user_id, origin, origin_known FROM task_assignees WHERE task_id = ?",
  );
  const deleteAssignees = db.prepare("DELETE FROM task_assignees WHERE task_id = ?");
  const insertAssignee = db.prepare(
    "INSERT OR IGNORE INTO task_assignees (task_id, user_id, origin, origin_known, created_at) " +
      "VALUES (?, ?, ?, ?, ?)",
  );
  const deleteTags = db.prepare("DELETE FROM task_tags WHERE task_id = ?");
  const insertTag = db.prepare(
    "INSERT OR IGNORE INTO task_tags (task_id, tag_id, created_at) VALUES (?, ?, ?)",
  );
  const getFieldValue = db.prepare(
    "SELECT value FROM task_field_values WHERE task_id = ? AND field_id = ?",
  );
  const upsertFieldValue = db.prepare(
    "INSERT INTO task_field_values (workspace_id, task_id, field_id, value, updated_at) " +
      "VALUES (?, ?, ?, ?, ?) ON CONFLICT(task_id, field_id) DO UPDATE SET " +
      "value = excluded.value, updated_at = excluded.updated_at",
  );
  const deleteFieldValue = db.prepare(
    "DELETE FROM task_field_values WHERE task_id = ? AND field_id = ?",
  );

  const updatedIds: string[] = [];
  for (const peer of peers) {
    const changes: MirrorActivityChanges = {};
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    let hasPeerChange = false;

    if (patch.title !== undefined) {
      sets.push("title = ?");
      params.push(patch.title);
      if (patch.title !== peer.title) {
        changes.title = { from: peer.title, to: patch.title };
      }
    }
    if (patch.description !== undefined) {
      sets.push("description = ?");
      params.push(patch.description);
      if (patch.description !== peer.description) {
        changes.description = { from: peer.description, to: patch.description };
      }
    }
    if (patch.priority !== undefined) {
      sets.push("priority = ?");
      params.push(patch.priority);
      if (patch.priority !== peer.priority) {
        changes.priority = { from: peer.priority, to: patch.priority };
      }
    }
    if (patch.dueDate !== undefined) {
      sets.push("due_date = ?");
      params.push(patch.dueDate);
      if (patch.dueDate !== peer.due_date) {
        changes.dueDate = { from: peer.due_date, to: patch.dueDate };
      }
    }
    if (patch.dueDate !== undefined || patch.dueTime !== undefined) {
      sets.push("due_email_origin = ?", "due_email_origin_known = 1");
      params.push(assigneeOrigin);
    }
    if (patch.dueTime !== undefined) {
      sets.push("due_time = ?");
      params.push(patch.dueTime);
      if (patch.dueTime !== peer.due_time) {
        changes.dueTime = { from: peer.due_time, to: patch.dueTime };
      }
    }
    if (patch.color !== undefined) {
      sets.push("color = ?");
      params.push(patch.color);
      if (patch.color !== peer.color) {
        changes.color = { from: peer.color, to: patch.color };
      }
    }
    if (patch.responsible !== undefined) {
      sets.push(
        "responsible_user_id = ?",
        "responsible_origin = ?",
        "responsible_origin_known = 1",
      );
      params.push(patch.responsible, assigneeOrigin);
      if (patch.responsible !== peer.responsible_user_id) {
        changes.responsible = { from: peer.responsible_user_id, to: patch.responsible };
      }
    }

    let previousPeerAssignees: string[] | null = null;
    let nextPeerAssignees: string[] | null = null;
    if (patch.assignees !== undefined || patch.responsible !== undefined) {
      previousPeerAssignees = loadMirrorAssigneeIds(db, peer.id);
    }
    if (patch.assignees !== undefined) {
      const currentAssignees = previousPeerAssignees ?? loadMirrorAssigneeIds(db, peer.id);
      const existingRows = loadExistingAssignees.all(peer.id) as unknown as {
        user_id: string;
        origin: string;
        origin_known: number;
      }[];
      const existingMap = new Map(
        existingRows.map((row) => [
          row.user_id,
          {
            origin: row.origin === "mcp" ? ("mcp" as const) : ("user" as const),
            known: Number(row.origin_known) === 1 ? 1 : 0,
          },
        ]),
      );
      deleteAssignees.run(peer.id);
      const resolvedAssignees: string[] = [];
      for (const userId of patch.assignees) {
        if (filterAssigneesByWorkspace && isMember.get(peer.workspace_id, userId) === undefined) {
          continue;
        }
        const existing = existingMap.get(userId);
        insertAssignee.run(
          peer.id,
          userId,
          existing ? existing.origin : assigneeOrigin,
          existing ? existing.known : 1,
          timestamp,
        );
        resolvedAssignees.push(userId);
      }
      nextPeerAssignees = resolvedAssignees;
      if (!sameStringSet(currentAssignees, resolvedAssignees)) {
        changes.assignees = { from: currentAssignees, to: resolvedAssignees };
        hasPeerChange = true;
      }
    }

    if (patch.tagIds !== undefined) {
      const currentTagIds = loadMirrorTagIds(db, peer.id);
      deleteTags.run(peer.id);
      const resolvedTags: string[] = [];
      for (const tagId of patch.tagIds) {
        if (filterTagsByWorkspace && tagExists.get(tagId, peer.workspace_id) === undefined) {
          continue;
        }
        insertTag.run(peer.id, tagId, timestamp);
        resolvedTags.push(tagId);
      }
      if (!sameStringSet(currentTagIds, resolvedTags)) {
        changes.tags = { from: currentTagIds, to: resolvedTags };
        hasPeerChange = true;
      }
    }

    if (patch.fieldValues !== undefined) {
      const fieldKeys = Object.keys(patch.fieldValues);
      if (fieldKeys.length > 0) {
        const beforeValues: Record<string, unknown> = {};
        const afterValues: Record<string, unknown> = {};
        for (const fieldId of fieldKeys) {
          if (!isMirrorFieldAvailable(db, source, peer, fieldId)) {
            continue;
          }
          const nextRaw = patch.fieldValues[fieldId];
          const normalizedNext = nextRaw === undefined ? null : nextRaw;
          const existing = getFieldValue.get(peer.id, fieldId) as { value: string } | undefined;
          let existingValue: unknown = null;
          if (existing) {
            try {
              existingValue = JSON.parse(existing.value) as unknown;
            } catch {
              existingValue = existing.value;
            }
          }
          if (mirrorValuesEqual(existingValue, normalizedNext)) {
            continue;
          }
          beforeValues[fieldId] = existing ? existingValue : null;
          if (normalizedNext === null) {
            deleteFieldValue.run(peer.id, fieldId);
          } else {
            upsertFieldValue.run(
              peer.workspace_id,
              peer.id,
              fieldId,
              JSON.stringify(normalizedNext),
              timestamp,
            );
          }
          afterValues[fieldId] = normalizedNext;
          hasPeerChange = true;
        }
        if (Object.keys(afterValues).length > 0) {
          changes.fieldValues = { from: beforeValues, to: afterValues };
        }
      }
    }

    if (Object.keys(changes).length === 0 && !hasPeerChange) {
      continue;
    }

    sets.push("updated_at = ?");
    params.push(timestamp, peer.id);
    db.prepare(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`).run(...params);

    if (removedAssignedUsers && previousPeerAssignees !== null) {
      const previousUsers = new Set(previousPeerAssignees);
      if (peer.responsible_user_id !== null) {
        previousUsers.add(peer.responsible_user_id);
      }
      const nextUsers = new Set(nextPeerAssignees ?? previousPeerAssignees);
      const nextResponsible =
        patch.responsible !== undefined ? patch.responsible : peer.responsible_user_id;
      if (nextResponsible !== null) {
        nextUsers.add(nextResponsible);
      }
      for (const previousUserId of previousUsers) {
        if (
          !nextUsers.has(previousUserId) &&
          !removedAssignedUsers.some(
            (entry) => entry.taskId === peer.id && entry.userId === previousUserId,
          )
        ) {
          removedAssignedUsers.push({ taskId: peer.id, userId: previousUserId });
        }
      }
    }

    if (Object.keys(changes).length > 0 || hasPeerChange) {
      recordActivity?.(peer, changes);
    }
    updatedIds.push(peer.id);
  }
  return updatedIds;
}
