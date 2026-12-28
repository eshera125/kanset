export type SyncDocumentKind = "workspace" | "project" | "task" | "note" | "view";

export interface ParsedSyncDocumentName {
  readonly kind: SyncDocumentKind;
  readonly id: string;
  readonly name: string;
}

const SYNC_DOCUMENT_NAME_PATTERN = /^(workspace|project|task|note|view):([^\s:]+)$/;

export const syncDocumentName = (kind: SyncDocumentKind, id: string): string => `${kind}:${id}`;

export const workspaceDocumentName = (workspaceId: string): string =>
  syncDocumentName("workspace", workspaceId);

export const projectDocumentName = (projectId: string): string =>
  syncDocumentName("project", projectId);

export const taskDocumentName = (taskId: string): string => syncDocumentName("task", taskId);

export const noteDocumentName = (noteId: string): string => syncDocumentName("note", noteId);

export const viewDocumentName = (viewId: string): string => syncDocumentName("view", viewId);

export const parseSyncDocumentName = (name: string): ParsedSyncDocumentName | null => {
  const match = SYNC_DOCUMENT_NAME_PATTERN.exec(name);
  if (!match) {
    return null;
  }
  const kind = match[1] as SyncDocumentKind | undefined;
  const id = match[2];
  if (!kind || !id) {
    return null;
  }
  return { kind, id, name };
};
