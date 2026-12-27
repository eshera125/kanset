import { describe, expect, it } from "vitest";
import {
  MCP_AUDIT_DEFAULT_LIMIT,
  MCP_AUDIT_MAX_LIMIT,
  MCP_TOKEN_LABEL_MAX_LENGTH,
  MCP_TOKEN_MAX_TTL_DAYS,
  MCP_TOKEN_METADATA_MAX_KEYS,
  MCP_TOKEN_SCOPE_MAX_IDS,
  validateCreateMcpTokenRequest,
  validateMcpAuditListQuery,
  validateMcpAuditOutcome,
  validateMcpScopeIdList,
  validateMcpTokenExpiry,
  validateMcpTokenLabel,
  validateMcpTokenMetadata,
  validateMcpTokenScope,
  validateUpdateMcpSettingsRequest,
} from "./mcp";

describe("shared mcp validators", () => {
  it("validates token labels", () => {
    expect(validateMcpTokenLabel(undefined)).toEqual({ ok: true, value: "" });
    expect(validateMcpTokenLabel("  Desktop Agent  ")).toEqual({
      ok: true,
      value: "Desktop Agent",
    });
    expect(validateMcpTokenLabel("a".repeat(MCP_TOKEN_LABEL_MAX_LENGTH + 1)).ok).toBe(false);
    expect(validateMcpTokenLabel("bad\nlabel").ok).toBe(false);
    expect(validateMcpTokenLabel(123).ok).toBe(false);
  });

  it("validates token scopes", () => {
    expect(validateMcpTokenScope(undefined)).toEqual({ ok: true, value: "read" });
    expect(validateMcpTokenScope("read")).toEqual({ ok: true, value: "read" });
    expect(validateMcpTokenScope("agent")).toEqual({ ok: true, value: "agent" });
    expect(validateMcpTokenScope("admin").ok).toBe(false);
    expect(validateMcpTokenScope(true).ok).toBe(false);
  });

  it("validates workspace/project scope ID lists", () => {
    expect(validateMcpScopeIdList(undefined)).toEqual({ ok: true, value: null });
    expect(validateMcpScopeIdList(null)).toEqual({ ok: true, value: null });
    expect(validateMcpScopeIdList([" ws-1 ", "ws-1", "ws-2"])).toEqual({
      ok: true,
      value: ["ws-1", "ws-2"],
    });
    expect(validateMcpScopeIdList([]).ok).toBe(false);
    expect(validateMcpScopeIdList([""]).ok).toBe(false);
    expect(validateMcpScopeIdList(["a\nb"]).ok).toBe(false);
    expect(validateMcpScopeIdList("ws-1").ok).toBe(false);
    expect(
      validateMcpScopeIdList(
        Array.from({ length: MCP_TOKEN_SCOPE_MAX_IDS + 1 }, (_, i) => `id-${i}`),
      ).ok,
    ).toBe(false);
  });

  it("validates token metadata", () => {
    expect(validateMcpTokenMetadata(undefined)).toEqual({ ok: true, value: {} });
    expect(
      validateMcpTokenMetadata({ client: "claude-code", version: 2, active: true, note: null }),
    ).toEqual({
      ok: true,
      value: { client: "claude-code", version: 2, active: true, note: null },
    });
    expect(validateMcpTokenMetadata([]).ok).toBe(false);
    expect(validateMcpTokenMetadata({ nested: { a: 1 } }).ok).toBe(false);
    expect(validateMcpTokenMetadata({ constructor: "x" }).ok).toBe(false);
    expect(validateMcpTokenMetadata({ badNum: Number.NaN }).ok).toBe(false);
    const tooMany: Record<string, string> = {};
    for (let i = 0; i <= MCP_TOKEN_METADATA_MAX_KEYS; i += 1) {
      tooMany[`k${i}`] = "v";
    }
    expect(validateMcpTokenMetadata(tooMany).ok).toBe(false);
  });

  it("validates token expiry inputs", () => {
    const now = new Date("2026-06-01T00:00:00.000Z");
    expect(validateMcpTokenExpiry({}, now)).toEqual({ ok: true, value: null });
    expect(validateMcpTokenExpiry({ expiresInDays: 7 }, now)).toEqual({
      ok: true,
      value: "2026-06-08T00:00:00.000Z",
    });
    expect(validateMcpTokenExpiry({ expiresAt: "2026-07-01T12:00:00Z" }, now)).toEqual({
      ok: true,
      value: "2026-07-01T12:00:00.000Z",
    });
    expect(
      validateMcpTokenExpiry({ expiresAt: "2026-07-01T12:00:00Z", expiresInDays: 7 }, now).ok,
    ).toBe(false);
    expect(validateMcpTokenExpiry({ expiresAt: "2026-05-01T00:00:00Z" }, now).ok).toBe(false);
    expect(validateMcpTokenExpiry({ expiresAt: "2026-02-30T00:00:00Z" }, now).ok).toBe(false);
    expect(validateMcpTokenExpiry({ expiresInDays: 0 }, now).ok).toBe(false);
    expect(validateMcpTokenExpiry({ expiresInDays: MCP_TOKEN_MAX_TTL_DAYS + 1 }, now).ok).toBe(
      false,
    );
  });

  it("validates create token payload strictly and rejects unknown keys", () => {
    const now = new Date("2026-06-01T00:00:00.000Z");
    expect(
      validateCreateMcpTokenRequest(
        {
          label: "Scoped Agent",
          scope: "agent",
          workspaceIds: ["ws-1"],
          projectIds: ["p-1"],
          expiresInDays: 3,
          metadata: { client: "cli" },
        },
        now,
      ),
    ).toEqual({
      ok: true,
      value: {
        label: "Scoped Agent",
        scope: "agent",
        workspaceIds: ["ws-1"],
        projectIds: ["p-1"],
        expiresAt: "2026-06-04T00:00:00.000Z",
        metadata: { client: "cli" },
      },
    });
    expect(validateCreateMcpTokenRequest({ label: "Typo", projectId: "p-1" }, now)).toEqual({
      ok: false,
      error: "unknown_field",
    });
    expect(validateCreateMcpTokenRequest({ workspaceId: "ws-1" }, now)).toEqual({
      ok: false,
      error: "unknown_field",
    });
    expect(validateCreateMcpTokenRequest(null, now).ok).toBe(false);
    expect(validateMcpScopeIdList(["ws 1"]).ok).toBe(false);
  });

  it("validates MCP settings update and audit query", () => {
    expect(validateUpdateMcpSettingsRequest({ writeEnabled: true })).toEqual({
      ok: true,
      value: { writeEnabled: true },
    });
    expect(validateUpdateMcpSettingsRequest({ writeEnabled: true, extra: 1 }).ok).toBe(false);
    expect(validateUpdateMcpSettingsRequest({ writeEnabled: "yes" }).ok).toBe(false);
    expect(validateUpdateMcpSettingsRequest(null).ok).toBe(false);

    expect(validateMcpAuditOutcome("allowed")).toEqual({ ok: true, value: "allowed" });
    expect(validateMcpAuditOutcome("rate_limited")).toEqual({ ok: true, value: "rate_limited" });
    expect(validateMcpAuditOutcome("other").ok).toBe(false);

    expect(validateMcpAuditListQuery({})).toEqual({
      ok: true,
      value: {
        tokenId: undefined,
        outcome: undefined,
        limit: MCP_AUDIT_DEFAULT_LIMIT,
        offset: 0,
      },
    });
    expect(
      validateMcpAuditListQuery({
        tokenId: "tok-1",
        outcome: "denied",
        limit: "25",
        offset: "10",
      }),
    ).toEqual({
      ok: true,
      value: {
        tokenId: "tok-1",
        outcome: "denied",
        limit: 25,
        offset: 10,
      },
    });
    expect(validateMcpAuditListQuery({ limit: MCP_AUDIT_MAX_LIMIT + 1 }).ok).toBe(false);
    expect(validateMcpAuditListQuery({ outcome: "nope" }).ok).toBe(false);
  });
});
