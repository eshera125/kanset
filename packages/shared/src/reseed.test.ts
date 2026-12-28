import { describe, expect, it } from "vitest";
import {
  RESEED_IDEMPOTENCY_KEY_MAX_LENGTH,
  RESEED_MAX_DOCUMENTS,
  RESEED_MAX_DOCUMENT_BYTES,
  RESEED_MAX_TOTAL_BYTES,
  RESEED_REASON_MAX_LENGTH,
  validateTeamReseedAuditListResponse,
  validateTeamReseedAuditRecord,
  validateTeamReseedRequest,
  validateTeamReseedResponse,
} from "./reseed";

const request = {
  workspaceId: "team-1",
  confirm: true,
  reason: "Restore after server loss",
  idempotencyKey: "operation-1",
  documents: [{ docName: "workspace:team-1", update: "AAA=" }],
};

const zeroBytesBase64 = (bytes: number): string =>
  "AAAA".repeat(Math.floor(bytes / 3)) + (bytes % 3 === 1 ? "AA==" : bytes % 3 === 2 ? "AAA=" : "");

const auditRecord = {
  operationId: "operation-1",
  workspaceId: "team-1",
  actorUserId: "user-1",
  idempotencyKey: "operation-1",
  requestDigest: "a".repeat(64),
  outcome: "completed",
  documentCount: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  completedAt: "2026-01-01T00:00:01.000Z",
};

describe("team re-seed request validation", () => {
  it("accepts a confirmed request with canonical base64", () => {
    expect(validateTeamReseedRequest(request)).toEqual({ ok: true, value: request });
    const documents = [
      ...request.documents,
      ...["project", "task", "note", "view"].map((prefix) => ({
        docName: `${prefix}:id-1`,
        update: "AAA=",
      })),
    ];
    expect(validateTeamReseedRequest({ ...request, documents }).ok).toBe(true);
  });

  it("rejects malformed request shapes", () => {
    for (const invalid of [null, [], { ...request, extra: true }]) {
      expect(validateTeamReseedRequest(invalid)).toEqual({
        ok: false,
        error: "reseed_request_invalid",
      });
    }
  });

  it("rejects missing confirmation, unknown fields and invalid identifiers", () => {
    for (const invalid of [
      { ...request, confirm: false },
      { ...request, reason: " " },
      { ...request, reason: "a".repeat(RESEED_REASON_MAX_LENGTH + 1) },
      { ...request, idempotencyKey: "" },
      { ...request, workspaceId: "../other" },
      { ...request, workspaceId: "team-1\n" },
      { ...request, idempotencyKey: "operation-1\n" },
      { ...request, extra: true },
    ]) {
      expect(validateTeamReseedRequest(invalid).ok).toBe(false);
    }
  });

  it("rejects duplicate, foreign, malformed and non-canonical documents", () => {
    for (const documents of [
      [],
      [request.documents[0], request.documents[0]],
      [{ docName: "workspace:other", update: "AAA=" }],
      [{ docName: "task:1", update: "AAA=" }],
      [{ docName: "workspace:team-1", update: "AAB=" }],
      [{ docName: "workspace:team-1", update: "AAA\n" }],
      [{ docName: "workspace:team-1", update: "AAA=", extra: true }],
      [request.documents[0], { docName: "task:1\n", update: "AAA=" }],
      [request.documents[0], { docName: "personal:1", update: "AAA=" }],
      Array.from({ length: RESEED_MAX_DOCUMENTS + 1 }, () => request.documents[0]),
    ]) {
      expect(validateTeamReseedRequest({ ...request, documents }).ok).toBe(false);
    }
  });

  it("enforces decoded document size limits", () => {
    const largest = zeroBytesBase64(RESEED_MAX_DOCUMENT_BYTES);
    expect(
      validateTeamReseedRequest({
        ...request,
        documents: [{ docName: "workspace:team-1", update: largest }],
      }).ok,
    ).toBe(true);
    const oversized = zeroBytesBase64(RESEED_MAX_DOCUMENT_BYTES + 1);
    expect(
      validateTeamReseedRequest({
        ...request,
        documents: [{ docName: "workspace:team-1", update: oversized }],
      }),
    ).toEqual({ ok: false, error: "reseed_update_invalid" });
  });

  it("enforces the total decoded size limit", () => {
    const update = zeroBytesBase64(RESEED_MAX_DOCUMENT_BYTES);
    const documents = Array.from(
      { length: RESEED_MAX_TOTAL_BYTES / RESEED_MAX_DOCUMENT_BYTES },
      (_, index) => ({ docName: index === 0 ? "workspace:team-1" : `task:${index}`, update }),
    );
    expect(validateTeamReseedRequest({ ...request, documents }).ok).toBe(true);
    expect(
      validateTeamReseedRequest({
        ...request,
        documents: [...documents, { docName: "task:extra", update: "AA==" }],
      }),
    ).toEqual({ ok: false, error: "reseed_total_size_exceeded" });
  });

  it("enforces the idempotency key length boundary", () => {
    expect(
      validateTeamReseedRequest({
        ...request,
        idempotencyKey: "a".repeat(RESEED_IDEMPOTENCY_KEY_MAX_LENGTH),
      }).ok,
    ).toBe(true);
    expect(
      validateTeamReseedRequest({
        ...request,
        idempotencyKey: "a".repeat(RESEED_IDEMPOTENCY_KEY_MAX_LENGTH + 1),
      }),
    ).toEqual({ ok: false, error: "reseed_confirmation_invalid" });
  });
});

describe("team re-seed response validation", () => {
  it("accepts valid audit records and response envelopes", () => {
    expect(validateTeamReseedAuditRecord(auditRecord)).toEqual({ ok: true, value: auditRecord });
    expect(validateTeamReseedResponse({ operation: auditRecord }).ok).toBe(true);
    expect(validateTeamReseedAuditListResponse({ operations: [auditRecord] }).ok).toBe(true);
    expect(validateTeamReseedAuditListResponse({ operations: [] }).ok).toBe(true);
  });

  it("rejects invalid records and response envelopes", () => {
    for (const invalid of [
      null,
      { ...auditRecord, extra: true },
      { ...auditRecord, operationId: "" },
      { ...auditRecord, workspaceId: "invalid/" },
      { ...auditRecord, actorUserId: 1 },
      { ...auditRecord, idempotencyKey: "" },
      { ...auditRecord, requestDigest: "bad" },
      { ...auditRecord, outcome: "failed" },
      { ...auditRecord, documentCount: 0 },
      { ...auditRecord, documentCount: RESEED_MAX_DOCUMENTS + 1 },
      { ...auditRecord, documentCount: 1.5 },
      { ...auditRecord, createdAt: "invalid" },
      { ...auditRecord, completedAt: "2025-01-01T00:00:00.000Z" },
    ]) {
      expect(validateTeamReseedAuditRecord(invalid).ok).toBe(false);
      expect(validateTeamReseedResponse({ operation: invalid }).ok).toBe(false);
      expect(validateTeamReseedAuditListResponse({ operations: [invalid] }).ok).toBe(false);
    }
    expect(validateTeamReseedResponse({ operation: auditRecord, extra: true }).ok).toBe(false);
    expect(validateTeamReseedAuditListResponse({ operations: [], extra: true }).ok).toBe(false);
    expect(validateTeamReseedAuditListResponse({ operations: null }).ok).toBe(false);
  });
});
