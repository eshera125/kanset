import {
  validateCreateEncryptionKeyRecordRequest,
  validateE2eeDocName,
  validateE2eeDocumentUpdateRequest,
  validateE2eeSnapshotRequest,
  validateTeamReseedAuditListResponse,
  validateTeamReseedRequest,
  validateTeamReseedResponse,
  type PersonalE2eeReseedBundle,
  type TeamReseedDocument,
} from "@kanset/shared";
import * as Y from "yjs";
import { parseSyncDocumentName, workspaceDocumentName } from "./documents";
import type { SyncDocumentStore } from "./store";

interface ReseedOptions {
  readonly fetch?: typeof fetch;
  readonly baseUrl?: string;
  readonly token?: string;
}

export class ReseedApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
    this.name = "ReseedApiError";
  }
}

const mapOf = (doc: Y.Doc, name: string): Y.Map<unknown> | null => {
  if (!doc.share.has(name)) return null;
  try {
    return doc.getMap(name);
  } catch {
    return null;
  }
};

const compatible = (
  map: Y.Map<unknown>,
  camel: string,
  snake: string,
  expected: unknown,
): boolean =>
  (!map.has(camel) || map.get(camel) === expected) &&
  (!map.has(snake) || map.get(snake) === expected);

const encode = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

// Rebuild the document to remove even deleted provenance from its Yjs history.
const withoutOrigin = (source: Y.Doc): Y.Doc => {
  if (!source.share.has("serverOrigin")) return source;
  const clean = new Y.Doc();
  const maps = new Set(["fields", "fieldValues"]);
  const arrays = new Set(["assignees", "tagIds", "tags", "checklists", "comments"]);
  for (const key of source.share.keys()) {
    if (key === "serverOrigin") continue;
    if (maps.has(key)) {
      for (const [name, value] of source.getMap(key)) {
        clean.getMap(key).set(name, value instanceof Y.AbstractType ? value.clone() : value);
      }
    } else if (arrays.has(key)) {
      clean.getArray(key).push(
        source
          .getArray(key)
          .toArray()
          .map((v) => (v instanceof Y.AbstractType ? v.clone() : v)),
      );
    } else {
      clean.destroy();
      throw new Error("reseed_unsupported_task_type");
    }
  }
  return clean;
};

export async function collectTeamWorkspaceReseedDocuments(
  store: SyncDocumentStore,
  workspaceId: string,
): Promise<TeamReseedDocument[]> {
  const entries: Array<{ name: string; kind: string; id: string; doc: Y.Doc }> = [];
  try {
    for (const name of await store.list()) {
      const parsed = parseSyncDocumentName(name);
      if (!parsed) continue;
      const update = await store.load(name);
      if (!update) continue;
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, update);
        entries.push({ ...parsed, doc });
      } catch {
        doc.destroy();
      }
    }
    const workspace = entries.find((entry) => entry.name === workspaceDocumentName(workspaceId));
    if (!workspace) throw new Error("reseed_workspace_document_required");
    const workspaceMeta = mapOf(workspace.doc, "meta");
    if (
      workspaceMeta &&
      (!compatible(workspaceMeta, "workspaceId", "workspace_id", workspaceId) ||
        (workspaceMeta.has("id") && workspaceMeta.get("id") !== workspaceId) ||
        workspaceMeta.get("kind") === "personal")
    ) {
      throw new Error("reseed_workspace_document_invalid");
    }
    const projects = new Set(
      entries
        .filter((entry) => {
          const meta = mapOf(entry.doc, "meta");
          return (
            entry.kind === "project" &&
            meta?.get("workspaceId") === workspaceId &&
            compatible(meta, "workspaceId", "workspace_id", workspaceId)
          );
        })
        .map((entry) => entry.id),
    );
    const result: TeamReseedDocument[] = [];
    for (const entry of entries) {
      let include = entry === workspace || (entry.kind === "project" && projects.has(entry.id));
      if (entry.kind === "task") {
        const fields = mapOf(entry.doc, "fields");
        const projectId = fields?.get("projectId");
        include =
          !!fields &&
          typeof projectId === "string" &&
          projects.has(projectId) &&
          compatible(fields, "projectId", "project_id", projectId) &&
          compatible(fields, "workspaceId", "workspace_id", workspaceId);
      }
      if (entry.kind === "note" || entry.kind === "view") {
        const meta = mapOf(entry.doc, "meta");
        include =
          !!meta &&
          meta.get("workspaceId") === workspaceId &&
          compatible(meta, "workspaceId", "workspace_id", workspaceId);
        if (include && meta && entry.kind === "note") {
          const projectId = meta.has("projectId") ? meta.get("projectId") : meta.get("project_id");
          include =
            compatible(meta, "projectId", "project_id", projectId) &&
            (projectId === null ||
              (!meta.has("projectId") && !meta.has("project_id")) ||
              (typeof projectId === "string" && projects.has(projectId)));
        }
        if (include && meta && entry.kind === "view") {
          for (const key of ["scopeProjectIds", "scope_project_ids"]) {
            if (!meta.has(key)) continue;
            let scope: unknown = meta.get(key);
            if (scope instanceof Y.Array) scope = scope.toArray();
            if (typeof scope === "string") {
              try {
                scope = JSON.parse(scope) as unknown;
              } catch {
                scope = null;
              }
            }
            if (
              !Array.isArray(scope) ||
              !scope.every((id: unknown) => typeof id === "string" && projects.has(id))
            ) {
              include = false;
            }
          }
        }
      }
      if (!include) continue;
      const doc = entry.kind === "task" ? withoutOrigin(entry.doc) : entry.doc;
      try {
        result.push({ docName: entry.name, update: encode(Y.encodeStateAsUpdate(doc)) });
      } finally {
        if (doc !== entry.doc) doc.destroy();
      }
    }
    return result;
  } finally {
    for (const entry of entries) entry.doc.destroy();
  }
}

async function request(
  path: string,
  options: ReseedOptions,
  method: string,
  body?: unknown,
): Promise<unknown> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await (options.fetch ?? fetch)(`${options.baseUrl ?? ""}${path}`, {
    method,
    credentials: "include",
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const code =
      data && typeof data === "object" && "error" in data && typeof data.error === "string"
        ? data.error
        : `http_${response.status}`;
    throw new ReseedApiError(code, response.status);
  }
  return data;
}

export async function uploadTeamWorkspaceReseed(
  workspaceId: string,
  documents: TeamReseedDocument[],
  reason: string,
  idempotencyKey: string,
  options: ReseedOptions = {},
) {
  const validated = validateTeamReseedRequest({
    workspaceId,
    documents,
    reason,
    idempotencyKey,
    confirm: true,
  });
  if (!validated.ok) throw new Error(validated.error);
  const data = await request(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/reseed`,
    options,
    "POST",
    validated.value,
  );
  const result = validateTeamReseedResponse(data);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

export async function fetchTeamReseedAudit(
  workspaceId: string,
  options: ReseedOptions & { readonly limit?: number; readonly offset?: number } = {},
) {
  const query = new URLSearchParams();
  if (options.limit !== undefined) query.set("limit", String(options.limit));
  if (options.offset !== undefined) query.set("offset", String(options.offset));
  const suffix = query.toString();
  const data = await request(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/reseed/audit${suffix ? `?${suffix}` : ""}`,
    options,
    "GET",
  );
  const result = validateTeamReseedAuditListResponse(data);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

export async function reseedPersonalE2eeWorkspace(
  bundle: PersonalE2eeReseedBundle,
  options: ReseedOptions & { readonly allowExistingKey?: boolean } = {},
): Promise<void> {
  if (bundle.documents.some((doc) => doc.snapshot && doc.updates.length === 0)) {
    throw new Error("reseed_snapshot_requires_update");
  }
  const key = validateCreateEncryptionKeyRecordRequest({ ...bundle.keyRecord });
  if (!key.ok) throw new Error(key.error);
  const documents = bundle.documents.map((doc) => {
    const docName = validateE2eeDocName(doc.docName);
    if (!docName.ok) throw new Error(docName.error);
    const updates = doc.updates.map((update) => {
      const validated = validateE2eeDocumentUpdateRequest({ ...update });
      if (!validated.ok) throw new Error(validated.error);
      return validated.value;
    });
    const snapshot = doc.snapshot
      ? validateE2eeSnapshotRequest({ ...doc.snapshot, coveredSeq: 0 })
      : null;
    if (snapshot && !snapshot.ok) throw new Error(snapshot.error);
    return { docName: docName.value, updates, snapshot: snapshot?.value ?? null };
  });
  try {
    await request("/api/me/e2ee/key", options, "PUT", key.value);
  } catch (error) {
    if (!(
      error instanceof ReseedApiError &&
      error.status === 409 &&
      error.code === "key_already_exists" &&
      options.allowExistingKey === true
    )) {
      throw error;
    }
  }
  for (const doc of documents) {
    const path =
      `/api/workspaces/${encodeURIComponent(bundle.workspaceId)}/e2ee/documents/` +
      encodeURIComponent(doc.docName);
    let latestSeq = 0;
    for (const update of doc.updates) {
      const data = await request(`${path}/updates`, options, "POST", update);
      if (
        !data ||
        typeof data !== "object" ||
        !("update" in data) ||
        !data.update ||
        typeof data.update !== "object" ||
        !("seq" in data.update) ||
        typeof data.update.seq !== "number" ||
        !Number.isSafeInteger(data.update.seq) ||
        data.update.seq <= latestSeq
      ) {
        throw new Error("e2ee_update_response_invalid");
      }
      latestSeq = data.update.seq;
    }
    if (doc.snapshot) {
      // Original server sequence numbers cannot be mapped to the new relay. Keep all
      // updates so that no later ciphertext is pruned based on an unrelated number.
      await request(`${path}/snapshot`, options, "PUT", doc.snapshot);
    }
  }
}
