import type { PersonalE2eeReseedBundle } from "@kanset/shared";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { noteDocumentName } from "./documents";
import {
  collectTeamWorkspaceReseedDocuments,
  fetchTeamReseedAudit,
  reseedPersonalE2eeWorkspace,
  uploadTeamWorkspaceReseed,
} from "./reseed";
import { IndexedDbDocumentStore } from "./store";

const docBytes = (map: string, values: Record<string, unknown>, origin = false): Uint8Array => {
  const doc = new Y.Doc();
  for (const [key, value] of Object.entries(values)) doc.getMap(map).set(key, value);
  if (origin) doc.getMap("serverOrigin").set("secret", "forged");
  const result = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return result;
};

const response = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const iv = btoa("i".repeat(12));
const salt = btoa("s".repeat(16));
const ciphertext = btoa("c".repeat(48));

const bundle: PersonalE2eeReseedBundle = {
  workspaceId: "personal",
  keyRecord: {
    keyVersion: 1,
    wrappedAccountKey: ciphertext,
    passphraseSalt: salt,
    passphraseParams: { algorithm: "PBKDF2-SHA256", iterations: 210000 },
    passphraseIv: iv,
    wrappedRecoveryKey: ciphertext,
    recoverySalt: salt,
    recoveryParams: { algorithm: "PBKDF2-SHA256", iterations: 210000 },
    recoveryIv: iv,
  },
  documents: [
    {
      docName: "task:t",
      updates: [{ deviceId: "device", keyVersion: 1, ciphertext, iv }],
      snapshot: { keyVersion: 1, ciphertext, iv, coveredSeq: 99 },
    },
  ],
};

describe("client re-seed", () => {
  it("lists sorted documents, filters ownership and preserves stored bytes", async () => {
    const store = new IndexedDbDocumentStore("reseed", new IDBFactory());
    const task = docBytes("fields", { projectId: "p" }, true);
    const docs: Record<string, Uint8Array> = {
      "workspace:w": docBytes("meta", { id: "w" }),
      "workspace:other": docBytes("meta", { id: "other" }),
      "project:p": docBytes("meta", { workspaceId: "w" }),
      "project:foreign": docBytes("meta", { workspaceId: "other" }),
      "task:t": task,
      "task:foreign": docBytes("fields", { projectId: "foreign" }),
      "note:n": docBytes("meta", { workspaceId: "w", projectId: "p" }),
      "note:foreign": docBytes("meta", { workspaceId: "w", projectId: "foreign" }),
      "view:v": docBytes("meta", { workspaceId: "w", scopeProjectIds: ["p"] }),
      "view:foreign": docBytes("meta", { workspaceId: "w", scopeProjectIds: ["foreign"] }),
      "task:broken": new Uint8Array([255]),
    };
    for (const [name, bytes] of Object.entries(docs)) await store.save(name, bytes);
    expect(await store.list()).toEqual(Object.keys(docs).sort());
    expect(noteDocumentName("n")).toBe("note:n");
    const result = await collectTeamWorkspaceReseedDocuments(store, "w");
    expect(result.map((doc) => doc.docName).sort()).toEqual([
      "note:n",
      "project:p",
      "task:t",
      "view:v",
      "workspace:w",
    ]);
    const clean = new Y.Doc();
    const encoded = result.find((doc) => doc.docName === "task:t")?.update;
    expect(encoded).toBeDefined();
    Y.applyUpdate(
      clean,
      Uint8Array.from(atob(encoded!), (char) => char.charCodeAt(0)),
    );
    expect(clean.share.has("serverOrigin")).toBe(false);
    expect(await store.load("task:t")).toEqual(task);
    expect(await store.load("task:broken")).toEqual(docs["task:broken"]);
    clean.destroy();
    await expect(collectTeamWorkspaceReseedDocuments(store, "missing")).rejects.toThrow(
      "reseed_workspace_document_required",
    );
  });

  it("validates requests, responses and API errors", async () => {
    const documents = [{ docName: "workspace:w", update: "AAA=" }];
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response({ operations: [] }));
    await expect(
      fetchTeamReseedAudit("w", { fetch: fetcher, limit: 3, offset: 1 }),
    ).resolves.toEqual({ operations: [] });
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/workspaces/w/reseed/audit?limit=3&offset=1");
    await expect(
      uploadTeamWorkspaceReseed("w", documents, "", "key", { fetch: fetcher }),
    ).rejects.toThrow();
    await expect(
      uploadTeamWorkspaceReseed("w", documents, "restore", "key", { fetch: fetcher }),
    ).rejects.toThrow("reseed_response_invalid");
    const operation = {
      operationId: "op",
      workspaceId: "w",
      actorUserId: "owner",
      idempotencyKey: "key",
      requestDigest: "a".repeat(64),
      outcome: "completed",
      documentCount: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      completedAt: "2026-01-01T00:00:00.000Z",
    };
    fetcher.mockResolvedValueOnce(response({ operation }));
    await expect(
      uploadTeamWorkspaceReseed("w", documents, "restore", "key", {
        fetch: fetcher,
        baseUrl: "https://example.test",
        token: "token",
      }),
    ).resolves.toEqual({ operation });
    const call = fetcher.mock.calls.at(-1);
    expect(call?.[0]).toBe("https://example.test/api/workspaces/w/reseed");
    expect(call?.[1]).toMatchObject({
      method: "POST",
      credentials: "include",
      headers: { Authorization: "Bearer token" },
    });
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      workspaceId: "w",
      documents,
      reason: "restore",
      idempotencyKey: "key",
      confirm: true,
    });
    fetcher.mockResolvedValueOnce(response({ operations: [{}] }));
    await expect(fetchTeamReseedAudit("w", { fetch: fetcher })).rejects.toThrow(
      "reseed_audit_list_invalid",
    );
    for (const status of [403, 409, 413]) {
      fetcher.mockResolvedValueOnce(response({ error: `error_${status}` }, status));
      await expect(
        uploadTeamWorkspaceReseed("w", documents, "restore", "key", { fetch: fetcher }),
      ).rejects.toMatchObject({ status, code: `error_${status}` });
    }
  });

  it("sends only encrypted relay payloads and fails closed on an existing key", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response({}, 201))
      .mockResolvedValueOnce(response({ update: { seq: 12 } }, 201))
      .mockResolvedValueOnce(response({}));
    await reseedPersonalE2eeWorkspace(bundle, { fetch: fetcher });
    expect(fetcher.mock.calls.map((call) => call[0])).toEqual([
      "/api/me/e2ee/key",
      "/api/workspaces/personal/e2ee/documents/task%3At/updates",
      "/api/workspaces/personal/e2ee/documents/task%3At/snapshot",
    ]);
    expect(JSON.parse(String(fetcher.mock.calls[2]?.[1]?.body))).toEqual({
      ...bundle.documents[0]?.snapshot,
      coveredSeq: 0,
    });
    const conflict = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response({ error: "key_already_exists" }, 409));
    await expect(reseedPersonalE2eeWorkspace(bundle, { fetch: conflict })).rejects.toMatchObject({
      code: "key_already_exists",
    });
    expect(conflict).toHaveBeenCalledTimes(1);
    conflict
      .mockResolvedValueOnce(response({ error: "key_already_exists" }, 409))
      .mockResolvedValueOnce(response({ update: { seq: 1 } }, 201))
      .mockResolvedValueOnce(response({}));
    await reseedPersonalE2eeWorkspace(bundle, { fetch: conflict, allowExistingKey: true });
    await expect(
      reseedPersonalE2eeWorkspace(
        {
          ...bundle,
          documents: [{ docName: "task:t", updates: [], snapshot: bundle.documents[0]!.snapshot }],
        },
        { fetch: conflict },
      ),
    ).rejects.toThrow("reseed_snapshot_requires_update");
  });

  it("rejects unexpected plaintext fields before making any request", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const document = bundle.documents[0]!;
    const unsafeUpdate = { ...document.updates[0]!, plaintext: "secret" };
    await expect(
      reseedPersonalE2eeWorkspace(
        {
          ...bundle,
          documents: [
            {
              ...document,
              updates: [unsafeUpdate],
            },
          ],
        },
        { fetch: fetcher },
      ),
    ).rejects.toThrow("e2ee_update_request_invalid");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rejects an invalid document name before creating the key", async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(
      reseedPersonalE2eeWorkspace(
        { ...bundle, documents: [{ ...bundle.documents[0]!, docName: "invalid name" }] },
        { fetch: fetcher },
      ),
    ).rejects.toThrow("e2ee_doc_name_invalid");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
