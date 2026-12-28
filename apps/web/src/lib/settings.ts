import {
  MCP_TOKEN_MAX_TTL_DAYS,
  validateMcpTokenLabel,
  validateMcpTokenScope,
  validateProjectColor,
  validateProjectDescription,
  validateProjectIcon,
  validateProjectName,
  validateProjectPrefix,
  validateWorkspaceName,
  type CreateMcpTokenRequest,
  type McpSettingsDto,
  type McpTokenDto,
  type McpTokenScope,
  type ProjectDto,
  type ProjectPermissionFlag,
  type ProjectRoleDto,
  type ProjectRolePreset,
  type UpdateProjectRequest,
  type ValidationResult,
  type WorkspaceDto,
} from "@kanset/shared";
import { ApiError } from "./errors";

export const PROJECT_COLOR_SWATCHES: readonly string[] = [
  "#60a5fa",
  "#4ade80",
  "#f59e0b",
  "#f87171",
  "#a78bfa",
  "#22d3ee",
  "#fb7185",
  "#94a3b8",
];

export const PROJECT_ROLE_PRESET_LABELS: Record<ProjectRolePreset, string> = {
  manager: "Управляющий",
  member: "Участник",
  viewer: "Наблюдатель",
};

export const PROJECT_PERMISSION_LABELS: Record<ProjectPermissionFlag, string> = {
  view_project: "Просмотр проекта",
  edit_tasks: "Редактирование задач",
  manage_board: "Управление доской и настройками",
  manage_fields: "Управление полями",
  manage_automations: "Управление автоматизациями",
  manage_members: "Управление участниками и ролями",
  comment: "Комментарии",
};

export const projectRoleDisplayNameByPreset = (
  roleName: string,
  rolePreset: ProjectRolePreset | null,
): string => {
  if (rolePreset && rolePreset in PROJECT_ROLE_PRESET_LABELS) {
    return PROJECT_ROLE_PRESET_LABELS[rolePreset];
  }
  return roleName;
};

export const projectRoleDisplayName = (
  role: Pick<ProjectRoleDto, "name" | "preset" | "builtin">,
): string =>
  role.builtin && role.preset ? projectRoleDisplayNameByPreset(role.name, role.preset) : role.name;

export type ProjectSettingsSnapshot = Pick<
  ProjectDto,
  "id" | "name" | "prefix" | "description" | "color" | "icon"
>;

export interface ProjectSettingsDraft {
  readonly name: string;
  readonly prefix: string;
  readonly description: string;
  readonly color: string;
  readonly icon: string;
}

export const projectSettingsDraftFromDto = (
  project: ProjectSettingsSnapshot,
): ProjectSettingsDraft => ({
  name: project.name,
  prefix: project.prefix,
  description: project.description ?? "",
  color: project.color ?? "",
  icon: project.icon ?? "",
});

const nullableText = (value: string): string | null => {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
};

export const isProjectSettingsDirty = (
  project: ProjectSettingsSnapshot,
  draft: ProjectSettingsDraft,
): boolean =>
  draft.name.trim() !== project.name ||
  draft.prefix.trim().toUpperCase() !== project.prefix ||
  nullableText(draft.description) !== (project.description ?? null) ||
  nullableText(draft.color) !== (project.color ?? null) ||
  nullableText(draft.icon) !== (project.icon ?? null);

export const shouldSyncProjectDraft = (
  prevProject: ProjectSettingsSnapshot,
  nextProject: ProjectSettingsSnapshot,
  draft: ProjectSettingsDraft,
): boolean => prevProject.id !== nextProject.id || !isProjectSettingsDirty(prevProject, draft);

export const validateAndBuildProjectUpdate = (
  project: ProjectDto,
  draft: ProjectSettingsDraft,
): ValidationResult<UpdateProjectRequest> => {
  const name = validateProjectName(draft.name);
  if (!name.ok) {
    return name;
  }
  const prefix = validateProjectPrefix(draft.prefix);
  if (!prefix.ok) {
    return prefix;
  }
  const description = validateProjectDescription(draft.description);
  if (!description.ok) {
    return description;
  }
  const color = validateProjectColor(draft.color);
  if (!color.ok) {
    return color;
  }
  const icon = validateProjectIcon(draft.icon);
  if (!icon.ok) {
    return icon;
  }
  const patch: UpdateProjectRequest = {};
  if (name.value !== project.name) {
    patch.name = name.value;
  }
  if (prefix.value !== project.prefix) {
    patch.prefix = prefix.value;
  }
  if (description.value !== (project.description ?? null)) {
    patch.description = description.value;
  }
  if (color.value !== (project.color ?? null)) {
    patch.color = color.value;
  }
  if (icon.value !== (project.icon ?? null)) {
    patch.icon = icon.value;
  }
  return { ok: true, value: patch };
};

export const hasProjectUpdateChanges = (patch: UpdateProjectRequest): boolean =>
  Object.keys(patch).length > 0;

export const canManageWorkspaceSettings = (
  workspace: Pick<WorkspaceDto, "kind" | "role">,
): boolean => workspace.kind === "team" && workspace.role === "owner";

// The server allows owners to delete any workspace, so block personal workspaces in the UI.
export const canDeleteWorkspace = (workspace: Pick<WorkspaceDto, "kind" | "role">): boolean =>
  workspace.kind === "team" && workspace.role === "owner";

export const isWorkspaceDeleteConfirmed = (
  workspaceName: string,
  confirmation: string,
): boolean => {
  const expected = workspaceName.trim();
  return expected.length > 0 && confirmation.trim() === expected;
};

export const shouldSyncWorkspaceName = (
  prevWorkspace: Pick<WorkspaceDto, "id" | "name">,
  nextWorkspace: Pick<WorkspaceDto, "id" | "name">,
  draftName: string,
): boolean => prevWorkspace.id !== nextWorkspace.id || draftName.trim() === prevWorkspace.name;

export const validateWorkspaceRename = (
  currentName: string,
  nextName: string,
): ValidationResult<{ readonly changed: boolean; readonly name: string }> => {
  const validated = validateWorkspaceName(nextName);
  if (!validated.ok) {
    return validated;
  }
  return {
    ok: true,
    value: {
      changed: validated.value !== currentName,
      name: validated.value,
    },
  };
};

export type McpTokenStatus = "active" | "revoked" | "expired";

export const MCP_TOKEN_SCOPE_LABELS: Record<McpTokenScope, string> = {
  read: "Только чтение",
  agent: "Агент (чтение и запись)",
};

export const MCP_TOKEN_STATUS_LABELS: Record<McpTokenStatus, string> = {
  active: "Активен",
  revoked: "Отозван",
  expired: "Истёк",
};

export const isMcpUnavailableError = (error: unknown): boolean =>
  error instanceof ApiError && (error.status === 404 || error.status === 503);

export const mcpTokenStatus = (
  token: Pick<McpTokenDto, "revokedAt" | "expiresAt">,
  nowMs: number = Date.now(),
): McpTokenStatus => {
  if (token.revokedAt !== null) {
    return "revoked";
  }
  if (token.expiresAt !== null) {
    const expiresMs = Date.parse(token.expiresAt);
    if (!Number.isNaN(expiresMs) && expiresMs <= nowMs) {
      return "expired";
    }
  }
  return "active";
};

export const mcpEffectiveWriteReason = (settings: McpSettingsDto): string => {
  if (!settings.instanceWriteEnabled) {
    return "Запись отключена администратором сервера.";
  }
  if (!settings.userWriteEnabled) {
    return "Запись отключена в настройках вашего аккаунта.";
  }
  if (settings.effectiveWriteEnabled) {
    return "Запись разрешена только для токенов с режимом «Агент».";
  }
  return "Запись недоступна.";
};

export interface McpTokenDraft {
  readonly label: string;
  readonly scope: McpTokenScope;
  readonly expiresInDays: string;
}

export const buildCreateMcpTokenRequest = (
  draft: McpTokenDraft,
): ValidationResult<CreateMcpTokenRequest> => {
  const label = validateMcpTokenLabel(draft.label);
  if (!label.ok) {
    return label;
  }
  const scope = validateMcpTokenScope(draft.scope);
  if (!scope.ok) {
    return scope;
  }
  const rawDays = draft.expiresInDays.trim();
  const payload: CreateMcpTokenRequest = {
    scope: scope.value,
    ...(label.value.length > 0 ? { label: label.value } : {}),
  };
  if (rawDays.length > 0) {
    if (!/^\d+$/.test(rawDays)) {
      return { ok: false, error: "invalid_expiry" };
    }
    const days = Number(rawDays);
    if (!Number.isSafeInteger(days) || days < 1 || days > MCP_TOKEN_MAX_TTL_DAYS) {
      return { ok: false, error: "invalid_expiry" };
    }
    payload.expiresInDays = days;
  }
  return { ok: true, value: payload };
};
