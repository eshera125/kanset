export type SyncDocumentKind = "workspace" | "project" | "task" | "note" | "view";

export interface SyncConnectionRecord {
  readonly connectionId: string;
  readonly userId: string;
  readonly sessionId: string;
  readonly documentName: string;
  readonly kind: SyncDocumentKind;
  readonly documentId: string;
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly projectIds: readonly string[];
  readonly close: () => void;
}

export interface SyncAccessRevoker {
  revokeWorkspace(workspaceId: string): void;
  revokeUserInWorkspace(workspaceId: string, userId: string): void;
  revokeProject(projectId: string): void;
  revokeUserInProject(projectId: string, userId: string): void;
  revokeTask(taskId: string): void;
  revokeUserOnTask(taskId: string, userId: string): void;
  revokeNote(noteId: string): void;
  revokeView(viewId: string): void;
  revokeUser(userId: string): void;
  revokeSession(sessionId: string): void;
}

export class ConnectionRegistry implements SyncAccessRevoker {
  private readonly connections = new Map<string, SyncConnectionRecord>();

  register(record: SyncConnectionRecord): void {
    const existing = this.connections.get(record.connectionId);
    if (
      existing &&
      (existing.userId !== record.userId ||
        existing.sessionId !== record.sessionId ||
        existing.documentName !== record.documentName)
    ) {
      this.connections.delete(existing.connectionId);
      this.closeRecord(existing);
    }
    this.connections.set(record.connectionId, record);
  }

  unregister(connectionId: string): void {
    this.connections.delete(connectionId);
  }

  get(connectionId: string): SyncConnectionRecord | undefined {
    return this.connections.get(connectionId);
  }

  count(): number {
    return this.connections.size;
  }

  revokeConnection(connectionId: string): void {
    const record = this.connections.get(connectionId);
    if (!record) {
      return;
    }
    this.connections.delete(connectionId);
    this.closeRecord(record);
  }

  revokeAll(): void {
    this.revokeMatching(() => true);
  }

  revokeWorkspace(workspaceId: string): void {
    this.revokeMatching((record) => record.workspaceId === workspaceId);
  }

  revokeUserInWorkspace(workspaceId: string, userId: string): void {
    this.revokeMatching((record) => record.workspaceId === workspaceId && record.userId === userId);
  }

  revokeProject(projectId: string): void {
    this.revokeMatching((record) => this.matchesProject(record, projectId));
  }

  revokeUserInProject(projectId: string, userId: string): void {
    this.revokeMatching(
      (record) => this.matchesProject(record, projectId) && record.userId === userId,
    );
  }

  revokeTask(taskId: string): void {
    this.revokeMatching((record) => record.kind === "task" && record.documentId === taskId);
  }

  revokeUserOnTask(taskId: string, userId: string): void {
    this.revokeMatching(
      (record) =>
        record.kind === "task" && record.documentId === taskId && record.userId === userId,
    );
  }

  revokeNote(noteId: string): void {
    this.revokeMatching((record) => record.kind === "note" && record.documentId === noteId);
  }

  revokeView(viewId: string): void {
    this.revokeMatching((record) => record.kind === "view" && record.documentId === viewId);
  }

  revokeUser(userId: string): void {
    this.revokeMatching((record) => record.userId === userId);
  }

  revokeSession(sessionId: string): void {
    this.revokeMatching((record) => record.sessionId === sessionId);
  }

  private matchesProject(record: SyncConnectionRecord, projectId: string): boolean {
    return record.projectId === projectId || record.projectIds.includes(projectId);
  }

  private revokeMatching(predicate: (record: SyncConnectionRecord) => boolean): void {
    const matching = [...this.connections.values()].filter(predicate);
    for (const record of matching) {
      this.connections.delete(record.connectionId);
      this.closeRecord(record);
    }
  }

  private closeRecord(record: SyncConnectionRecord): void {
    try {
      record.close();
    } catch {
      // closing a socket is best-effort and must never break callers
    }
  }
}
