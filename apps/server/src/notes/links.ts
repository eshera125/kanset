import type { DatabaseSync } from "node:sqlite";
import { noteTitleMatchKey, parseNoteWikiLinks, type NoteLinkTargetKind } from "@kanset/shared";

export interface ResolvedNoteLink {
  readonly targetKind: NoteLinkTargetKind;
  readonly targetId: string;
  readonly raw: string;
  readonly label: string | null;
  readonly position: number;
}

export interface NoteRow {
  id: string;
  workspace_id: string;
  project_id: string | null;
  title: string;
  body: string;
  pinned: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

interface NoteTitleCandidateRow {
  id: string;
  project_id: string | null;
  title: string;
  archived_at: string | null;
}

export const resolveNoteLinks = (
  db: DatabaseSync,
  input: {
    readonly workspaceId: string;
    readonly sourceNoteId: string;
    readonly projectId: string | null;
    readonly body: string;
  },
): ResolvedNoteLink[] => {
  const parsed = parseNoteWikiLinks(input.body);
  if (parsed.length === 0) {
    return [];
  }
  const noteExists = db.prepare(
    "SELECT 1 AS ok FROM notes WHERE id = ? AND workspace_id = ? AND archived_at IS NULL",
  );
  const taskExists = db.prepare("SELECT 1 AS ok FROM tasks WHERE id = ? AND workspace_id = ?");
  const projectExists = db.prepare(
    "SELECT 1 AS ok FROM projects WHERE id = ? AND workspace_id = ?",
  );
  const taskByHumanId = db.prepare(
    "SELECT id FROM tasks WHERE workspace_id = ? AND human_id = ? COLLATE NOCASE " +
      "ORDER BY id ASC LIMIT 1",
  );
  const workspaceNotes = db.prepare(
    "SELECT id, project_id, title, archived_at FROM notes WHERE workspace_id = ?",
  );

  let titleCandidates: NoteTitleCandidateRow[] | null = null;
  const getTitleCandidates = (): NoteTitleCandidateRow[] => {
    if (titleCandidates === null) {
      const rows = workspaceNotes.all(input.workspaceId) as unknown as NoteTitleCandidateRow[];
      titleCandidates = rows.filter(
        (row) =>
          row.id !== input.sourceNoteId &&
          row.archived_at === null &&
          (input.projectId === null ? row.project_id === null : row.project_id === input.projectId),
      );
    }
    return titleCandidates;
  };

  const resolved: ResolvedNoteLink[] = [];
  const seen = new Set<string>();
  for (const link of parsed) {
    let targetKind: NoteLinkTargetKind | null = null;
    let targetId: string | null = null;
    switch (link.kind) {
      case "note":
        if (noteExists.get(link.target, input.workspaceId)) {
          targetKind = "note";
          targetId = link.target;
        }
        break;
      case "task":
        if (taskExists.get(link.target, input.workspaceId)) {
          targetKind = "task";
          targetId = link.target;
        }
        break;
      case "project":
        if (projectExists.get(link.target, input.workspaceId)) {
          targetKind = "project";
          targetId = link.target;
        }
        break;
      case "task_ref": {
        const row = taskByHumanId.get(input.workspaceId, link.target) as { id: string } | undefined;
        if (row) {
          targetKind = "task";
          targetId = row.id;
        }
        break;
      }
      case "note_title": {
        const key = noteTitleMatchKey(link.target);
        const matches = getTitleCandidates().filter((row) => noteTitleMatchKey(row.title) === key);
        if (matches.length === 1 && matches[0]) {
          targetKind = "note";
          targetId = matches[0].id;
        }
        break;
      }
      case "unresolved":
        break;
    }
    if (!targetKind || !targetId) {
      continue;
    }
    const dedupeKey = `${targetKind}:${targetId}`;
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    resolved.push({
      targetKind,
      targetId,
      raw: link.raw,
      label: link.label,
      position: link.position,
    });
  }
  return resolved;
};

export const replaceNoteLinks = (
  db: DatabaseSync,
  input: {
    readonly sourceNoteId: string;
    readonly workspaceId: string;
    readonly projectId: string | null;
    readonly body: string;
    readonly now?: string;
  },
): ResolvedNoteLink[] => {
  db.prepare("DELETE FROM note_links WHERE source_note_id = ?").run(input.sourceNoteId);
  const resolved = resolveNoteLinks(db, {
    workspaceId: input.workspaceId,
    sourceNoteId: input.sourceNoteId,
    projectId: input.projectId,
    body: input.body,
  });
  const insert = db.prepare(
    "INSERT INTO note_links (source_note_id, workspace_id, target_kind, target_id, raw, label, " +
      "position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const createdAt = input.now ?? new Date().toISOString();
  for (const link of resolved) {
    insert.run(
      input.sourceNoteId,
      input.workspaceId,
      link.targetKind,
      link.targetId,
      link.raw,
      link.label,
      link.position,
      createdAt,
    );
  }
  return resolved;
};

export const recalculateNoteLinks = (
  db: DatabaseSync,
  noteId: string,
  timestamp?: string,
): ResolvedNoteLink[] => {
  const row = db
    .prepare("SELECT id, workspace_id, project_id, body, archived_at FROM notes WHERE id = ?")
    .get(noteId) as
    | {
        id: string;
        workspace_id: string;
        project_id: string | null;
        body: string;
        archived_at: string | null;
      }
    | undefined;
  if (!row || row.archived_at !== null) {
    db.prepare("DELETE FROM note_links WHERE source_note_id = ?").run(noteId);
    return [];
  }
  return replaceNoteLinks(db, {
    sourceNoteId: row.id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    body: row.body,
    now: timestamp,
  });
};

export const recalculateAllNoteLinks = (db: DatabaseSync, timestamp?: string): void => {
  const rows = db.prepare("SELECT id FROM notes ORDER BY id ASC").all() as unknown as {
    id: string;
  }[];
  for (const row of rows) {
    recalculateNoteLinks(db, row.id, timestamp);
  }
};

export const recalculateWorkspaceNoteLinks = (
  db: DatabaseSync,
  workspaceId: string,
  timestamp?: string,
): void => {
  const rows = db
    .prepare("SELECT id FROM notes WHERE workspace_id = ? ORDER BY id ASC")
    .all(workspaceId) as unknown as { id: string }[];
  for (const row of rows) {
    recalculateNoteLinks(db, row.id, timestamp);
  }
};
