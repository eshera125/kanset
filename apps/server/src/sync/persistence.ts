export interface SyncPersistence {
  load(documentName: string): Promise<Uint8Array | null> | Uint8Array | null;
  save(documentName: string, update: Uint8Array): Promise<void> | void;
  clear?(documentName?: string): Promise<void> | void;
}

export class InMemorySyncPersistence implements SyncPersistence {
  private readonly documents = new Map<string, Uint8Array>();

  load(documentName: string): Uint8Array | null {
    const state = this.documents.get(documentName);
    return state ? new Uint8Array(state) : null;
  }

  save(documentName: string, update: Uint8Array): void {
    this.documents.set(documentName, new Uint8Array(update));
  }

  clear(documentName?: string): void {
    if (documentName === undefined) {
      this.documents.clear();
      return;
    }
    this.documents.delete(documentName);
  }
}
