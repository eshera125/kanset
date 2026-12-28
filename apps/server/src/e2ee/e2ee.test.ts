import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  E2EE_BODY_MAX_BYTES,
  E2EE_IV_BYTES,
  E2EE_MAX_DOCUMENTS_PER_WORKSPACE,
  E2EE_MAX_UPDATES_PER_DOCUMENT,
  E2EE_SNAPSHOT_MAX_BYTES,
  E2EE_UPDATE_MAX_BYTES,
  E2EE_UPDATES_DEFAULT_LIMIT,
  E2EE_UPDATES_MAX_LIMIT,
  type E2eeDocumentGetResponse,
  type E2eeDocumentListResponse,
  type E2eeDocumentSnapshotResponse,
  type E2eeDocumentUpdateResponse,
  type E2eeKeyRecordGetResponse,
  type E2eeKeyRecordResponse,
  type WorkspaceDto,
} from "@kanset/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { openDatabase, runMigrations } from "../db";

type App = ReturnType<typeof createApp>;

const openDatabases: { db: DatabaseSync; dir: string }[] = [];

const setup = (): { app: App; db: DatabaseSync; clock: { current: Date } } => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-e2ee-"));
  const db = openDatabase(join(dir, "kanset.db"));
  openDatabases.push({ db, dir });
  runMigrations(db);
  const clock = { current: new Date("2026-05-01T00:00:00.000Z") };
  const app = createApp({ db, now: () => clock.current });
  return { app, db, clock };
};

afterEach(() => {
  while (openDatabases.length > 0) {
    const entry = openDatabases.pop();
    if (entry) {
      entry.db.close();
      rmSync(entry.dir, { recursive: true, force: true });
    }
  }
});

const authHeaders = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
});

const jsonRequest = (body: unknown, token?: string, method = "POST"): RequestInit => ({
  method,
  headers: {
    "content-type": "application/json",
    ...(token ? authHeaders(token) : {}),
  },
  body: JSON.stringify(body),
});

const methodRequest = (
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  token?: string,
  body?: unknown,
): RequestInit => ({
  method,
  headers: {
    ...(body === undefined ? {} : { "content-type": "application/json" }),
    ...(token ? authHeaders(token) : {}),
  },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

interface RegisteredUser {
  id: string;
  token: string;
  email: string;
}

const register = async (app: App, email: string, displayName = "User"): Promise<RegisteredUser> => {
  const response = await app.request(
    "/api/auth/register",
    jsonRequest({ email, password: "correct-horse-battery", displayName }),
  );
  expect(response.status).toBe(201);
  const body = (await response.json()) as { user: { id: string }; token: string };
  return { id: body.user.id, token: body.token, email };
};

const getPersonalWorkspace = async (app: App, token: string): Promise<WorkspaceDto> => {
  const response = await app.request("/api/workspaces", { headers: authHeaders(token) });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { workspaces: WorkspaceDto[] };
  const personal = body.workspaces.find((workspace) => workspace.kind === "personal");
  if (!personal) {
    throw new Error("missing personal workspace");
  }
  return personal;
};

const createTeamWorkspace = async (
  app: App,
  token: string,
  name = "Team",
): Promise<WorkspaceDto> => {
  const response = await app.request("/api/workspaces", jsonRequest({ name }, token));
  expect(response.status).toBe(201);
  return ((await response.json()) as { workspace: WorkspaceDto }).workspace;
};

const base64Bytes = (length: number, seed = 0x11): string =>
  Buffer.from(Uint8Array.from({ length }, (_, index) => (seed + index) % 256)).toString("base64");

const base64Text = (text: string): string => Buffer.from(text, "utf8").toString("base64");

const checksumOfBase64 = (value: string): string =>
  createHash("sha256").update(Buffer.from(value, "base64")).digest("hex");

const IV = base64Bytes(E2EE_IV_BYTES, 0x21);
const WRAPPED_KEY = base64Bytes(48, 0x31);
const SALT = base64Bytes(16, 0x41);
const PBKDF2_PARAMS = { algorithm: "PBKDF2-SHA256", iterations: 210_000 } as const;
const ARGON2_PARAMS = {
  algorithm: "Argon2id",
  memoryKiB: 65_536,
  iterations: 3,
  parallelism: 1,
} as const;

const keyMaterial = {
  wrappedAccountKey: WRAPPED_KEY,
  passphraseSalt: SALT,
  passphraseParams: PBKDF2_PARAMS,
  passphraseIv: IV,
  wrappedRecoveryKey: WRAPPED_KEY,
  recoverySalt: SALT,
  recoveryParams: ARGON2_PARAMS,
  recoveryIv: IV,
};

const keyBody = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  keyVersion: 1,
  ...keyMaterial,
  ...overrides,
});

const updateBody = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  deviceId: "device-1",
  keyVersion: 1,
  ciphertext: base64Text("encrypted-update-1"),
  iv: IV,
  ...overrides,
});

const snapshotBody = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  keyVersion: 1,
  ciphertext: base64Text("encrypted-snapshot"),
  iv: IV,
  coveredSeq: 1,
  ...overrides,
});

interface InitContext {
  app: App;
  db: DatabaseSync;
  clock: { current: Date };
  owner: RegisteredUser;
  personal: WorkspaceDto;
}

const setupWithKey = async (email = "owner@example.com"): Promise<InitContext> => {
  const { app, db, clock } = setup();
  const owner = await register(app, email, "Owner");
  const personal = await getPersonalWorkspace(app, owner.token);
  const response = await app.request(
    "/api/me/e2ee/key",
    methodRequest("PUT", owner.token, keyBody()),
  );
  expect(response.status).toBe(201);
  return { app, db, clock, owner, personal };
};

const postUpdate = async (
  app: App,
  token: string,
  workspaceId: string,
  docName: string,
  body: unknown,
): Promise<Response> =>
  app.request(
    `/api/workspaces/${workspaceId}/e2ee/documents/${docName}/updates`,
    jsonRequest(body, token),
  );

const putSnapshot = async (
  app: App,
  token: string,
  workspaceId: string,
  docName: string,
  body: unknown,
): Promise<Response> =>
  app.request(
    `/api/workspaces/${workspaceId}/e2ee/documents/${docName}/snapshot`,
    methodRequest("PUT", token, body),
  );

const getDocument = async (
  app: App,
  token: string,
  workspaceId: string,
  docName: string,
  query = "",
): Promise<E2eeDocumentGetResponse> => {
  const response = await app.request(
    `/api/workspaces/${workspaceId}/e2ee/documents/${docName}${query}`,
    { headers: authHeaders(token) },
  );
  expect(response.status).toBe(200);
  return (await response.json()) as E2eeDocumentGetResponse;
};

const seedDocuments = (db: DatabaseSync, workspaceId: string, count: number): void => {
  db.exec("BEGIN IMMEDIATE");
  try {
    const statement = db.prepare(
      "INSERT INTO e2ee_documents (workspace_id, doc_name) VALUES (?, ?)",
    );
    for (let index = 1; index <= count; index += 1) {
      statement.run(workspaceId, `note:bulk_${index}`);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
};

const seedUpdates = (
  db: DatabaseSync,
  workspaceId: string,
  docName: string,
  count: number,
): void => {
  db.exec("BEGIN IMMEDIATE");
  try {
    const statement = db.prepare(
      "INSERT INTO e2ee_document_updates (workspace_id, doc_name, device_id, key_version, " +
        "ciphertext, iv, byte_length, checksum) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const ciphertext = Buffer.from([0x01]);
    const iv = Buffer.alloc(E2EE_IV_BYTES, 0x02);
    for (let index = 1; index <= count; index += 1) {
      statement.run(
        workspaceId,
        docName,
        `seed-device-${index}`,
        1,
        ciphertext,
        iv,
        1,
        `seed-checksum-${index}`,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
};

describe("E2EE authentication and key management", () => {
  it("requires authentication on every E2EE route", async () => {
    const { app } = setup();
    const requests: [string, string, unknown?][] = [
      ["GET", "/api/me/e2ee/key"],
      ["PUT", "/api/me/e2ee/key", keyBody()],
      [
        "PATCH",
        "/api/me/e2ee/key",
        { expectedVersion: 1, keyVersion: 1, wrappedAccountKey: WRAPPED_KEY },
      ],
      ["GET", "/api/workspaces/ws/e2ee/documents"],
      ["GET", "/api/workspaces/ws/e2ee/documents/task:t1"],
      ["POST", "/api/workspaces/ws/e2ee/documents/task:t1/updates", updateBody()],
      ["PUT", "/api/workspaces/ws/e2ee/documents/task:t1/snapshot", snapshotBody()],
      ["DELETE", "/api/workspaces/ws/e2ee/documents/task:t1"],
    ];
    for (const [method, path, body] of requests) {
      const response = await app.request(
        path,
        methodRequest(method as "POST" | "PATCH" | "PUT" | "DELETE", undefined, body),
      );
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "unauthorized" });
    }
  });

  it("initializes, re-wraps and rotates the key record with optimistic versions", async () => {
    const { app, clock } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const bob = await register(app, "bob@example.com", "Bob");

    const initial = await app.request("/api/me/e2ee/key", { headers: authHeaders(owner.token) });
    expect(initial.status).toBe(200);
    expect(await initial.json()).toEqual({ keyRecord: null });

    const createResponse = await app.request(
      "/api/me/e2ee/key",
      methodRequest("PUT", owner.token, keyBody()),
    );
    expect(createResponse.status).toBe(201);
    const created = ((await createResponse.json()) as E2eeKeyRecordResponse).keyRecord;
    expect(created).toEqual({
      userId: owner.id,
      keyVersion: 1,
      ...keyMaterial,
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:00.000Z",
    });

    const duplicate = await app.request(
      "/api/me/e2ee/key",
      methodRequest("PUT", owner.token, keyBody()),
    );
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toEqual({ error: "key_already_exists" });

    const missingPatch = await app.request(
      "/api/me/e2ee/key",
      methodRequest("PATCH", bob.token, {
        expectedVersion: 1,
        keyVersion: 2,
        ...keyMaterial,
      }),
    );
    expect(missingPatch.status).toBe(404);
    expect(await missingPatch.json()).toEqual({ error: "key_not_found" });

    const conflict = await app.request(
      "/api/me/e2ee/key",
      methodRequest("PATCH", owner.token, {
        expectedVersion: 2,
        keyVersion: 2,
        ...keyMaterial,
      }),
    );
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: "key_version_conflict" });

    clock.current = new Date("2026-05-02T00:00:00.000Z");
    const newWrapped = base64Bytes(48, 0x55);
    const newSalt = base64Bytes(16, 0x66);
    const rewrapResponse = await app.request(
      "/api/me/e2ee/key",
      methodRequest("PATCH", owner.token, {
        expectedVersion: 1,
        keyVersion: 1,
        wrappedAccountKey: newWrapped,
        passphraseSalt: newSalt,
        passphraseParams: ARGON2_PARAMS,
        passphraseIv: IV,
      }),
    );
    expect(rewrapResponse.status).toBe(200);
    const rewrapped = ((await rewrapResponse.json()) as E2eeKeyRecordResponse).keyRecord;
    expect(rewrapped.wrappedAccountKey).toBe(newWrapped);
    expect(rewrapped.passphraseSalt).toBe(newSalt);
    expect(rewrapped.passphraseParams).toEqual(ARGON2_PARAMS);
    expect(rewrapped.passphraseIv).toBe(IV);
    expect(rewrapped.wrappedRecoveryKey).toBe(keyMaterial.wrappedRecoveryKey);
    expect(rewrapped.recoverySalt).toBe(keyMaterial.recoverySalt);
    expect(rewrapped.recoveryParams).toEqual(keyMaterial.recoveryParams);
    expect(rewrapped.recoveryIv).toBe(keyMaterial.recoveryIv);
    expect(rewrapped.keyVersion).toBe(1);
    expect(rewrapped.createdAt).toBe("2026-05-01T00:00:00.000Z");
    expect(rewrapped.updatedAt).toBe("2026-05-02T00:00:00.000Z");

    clock.current = new Date("2026-05-02T12:00:00.000Z");
    const recoveryOnly = {
      wrappedRecoveryKey: base64Bytes(48, 0x81),
      recoverySalt: base64Bytes(16, 0x82),
      recoveryParams: PBKDF2_PARAMS,
      recoveryIv: base64Bytes(E2EE_IV_BYTES, 0x83),
    };
    const recoveryResponse = await app.request(
      "/api/me/e2ee/key",
      methodRequest("PATCH", owner.token, {
        expectedVersion: 1,
        keyVersion: 1,
        ...recoveryOnly,
      }),
    );
    expect(recoveryResponse.status).toBe(200);
    const recoveryRewrapped = ((await recoveryResponse.json()) as E2eeKeyRecordResponse).keyRecord;
    expect(recoveryRewrapped.wrappedAccountKey).toBe(newWrapped);
    expect(recoveryRewrapped.passphraseSalt).toBe(newSalt);
    expect(recoveryRewrapped.passphraseParams).toEqual(ARGON2_PARAMS);
    expect(recoveryRewrapped.passphraseIv).toBe(IV);
    expect(recoveryRewrapped.wrappedRecoveryKey).toBe(recoveryOnly.wrappedRecoveryKey);
    expect(recoveryRewrapped.recoverySalt).toBe(recoveryOnly.recoverySalt);
    expect(recoveryRewrapped.recoveryParams).toEqual(PBKDF2_PARAMS);
    expect(recoveryRewrapped.recoveryIv).toBe(recoveryOnly.recoveryIv);
    expect(recoveryRewrapped.keyVersion).toBe(1);
    expect(recoveryRewrapped.createdAt).toBe("2026-05-01T00:00:00.000Z");
    expect(recoveryRewrapped.updatedAt).toBe("2026-05-02T12:00:00.000Z");

    clock.current = new Date("2026-05-03T00:00:00.000Z");
    const rotatedMaterial = {
      wrappedAccountKey: base64Bytes(48, 0x71),
      passphraseSalt: base64Bytes(16, 0x72),
      passphraseParams: PBKDF2_PARAMS,
      passphraseIv: IV,
      wrappedRecoveryKey: base64Bytes(48, 0x73),
      recoverySalt: base64Bytes(16, 0x74),
      recoveryParams: ARGON2_PARAMS,
      recoveryIv: IV,
    };
    const rotateResponse = await app.request(
      "/api/me/e2ee/key",
      methodRequest("PATCH", owner.token, {
        expectedVersion: 1,
        keyVersion: 2,
        ...rotatedMaterial,
      }),
    );
    expect(rotateResponse.status).toBe(200);
    const rotated = ((await rotateResponse.json()) as E2eeKeyRecordResponse).keyRecord;
    expect(rotated).toEqual({
      userId: owner.id,
      keyVersion: 2,
      ...rotatedMaterial,
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-03T00:00:00.000Z",
    });

    const getResponse = await app.request("/api/me/e2ee/key", {
      headers: authHeaders(owner.token),
    });
    expect(getResponse.status).toBe(200);
    expect(((await getResponse.json()) as E2eeKeyRecordGetResponse).keyRecord).toEqual(rotated);

    const staleVersion = await app.request(
      "/api/me/e2ee/key",
      methodRequest("PATCH", owner.token, {
        expectedVersion: 1,
        keyVersion: 1,
        wrappedAccountKey: WRAPPED_KEY,
      }),
    );
    expect(staleVersion.status).toBe(409);
    expect(await staleVersion.json()).toEqual({ error: "key_version_conflict" });
  });

  it("rejects invalid key payloads without creating or changing a key record", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");

    const invalidBodies: Record<string, unknown>[] = [
      { ...keyMaterial },
      keyBody({ keyVersion: 2 }),
      keyBody({ wrappedAccountKey: "not-base64" }),
      keyBody({ wrappedAccountKey: base64Bytes(15) }),
      keyBody({ wrappedAccountKey: base64Bytes(1025) }),
      keyBody({ passphraseSalt: base64Bytes(7) }),
      keyBody({ passphraseIv: base64Bytes(11) }),
      keyBody({ recoveryIv: base64Bytes(13) }),
      keyBody({ passphraseParams: { algorithm: "PBKDF2-SHA256", iterations: 99_999 } }),
      keyBody({
        recoveryParams: { algorithm: "Argon2id", memoryKiB: 1024, iterations: 3, parallelism: 1 },
      }),
      keyBody({ extra: true }),
    ];
    for (const body of invalidBodies) {
      const response = await app.request(
        "/api/me/e2ee/key",
        methodRequest("PUT", owner.token, body),
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_input" });
    }

    const malformed = await app.request("/api/me/e2ee/key", {
      method: "PUT",
      headers: { "content-type": "application/json", ...authHeaders(owner.token) },
      body: "{",
    });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual({ error: "invalid_input" });

    const overBody = JSON.stringify(
      keyBody({ wrappedAccountKey: "A".repeat(E2EE_BODY_MAX_BYTES) }),
    );
    const oversizedBody = await app.request("/api/me/e2ee/key", {
      method: "PUT",
      headers: { "content-type": "application/json", ...authHeaders(owner.token) },
      body: overBody,
    });
    expect(oversizedBody.status).toBe(400);
    expect(await oversizedBody.json()).toEqual({ error: "invalid_input" });

    const chunk = new Uint8Array(2 * 1024 * 1024).fill(0x41);
    let pulls = 0;
    let cancelled = false;
    const oversizedStream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls += 1;
          if (pulls <= 8) {
            controller.enqueue(chunk);
            return;
          }
          controller.close();
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const streamInit: RequestInit & { duplex: "half" } = {
      method: "PUT",
      headers: { "content-type": "application/json", ...authHeaders(owner.token) },
      body: oversizedStream,
      duplex: "half",
    };
    const oversizedStreamResponse = await app.request("/api/me/e2ee/key", streamInit);
    expect(oversizedStreamResponse.status).toBe(400);
    expect(await oversizedStreamResponse.json()).toEqual({ error: "invalid_input" });
    expect(cancelled).toBe(true);
    expect(pulls).toBeLessThan(8);

    for (const declaredLength of [
      "abc",
      "-1",
      "1.5",
      "100abc",
      String(E2EE_BODY_MAX_BYTES + 1),
      "999999999999999999999999999999999999999999",
    ]) {
      const badLengthResponse = await app.request("/api/me/e2ee/key", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "content-length": declaredLength,
          ...authHeaders(owner.token),
        },
        body: JSON.stringify(keyBody()),
      });
      expect(badLengthResponse.status).toBe(400);
      expect(await badLengthResponse.json()).toEqual({ error: "invalid_input" });
    }

    const stillEmpty = await app.request("/api/me/e2ee/key", {
      headers: authHeaders(owner.token),
    });
    expect(await stillEmpty.json()).toEqual({ keyRecord: null });

    const createResponse = await app.request(
      "/api/me/e2ee/key",
      methodRequest("PUT", owner.token, keyBody()),
    );
    expect(createResponse.status).toBe(201);

    const invalidPatches: Record<string, unknown>[] = [
      { expectedVersion: 1, keyVersion: 1 },
      { expectedVersion: 1, keyVersion: 3, ...keyMaterial },
      { expectedVersion: 1, keyVersion: 2, ...keyMaterial, recoveryIv: undefined },
      {
        expectedVersion: 1,
        keyVersion: 1,
        wrappedAccountKey: "bad",
      },
      {
        expectedVersion: 1,
        keyVersion: 1,
        wrappedAccountKey: WRAPPED_KEY,
        extra: true,
      },
    ];
    for (const body of invalidPatches) {
      const response = await app.request(
        "/api/me/e2ee/key",
        methodRequest("PATCH", owner.token, body),
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_input" });
    }

    const unchanged = await app.request("/api/me/e2ee/key", {
      headers: authHeaders(owner.token),
    });
    const record = ((await unchanged.json()) as E2eeKeyRecordGetResponse).keyRecord;
    expect(record?.keyVersion).toBe(1);
    expect(record?.wrappedAccountKey).toBe(WRAPPED_KEY);
  });
});

describe("E2EE workspace privacy boundaries", () => {
  it("enforces personal ownership and hides foreign workspaces", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const other = await register(app, "other@example.com", "Other");
    const ownerPersonal = await getPersonalWorkspace(app, owner.token);
    const ownerTeam = await createTeamWorkspace(app, owner.token);
    const otherPersonal = await getPersonalWorkspace(app, other.token);

    const routes = (workspaceId: string, docName = "task:t1"): [string, string, unknown?][] => [
      ["GET", `/api/workspaces/${workspaceId}/e2ee/documents`],
      ["GET", `/api/workspaces/${workspaceId}/e2ee/documents/${docName}`],
      ["POST", `/api/workspaces/${workspaceId}/e2ee/documents/${docName}/updates`, updateBody()],
      ["PUT", `/api/workspaces/${workspaceId}/e2ee/documents/${docName}/snapshot`, snapshotBody()],
      ["DELETE", `/api/workspaces/${workspaceId}/e2ee/documents/${docName}`],
    ];

    for (const [method, path, body] of routes(ownerTeam.id)) {
      const response = await app.request(
        path,
        methodRequest(method as "POST" | "PATCH" | "PUT" | "DELETE", owner.token, body),
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "workspace_not_personal" });
    }

    for (const [method, path, body] of [
      ...routes(ownerPersonal.id),
      ...routes(ownerTeam.id),
      ...routes("missing-workspace"),
    ]) {
      const response = await app.request(
        path,
        methodRequest(method as "POST" | "PATCH" | "PUT" | "DELETE", other.token, body),
      );
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "workspace_not_found" });
    }

    const foreignInvalidDoc = await app.request(
      `/api/workspaces/${ownerPersonal.id}/e2ee/documents/unknown:doc`,
      { headers: authHeaders(other.token) },
    );
    expect(foreignInvalidDoc.status).toBe(404);
    expect(await foreignInvalidDoc.json()).toEqual({ error: "workspace_not_found" });

    for (const [method, path, body] of routes(ownerPersonal.id, "unknown:doc").slice(1)) {
      const response = await app.request(
        path,
        methodRequest(method as "POST" | "PATCH" | "PUT" | "DELETE", owner.token, body),
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_input" });
    }

    const beforeKey = await postUpdate(app, owner.token, ownerPersonal.id, "task:t1", updateBody());
    expect(beforeKey.status).toBe(409);
    expect(await beforeKey.json()).toEqual({ error: "key_not_initialized" });

    const otherMissing = await app.request(
      `/api/workspaces/${otherPersonal.id}/e2ee/documents/task:t1`,
      { headers: authHeaders(other.token) },
    );
    expect(otherMissing.status).toBe(404);
    expect(await otherMissing.json()).toEqual({ error: "e2ee_document_not_found" });

    const missingDoc = await app.request(
      `/api/workspaces/${ownerPersonal.id}/e2ee/documents/task:missing`,
      { headers: authHeaders(owner.token) },
    );
    expect(missingDoc.status).toBe(404);
    expect(await missingDoc.json()).toEqual({ error: "e2ee_document_not_found" });

    const missingSnapshot = await putSnapshot(
      app,
      owner.token,
      ownerPersonal.id,
      "task:missing",
      snapshotBody(),
    );
    expect(missingSnapshot.status).toBe(404);
    expect(await missingSnapshot.json()).toEqual({ error: "e2ee_document_not_found" });
  });
});

describe("E2EE document update relay", () => {
  it("relays ordered updates, validates bounds and exposes metadata summaries", async () => {
    const { app, clock, owner, personal } = await setupWithKey();

    clock.current = new Date("2026-05-01T10:00:00.000Z");
    const firstCiphertext = base64Text("first-update");
    const firstResponse = await postUpdate(app, owner.token, personal.id, "task:t1", {
      deviceId: "device-1",
      keyVersion: 1,
      ciphertext: firstCiphertext,
      iv: IV,
    });
    expect(firstResponse.status).toBe(201);
    const first = ((await firstResponse.json()) as E2eeDocumentUpdateResponse).update;
    expect(first).toEqual({
      seq: 1,
      docName: "task:t1",
      workspaceId: personal.id,
      deviceId: "device-1",
      keyVersion: 1,
      ciphertext: firstCiphertext,
      iv: IV,
      byteLength: Buffer.byteLength("first-update"),
      checksum: checksumOfBase64(firstCiphertext),
      createdAt: "2026-05-01T10:00:00.000Z",
    });

    clock.current = new Date("2026-05-01T10:05:00.000Z");
    const secondCiphertext = base64Text("second-update");
    const secondResponse = await postUpdate(app, owner.token, personal.id, "task:t1", {
      deviceId: "device-2",
      keyVersion: 1,
      ciphertext: secondCiphertext,
      iv: IV,
    });
    expect(secondResponse.status).toBe(201);
    const second = ((await secondResponse.json()) as E2eeDocumentUpdateResponse).update;
    expect(second.seq).toBe(2);

    clock.current = new Date("2026-05-01T10:10:00.000Z");
    const thirdResponse = await postUpdate(app, owner.token, personal.id, "task:t1", {
      deviceId: "device-3",
      keyVersion: 1,
      ciphertext: base64Text("third-update"),
      iv: IV,
    });
    expect(thirdResponse.status).toBe(201);
    const third = ((await thirdResponse.json()) as E2eeDocumentUpdateResponse).update;
    expect(third.seq).toBe(3);

    const listResponse = await app.request(`/api/workspaces/${personal.id}/e2ee/documents`, {
      headers: authHeaders(owner.token),
    });
    expect(listResponse.status).toBe(200);
    expect(await listResponse.json()).toEqual({
      documents: [
        {
          docName: "task:t1",
          snapshotSeq: 0,
          snapshotByteLength: null,
          snapshotKeyVersion: null,
          latestSeq: 3,
          updateCount: 3,
          updatedAt: "2026-05-01T10:10:00.000Z",
        },
      ],
    } satisfies E2eeDocumentListResponse);

    const document = await getDocument(app, owner.token, personal.id, "task:t1");
    expect(document).toEqual({
      document: {
        docName: "task:t1",
        workspaceId: personal.id,
        snapshotCiphertext: null,
        snapshotIv: null,
        snapshotKeyVersion: null,
        snapshotChecksum: null,
        snapshotByteLength: null,
        snapshotSeq: 0,
        createdAt: "2026-05-01T10:00:00.000Z",
        updatedAt: "2026-05-01T10:10:00.000Z",
      },
      updates: [first, second, third],
      latestSeq: 3,
    });
  });

  it("supports sinceSeq ordering and limit pagination", async () => {
    const { app, clock, owner, personal } = await setupWithKey();
    const ciphertexts = [base64Text("u1"), base64Text("u2"), base64Text("u3")];
    for (let index = 0; index < ciphertexts.length; index += 1) {
      clock.current = new Date(`2026-05-01T11:0${index}:00.000Z`);
      const response = await postUpdate(app, owner.token, personal.id, "project:p1", {
        deviceId: `device-${index + 1}`,
        keyVersion: 1,
        ciphertext: ciphertexts[index],
        iv: IV,
      });
      expect(response.status).toBe(201);
      expect(((await response.json()) as E2eeDocumentUpdateResponse).update.seq).toBe(index + 1);
    }

    const all = await getDocument(app, owner.token, personal.id, "project:p1");
    expect(all.updates.map((update) => update.seq)).toEqual([1, 2, 3]);
    expect(all.latestSeq).toBe(3);

    const afterFirst = await getDocument(
      app,
      owner.token,
      personal.id,
      "project:p1",
      "?sinceSeq=1",
    );
    expect(afterFirst.updates.map((update) => update.seq)).toEqual([2, 3]);
    expect(afterFirst.latestSeq).toBe(3);

    const limited = await getDocument(
      app,
      owner.token,
      personal.id,
      "project:p1",
      "?sinceSeq=1&limit=1",
    );
    expect(limited.updates.map((update) => update.seq)).toEqual([2]);
    expect(limited.latestSeq).toBe(3);

    const empty = await getDocument(app, owner.token, personal.id, "project:p1", "?sinceSeq=10");
    expect(empty.updates).toEqual([]);
    expect(empty.latestSeq).toBe(3);

    for (const query of [
      "?sinceSeq=-1",
      "?sinceSeq=abc",
      "?sinceSeq=1.5",
      "?limit=0",
      "?limit=501",
      "?limit=abc",
    ]) {
      const response = await app.request(
        `/api/workspaces/${personal.id}/e2ee/documents/project:p1${query}`,
        { headers: authHeaders(owner.token) },
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_input" });
    }
  });

  it("applies the default update limit of 200 and the maximum limit of 500", async () => {
    const { app, db, owner, personal } = await setupWithKey();
    const docName = "task:many";
    db.prepare("INSERT INTO e2ee_documents (workspace_id, doc_name) VALUES (?, ?)").run(
      personal.id,
      docName,
    );
    const totalUpdates = E2EE_UPDATES_MAX_LIMIT + 100;
    seedUpdates(db, personal.id, docName, totalUpdates);

    const defaultPage = await getDocument(app, owner.token, personal.id, docName);
    expect(defaultPage.latestSeq).toBe(totalUpdates);
    expect(defaultPage.updates).toHaveLength(E2EE_UPDATES_DEFAULT_LIMIT);
    expect(defaultPage.updates[0]?.seq).toBe(1);
    expect(defaultPage.updates[defaultPage.updates.length - 1]?.seq).toBe(
      E2EE_UPDATES_DEFAULT_LIMIT,
    );

    const maxPage = await getDocument(
      app,
      owner.token,
      personal.id,
      docName,
      `?limit=${E2EE_UPDATES_MAX_LIMIT}`,
    );
    expect(maxPage.updates).toHaveLength(E2EE_UPDATES_MAX_LIMIT);
    expect(maxPage.updates[maxPage.updates.length - 1]?.seq).toBe(E2EE_UPDATES_MAX_LIMIT);

    const tailPage = await getDocument(
      app,
      owner.token,
      personal.id,
      docName,
      `?sinceSeq=${E2EE_UPDATES_MAX_LIMIT - 1}&limit=${E2EE_UPDATES_MAX_LIMIT}`,
    );
    expect(tailPage.updates.map((update) => update.seq)).toEqual([
      E2EE_UPDATES_MAX_LIMIT,
      ...Array.from(
        { length: totalUpdates - E2EE_UPDATES_MAX_LIMIT },
        (_, index) => E2EE_UPDATES_MAX_LIMIT + index + 1,
      ),
    ]);
  });

  it("enforces keyVersion bounds across key rotation for updates and snapshots", async () => {
    const { app, owner, personal } = await setupWithKey();
    const docName = "task:key-versions";

    const v1Update = await postUpdate(
      app,
      owner.token,
      personal.id,
      docName,
      updateBody({ keyVersion: 1 }),
    );
    expect(v1Update.status).toBe(201);

    const futureUpdateBeforeRotation = await postUpdate(
      app,
      owner.token,
      personal.id,
      docName,
      updateBody({ keyVersion: 2 }),
    );
    expect(futureUpdateBeforeRotation.status).toBe(400);
    expect(await futureUpdateBeforeRotation.json()).toEqual({ error: "invalid_input" });

    const futureSnapshotBeforeRotation = await putSnapshot(
      app,
      owner.token,
      personal.id,
      docName,
      snapshotBody({ keyVersion: 2, coveredSeq: 1 }),
    );
    expect(futureSnapshotBeforeRotation.status).toBe(400);
    expect(await futureSnapshotBeforeRotation.json()).toEqual({ error: "invalid_input" });

    const rotateResponse = await app.request(
      "/api/me/e2ee/key",
      methodRequest("PATCH", owner.token, {
        expectedVersion: 1,
        keyVersion: 2,
        ...keyMaterial,
      }),
    );
    expect(rotateResponse.status).toBe(200);

    const v2Update = await postUpdate(
      app,
      owner.token,
      personal.id,
      docName,
      updateBody({ keyVersion: 2 }),
    );
    expect(v2Update.status).toBe(201);
    expect(((await v2Update.json()) as E2eeDocumentUpdateResponse).update.keyVersion).toBe(2);

    const v1AfterRotation = await postUpdate(
      app,
      owner.token,
      personal.id,
      docName,
      updateBody({ keyVersion: 1 }),
    );
    expect(v1AfterRotation.status).toBe(201);

    const v2Snapshot = await putSnapshot(
      app,
      owner.token,
      personal.id,
      docName,
      snapshotBody({ keyVersion: 2, coveredSeq: 2 }),
    );
    expect(v2Snapshot.status).toBe(200);
    expect(
      ((await v2Snapshot.json()) as E2eeDocumentSnapshotResponse).document.snapshotKeyVersion,
    ).toBe(2);

    const v3Update = await postUpdate(
      app,
      owner.token,
      personal.id,
      docName,
      updateBody({ keyVersion: 3 }),
    );
    expect(v3Update.status).toBe(400);
    expect(await v3Update.json()).toEqual({ error: "invalid_input" });

    const v3Snapshot = await putSnapshot(
      app,
      owner.token,
      personal.id,
      docName,
      snapshotBody({ keyVersion: 3, coveredSeq: 2 }),
    );
    expect(v3Snapshot.status).toBe(400);
    expect(await v3Snapshot.json()).toEqual({ error: "invalid_input" });
  });

  it("rejects invalid update payloads, document names, key versions and sizes", async () => {
    const { app, owner, personal } = await setupWithKey();
    const path = `/api/workspaces/${personal.id}/e2ee/documents/task:bounds/updates`;

    const invalidBodies: unknown[] = [
      updateBody({ deviceId: "" }),
      updateBody({ deviceId: "a".repeat(129) }),
      updateBody({ keyVersion: 0 }),
      updateBody({ keyVersion: 2 }),
      updateBody({ keyVersion: 1.5 }),
      updateBody({ ciphertext: "" }),
      updateBody({ ciphertext: "not-base64" }),
      updateBody({ ciphertext: Buffer.alloc(E2EE_UPDATE_MAX_BYTES + 1).toString("base64") }),
      updateBody({ iv: base64Bytes(11) }),
      updateBody({ iv: base64Bytes(13) }),
      updateBody({ extra: true }),
      { deviceId: "device-1", keyVersion: 1, ciphertext: base64Text("x") },
    ];
    for (const body of invalidBodies) {
      const response = await app.request(path, jsonRequest(body, owner.token));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_input" });
    }

    const missingDevice = await app.request(
      path,
      methodRequest("POST", owner.token, { keyVersion: 1, ciphertext: base64Text("x"), iv: IV }),
    );
    expect(missingDevice.status).toBe(400);

    const malformed = await app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeaders(owner.token) },
      body: "not-json",
    });
    expect(malformed.status).toBe(400);

    for (const docName of ["bad:name", "workspace:", "task:a/b", `task:${"a".repeat(129)}`]) {
      const response = await postUpdate(
        app,
        owner.token,
        personal.id,
        encodeURIComponent(docName),
        updateBody(),
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_input" });
    }

    const absent = await app.request(`/api/workspaces/${personal.id}/e2ee/documents/task:bounds`, {
      headers: authHeaders(owner.token),
    });
    expect(absent.status).toBe(404);
    expect(await absent.json()).toEqual({ error: "e2ee_document_not_found" });

    await postUpdate(app, owner.token, personal.id, "project:other", updateBody());
    const docs = await app.request(`/api/workspaces/${personal.id}/e2ee/documents`, {
      headers: authHeaders(owner.token),
    });
    const list = (await docs.json()) as E2eeDocumentListResponse;
    expect(list.documents.map((doc) => doc.docName)).toEqual(["project:other"]);
    expect(list.documents).toHaveLength(1);
  });

  it("accepts updates for multiple documents with independent latestSeq values", async () => {
    const { app, owner, personal } = await setupWithKey();
    const first = await postUpdate(app, owner.token, personal.id, "task:t1", updateBody());
    expect(((await first.json()) as E2eeDocumentUpdateResponse).update.seq).toBe(1);
    const second = await postUpdate(app, owner.token, personal.id, "project:p1", updateBody());
    expect(((await second.json()) as E2eeDocumentUpdateResponse).update.seq).toBe(2);
    const third = await postUpdate(app, owner.token, personal.id, "task:t1", updateBody());
    expect(((await third.json()) as E2eeDocumentUpdateResponse).update.seq).toBe(3);

    const docsResponse = await app.request(`/api/workspaces/${personal.id}/e2ee/documents`, {
      headers: authHeaders(owner.token),
    });
    const docs = (await docsResponse.json()) as E2eeDocumentListResponse;
    expect(docs.documents.map((doc) => [doc.docName, doc.latestSeq, doc.updateCount])).toEqual([
      ["project:p1", 2, 1],
      ["task:t1", 3, 2],
    ]);

    const task = await getDocument(app, owner.token, personal.id, "task:t1");
    expect(task.latestSeq).toBe(3);
    const project = await getDocument(app, owner.token, personal.id, "project:p1");
    expect(project.latestSeq).toBe(2);
  });

  it("rejects updates before the user initializes a key record", async () => {
    const { app } = setup();
    const user = await register(app, "user@example.com", "User");
    const personal = await getPersonalWorkspace(app, user.token);
    const response = await postUpdate(app, user.token, personal.id, "task:t1", updateBody());
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "key_not_initialized" });
  });
});

describe("E2EE snapshot compaction", () => {
  it("updates snapshots atomically and preserves concurrent updates", async () => {
    const { app, clock, owner, personal } = await setupWithKey();
    const docName = "note:n1";

    const missingOther = await putSnapshot(
      app,
      owner.token,
      personal.id,
      "task:missing",
      snapshotBody({ coveredSeq: 0 }),
    );
    expect(missingOther.status).toBe(404);
    expect(await missingOther.json()).toEqual({ error: "e2ee_document_not_found" });

    const updates = [base64Text("u1"), base64Text("u2"), base64Text("u3")];
    for (let index = 0; index < updates.length; index += 1) {
      clock.current = new Date(`2026-05-01T12:0${index}:00.000Z`);
      const response = await postUpdate(app, owner.token, personal.id, docName, {
        deviceId: `device-${index + 1}`,
        keyVersion: 1,
        ciphertext: updates[index],
        iv: IV,
      });
      expect(response.status).toBe(201);
    }

    const initialDoc = await getDocument(app, owner.token, personal.id, docName);
    expect(initialDoc.latestSeq).toBe(3);

    clock.current = new Date("2026-05-01T13:00:00.000Z");
    const snapshotCiphertext = base64Text("snapshot-covering-two");
    const snapshotResponse = await putSnapshot(app, owner.token, personal.id, docName, {
      keyVersion: 1,
      ciphertext: snapshotCiphertext,
      iv: IV,
      coveredSeq: 2,
    });
    expect(snapshotResponse.status).toBe(200);
    const snapshot = (await snapshotResponse.json()) as E2eeDocumentSnapshotResponse;
    expect(snapshot).toEqual({
      document: {
        docName,
        workspaceId: personal.id,
        snapshotCiphertext,
        snapshotIv: IV,
        snapshotKeyVersion: 1,
        snapshotChecksum: checksumOfBase64(snapshotCiphertext),
        snapshotByteLength: Buffer.byteLength("snapshot-covering-two"),
        snapshotSeq: 2,
        createdAt: "2026-05-01T12:00:00.000Z",
        updatedAt: "2026-05-01T13:00:00.000Z",
      },
      prunedUpdates: 2,
    });

    const afterCompaction = await getDocument(app, owner.token, personal.id, docName);
    expect(afterCompaction.document.snapshotSeq).toBe(2);
    expect(afterCompaction.document.snapshotCiphertext).toBe(snapshotCiphertext);
    expect(afterCompaction.updates.map((update) => update.seq)).toEqual([3]);
    expect(afterCompaction.updates[0]?.ciphertext).toBe(updates[2]);
    expect(afterCompaction.latestSeq).toBe(3);

    const summaryResponse = await app.request(`/api/workspaces/${personal.id}/e2ee/documents`, {
      headers: authHeaders(owner.token),
    });
    const summary = (await summaryResponse.json()) as E2eeDocumentListResponse;
    expect(summary.documents[0]).toEqual({
      docName,
      snapshotSeq: 2,
      snapshotByteLength: Buffer.byteLength("snapshot-covering-two"),
      snapshotKeyVersion: 1,
      latestSeq: 3,
      updateCount: 1,
      updatedAt: "2026-05-01T13:00:00.000Z",
    });

    const belowSnapshotSeq = await putSnapshot(
      app,
      owner.token,
      personal.id,
      docName,
      snapshotBody({ coveredSeq: 1 }),
    );
    expect(belowSnapshotSeq.status).toBe(400);
    expect(await belowSnapshotSeq.json()).toEqual({ error: "invalid_input" });

    const aboveLatest = await putSnapshot(
      app,
      owner.token,
      personal.id,
      docName,
      snapshotBody({ coveredSeq: 4 }),
    );
    expect(aboveLatest.status).toBe(400);
    expect(await aboveLatest.json()).toEqual({ error: "invalid_input" });

    const sameSeqCiphertext = base64Text("snapshot-same-seq");
    const sameSeqResponse = await putSnapshot(
      app,
      owner.token,
      personal.id,
      docName,
      snapshotBody({ ciphertext: sameSeqCiphertext, coveredSeq: 2 }),
    );
    expect(sameSeqResponse.status).toBe(200);
    const sameSeq = (await sameSeqResponse.json()) as E2eeDocumentSnapshotResponse;
    expect(sameSeq.prunedUpdates).toBe(0);
    expect(sameSeq.document.snapshotSeq).toBe(2);
    expect(sameSeq.document.snapshotCiphertext).toBe(sameSeqCiphertext);

    const remaining = await getDocument(app, owner.token, personal.id, docName);
    expect(remaining.updates.map((update) => update.seq)).toEqual([3]);
    expect(remaining.latestSeq).toBe(3);

    clock.current = new Date("2026-05-01T14:00:00.000Z");
    const finalSnapshotResponse = await putSnapshot(
      app,
      owner.token,
      personal.id,
      docName,
      snapshotBody({ ciphertext: base64Text("snapshot-all"), coveredSeq: 3 }),
    );
    expect(finalSnapshotResponse.status).toBe(200);
    const finalSnapshot = (await finalSnapshotResponse.json()) as E2eeDocumentSnapshotResponse;
    expect(finalSnapshot.prunedUpdates).toBe(1);
    expect(finalSnapshot.document.snapshotSeq).toBe(3);

    const pruned = await getDocument(app, owner.token, personal.id, docName);
    expect(pruned.updates).toEqual([]);
    expect(pruned.latestSeq).toBe(3);
    expect(pruned.document.snapshotSeq).toBe(3);

    const summaryAfterPrune = (await (
      await app.request(`/api/workspaces/${personal.id}/e2ee/documents`, {
        headers: authHeaders(owner.token),
      })
    ).json()) as E2eeDocumentListResponse;
    expect(summaryAfterPrune.documents[0]?.latestSeq).toBe(3);
    expect(summaryAfterPrune.documents[0]?.updateCount).toBe(0);

    clock.current = new Date("2026-05-01T15:00:00.000Z");
    const nextUpdate = await postUpdate(app, owner.token, personal.id, docName, {
      deviceId: "device-5",
      keyVersion: 1,
      ciphertext: base64Text("u4"),
      iv: IV,
    });
    expect(nextUpdate.status).toBe(201);
    expect(((await nextUpdate.json()) as E2eeDocumentUpdateResponse).update.seq).toBe(4);
    const afterNewUpdate = await getDocument(app, owner.token, personal.id, docName);
    expect(afterNewUpdate.latestSeq).toBe(4);
    expect(afterNewUpdate.updates.map((update) => update.seq)).toEqual([4]);
  });

  it("validates snapshot payloads, key versions and size limits", async () => {
    const { app, owner, personal } = await setupWithKey();
    const docName = "view:v1";
    const updateResponse = await postUpdate(app, owner.token, personal.id, docName, updateBody());
    expect(updateResponse.status).toBe(201);

    const invalidBodies: unknown[] = [
      snapshotBody({ keyVersion: 0 }),
      snapshotBody({ keyVersion: 2 }),
      snapshotBody({ keyVersion: "1" }),
      snapshotBody({ ciphertext: "not-base64" }),
      snapshotBody({ ciphertext: Buffer.alloc(E2EE_SNAPSHOT_MAX_BYTES + 1).toString("base64") }),
      snapshotBody({ iv: base64Bytes(11) }),
      snapshotBody({ iv: base64Bytes(13) }),
      snapshotBody({ coveredSeq: -1 }),
      snapshotBody({ coveredSeq: "1" }),
      snapshotBody({ extra: true }),
      { keyVersion: 1, ciphertext: base64Text("snap"), iv: IV },
    ];
    for (const body of invalidBodies) {
      const response = await putSnapshot(app, owner.token, personal.id, docName, body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_input" });
    }

    const malformed = await app.request(
      `/api/workspaces/${personal.id}/e2ee/documents/${docName}/snapshot`,
      {
        method: "PUT",
        headers: { "content-type": "application/json", ...authHeaders(owner.token) },
        body: "{",
      },
    );
    expect(malformed.status).toBe(400);

    const unchanged = await getDocument(app, owner.token, personal.id, docName);
    expect(unchanged.document.snapshotCiphertext).toBeNull();
    expect(unchanged.document.snapshotSeq).toBe(0);
    expect(unchanged.updates).toHaveLength(1);

    const zeroSeqResponse = await putSnapshot(
      app,
      owner.token,
      personal.id,
      docName,
      snapshotBody({ ciphertext: base64Text("zero-seq"), coveredSeq: 0 }),
    );
    expect(zeroSeqResponse.status).toBe(200);
    const zeroSeq = (await zeroSeqResponse.json()) as E2eeDocumentSnapshotResponse;
    expect(zeroSeq.document.snapshotSeq).toBe(0);
    expect(zeroSeq.prunedUpdates).toBe(0);
    const afterZero = await getDocument(app, owner.token, personal.id, docName);
    expect(afterZero.updates).toHaveLength(1);
    expect(afterZero.latestSeq).toBe(1);
  });
});

describe("E2EE deletion, cascades and per-workspace limits", () => {
  it("deletes a document with cascading updates", async () => {
    const { app, db, owner, personal } = await setupWithKey();
    const docName = "workspace:w1";
    const updateResponse = await postUpdate(app, owner.token, personal.id, docName, updateBody());
    expect(updateResponse.status).toBe(201);
    expect(
      Number(
        (
          db
            .prepare(
              "SELECT COUNT(*) AS count FROM e2ee_document_updates " +
                "WHERE workspace_id = ? AND doc_name = ?",
            )
            .get(personal.id, docName) as { count: number }
        ).count,
      ),
    ).toBe(1);

    const deleteResponse = await app.request(
      `/api/workspaces/${personal.id}/e2ee/documents/${docName}`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleteResponse.status).toBe(200);
    expect(await deleteResponse.json()).toEqual({ ok: true });
    const docs = await app.request(`/api/workspaces/${personal.id}/e2ee/documents`, {
      headers: authHeaders(owner.token),
    });
    expect(await docs.json()).toEqual({ documents: [] });
    expect(
      Number(
        (
          db.prepare("SELECT COUNT(*) AS count FROM e2ee_document_updates").get() as {
            count: number;
          }
        ).count,
      ),
    ).toBe(0);

    const missing = await app.request(`/api/workspaces/${personal.id}/e2ee/documents/${docName}`, {
      headers: authHeaders(owner.token),
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "e2ee_document_not_found" });

    const deleteMissing = await app.request(
      `/api/workspaces/${personal.id}/e2ee/documents/${docName}`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleteMissing.status).toBe(404);
    expect(await deleteMissing.json()).toEqual({ error: "e2ee_document_not_found" });

    const deleteInvalid = await app.request(
      `/api/workspaces/${personal.id}/e2ee/documents/bad:doc`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleteInvalid.status).toBe(400);
    expect(await deleteInvalid.json()).toEqual({ error: "invalid_input" });
  });

  it("enforces document and update limits without blocking snapshot or delete", async () => {
    const { app, db, owner, personal } = await setupWithKey();
    seedDocuments(db, personal.id, E2EE_MAX_DOCUMENTS_PER_WORKSPACE);

    const overDocumentLimit = await postUpdate(
      app,
      owner.token,
      personal.id,
      "note:over",
      updateBody(),
    );
    expect(overDocumentLimit.status).toBe(409);
    expect(await overDocumentLimit.json()).toEqual({ error: "e2ee_document_limit_reached" });

    const existingDocumentUpdate = await postUpdate(
      app,
      owner.token,
      personal.id,
      "note:bulk_1",
      updateBody(),
    );
    expect(existingDocumentUpdate.status).toBe(201);

    const deleteBulk = await app.request(
      `/api/workspaces/${personal.id}/e2ee/documents/note:bulk_1`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleteBulk.status).toBe(200);
    const afterDeleteUpdate = await postUpdate(
      app,
      owner.token,
      personal.id,
      "note:over",
      updateBody(),
    );
    expect(afterDeleteUpdate.status).toBe(201);

    db.prepare("INSERT INTO e2ee_documents (workspace_id, doc_name) VALUES (?, ?)").run(
      personal.id,
      "task:full",
    );
    seedUpdates(db, personal.id, "task:full", E2EE_MAX_UPDATES_PER_DOCUMENT);

    const overUpdateLimit = await postUpdate(
      app,
      owner.token,
      personal.id,
      "task:full",
      updateBody(),
    );
    expect(overUpdateLimit.status).toBe(409);
    expect(await overUpdateLimit.json()).toEqual({ error: "e2ee_update_limit_reached" });

    const fullDoc = await getDocument(app, owner.token, personal.id, "task:full", "?limit=1");
    const fullLatestSeq = fullDoc.latestSeq;

    const snapshotAtLimit = await putSnapshot(
      app,
      owner.token,
      personal.id,
      "task:full",
      snapshotBody({
        ciphertext: base64Text("snapshot-full-doc"),
        coveredSeq: fullLatestSeq,
      }),
    );
    expect(snapshotAtLimit.status).toBe(200);
    const snapshot = (await snapshotAtLimit.json()) as E2eeDocumentSnapshotResponse;
    expect(snapshot.prunedUpdates).toBe(E2EE_MAX_UPDATES_PER_DOCUMENT);
    expect(snapshot.document.snapshotSeq).toBe(fullLatestSeq);

    const afterPruneUpdate = await postUpdate(
      app,
      owner.token,
      personal.id,
      "task:full",
      updateBody(),
    );
    expect(afterPruneUpdate.status).toBe(201);
    const newUpdate = ((await afterPruneUpdate.json()) as E2eeDocumentUpdateResponse).update;
    expect(newUpdate.seq).toBe(fullLatestSeq + 1);

    const deleteFull = await app.request(
      `/api/workspaces/${personal.id}/e2ee/documents/task:full`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleteFull.status).toBe(200);
    expect(await deleteFull.json()).toEqual({ ok: true });
    expect(
      Number(
        (
          db
            .prepare(
              "SELECT COUNT(*) AS count FROM e2ee_document_updates " +
                "WHERE workspace_id = ? AND doc_name = ?",
            )
            .get(personal.id, "task:full") as { count: number }
        ).count,
      ),
    ).toBe(0);
  });
});
