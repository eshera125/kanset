import { describe, expect, it } from "vitest";
import type { McpSettingsDto, ProjectDto } from "@kanset/shared";
import { ApiError } from "./errors";
import {
  buildCreateMcpTokenRequest,
  canDeleteWorkspace,
  canManageWorkspaceSettings,
  hasProjectUpdateChanges,
  isMcpUnavailableError,
  isProjectSettingsDirty,
  isWorkspaceDeleteConfirmed,
  mcpEffectiveWriteReason,
  mcpTokenStatus,
  projectRoleDisplayName,
  projectRoleDisplayNameByPreset,
  projectSettingsDraftFromDto,
  shouldSyncProjectDraft,
  shouldSyncWorkspaceName,
  validateAndBuildProjectUpdate,
  validateWorkspaceRename,
} from "./settings";

const makeProject = (overrides: Partial<ProjectDto> = {}): ProjectDto => ({
  id: "proj-1",
  workspaceId: "ws-1",
  name: "Основной проект",
  color: "#60a5fa",
  icon: "🚀",
  prefix: "MAIN",
  description: "Описание проекта",
  background: null,
  archivedAt: null,
  boardSettings: { defaultGroupField: "status", doneColumnId: null },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

describe("project settings helpers", () => {
  it("builds draft and detects dirty state", () => {
    const project = makeProject();
    const draft = projectSettingsDraftFromDto(project);
    expect(isProjectSettingsDirty(project, draft)).toBe(false);
    expect(isProjectSettingsDirty(project, { ...draft, prefix: " main " })).toBe(false);
    expect(isProjectSettingsDirty(project, { ...draft, description: "" })).toBe(true);
    expect(isProjectSettingsDirty(project, { ...draft, color: " #60a5fa " })).toBe(false);
    expect(isProjectSettingsDirty(project, { ...draft, color: "" })).toBe(true);
    expect(isProjectSettingsDirty(project, { ...draft, icon: "" })).toBe(true);
    expect(isProjectSettingsDirty(project, { ...draft, name: "Новый" })).toBe(true);
  });

  it("validates and emits only changed fields in UpdateProjectRequest", () => {
    const project = makeProject();
    const unchanged = validateAndBuildProjectUpdate(project, projectSettingsDraftFromDto(project));
    expect(unchanged.ok).toBe(true);
    if (unchanged.ok) {
      expect(hasProjectUpdateChanges(unchanged.value)).toBe(false);
    }

    const updated = validateAndBuildProjectUpdate(project, {
      ...projectSettingsDraftFromDto(project),
      name: "  Обновлённый  ",
      prefix: "new1",
      description: "   ",
      color: "",
    });
    expect(updated).toEqual({
      ok: true,
      value: {
        name: "Обновлённый",
        prefix: "NEW1",
        description: null,
        color: null,
      },
    });
  });

  it("rejects invalid project fields", () => {
    const project = makeProject();
    const badName = validateAndBuildProjectUpdate(project, {
      ...projectSettingsDraftFromDto(project),
      name: "   ",
    });
    expect(badName).toEqual({ ok: false, error: "project_name_required" });

    const badPrefix = validateAndBuildProjectUpdate(project, {
      ...projectSettingsDraftFromDto(project),
      prefix: "1ABC",
    });
    expect(badPrefix).toEqual({ ok: false, error: "project_prefix_invalid" });

    const longDescription = validateAndBuildProjectUpdate(project, {
      ...projectSettingsDraftFromDto(project),
      description: "a".repeat(2001),
    });
    expect(longDescription).toEqual({ ok: false, error: "project_description_too_long" });

    const longColor = validateAndBuildProjectUpdate(project, {
      ...projectSettingsDraftFromDto(project),
      color: "#".repeat(33),
    });
    expect(longColor).toEqual({ ok: false, error: "project_color_too_long" });

    const longIcon = validateAndBuildProjectUpdate(project, {
      ...projectSettingsDraftFromDto(project),
      icon: "x".repeat(101),
    });
    expect(longIcon).toEqual({ ok: false, error: "project_icon_too_long" });
  });

  it("translates builtin project role names while keeping custom names", () => {
    expect(projectRoleDisplayName({ name: "manager", preset: "manager", builtin: true })).toBe(
      "Управляющий",
    );
    expect(projectRoleDisplayName({ name: "viewer", preset: "viewer", builtin: true })).toBe(
      "Наблюдатель",
    );
    expect(projectRoleDisplayName({ name: "Ревьюер", preset: null, builtin: false })).toBe(
      "Ревьюер",
    );
    expect(projectRoleDisplayName({ name: "Своя", preset: "member", builtin: false })).toBe("Своя");
    expect(projectRoleDisplayNameByPreset("member", "member")).toBe("Участник");
    expect(projectRoleDisplayNameByPreset("Ревьюер", null)).toBe("Ревьюер");
  });

  it("syncs project draft on external updates only when clean or switching projects", () => {
    const project = makeProject();
    const cleanDraft = projectSettingsDraftFromDto(project);
    const updated = makeProject({ name: "Обновлённый", description: "Новое описание" });
    expect(shouldSyncProjectDraft(project, updated, cleanDraft)).toBe(true);
    expect(shouldSyncProjectDraft(project, updated, { ...cleanDraft, prefix: " main " })).toBe(
      true,
    );

    const dirtyDraft = { ...cleanDraft, name: "Черновик пользователя" };
    expect(shouldSyncProjectDraft(project, updated, dirtyDraft)).toBe(false);
    expect(shouldSyncProjectDraft(project, makeProject({ id: "proj-2" }), dirtyDraft)).toBe(true);
  });
});

describe("workspace settings helpers", () => {
  it("allows rename and delete only for owner of a team workspace", () => {
    expect(canManageWorkspaceSettings({ kind: "team", role: "owner" })).toBe(true);
    expect(canManageWorkspaceSettings({ kind: "team", role: "admin" })).toBe(false);
    expect(canManageWorkspaceSettings({ kind: "team", role: "member" })).toBe(false);
    expect(canManageWorkspaceSettings({ kind: "personal", role: "owner" })).toBe(false);

    expect(canDeleteWorkspace({ kind: "team", role: "owner" })).toBe(true);
    expect(canDeleteWorkspace({ kind: "personal", role: "owner" })).toBe(false);
    expect(canDeleteWorkspace({ kind: "team", role: "admin" })).toBe(false);
  });

  it("requires exact trimmed workspace name confirmation", () => {
    expect(isWorkspaceDeleteConfirmed("Команда", "Команда")).toBe(true);
    expect(isWorkspaceDeleteConfirmed("Команда", "  Команда  ")).toBe(true);
    expect(isWorkspaceDeleteConfirmed("Команда", "команда")).toBe(false);
    expect(isWorkspaceDeleteConfirmed("   ", "   ")).toBe(false);
  });

  it("validates workspace rename", () => {
    expect(validateWorkspaceRename("Команда", "   ")).toEqual({
      ok: false,
      error: "workspace_name_required",
    });
    expect(validateWorkspaceRename("Команда", "  Команда ")).toEqual({
      ok: true,
      value: { changed: false, name: "Команда" },
    });
    expect(validateWorkspaceRename("Команда", " Продукт ")).toEqual({
      ok: true,
      value: { changed: true, name: "Продукт" },
    });
  });

  it("syncs workspace name on external updates only when clean or switching workspaces", () => {
    const prev = { id: "ws-1", name: "Команда" };
    const next = { id: "ws-1", name: "Продукт" };
    expect(shouldSyncWorkspaceName(prev, next, "Команда")).toBe(true);
    expect(shouldSyncWorkspaceName(prev, next, "  Команда  ")).toBe(true);
    expect(shouldSyncWorkspaceName(prev, next, "Мой черновик")).toBe(false);
    expect(shouldSyncWorkspaceName(prev, { id: "ws-2", name: "Другое" }, "Мой черновик")).toBe(
      true,
    );
  });
});

describe("mcp settings helpers", () => {
  it("detects unavailable MCP on HTTP 404 and 503 only", () => {
    expect(isMcpUnavailableError(new ApiError(404, "not_found"))).toBe(true);
    expect(isMcpUnavailableError(new ApiError(503, "service_unavailable"))).toBe(true);
    expect(isMcpUnavailableError(new ApiError(401, "unauthorized"))).toBe(false);
    expect(isMcpUnavailableError(new ApiError(500, "internal"))).toBe(false);
    expect(isMcpUnavailableError(new Error("offline"))).toBe(false);
  });

  it("computes token status accurately", () => {
    const now = Date.parse("2026-12-28T12:00:00.000Z");
    expect(mcpTokenStatus({ revokedAt: null, expiresAt: null }, now)).toBe("active");
    expect(mcpTokenStatus({ revokedAt: "2026-12-01T00:00:00.000Z", expiresAt: null }, now)).toBe(
      "revoked",
    );
    expect(
      mcpTokenStatus(
        { revokedAt: "2026-12-01T00:00:00.000Z", expiresAt: "2026-12-02T00:00:00.000Z" },
        now,
      ),
    ).toBe("revoked");
    expect(mcpTokenStatus({ revokedAt: null, expiresAt: "2026-12-28T11:59:59.000Z" }, now)).toBe(
      "expired",
    );
    expect(mcpTokenStatus({ revokedAt: null, expiresAt: "2026-12-28T12:00:00.000Z" }, now)).toBe(
      "expired",
    );
    expect(mcpTokenStatus({ revokedAt: null, expiresAt: "2026-12-28T12:00:01.000Z" }, now)).toBe(
      "active",
    );
    expect(mcpTokenStatus({ revokedAt: null, expiresAt: "not-a-date" }, now)).toBe("active");
  });

  it("explains effective write state from instance and user flags", () => {
    const base: McpSettingsDto = {
      instanceWriteEnabled: false,
      userWriteEnabled: false,
      effectiveWriteEnabled: false,
      updatedAt: null,
    };
    expect(mcpEffectiveWriteReason(base)).toContain("администратором");
    expect(mcpEffectiveWriteReason({ ...base, instanceWriteEnabled: true })).toContain("аккаунта");
    expect(
      mcpEffectiveWriteReason({
        ...base,
        instanceWriteEnabled: true,
        userWriteEnabled: true,
        effectiveWriteEnabled: true,
      }),
    ).toContain("Агент");
    expect(
      mcpEffectiveWriteReason({
        ...base,
        instanceWriteEnabled: true,
        userWriteEnabled: true,
        effectiveWriteEnabled: false,
      }),
    ).toBe("Запись недоступна.");
  });

  it("validates create token drafts", () => {
    expect(
      buildCreateMcpTokenRequest({ label: "  CLI  ", scope: "agent", expiresInDays: "30" }),
    ).toEqual({
      ok: true,
      value: { label: "CLI", scope: "agent", expiresInDays: 30 },
    });
    expect(buildCreateMcpTokenRequest({ label: "", scope: "read", expiresInDays: "" })).toEqual({
      ok: true,
      value: { scope: "read" },
    });
    expect(buildCreateMcpTokenRequest({ label: "", scope: "read", expiresInDays: "0" })).toEqual({
      ok: false,
      error: "invalid_expiry",
    });
    expect(buildCreateMcpTokenRequest({ label: "", scope: "read", expiresInDays: "abc" })).toEqual({
      ok: false,
      error: "invalid_expiry",
    });
    expect(buildCreateMcpTokenRequest({ label: "", scope: "read", expiresInDays: "3651" })).toEqual(
      {
        ok: false,
        error: "invalid_expiry",
      },
    );
    expect(buildCreateMcpTokenRequest({ label: "", scope: "read", expiresInDays: "-1" })).toEqual({
      ok: false,
      error: "invalid_expiry",
    });
    expect(buildCreateMcpTokenRequest({ label: "", scope: "read", expiresInDays: "1.5" })).toEqual({
      ok: false,
      error: "invalid_expiry",
    });
    expect(
      buildCreateMcpTokenRequest({ label: "bad\nlabel", scope: "read", expiresInDays: "" }),
    ).toEqual({
      ok: false,
      error: "invalid_label",
    });
  });
});
