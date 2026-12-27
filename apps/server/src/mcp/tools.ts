import {
  NOTE_LIST_DEFAULT_LIMIT,
  NOTE_LIST_MAX_LIMIT,
  type McpAttributionDto,
  type McpAuditOutcome,
  type NoteDto,
  type ProjectDto,
  type WorkspaceDto,
} from "@kanset/shared";
import { HttpError } from "../errors";
import { McpError, type AuthenticatedMcpToken, type McpService } from "./service";

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations: {
    readonly readOnlyHint: boolean;
    readonly destructiveHint: boolean;
    readonly idempotentHint: boolean;
    readonly openWorldHint: boolean;
  };
}

export interface McpToolCallResult {
  readonly content: readonly [{ readonly type: "text"; readonly text: string }];
  readonly structuredContent: Record<string, unknown>;
  readonly isError: boolean;
}

const DEFAULT_PAGE_LIMIT = 50;
const MAX_PAGE_LIMIT = 200;

const READ_TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: "list_workspaces",
    description:
      "List team workspaces accessible to the authenticated user within the MCP token scope. Personal encrypted workspaces are never returned.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        limit: { type: "integer", minimum: 1, maximum: MAX_PAGE_LIMIT },
        offset: { type: "integer", minimum: 0 },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "list_projects",
    description:
      "List accessible projects in team workspaces within the MCP token scope with optional workspace filter and pagination.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        workspaceId: { type: "string" },
        includeArchived: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: MAX_PAGE_LIMIT },
        offset: { type: "integer", minimum: 0 },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_project",
    description: "Get details and board columns for a single accessible team project.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId"],
      properties: {
        projectId: { type: "string" },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "list_tasks",
    description:
      "List tasks across accessible team projects within the MCP token scope, honoring user ACL, own_only rules, filters, sorting, and pagination.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        workspaceId: { type: "string" },
        projectId: { type: "string" },
        statusId: { type: "string" },
        priority: { type: "string", enum: ["none", "low", "medium", "high", "urgent"] },
        assigneeId: { type: "string" },
        responsibleId: { type: "string" },
        tagId: { type: "string" },
        parentId: { type: "string" },
        archived: { type: "string", enum: ["active", "archived", "all"] },
        dueFrom: { type: "string" },
        dueTo: { type: "string" },
        search: { type: "string" },
        sortBy: {
          type: "string",
          enum: ["position", "createdAt", "updatedAt", "dueDate", "priority", "title"],
        },
        sortDir: { type: "string", enum: ["asc", "desc"] },
        limit: { type: "integer", minimum: 1, maximum: 500 },
        offset: { type: "integer", minimum: 0 },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_task",
    description:
      "Get a single accessible team task by ID, optionally including comments and activity history.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["taskId"],
      properties: {
        taskId: { type: "string" },
        includeComments: { type: "boolean" },
        includeActivity: { type: "boolean" },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "list_notes",
    description:
      "List notes in accessible team workspaces/projects within the MCP token scope with search, pinned filter, and pagination.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        workspaceId: { type: "string" },
        projectId: { type: "string" },
        search: { type: "string" },
        pinned: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: NOTE_LIST_MAX_LIMIT },
        offset: { type: "integer", minimum: 0 },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_note",
    description: "Get a single accessible team note by ID.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["noteId"],
      properties: {
        noteId: { type: "string" },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

const WRITE_TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: "create_task",
    description:
      "Create a task in an accessible team project. Requires instance opt-in, user opt-in, and an agent-scoped token.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId", "title"],
      properties: {
        projectId: { type: "string" },
        title: { type: "string" },
        description: { type: "string" },
        statusId: { type: "string" },
        priority: { type: "string", enum: ["none", "low", "medium", "high", "urgent"] },
        dueDate: { type: ["string", "null"] },
        dueTime: { type: ["string", "null"] },
        assignees: { type: "array", items: { type: "string" } },
        responsible: { type: ["string", "null"] },
        parentId: { type: ["string", "null"] },
        tags: { type: "array", items: { type: "string" } },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "update_task",
    description:
      "Update fields on an accessible team task. Changes are recorded in task activity history for audit and rollback.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["taskId"],
      properties: {
        taskId: { type: "string" },
        title: { type: "string" },
        description: { type: "string" },
        statusId: { type: "string" },
        priority: { type: "string", enum: ["none", "low", "medium", "high", "urgent"] },
        dueDate: { type: ["string", "null"] },
        dueTime: { type: ["string", "null"] },
        assignees: { type: "array", items: { type: "string" } },
        responsible: { type: ["string", "null"] },
        parentId: { type: ["string", "null"] },
        tags: { type: "array", items: { type: "string" } },
        idempotencyKey: { type: "string" },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "complete_task",
    description: "Mark an accessible team task as completed.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["taskId"],
      properties: {
        taskId: { type: "string" },
        idempotencyKey: { type: "string" },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "uncomplete_task",
    description: "Reopen a completed team task.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["taskId"],
      properties: {
        taskId: { type: "string" },
        idempotencyKey: { type: "string" },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "archive_task",
    description: "Archive (soft-delete) an accessible team task. Reversible via unarchive_task.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["taskId"],
      properties: {
        taskId: { type: "string" },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "unarchive_task",
    description: "Restore an archived team task.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["taskId"],
      properties: {
        taskId: { type: "string" },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "add_comment",
    description: "Add a comment to an accessible team task without triggering outbound emails.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["taskId", "body"],
      properties: {
        taskId: { type: "string" },
        body: { type: "string" },
        mentions: { type: "array", items: { type: "string" } },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
];

const READ_TOOL_NAMES = new Set(READ_TOOL_DEFINITIONS.map((tool) => tool.name));
const WRITE_TOOL_NAMES = new Set(WRITE_TOOL_DEFINITIONS.map((tool) => tool.name));

export const isKnownMcpTool = (name: string): boolean =>
  READ_TOOL_NAMES.has(name) || WRITE_TOOL_NAMES.has(name);

export const isWriteMcpTool = (name: string): boolean => WRITE_TOOL_NAMES.has(name);

export const listMcpToolsForToken = (token: AuthenticatedMcpToken): readonly McpToolDefinition[] =>
  token.effectiveWriteEnabled
    ? [...READ_TOOL_DEFINITIONS, ...WRITE_TOOL_DEFINITIONS]
    : [...READ_TOOL_DEFINITIONS];

const requireStringId = (value: unknown): string => {
  if (typeof value !== "string") {
    throw new McpError("invalid_input", 400);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 128) {
    throw new McpError("invalid_input", 400);
  }
  return trimmed;
};

const optionalStringId = (value: unknown): string | undefined => {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  return requireStringId(value);
};

const parseOptionalBoolean = (value: unknown, fallback: boolean): boolean => {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value !== "boolean") {
    throw new McpError("invalid_input", 400);
  }
  return value;
};

const parsePageInt = (value: unknown, fallback: number, min: number, max: number): number => {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new McpError("invalid_input", 400);
  }
  return value;
};

const makeToolResult = (payload: Record<string, unknown>, isError = false): McpToolCallResult => ({
  content: [{ type: "text", text: JSON.stringify(payload) }],
  structuredContent: payload,
  isError,
});

const attributionForToken = (token: AuthenticatedMcpToken): McpAttributionDto => ({
  userId: token.userId,
  tokenId: token.id,
  tokenLabel: token.label,
});

const outcomeForError = (error: HttpError): McpAuditOutcome => {
  if (error.status === 429) {
    return "rate_limited";
  }
  if (
    error.status === 403 ||
    error.code === "scope_forbidden" ||
    error.code === "write_disabled" ||
    error.code === "workspace_not_team" ||
    error.code === "forbidden"
  ) {
    return "denied";
  }
  return "error";
};

const checkTokenWorkspaceScope = (token: AuthenticatedMcpToken, workspaceId: string): void => {
  if (token.workspaceIds !== null && !token.workspaceIds.includes(workspaceId)) {
    throw new McpError("scope_forbidden", 403);
  }
};

const checkTokenProjectScope = (
  token: AuthenticatedMcpToken,
  workspaceId: string,
  projectId: string,
): void => {
  checkTokenWorkspaceScope(token, workspaceId);
  if (token.projectIds !== null && !token.projectIds.includes(projectId)) {
    throw new McpError("scope_forbidden", 403);
  }
};

const assertTeamWorkspaceAccess = (
  service: McpService,
  token: AuthenticatedMcpToken,
  workspaceId: string,
): WorkspaceDto => {
  const membership = service.db
    .prepare(
      "SELECT w.id, w.kind FROM workspaces w " +
        "JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = ? " +
        "WHERE w.id = ?",
    )
    .get(token.userId, workspaceId) as { id: string; kind: string } | undefined;
  if (!membership) {
    throw new McpError("workspace_not_found", 404);
  }
  if (membership.kind !== "team") {
    throw new McpError("workspace_not_team", 400);
  }
  checkTokenWorkspaceScope(token, workspaceId);
  return service.workspaceService.getWorkspace(token.userId, workspaceId);
};

const assertTeamProjectAccess = (
  service: McpService,
  token: AuthenticatedMcpToken,
  projectId: string,
): ProjectDto => {
  // ProjectService.getProject enforces user workspace membership & project view_project ACL
  // and returns project_not_found (404) for unauthorized/missing projects.
  const project = service.projectService.getProject(token.userId, projectId);
  const workspace = service.db
    .prepare("SELECT kind FROM workspaces WHERE id = ?")
    .get(project.workspaceId) as { kind: string } | undefined;
  if (!workspace || workspace.kind !== "team") {
    throw new McpError("workspace_not_team", 400);
  }
  checkTokenProjectScope(token, project.workspaceId, project.id);
  return project;
};

const resolveVisibleTeamWorkspaces = (
  service: McpService,
  token: AuthenticatedMcpToken,
): WorkspaceDto[] => {
  let workspaces = service.workspaceService
    .listWorkspaces(token.userId)
    .filter((ws) => ws.kind === "team");
  if (token.workspaceIds !== null) {
    const allowed = new Set(token.workspaceIds);
    workspaces = workspaces.filter((ws) => allowed.has(ws.id));
  }
  if (token.projectIds !== null) {
    const allowedProjectSet = new Set(token.projectIds);
    const matchingWorkspaceIds = new Set<string>();
    for (const ws of workspaces) {
      const projects = service.projectService.listProjects(token.userId, ws.id);
      if (projects.some((project) => allowedProjectSet.has(project.id))) {
        matchingWorkspaceIds.add(ws.id);
      }
    }
    workspaces = workspaces.filter((ws) => matchingWorkspaceIds.has(ws.id));
  }
  return workspaces;
};

const resolveVisibleTeamProjects = (
  service: McpService,
  token: AuthenticatedMcpToken,
  workspaceId: string | undefined,
  includeArchived: boolean,
): ProjectDto[] => {
  let projects: ProjectDto[] = [];
  if (workspaceId !== undefined) {
    assertTeamWorkspaceAccess(service, token, workspaceId);
    projects = service.projectService.listProjects(token.userId, workspaceId);
  } else {
    const workspaces = resolveVisibleTeamWorkspaces(service, token);
    for (const ws of workspaces) {
      projects.push(...service.projectService.listProjects(token.userId, ws.id));
    }
  }
  if (token.projectIds !== null) {
    const allowed = new Set(token.projectIds);
    projects = projects.filter((project) => allowed.has(project.id));
  }
  if (!includeArchived) {
    projects = projects.filter((project) => project.archivedAt === null);
  }
  return projects;
};

const collectAllWorkspaceNotes = (
  service: McpService,
  userId: string,
  workspaceId: string,
  filters: { readonly search?: unknown; readonly pinned?: unknown },
): NoteDto[] => {
  const results: NoteDto[] = [];
  let offset = 0;
  for (;;) {
    const page = service.notesService.listWorkspaceNotes(userId, workspaceId, {
      search: filters.search,
      pinned: filters.pinned,
      limit: NOTE_LIST_MAX_LIMIT,
      offset,
    });
    results.push(...page.notes);
    offset += page.notes.length;
    if (offset >= page.total || page.notes.length === 0) {
      break;
    }
  }
  return results;
};

const collectAllProjectNotes = (
  service: McpService,
  userId: string,
  projectId: string,
  filters: { readonly search?: unknown; readonly pinned?: unknown },
): NoteDto[] => {
  const results: NoteDto[] = [];
  let offset = 0;
  for (;;) {
    const page = service.notesService.listProjectNotes(userId, projectId, {
      search: filters.search,
      pinned: filters.pinned,
      limit: NOTE_LIST_MAX_LIMIT,
      offset,
    });
    results.push(...page.notes);
    offset += page.notes.length;
    if (offset >= page.total || page.notes.length === 0) {
      break;
    }
  }
  return results;
};

const sortNotes = (notes: readonly NoteDto[]): NoteDto[] =>
  [...notes].sort((left, right) => {
    if (left.pinned !== right.pinned) {
      return left.pinned ? -1 : 1;
    }
    if (left.updatedAt !== right.updatedAt) {
      return left.updatedAt > right.updatedAt ? -1 : 1;
    }
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });

const resolveTaskWorkspaceId = (service: McpService, projectId: string): string => {
  const row = service.db
    .prepare("SELECT workspace_id FROM projects WHERE id = ?")
    .get(projectId) as { workspace_id: string } | undefined;
  if (!row) {
    throw new McpError("project_not_found", 404);
  }
  return row.workspace_id;
};

const assertTaskInTokenScope = (
  service: McpService,
  token: AuthenticatedMcpToken,
  taskId: string,
): { workspaceId: string; projectId: string } => {
  // TaskService.getTask validates existence, team workspace (rejects personal with
  // workspace_not_team), project view ACL, and own_only before we reveal scope errors.
  const task = service.taskService.getTask(token.userId, taskId);
  const workspaceId = resolveTaskWorkspaceId(service, task.projectId);
  checkTokenProjectScope(token, workspaceId, task.projectId);
  return { workspaceId, projectId: task.projectId };
};

export const executeMcpTool = (
  service: McpService,
  token: AuthenticatedMcpToken,
  name: string,
  args: Record<string, unknown>,
): McpToolCallResult => {
  const action = `tool:${name}`;
  let auditTargetType: string | null = null;
  let auditTargetId: string | null = null;
  let auditWorkspaceId: string | null = null;
  let auditProjectId: string | null = null;
  let auditMetadata: Record<string, unknown> = {};

  try {
    switch (name) {
      case "list_workspaces": {
        const limit = parsePageInt(args.limit, DEFAULT_PAGE_LIMIT, 1, MAX_PAGE_LIMIT);
        const offset = parsePageInt(args.offset, 0, 0, Number.MAX_SAFE_INTEGER);
        const all = resolveVisibleTeamWorkspaces(service, token);
        const page = all.slice(offset, offset + limit);
        service.recordAuditEvent({
          userId: token.userId,
          tokenId: token.id,
          action,
          targetType: "workspace",
          outcome: "allowed",
          metadata: { count: page.length, total: all.length, limit, offset },
        });
        return makeToolResult({ workspaces: page, total: all.length, limit, offset });
      }

      case "list_projects": {
        const workspaceId = optionalStringId(args.workspaceId);
        const includeArchived = parseOptionalBoolean(args.includeArchived, false);
        const limit = parsePageInt(args.limit, DEFAULT_PAGE_LIMIT, 1, MAX_PAGE_LIMIT);
        const offset = parsePageInt(args.offset, 0, 0, Number.MAX_SAFE_INTEGER);
        auditTargetType = "project";
        auditWorkspaceId = workspaceId ?? null;
        const all = resolveVisibleTeamProjects(service, token, workspaceId, includeArchived);
        const page = all.slice(offset, offset + limit);
        service.recordAuditEvent({
          userId: token.userId,
          tokenId: token.id,
          action,
          targetType: "project",
          workspaceId: workspaceId ?? null,
          outcome: "allowed",
          metadata: { count: page.length, total: all.length, includeArchived, limit, offset },
        });
        return makeToolResult({ projects: page, total: all.length, limit, offset });
      }

      case "get_project": {
        const projectId = requireStringId(args.projectId);
        auditTargetType = "project";
        auditTargetId = projectId;
        const project = assertTeamProjectAccess(service, token, projectId);
        auditWorkspaceId = project.workspaceId;
        auditProjectId = project.id;
        const columns = service.taskService.listColumns(token.userId, project.id);
        service.recordAuditEvent({
          userId: token.userId,
          tokenId: token.id,
          action,
          targetType: "project",
          targetId: project.id,
          workspaceId: project.workspaceId,
          projectId: project.id,
          outcome: "allowed",
        });
        return makeToolResult({ project, columns });
      }

      case "list_tasks": {
        const workspaceId = optionalStringId(args.workspaceId);
        const projectId = optionalStringId(args.projectId);
        auditTargetType = "task";
        auditWorkspaceId = workspaceId ?? null;
        auditProjectId = projectId ?? null;

        const filterInput = {
          statusId: args.statusId,
          priority: args.priority,
          assigneeId: args.assigneeId,
          responsibleId: args.responsibleId,
          tagId: args.tagId,
          parentId: args.parentId,
          archived: args.archived,
          dueFrom: args.dueFrom,
          dueTo: args.dueTo,
          search: args.search,
          sortBy: args.sortBy,
          sortDir: args.sortDir,
          limit: args.limit,
          offset: args.offset,
        };

        let response;
        if (projectId !== undefined) {
          const project = assertTeamProjectAccess(service, token, projectId);
          if (workspaceId !== undefined && project.workspaceId !== workspaceId) {
            throw new McpError("project_not_found", 404);
          }
          auditWorkspaceId = project.workspaceId;
          auditProjectId = project.id;
          response = service.taskService.listTasks(token.userId, project.id, filterInput);
        } else {
          const projects = resolveVisibleTeamProjects(service, token, workspaceId, false);
          const projectIds = projects.map((project) => project.id);
          response = service.taskService.listTasksInProjects(token.userId, projectIds, filterInput);
        }

        service.recordAuditEvent({
          userId: token.userId,
          tokenId: token.id,
          action,
          targetType: "task",
          workspaceId: auditWorkspaceId,
          projectId: auditProjectId,
          outcome: "allowed",
          metadata: {
            count: response.tasks.length,
            total: response.total,
            limit: response.limit,
            offset: response.offset,
          },
        });
        return makeToolResult({
          tasks: response.tasks,
          total: response.total,
          limit: response.limit,
          offset: response.offset,
        });
      }

      case "get_task": {
        const taskId = requireStringId(args.taskId);
        const includeComments = parseOptionalBoolean(args.includeComments, false);
        const includeActivity = parseOptionalBoolean(args.includeActivity, false);
        auditTargetType = "task";
        auditTargetId = taskId;

        const scope = assertTaskInTokenScope(service, token, taskId);
        auditWorkspaceId = scope.workspaceId;
        auditProjectId = scope.projectId;

        const task = service.taskService.getTask(token.userId, taskId);
        const payload: Record<string, unknown> = { task };
        if (includeComments) {
          payload.comments = service.taskService.listComments(token.userId, taskId);
        }
        if (includeActivity) {
          payload.activity = service.taskService.listTaskActivity(token.userId, taskId);
        }

        service.recordAuditEvent({
          userId: token.userId,
          tokenId: token.id,
          action,
          targetType: "task",
          targetId: task.id,
          workspaceId: scope.workspaceId,
          projectId: scope.projectId,
          outcome: "allowed",
          metadata: { includeComments, includeActivity },
        });
        return makeToolResult(payload);
      }

      case "list_notes": {
        const workspaceId = optionalStringId(args.workspaceId);
        const projectId = optionalStringId(args.projectId);
        const limit = parsePageInt(args.limit, NOTE_LIST_DEFAULT_LIMIT, 1, NOTE_LIST_MAX_LIMIT);
        const offset = parsePageInt(args.offset, 0, 0, Number.MAX_SAFE_INTEGER);
        auditTargetType = "note";
        auditWorkspaceId = workspaceId ?? null;
        auditProjectId = projectId ?? null;

        let result: { notes: NoteDto[]; total: number; limit: number; offset: number };
        if (projectId !== undefined) {
          const project = assertTeamProjectAccess(service, token, projectId);
          if (workspaceId !== undefined && project.workspaceId !== workspaceId) {
            throw new McpError("project_not_found", 404);
          }
          auditWorkspaceId = project.workspaceId;
          auditProjectId = project.id;
          result = service.notesService.listProjectNotes(token.userId, project.id, {
            search: args.search,
            pinned: args.pinned,
            limit,
            offset,
          });
        } else if (token.projectIds !== null) {
          // Project-scoped tokens must never see standalone workspace notes or notes in other projects.
          const projects = resolveVisibleTeamProjects(service, token, workspaceId, false);
          const all: NoteDto[] = [];
          for (const project of projects) {
            all.push(
              ...collectAllProjectNotes(service, token.userId, project.id, {
                search: args.search,
                pinned: args.pinned,
              }),
            );
          }
          const sorted = sortNotes(all);
          result = {
            notes: sorted.slice(offset, offset + limit),
            total: sorted.length,
            limit,
            offset,
          };
        } else if (workspaceId !== undefined) {
          assertTeamWorkspaceAccess(service, token, workspaceId);
          result = service.notesService.listWorkspaceNotes(token.userId, workspaceId, {
            search: args.search,
            pinned: args.pinned,
            limit,
            offset,
          });
        } else {
          const workspaces = resolveVisibleTeamWorkspaces(service, token);
          const all: NoteDto[] = [];
          for (const ws of workspaces) {
            all.push(
              ...collectAllWorkspaceNotes(service, token.userId, ws.id, {
                search: args.search,
                pinned: args.pinned,
              }),
            );
          }
          const sorted = sortNotes(all);
          result = {
            notes: sorted.slice(offset, offset + limit),
            total: sorted.length,
            limit,
            offset,
          };
        }

        service.recordAuditEvent({
          userId: token.userId,
          tokenId: token.id,
          action,
          targetType: "note",
          workspaceId: auditWorkspaceId,
          projectId: auditProjectId,
          outcome: "allowed",
          metadata: {
            count: result.notes.length,
            total: result.total,
            limit: result.limit,
            offset: result.offset,
          },
        });
        return makeToolResult({
          notes: result.notes,
          total: result.total,
          limit: result.limit,
          offset: result.offset,
        });
      }

      case "get_note": {
        const noteId = requireStringId(args.noteId);
        auditTargetType = "note";
        auditTargetId = noteId;

        const note = service.notesService.getNote(token.userId, noteId);
        auditWorkspaceId = note.workspaceId;
        auditProjectId = note.projectId;
        checkTokenWorkspaceScope(token, note.workspaceId);
        if (
          token.projectIds !== null &&
          (note.projectId === null || !token.projectIds.includes(note.projectId))
        ) {
          throw new McpError("scope_forbidden", 403);
        }

        service.recordAuditEvent({
          userId: token.userId,
          tokenId: token.id,
          action,
          targetType: "note",
          targetId: note.id,
          workspaceId: note.workspaceId,
          projectId: note.projectId,
          outcome: "allowed",
        });
        return makeToolResult({ note });
      }

      case "create_task": {
        const projectId = requireStringId(args.projectId);
        auditTargetType = "task";
        auditProjectId = projectId;
        const project = assertTeamProjectAccess(service, token, projectId);
        auditWorkspaceId = project.workspaceId;
        auditProjectId = project.id;

        const task = service.taskService.createTask(token.userId, project.id, {
          title: args.title,
          description: args.description,
          status: args.statusId,
          priority: args.priority,
          dueDate: args.dueDate,
          dueTime: args.dueTime,
          assignees: args.assignees,
          responsible: args.responsible,
          parentId: args.parentId,
          tags: args.tags,
        });

        service.recordAuditEvent({
          userId: token.userId,
          tokenId: token.id,
          action,
          targetType: "task",
          targetId: task.id,
          workspaceId: project.workspaceId,
          projectId: project.id,
          outcome: "allowed",
          metadata: { humanId: task.humanId },
        });
        return makeToolResult({ task, attribution: attributionForToken(token) });
      }

      case "update_task": {
        const taskId = requireStringId(args.taskId);
        auditTargetType = "task";
        auditTargetId = taskId;
        const scope = assertTaskInTokenScope(service, token, taskId);
        auditWorkspaceId = scope.workspaceId;
        auditProjectId = scope.projectId;

        const changedFields: string[] = [];
        for (const field of [
          "title",
          "description",
          "statusId",
          "priority",
          "dueDate",
          "dueTime",
          "assignees",
          "responsible",
          "parentId",
          "tags",
        ]) {
          if (args[field] !== undefined) {
            changedFields.push(field);
          }
        }
        auditMetadata = { changedFields };

        const task = service.taskService.updateTask(
          token.userId,
          taskId,
          {
            title: args.title,
            description: args.description,
            status: args.statusId,
            priority: args.priority,
            dueDate: args.dueDate,
            dueTime: args.dueTime,
            assignees: args.assignees,
            responsible: args.responsible,
            parentId: args.parentId,
            tags: args.tags,
          },
          args.idempotencyKey !== undefined ? { idempotencyKey: args.idempotencyKey } : undefined,
        );

        service.recordAuditEvent({
          userId: token.userId,
          tokenId: token.id,
          action,
          targetType: "task",
          targetId: task.id,
          workspaceId: scope.workspaceId,
          projectId: scope.projectId,
          outcome: "allowed",
          metadata: { humanId: task.humanId, changedFields },
        });
        return makeToolResult({ task, attribution: attributionForToken(token) });
      }

      case "complete_task": {
        const taskId = requireStringId(args.taskId);
        auditTargetType = "task";
        auditTargetId = taskId;
        const scope = assertTaskInTokenScope(service, token, taskId);
        auditWorkspaceId = scope.workspaceId;
        auditProjectId = scope.projectId;

        const task = service.taskService.completeTask(
          token.userId,
          taskId,
          args.idempotencyKey !== undefined ? { idempotencyKey: args.idempotencyKey } : undefined,
        );
        service.recordAuditEvent({
          userId: token.userId,
          tokenId: token.id,
          action,
          targetType: "task",
          targetId: task.id,
          workspaceId: scope.workspaceId,
          projectId: scope.projectId,
          outcome: "allowed",
          metadata: { humanId: task.humanId },
        });
        return makeToolResult({ task, attribution: attributionForToken(token) });
      }

      case "uncomplete_task": {
        const taskId = requireStringId(args.taskId);
        auditTargetType = "task";
        auditTargetId = taskId;
        const scope = assertTaskInTokenScope(service, token, taskId);
        auditWorkspaceId = scope.workspaceId;
        auditProjectId = scope.projectId;

        const task = service.taskService.uncompleteTask(
          token.userId,
          taskId,
          args.idempotencyKey !== undefined ? { idempotencyKey: args.idempotencyKey } : undefined,
        );
        service.recordAuditEvent({
          userId: token.userId,
          tokenId: token.id,
          action,
          targetType: "task",
          targetId: task.id,
          workspaceId: scope.workspaceId,
          projectId: scope.projectId,
          outcome: "allowed",
          metadata: { humanId: task.humanId },
        });
        return makeToolResult({ task, attribution: attributionForToken(token) });
      }

      case "archive_task": {
        const taskId = requireStringId(args.taskId);
        auditTargetType = "task";
        auditTargetId = taskId;
        const scope = assertTaskInTokenScope(service, token, taskId);
        auditWorkspaceId = scope.workspaceId;
        auditProjectId = scope.projectId;

        const task = service.taskService.archiveTask(token.userId, taskId);
        service.recordAuditEvent({
          userId: token.userId,
          tokenId: token.id,
          action,
          targetType: "task",
          targetId: task.id,
          workspaceId: scope.workspaceId,
          projectId: scope.projectId,
          outcome: "allowed",
          metadata: { humanId: task.humanId },
        });
        return makeToolResult({ task, attribution: attributionForToken(token) });
      }

      case "unarchive_task": {
        const taskId = requireStringId(args.taskId);
        auditTargetType = "task";
        auditTargetId = taskId;
        const scope = assertTaskInTokenScope(service, token, taskId);
        auditWorkspaceId = scope.workspaceId;
        auditProjectId = scope.projectId;

        const task = service.taskService.unarchiveTask(token.userId, taskId);
        service.recordAuditEvent({
          userId: token.userId,
          tokenId: token.id,
          action,
          targetType: "task",
          targetId: task.id,
          workspaceId: scope.workspaceId,
          projectId: scope.projectId,
          outcome: "allowed",
          metadata: { humanId: task.humanId },
        });
        return makeToolResult({ task, attribution: attributionForToken(token) });
      }

      case "add_comment": {
        const taskId = requireStringId(args.taskId);
        auditTargetType = "comment";
        auditTargetId = taskId;
        const scope = assertTaskInTokenScope(service, token, taskId);
        auditWorkspaceId = scope.workspaceId;
        auditProjectId = scope.projectId;

        const comment = service.taskService.createComment(token.userId, taskId, {
          body: args.body,
          mentions: args.mentions,
        });
        service.recordAuditEvent({
          userId: token.userId,
          tokenId: token.id,
          action,
          targetType: "comment",
          targetId: comment.id,
          workspaceId: scope.workspaceId,
          projectId: scope.projectId,
          outcome: "allowed",
          metadata: { taskId },
        });
        return makeToolResult({ comment, attribution: attributionForToken(token) });
      }

      default:
        throw new McpError("invalid_input", 400);
    }
  } catch (error) {
    if (error instanceof HttpError) {
      const suppressIds = error.code === "workspace_not_team" || error.code.endsWith("_not_found");
      service.recordAuditEvent({
        userId: token.userId,
        tokenId: token.id,
        action,
        targetType: auditTargetType,
        targetId: suppressIds ? null : auditTargetId,
        workspaceId: suppressIds ? null : auditWorkspaceId,
        projectId: suppressIds ? null : auditProjectId,
        outcome: outcomeForError(error),
        errorCode: error.code,
        metadata: auditMetadata,
      });
      return makeToolResult({ error: error.code }, true);
    }
    service.recordAuditEvent({
      userId: token.userId,
      tokenId: token.id,
      action,
      targetType: auditTargetType,
      targetId: auditTargetId,
      workspaceId: auditWorkspaceId,
      projectId: auditProjectId,
      outcome: "error",
      errorCode: "internal_error",
    });
    return makeToolResult({ error: "internal_error" }, true);
  }
};
