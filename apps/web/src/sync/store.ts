export const SYNC_DOCUMENT_DB_NAME = "kanset-sync-documents";

const STORE_NAME = "documents";
const DB_VERSION = 1;

export interface SyncDocumentStore {
  list(): Promise<string[]>;
  load(documentName: string): Promise<Uint8Array | null>;
  save(documentName: string, update: Uint8Array): Promise<void>;
  delete(documentName: string): Promise<void>;
  clear(): Promise<void>;
}

interface StoredDocumentRecord {
  readonly name: string;
  readonly update: ArrayBuffer;
  readonly updatedAt: number;
}

const toArrayBuffer = (update: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(update.byteLength);
  copy.set(update);
  return copy.buffer;
};

const fromStored = (value: unknown): Uint8Array | null => {
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (Array.isArray(value)) {
    return Uint8Array.from(value as readonly number[]);
  }
  return null;
};

const requestToPromise = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("indexeddb_request_failed"));
  });

const transactionToPromise = (transaction: IDBTransaction): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("indexeddb_transaction_failed"));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("indexeddb_transaction_aborted"));
  });

export class IndexedDbDocumentStore implements SyncDocumentStore {
  private readonly databaseName: string;
  private readonly factory: IDBFactory | null;
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(databaseName: string = SYNC_DOCUMENT_DB_NAME, factory: IDBFactory | null = null) {
    this.databaseName = databaseName;
    this.factory = factory;
  }

  private getFactory(): IDBFactory | null {
    if (this.factory) {
      return this.factory;
    }
    if (typeof indexedDB === "undefined") {
      return null;
    }
    return indexedDB;
  }

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) {
      return this.dbPromise;
    }
    const factory = this.getFactory();
    if (!factory) {
      return Promise.reject(new Error("indexeddb_unavailable"));
    }
    const promise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(this.databaseName, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "name" });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error ?? new Error("indexeddb_open_failed"));
      request.onblocked = () => reject(new Error("indexeddb_open_blocked"));
    });
    this.dbPromise = promise;
    promise.catch(() => {
      if (this.dbPromise === promise) {
        this.dbPromise = null;
      }
    });
    return promise;
  }

  async list(): Promise<string[]> {
    const db = await this.openDb();
    const transaction = db.transaction(STORE_NAME, "readonly");
    const keys = await requestToPromise(transaction.objectStore(STORE_NAME).getAllKeys());
    return keys.filter((key): key is string => typeof key === "string").sort();
  }

  async load(documentName: string): Promise<Uint8Array | null> {
    const db = await this.openDb();
    const transaction = db.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).get(documentName);
    const record = (await requestToPromise(request)) as StoredDocumentRecord | undefined;
    if (!record) {
      return null;
    }
    const update = fromStored(record.update);
    if (!update || update.byteLength === 0) {
      return null;
    }
    return update;
  }

  async save(documentName: string, update: Uint8Array): Promise<void> {
    const db = await this.openDb();
    const transaction = db.transaction(STORE_NAME, "readwrite");
    const record: StoredDocumentRecord = {
      name: documentName,
      update: toArrayBuffer(update),
      updatedAt: Date.now(),
    };
    transaction.objectStore(STORE_NAME).put(record);
    await transactionToPromise(transaction);
  }

  async delete(documentName: string): Promise<void> {
    const db = await this.openDb();
    const transaction = db.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).delete(documentName);
    await transactionToPromise(transaction);
  }

  async clear(): Promise<void> {
    const db = await this.openDb();
    const transaction = db.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).clear();
    await transactionToPromise(transaction);
  }
}
