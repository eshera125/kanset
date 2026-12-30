import type {
  AcceptInviteResponse,
  AddProjectMemberRequest,
  AddWorkspaceMemberRequest,
  CreateInviteResponse,
  CreateMcpTokenRequest,
  CreateMcpTokenResponse,
  CreateWorkspaceInviteRequest,
  ActivityEventDto,
  ArchiveDoneColumnResult,
  ArchiveDoneColumnSource,
  AuthResponse,
  AutomationRunListResponse,
  BoardAutomationSettingsDto,
  BoardAutomationSettingsInput,
  BoardAutomationSettingsResponse,
  BoardDto,
  BoardMoveRequest,
  CalendarEventsResponse,
  CalendarFeedTokenDto,
  ChangePasswordRequest,
  CalendarFeedTokenListResponse,
  CalendarSubscriptionDto,
  CalendarSubscriptionListResponse,
  CalendarSubscriptionRefreshResponse,
  CalendarSubscriptionResponse,
  ChecklistDto,
  ChecklistItem,
  ColumnDto,
  ColumnListResponse,
  ColumnResponse,
  CommentDto,
  CommentListResponse,
  CreateChecklistItemRequest,
  CreateChecklistRequest,
  CreateColumnRequest,
  CreateCommentRequest,
  CreateFieldRequest,
  CreateCalendarFeedTokenRequest,
  CreateCalendarFeedTokenResponse,
  CreateCalendarSubscriptionRequest,
  CreateNoteRequest,
  CreatePlaceRequest,
  CreateProjectRequest,
  CreateProjectRoleRequest,
  CreateSavedViewRequest,
  CreateTaskMirrorRequest,
  CreateTaskRequest,
  CreateWorkspaceRequest,
  DuplicateFieldRequest,
  FieldDefinitionDto,
  FieldDefinitionListResponse,
  FieldDefinitionResponse,
  GeocodeResultDto,
  GeocodeReverseResponse,
  GeocodeSearchResponse,
  GroupDto,
  GroupListResponse,
  InvitePreviewResponse,
  LoginRequest,
  MapsConfigDto,
  MapsConfigResponse,
  McpSettingsDto,
  McpSettingsResponse,
  McpTokenDto,
  McpTokenListResponse,
  MeResponse,
  NoteDto,
  NoteLinkDto,
  NoteLinksResponse,
  NoteListResponse,
  NoteResponse,
  NotificationDto,
  NotificationEditRequest,
  NotificationListResponse,
  NotificationPreferencesDto,
  NotificationPreferencesResponse,
  NotificationReadAllResponse,
  NotificationResponse,
  OnDropRuleDto,
  OnDropRuleInput,
  OnDropRuleListResponse,
  OnDropRulePatch,
  OnDropRuleResponse,
  PlaceDto,
  PlaceListResponse,
  PlaceResponse,
  PlaceTasksResponse,
  ProjectDto,
  ProjectFieldSettingDto,
  ProjectFieldSettingsRequest,
  ProjectFieldSettingsResponse,
  ProjectListResponse,
  ProjectMemberDto,
  ProjectMemberResponse,
  ProjectMembersResponse,
  ProjectPermissionsDto,
  ProjectPermissionsResponse,
  ProjectResponse,
  ProjectRoleDto,
  ProjectRoleListResponse,
  ProjectRoleResponse,
  ProjectWallpaperResponse,
  RegisterRequest,
  ReorderColumnsRequest,
  RevokeCalendarFeedTokenResponse,
  RevokeMcpTokenResponse,
  SavedViewDto,
  SavedViewListResponse,
  SavedViewResponse,
  SavedViewTasksResponse,
  TagDto,
  TagListResponse,
  TaskActivityResponse,
  TaskCoverResponse,
  TaskDto,
  TaskFieldValuesDto,
  TaskFieldValuesRequest,
  TaskListResponse,
  TaskResponse,
  TransferRuleDto,
  TransferRuleInput,
  TransferRuleListResponse,
  TransferRulePatch,
  TransferRuleResponse,
  UpdateCalendarSubscriptionRequest,
  UpdateChecklistItemRequest,
  UpdateColumnRequest,
  UpdateFieldRequest,
  UpdateMcpSettingsRequest,
  UpdateNoteRequest,
  UpdateNotificationPreferencesRequest,
  UpdatePlaceRequest,
  UpdateProfileRequest,
  UpdateProjectMemberRequest,
  UpdateProjectRequest,
  UpdateProjectRoleRequest,
  UpdateSavedViewRequest,
  UpdateTaskRequest,
  UpdateWorkspaceMemberRoleRequest,
  UpdateWorkspaceRequest,
  UserDto,
  UserWallpaperResponse,
  WorkspaceAccessMatrixResponse,
  WorkspaceDto,
  WorkspaceListResponse,
  WorkspaceInviteDto,
  WorkspaceInviteResponse,
  WorkspaceInvitesResponse,
  WorkspaceMemberDto,
  WorkspaceMemberResponse,
  WorkspaceMembersResponse,
  WorkspaceResponse,
  WorkspaceSummaryBoardDto,
  WorkspaceSummaryBoardResponse,
  WorkspaceWallpaperResponse,
} from "@kanset/shared";
import {
  projectWallpaperUrl,
  taskCoverUrl,
  userWallpaperUrl,
  workspaceWallpaperUrl,
} from "@kanset/shared";
import { ApiError } from "./lib/errors";

interface RequestOptions {
  readonly method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  readonly body?: unknown;
  readonly query?: URLSearchParams;
  readonly signal?: AbortSignal;
}

const parseResponse = async <T>(response: Response): Promise<T> => {
  if (!response.ok) {
    let code = `http_${response.status}`;
    try {
      const payload: unknown = await response.json();
      if (payload !== null && typeof payload === "object" && "error" in payload) {
        const errorValue = (payload as { error?: unknown }).error;
        if (typeof errorValue === "string" && errorValue.length > 0) {
          code = errorValue;
        }
      }
    } catch {
      // keep the fallback code
    }
    throw new ApiError(response.status, code);
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return (await response.json()) as T;
};

const request = async <T>(path: string, options: RequestOptions = {}): Promise<T> => {
  const query = options.query?.toString();
  const url = query ? `${path}?${query}` : path;
  const headers: Record<string, string> = { accept: "application/json" };
  const init: RequestInit = {
    method: options.method ?? "GET",
    credentials: "include",
    headers,
    ...(options.signal ? { signal: options.signal } : {}),
  };
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (caught) {
    if (options.signal?.aborted) {
      throw caught;
    }
    throw new ApiError(0, "network_error");
  }
  return parseResponse<T>(response);
};

const uploadBinary = async <T>(
  path: string,
  blob: Blob,
  contentType: string,
  method: "POST" | "PUT" = "POST",
): Promise<T> => {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "include",
      headers: { accept: "application/json", "content-type": contentType },
      body: blob,
    });
  } catch {
    throw new ApiError(0, "network_error");
  }
  return parseResponse<T>(response);
};

const segment = (value: string): string => encodeURIComponent(value);

const calendarWorkspaceQuery = (workspaceId?: string): URLSearchParams | undefined =>
  workspaceId ? new URLSearchParams({ workspaceId }) : undefined;

const ok = <T>(path: string, body: unknown): Promise<T> =>
  request<T>(path, { method: "POST", body });

const patch = <T>(path: string, body: unknown): Promise<T> =>
  request<T>(path, { method: "PATCH", body });

const put = <T>(path: string, body: unknown): Promise<T> =>
  request<T>(path, { method: "PUT", body });

const remove = <T>(path: string): Promise<T> => request<T>(path, { method: "DELETE" });

export const api = {
  authMe: (): Promise<UserDto> => request<MeResponse>("/api/auth/me").then((res) => res.user),
  register: (input: RegisterRequest): Promise<AuthResponse> =>
    ok<AuthResponse>("/api/auth/register", input),
  login: (input: LoginRequest): Promise<AuthResponse> => ok<AuthResponse>("/api/auth/login", input),
  logout: (): Promise<void> =>
    request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }).then(() => undefined),
  updateProfile: (input: UpdateProfileRequest): Promise<UserDto> =>
    patch<MeResponse>("/api/auth/profile", input).then((res) => res.user),
  changePassword: (input: ChangePasswordRequest): Promise<void> =>
    patch<{ ok: boolean }>("/api/auth/password", input).then(() => undefined),
  uploadUserWallpaper: (file: Blob, mime?: string): Promise<UserWallpaperResponse> =>
    uploadBinary<UserWallpaperResponse>(
      "/api/auth/wallpaper",
      file,
      mime ?? (file.type || "application/octet-stream"),
      "PUT",
    ),
  deleteUserWallpaper: (): Promise<UserDto> =>
    remove<MeResponse>("/api/auth/wallpaper").then((res) => res.user),
  userWallpaperUrl: (version?: string | null): string => userWallpaperUrl(version),

  listWorkspaces: (): Promise<WorkspaceDto[]> =>
    request<WorkspaceListResponse>("/api/workspaces").then((res) => res.workspaces),
  createWorkspace: (input: CreateWorkspaceRequest): Promise<WorkspaceDto> =>
    ok<WorkspaceResponse>("/api/workspaces", input).then((res) => res.workspace),
  updateWorkspace: (workspaceId: string, input: UpdateWorkspaceRequest): Promise<WorkspaceDto> =>
    patch<WorkspaceResponse>(`/api/workspaces/${segment(workspaceId)}`, input).then(
      (res) => res.workspace,
    ),
  deleteWorkspace: (workspaceId: string): Promise<void> =>
    remove<{ ok: boolean }>(`/api/workspaces/${segment(workspaceId)}`).then(() => undefined),
  uploadWorkspaceWallpaper: (
    workspaceId: string,
    file: Blob,
    mime?: string,
  ): Promise<WorkspaceWallpaperResponse> =>
    uploadBinary<WorkspaceWallpaperResponse>(
      `/api/workspaces/${segment(workspaceId)}/wallpaper`,
      file,
      mime ?? (file.type || "application/octet-stream"),
    ),
  deleteWorkspaceWallpaper: (workspaceId: string): Promise<WorkspaceDto> =>
    remove<{ workspace: WorkspaceDto }>(`/api/workspaces/${segment(workspaceId)}/wallpaper`).then(
      (res) => res.workspace,
    ),
  workspaceWallpaperUrl: (workspaceId: string, version?: string | null): string =>
    workspaceWallpaperUrl(workspaceId, version),
  listGroups: (workspaceId: string): Promise<GroupDto[]> =>
    request<GroupListResponse>(`/api/workspaces/${segment(workspaceId)}/groups`).then(
      (res) => res.groups,
    ),
  getAccessMatrix: (workspaceId: string): Promise<WorkspaceAccessMatrixResponse> =>
    request<WorkspaceAccessMatrixResponse>(`/api/workspaces/${segment(workspaceId)}/access-matrix`),
  listWorkspaceMembers: (workspaceId: string): Promise<WorkspaceMemberDto[]> =>
    request<WorkspaceMembersResponse>(`/api/workspaces/${segment(workspaceId)}/members`).then(
      (res) => res.members,
    ),
  addWorkspaceMember: (
    workspaceId: string,
    input: AddWorkspaceMemberRequest,
  ): Promise<WorkspaceMemberDto> =>
    ok<WorkspaceMemberResponse>(`/api/workspaces/${segment(workspaceId)}/members`, input).then(
      (res) => res.member,
    ),
  updateWorkspaceMember: (
    workspaceId: string,
    userId: string,
    input: UpdateWorkspaceMemberRoleRequest,
  ): Promise<WorkspaceMemberDto> =>
    patch<WorkspaceMemberResponse>(
      `/api/workspaces/${segment(workspaceId)}/members/${segment(userId)}`,
      input,
    ).then((res) => res.member),
  removeWorkspaceMember: (workspaceId: string, userId: string): Promise<void> =>
    remove<{ ok: boolean }>(
      `/api/workspaces/${segment(workspaceId)}/members/${segment(userId)}`,
    ).then(() => undefined),
  listWorkspaceInvites: (workspaceId: string): Promise<WorkspaceInviteDto[]> =>
    request<WorkspaceInvitesResponse>(`/api/workspaces/${segment(workspaceId)}/invites`).then(
      (res) => res.invites,
    ),
  createWorkspaceInvite: (
    workspaceId: string,
    input: CreateWorkspaceInviteRequest,
  ): Promise<CreateInviteResponse> =>
    ok<CreateInviteResponse>(`/api/workspaces/${segment(workspaceId)}/invites`, input),
  revokeWorkspaceInvite: (workspaceId: string, inviteId: string): Promise<WorkspaceInviteDto> =>
    remove<WorkspaceInviteResponse>(
      `/api/workspaces/${segment(workspaceId)}/invites/${segment(inviteId)}`,
    ).then((res) => res.invite),
  previewInvite: (token: string): Promise<InvitePreviewResponse> =>
    ok<InvitePreviewResponse>("/api/invites/preview", { token }),
  acceptInvite: (token: string): Promise<AcceptInviteResponse> =>
    ok<AcceptInviteResponse>("/api/invites/accept", { token }),
  listTags: (workspaceId: string): Promise<TagDto[]> =>
    request<TagListResponse>(`/api/workspaces/${segment(workspaceId)}/tags`).then(
      (res) => res.tags,
    ),

  listProjects: (
    workspaceId: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<ProjectDto[]> =>
    request<ProjectListResponse>(
      `/api/workspaces/${segment(workspaceId)}/projects`,
      options?.signal ? { signal: options.signal } : {},
    ).then((res) => res.projects),
  createProject: (workspaceId: string, input: CreateProjectRequest): Promise<ProjectDto> =>
    ok<ProjectResponse>(`/api/workspaces/${segment(workspaceId)}/projects`, input).then(
      (res) => res.project,
    ),
  updateProject: (projectId: string, input: UpdateProjectRequest): Promise<ProjectDto> =>
    patch<ProjectResponse>(`/api/projects/${segment(projectId)}`, input).then((res) => res.project),
  archiveProject: (projectId: string): Promise<ProjectDto> =>
    ok<ProjectResponse>(`/api/projects/${segment(projectId)}/archive`, {}).then(
      (res) => res.project,
    ),
  restoreProject: (projectId: string): Promise<ProjectDto> =>
    ok<ProjectResponse>(`/api/projects/${segment(projectId)}/restore`, {}).then(
      (res) => res.project,
    ),
  deleteProject: (projectId: string): Promise<void> =>
    remove<{ ok: boolean }>(`/api/projects/${segment(projectId)}`).then(() => undefined),
  listProjectMembers: (projectId: string): Promise<ProjectMemberDto[]> =>
    request<ProjectMembersResponse>(`/api/projects/${segment(projectId)}/members`).then(
      (res) => res.members,
    ),
  addProjectMember: (
    projectId: string,
    input: AddProjectMemberRequest,
  ): Promise<ProjectMemberDto> =>
    ok<ProjectMemberResponse>(`/api/projects/${segment(projectId)}/members`, input).then(
      (res) => res.member,
    ),
  updateProjectMember: (
    projectId: string,
    memberId: string,
    input: UpdateProjectMemberRequest,
  ): Promise<ProjectMemberDto> =>
    patch<ProjectMemberResponse>(
      `/api/projects/${segment(projectId)}/members/${segment(memberId)}`,
      input,
    ).then((res) => res.member),
  removeProjectMember: (projectId: string, memberId: string): Promise<void> =>
    remove<{ ok: boolean }>(
      `/api/projects/${segment(projectId)}/members/${segment(memberId)}`,
    ).then(() => undefined),
  listProjectRoles: (projectId: string): Promise<ProjectRoleDto[]> =>
    request<ProjectRoleListResponse>(`/api/projects/${segment(projectId)}/roles`).then(
      (res) => res.roles,
    ),
  createProjectRole: (
    projectId: string,
    input: CreateProjectRoleRequest,
  ): Promise<ProjectRoleDto> =>
    ok<ProjectRoleResponse>(`/api/projects/${segment(projectId)}/roles`, input).then(
      (res) => res.role,
    ),
  updateProjectRole: (
    projectId: string,
    roleId: string,
    input: UpdateProjectRoleRequest,
  ): Promise<ProjectRoleDto> =>
    patch<ProjectRoleResponse>(
      `/api/projects/${segment(projectId)}/roles/${segment(roleId)}`,
      input,
    ).then((res) => res.role),
  deleteProjectRole: (projectId: string, roleId: string): Promise<void> =>
    remove<{ ok: boolean }>(`/api/projects/${segment(projectId)}/roles/${segment(roleId)}`).then(
      () => undefined,
    ),
  uploadProjectWallpaper: (
    projectId: string,
    file: Blob,
    mime?: string,
  ): Promise<ProjectWallpaperResponse> =>
    uploadBinary<ProjectWallpaperResponse>(
      `/api/projects/${segment(projectId)}/wallpaper`,
      file,
      mime ?? (file.type || "application/octet-stream"),
    ),
  deleteProjectWallpaper: (projectId: string): Promise<ProjectDto> =>
    remove<ProjectResponse>(`/api/projects/${segment(projectId)}/wallpaper`).then(
      (res) => res.project,
    ),
  wallpaperUrl: (projectId: string, version?: string | null): string =>
    projectWallpaperUrl(projectId, version),
  getPermissions: (projectId: string): Promise<ProjectPermissionsDto> =>
    request<ProjectPermissionsResponse>(`/api/projects/${segment(projectId)}/permissions`).then(
      (res) => res.permissions,
    ),
  listColumns: (projectId: string): Promise<ColumnDto[]> =>
    request<ColumnListResponse>(`/api/projects/${segment(projectId)}/columns`).then(
      (res) => res.columns,
    ),
  createColumn: (projectId: string, input: CreateColumnRequest): Promise<ColumnDto> =>
    ok<ColumnResponse>(`/api/projects/${segment(projectId)}/columns`, input).then(
      (res) => res.column,
    ),
  updateColumn: (
    projectId: string,
    columnId: string,
    input: UpdateColumnRequest,
  ): Promise<ColumnDto> =>
    patch<ColumnResponse>(
      `/api/projects/${segment(projectId)}/columns/${segment(columnId)}`,
      input,
    ).then((res) => res.column),
  deleteColumn: (projectId: string, columnId: string, moveTo?: string): Promise<void> => {
    const query = new URLSearchParams();
    if (moveTo !== undefined && moveTo.length > 0) {
      query.set("moveTo", moveTo);
    }
    return request<{ ok: boolean }>(
      `/api/projects/${segment(projectId)}/columns/${segment(columnId)}`,
      {
        method: "DELETE",
        query,
      },
    ).then(() => undefined);
  },
  reorderColumns: (projectId: string, input: ReorderColumnsRequest): Promise<ColumnDto[]> =>
    ok<ColumnListResponse>(`/api/projects/${segment(projectId)}/columns/reorder`, input).then(
      (res) => res.columns,
    ),

  getBoard: (projectId: string, params: URLSearchParams): Promise<BoardDto> =>
    request<{ board: BoardDto }>(`/api/projects/${segment(projectId)}/board`, {
      query: params,
    }).then((res) => res.board),
  getSummaryBoard: (
    workspaceId: string,
    params?: URLSearchParams,
  ): Promise<WorkspaceSummaryBoardDto> =>
    request<WorkspaceSummaryBoardResponse>(
      `/api/workspaces/${segment(workspaceId)}/summary-board`,
      params && params.toString().length > 0 ? { query: params } : {},
    ).then((res) => res.board),
  moveBoardTask: (projectId: string, body: BoardMoveRequest): Promise<TaskDto> =>
    ok<TaskResponse>(`/api/projects/${segment(projectId)}/board/move`, body).then(
      (res) => res.task,
    ),

  listWorkspaceTasks: (
    workspaceId: string,
    query: URLSearchParams,
    options?: { readonly signal?: AbortSignal },
  ): Promise<TaskListResponse> =>
    request<TaskListResponse>(`/api/workspaces/${segment(workspaceId)}/tasks`, {
      query,
      ...(options?.signal ? { signal: options.signal } : {}),
    }),
  listTasks: (
    projectId: string,
    query: URLSearchParams,
    options?: { readonly signal?: AbortSignal },
  ): Promise<TaskListResponse> =>
    request<TaskListResponse>(`/api/projects/${segment(projectId)}/tasks`, {
      query,
      ...(options?.signal ? { signal: options.signal } : {}),
    }),
  getTask: (taskId: string): Promise<TaskDto> =>
    request<TaskResponse>(`/api/tasks/${segment(taskId)}`).then((res) => res.task),
  createTask: (projectId: string, input: CreateTaskRequest): Promise<TaskDto> =>
    ok<TaskResponse>(`/api/projects/${segment(projectId)}/tasks`, input).then((res) => res.task),
  updateTask: (taskId: string, input: UpdateTaskRequest): Promise<TaskDto> =>
    patch<TaskResponse>(`/api/tasks/${segment(taskId)}`, input).then((res) => res.task),
  deleteTask: (taskId: string, hard = false): Promise<void> => {
    const query = new URLSearchParams();
    if (hard) {
      query.set("hard", "true");
    }
    return request<{ ok: boolean }>(`/api/tasks/${segment(taskId)}`, {
      method: "DELETE",
      query,
    }).then(() => undefined);
  },
  completeTask: (taskId: string): Promise<TaskDto> =>
    ok<TaskResponse>(`/api/tasks/${segment(taskId)}/complete`, {}).then((res) => res.task),
  uncompleteTask: (taskId: string): Promise<TaskDto> =>
    ok<TaskResponse>(`/api/tasks/${segment(taskId)}/uncomplete`, {}).then((res) => res.task),
  archiveTask: (taskId: string): Promise<TaskDto> =>
    ok<TaskResponse>(`/api/tasks/${segment(taskId)}/archive`, {}).then((res) => res.task),
  archiveDoneColumn: (projectId: string, columnId: string): Promise<ArchiveDoneColumnResult> =>
    ok<ArchiveDoneColumnResult>(
      `/api/projects/${segment(projectId)}/columns/${segment(columnId)}/archive-done`,
      {},
    ),
  archiveDoneColumns: (
    sources: readonly ArchiveDoneColumnSource[],
  ): Promise<ArchiveDoneColumnResult> =>
    ok<ArchiveDoneColumnResult>("/api/archive-done", { sources }),
  unarchiveTask: (taskId: string): Promise<TaskDto> =>
    ok<TaskResponse>(`/api/tasks/${segment(taskId)}/unarchive`, {}).then((res) => res.task),
  unarchiveTaskTree: (taskId: string): Promise<TaskDto> =>
    ok<TaskResponse>(`/api/tasks/${segment(taskId)}/unarchive-tree`, {}).then((res) => res.task),
  duplicateTask: (taskId: string): Promise<TaskDto> =>
    ok<TaskResponse>(`/api/tasks/${segment(taskId)}/duplicate`, {}).then((res) => res.task),
  createTaskMirror: (taskId: string, input: CreateTaskMirrorRequest): Promise<TaskDto> =>
    ok<TaskResponse>(`/api/tasks/${segment(taskId)}/mirror`, input).then((res) => res.task),
  uploadTaskCover: (taskId: string, file: Blob, mime?: string): Promise<TaskCoverResponse> =>
    uploadBinary<TaskCoverResponse>(
      `/api/tasks/${segment(taskId)}/cover`,
      file,
      mime ?? (file.type || "application/octet-stream"),
      "PUT",
    ),
  deleteTaskCover: (taskId: string): Promise<TaskDto> =>
    remove<TaskResponse>(`/api/tasks/${segment(taskId)}/cover`).then((res) => res.task),
  taskCoverUrl: (taskId: string, version?: string | null): string => taskCoverUrl(taskId, version),

  createChecklist: (taskId: string, input: CreateChecklistRequest): Promise<ChecklistDto> =>
    ok<{ checklist: ChecklistDto }>(`/api/tasks/${segment(taskId)}/checklists`, input).then(
      (res) => res.checklist,
    ),
  deleteChecklist: (taskId: string, checklistId: string): Promise<void> =>
    remove<{ ok: boolean }>(
      `/api/tasks/${segment(taskId)}/checklists/${segment(checklistId)}`,
    ).then(() => undefined),
  createChecklistItem: (
    taskId: string,
    checklistId: string,
    input: CreateChecklistItemRequest,
  ): Promise<ChecklistItem> =>
    ok<{ item: ChecklistItem }>(
      `/api/tasks/${segment(taskId)}/checklists/${segment(checklistId)}/items`,
      input,
    ).then((res) => res.item),
  updateChecklistItem: (
    taskId: string,
    checklistId: string,
    itemId: string,
    input: UpdateChecklistItemRequest,
  ): Promise<ChecklistItem> =>
    patch<{ item: ChecklistItem }>(
      `/api/tasks/${segment(taskId)}/checklists/${segment(checklistId)}/items/${segment(itemId)}`,
      input,
    ).then((res) => res.item),
  deleteChecklistItem: (taskId: string, checklistId: string, itemId: string): Promise<void> =>
    remove<{ ok: boolean }>(
      `/api/tasks/${segment(taskId)}/checklists/${segment(checklistId)}/items/${segment(itemId)}`,
    ).then(() => undefined),

  listComments: (taskId: string): Promise<CommentDto[]> =>
    request<CommentListResponse>(`/api/tasks/${segment(taskId)}/comments`).then(
      (res) => res.comments,
    ),
  createComment: (taskId: string, input: CreateCommentRequest): Promise<CommentDto> =>
    ok<{ comment: CommentDto }>(`/api/tasks/${segment(taskId)}/comments`, input).then(
      (res) => res.comment,
    ),
  updateComment: (
    taskId: string,
    commentId: string,
    input: CreateCommentRequest,
  ): Promise<CommentDto> =>
    patch<{ comment: CommentDto }>(
      `/api/tasks/${segment(taskId)}/comments/${segment(commentId)}`,
      input,
    ).then((res) => res.comment),
  deleteComment: (taskId: string, commentId: string): Promise<void> =>
    remove<{ ok: boolean }>(`/api/tasks/${segment(taskId)}/comments/${segment(commentId)}`).then(
      () => undefined,
    ),

  listActivity: (taskId: string): Promise<ActivityEventDto[]> =>
    request<TaskActivityResponse>(`/api/tasks/${segment(taskId)}/activity`).then(
      (res) => res.activity,
    ),

  listProjectViews: (projectId: string): Promise<SavedViewDto[]> =>
    request<SavedViewListResponse>(`/api/projects/${segment(projectId)}/views`).then(
      (res) => res.views,
    ),
  listWorkspaceViews: (workspaceId: string): Promise<SavedViewDto[]> =>
    request<SavedViewListResponse>(`/api/workspaces/${segment(workspaceId)}/views`).then(
      (res) => res.views,
    ),
  createProjectView: (projectId: string, input: CreateSavedViewRequest): Promise<SavedViewDto> =>
    ok<SavedViewResponse>(`/api/projects/${segment(projectId)}/views`, input).then(
      (res) => res.view,
    ),
  createWorkspaceView: (
    workspaceId: string,
    input: CreateSavedViewRequest,
  ): Promise<SavedViewDto> =>
    ok<SavedViewResponse>(`/api/workspaces/${segment(workspaceId)}/views`, input).then(
      (res) => res.view,
    ),
  updateView: (viewId: string, input: UpdateSavedViewRequest): Promise<SavedViewDto> =>
    patch<SavedViewResponse>(`/api/views/${segment(viewId)}`, input).then((res) => res.view),
  deleteView: (viewId: string): Promise<void> =>
    remove<{ ok: boolean }>(`/api/views/${segment(viewId)}`).then(() => undefined),
  getViewTasks: (viewId: string, query: URLSearchParams): Promise<SavedViewTasksResponse> =>
    request<SavedViewTasksResponse>(`/api/views/${segment(viewId)}/tasks`, { query }),

  listFields: (workspaceId: string, includeArchived = false): Promise<FieldDefinitionDto[]> => {
    const query = new URLSearchParams();
    if (includeArchived) {
      query.set("includeArchived", "true");
    }
    return request<FieldDefinitionListResponse>(
      `/api/workspaces/${segment(workspaceId)}/fields`,
      query.toString().length > 0 ? { query } : {},
    ).then((res) => res.fields);
  },
  createField: (workspaceId: string, input: CreateFieldRequest): Promise<FieldDefinitionDto> =>
    ok<FieldDefinitionResponse>(`/api/workspaces/${segment(workspaceId)}/fields`, input).then(
      (res) => res.field,
    ),
  updateField: (fieldId: string, input: UpdateFieldRequest): Promise<FieldDefinitionDto> =>
    patch<FieldDefinitionResponse>(`/api/fields/${segment(fieldId)}`, input).then(
      (res) => res.field,
    ),
  deleteField: (fieldId: string): Promise<void> =>
    remove<{ ok: boolean }>(`/api/fields/${segment(fieldId)}`).then(() => undefined),
  duplicateField: (
    fieldId: string,
    input: DuplicateFieldRequest = {},
  ): Promise<FieldDefinitionDto> =>
    ok<FieldDefinitionResponse>(`/api/fields/${segment(fieldId)}/duplicate`, input).then(
      (res) => res.field,
    ),
  listProjectFields: (projectId: string): Promise<ProjectFieldSettingDto[]> =>
    request<ProjectFieldSettingsResponse>(`/api/projects/${segment(projectId)}/fields`).then(
      (res) => res.fields,
    ),
  updateProjectFields: (
    projectId: string,
    input: ProjectFieldSettingsRequest,
    method: "PUT" | "PATCH" = "PUT",
  ): Promise<ProjectFieldSettingDto[]> => {
    const path = `/api/projects/${segment(projectId)}/fields`;
    if (method === "PATCH") {
      return patch<ProjectFieldSettingsResponse>(path, input).then((res) => res.fields);
    }
    return put<ProjectFieldSettingsResponse>(path, input).then((res) => res.fields);
  },
  getTaskFieldValues: (taskId: string): Promise<TaskFieldValuesDto> =>
    request<TaskFieldValuesDto>(`/api/tasks/${segment(taskId)}/fields`),
  getTaskFieldValuesBatch: (
    taskIds: string[],
  ): Promise<{ fieldValuesByTask: Record<string, Record<string, unknown>> }> =>
    ok("/api/task-fields/batch", { taskIds }),
  updateTaskFieldValues: (
    taskId: string,
    input: TaskFieldValuesRequest,
    method: "PUT" | "PATCH" = "PATCH",
  ): Promise<TaskFieldValuesDto> => {
    const path = `/api/tasks/${segment(taskId)}/fields`;
    if (method === "PUT") {
      return put<TaskFieldValuesDto>(path, input);
    }
    return patch<TaskFieldValuesDto>(path, input);
  },

  getAutomationSettings: (projectId: string): Promise<BoardAutomationSettingsDto> =>
    request<BoardAutomationSettingsResponse>(
      `/api/projects/${segment(projectId)}/automations/settings`,
    ).then((res) => res.settings),
  putAutomationSettings: (
    projectId: string,
    input: BoardAutomationSettingsInput,
  ): Promise<BoardAutomationSettingsDto> =>
    put<BoardAutomationSettingsResponse>(
      `/api/projects/${segment(projectId)}/automations/settings`,
      input,
    ).then((res) => res.settings),
  patchAutomationSettings: (
    projectId: string,
    input: BoardAutomationSettingsInput,
  ): Promise<BoardAutomationSettingsDto> =>
    patch<BoardAutomationSettingsResponse>(
      `/api/projects/${segment(projectId)}/automations/settings`,
      input,
    ).then((res) => res.settings),

  listTransferRules: (projectId: string): Promise<TransferRuleDto[]> =>
    request<TransferRuleListResponse>(
      `/api/projects/${segment(projectId)}/automations/transfer-rules`,
    ).then((res) => res.rules),
  createTransferRule: (projectId: string, input: TransferRuleInput): Promise<TransferRuleDto> =>
    ok<TransferRuleResponse>(
      `/api/projects/${segment(projectId)}/automations/transfer-rules`,
      input,
    ).then((res) => res.rule),
  updateTransferRule: (
    projectId: string,
    ruleId: string,
    input: TransferRulePatch,
  ): Promise<TransferRuleDto> =>
    patch<TransferRuleResponse>(
      `/api/projects/${segment(projectId)}/automations/transfer-rules/${segment(ruleId)}`,
      input,
    ).then((res) => res.rule),
  deleteTransferRule: (projectId: string, ruleId: string): Promise<void> =>
    remove<{ ok: boolean }>(
      `/api/projects/${segment(projectId)}/automations/transfer-rules/${segment(ruleId)}`,
    ).then(() => undefined),

  listOnDropRules: (projectId: string): Promise<OnDropRuleDto[]> =>
    request<OnDropRuleListResponse>(
      `/api/projects/${segment(projectId)}/automations/on-drop-rules`,
    ).then((res) => res.rules),
  createOnDropRule: (projectId: string, input: OnDropRuleInput): Promise<OnDropRuleDto> =>
    ok<OnDropRuleResponse>(
      `/api/projects/${segment(projectId)}/automations/on-drop-rules`,
      input,
    ).then((res) => res.rule),
  updateOnDropRule: (
    projectId: string,
    ruleId: string,
    input: OnDropRulePatch,
  ): Promise<OnDropRuleDto> =>
    patch<OnDropRuleResponse>(
      `/api/projects/${segment(projectId)}/automations/on-drop-rules/${segment(ruleId)}`,
      input,
    ).then((res) => res.rule),
  deleteOnDropRule: (projectId: string, ruleId: string): Promise<void> =>
    remove<{ ok: boolean }>(
      `/api/projects/${segment(projectId)}/automations/on-drop-rules/${segment(ruleId)}`,
    ).then(() => undefined),

  listAutomationRuns: (
    projectId: string,
    query: URLSearchParams,
  ): Promise<AutomationRunListResponse> =>
    request<AutomationRunListResponse>(`/api/projects/${segment(projectId)}/automations/runs`, {
      query,
    }),

  listWorkspaceNotes: (
    workspaceId: string,
    query?: URLSearchParams,
    options?: { readonly signal?: AbortSignal },
  ): Promise<NoteListResponse> =>
    request<NoteListResponse>(`/api/workspaces/${segment(workspaceId)}/notes`, {
      ...(query && query.toString().length > 0 ? { query } : {}),
      ...(options?.signal ? { signal: options.signal } : {}),
    }),
  createWorkspaceNote: (workspaceId: string, input: CreateNoteRequest): Promise<NoteDto> =>
    ok<NoteResponse>(`/api/workspaces/${segment(workspaceId)}/notes`, input).then(
      (res) => res.note,
    ),
  listProjectNotes: (projectId: string, query?: URLSearchParams): Promise<NoteListResponse> =>
    request<NoteListResponse>(
      `/api/projects/${segment(projectId)}/notes`,
      query && query.toString().length > 0 ? { query } : {},
    ),
  createProjectNote: (projectId: string, input: CreateNoteRequest): Promise<NoteDto> =>
    ok<NoteResponse>(`/api/projects/${segment(projectId)}/notes`, input).then((res) => res.note),
  getNote: (noteId: string): Promise<NoteDto> =>
    request<NoteResponse>(`/api/notes/${segment(noteId)}`).then((res) => res.note),
  updateNote: (noteId: string, input: UpdateNoteRequest): Promise<NoteDto> =>
    patch<NoteResponse>(`/api/notes/${segment(noteId)}`, input).then((res) => res.note),
  deleteNote: (noteId: string): Promise<void> =>
    remove<{ ok: boolean }>(`/api/notes/${segment(noteId)}`).then(() => undefined),
  getNoteLinks: (noteId: string): Promise<NoteLinkDto[]> =>
    request<NoteLinksResponse>(`/api/notes/${segment(noteId)}/links`).then((res) => res.links),
  getNoteBacklinks: (noteId: string): Promise<NoteLinkDto[]> =>
    request<NoteLinksResponse>(`/api/notes/${segment(noteId)}/backlinks`).then((res) => res.links),
  getTaskBacklinks: (taskId: string): Promise<NoteLinkDto[]> =>
    request<NoteLinksResponse>(`/api/tasks/${segment(taskId)}/backlinks`).then((res) => res.links),
  getProjectBacklinks: (projectId: string): Promise<NoteLinkDto[]> =>
    request<NoteLinksResponse>(`/api/projects/${segment(projectId)}/backlinks`).then(
      (res) => res.links,
    ),

  getMapsConfig: (): Promise<MapsConfigDto> => request<MapsConfigResponse>("/api/maps/config"),
  listPlaces: (workspaceId: string, query?: URLSearchParams): Promise<PlaceListResponse> =>
    request<PlaceListResponse>(
      `/api/workspaces/${segment(workspaceId)}/places`,
      query && query.toString().length > 0 ? { query } : {},
    ),
  createPlace: (workspaceId: string, input: CreatePlaceRequest): Promise<PlaceDto> =>
    ok<PlaceResponse>(`/api/workspaces/${segment(workspaceId)}/places`, input).then(
      (res) => res.place,
    ),
  updatePlace: (placeId: string, input: UpdatePlaceRequest): Promise<PlaceDto> =>
    patch<PlaceResponse>(`/api/places/${segment(placeId)}`, input).then((res) => res.place),
  deletePlace: (placeId: string): Promise<void> =>
    remove<{ ok: boolean }>(`/api/places/${segment(placeId)}`).then(() => undefined),
  getPlaceTasks: (placeId: string, query?: URLSearchParams): Promise<PlaceTasksResponse> =>
    request<PlaceTasksResponse>(
      `/api/places/${segment(placeId)}/tasks`,
      query && query.toString().length > 0 ? { query } : {},
    ),
  geocodeSearch: (q: string, limit?: number): Promise<GeocodeResultDto[]> => {
    const query = new URLSearchParams();
    query.set("q", q);
    if (limit !== undefined) {
      query.set("limit", String(limit));
    }
    return request<GeocodeSearchResponse>("/api/geocode/search", { query }).then(
      (res) => res.results,
    );
  },
  geocodeReverse: (lat: number, lon: number): Promise<GeocodeResultDto | null> => {
    const query = new URLSearchParams();
    query.set("lat", String(lat));
    query.set("lon", String(lon));
    return request<GeocodeReverseResponse>("/api/geocode/reverse", { query }).then(
      (res) => res.result,
    );
  },

  myTasks: (query: URLSearchParams): Promise<TaskListResponse> =>
    request<TaskListResponse>("/api/me/tasks", { query }),

  getNotificationPreferences: (): Promise<NotificationPreferencesDto> =>
    request<NotificationPreferencesResponse>("/api/me/notifications/preferences").then(
      (res) => res.preferences,
    ),
  updateNotificationPreferences: (
    input: UpdateNotificationPreferencesRequest,
    method: "PATCH" | "PUT" = "PATCH",
  ): Promise<NotificationPreferencesDto> => {
    const path = "/api/me/notifications/preferences";
    if (method === "PUT") {
      return put<NotificationPreferencesResponse>(path, input).then((res) => res.preferences);
    }
    return patch<NotificationPreferencesResponse>(path, input).then((res) => res.preferences);
  },
  listNotifications: (query?: URLSearchParams): Promise<NotificationListResponse> =>
    request<NotificationListResponse>(
      "/api/me/notifications",
      query && query.toString().length > 0 ? { query } : {},
    ),
  updateNotification: (
    notificationId: string,
    input: NotificationEditRequest,
  ): Promise<NotificationDto> =>
    patch<NotificationResponse>(`/api/me/notifications/${segment(notificationId)}`, input).then(
      (res) => res.notification,
    ),
  markAllNotificationsRead: (): Promise<NotificationReadAllResponse> =>
    request<NotificationReadAllResponse>("/api/me/notifications/read-all", { method: "POST" }),

  listFeedTokens: (): Promise<CalendarFeedTokenDto[]> =>
    request<CalendarFeedTokenListResponse>("/api/calendar/feed-tokens").then((res) => res.tokens),
  createFeedToken: (
    input: CreateCalendarFeedTokenRequest = {},
    workspaceId?: string,
  ): Promise<CreateCalendarFeedTokenResponse> =>
    request<CreateCalendarFeedTokenResponse>("/api/calendar/feed-tokens", {
      method: "POST",
      body: input,
      query: calendarWorkspaceQuery(workspaceId),
    }),
  revokeFeedToken: (tokenId: string, workspaceId?: string): Promise<CalendarFeedTokenDto> =>
    request<RevokeCalendarFeedTokenResponse>(`/api/calendar/feed-tokens/${segment(tokenId)}`, {
      method: "DELETE",
      query: calendarWorkspaceQuery(workspaceId),
    }).then((res) => res.token),
  listSubscriptions: (): Promise<CalendarSubscriptionDto[]> =>
    request<CalendarSubscriptionListResponse>("/api/calendar/subscriptions").then(
      (res) => res.subscriptions,
    ),
  createSubscription: (
    input: CreateCalendarSubscriptionRequest,
    workspaceId?: string,
  ): Promise<CalendarSubscriptionDto> =>
    request<CalendarSubscriptionResponse>("/api/calendar/subscriptions", {
      method: "POST",
      body: input,
      query: calendarWorkspaceQuery(workspaceId),
    }).then((res) => res.subscription),
  updateSubscription: (
    subscriptionId: string,
    input: UpdateCalendarSubscriptionRequest,
    workspaceId?: string,
  ): Promise<CalendarSubscriptionDto> =>
    request<CalendarSubscriptionResponse>(
      `/api/calendar/subscriptions/${segment(subscriptionId)}`,
      { method: "PATCH", body: input, query: calendarWorkspaceQuery(workspaceId) },
    ).then((res) => res.subscription),
  deleteSubscription: (subscriptionId: string, workspaceId?: string): Promise<void> =>
    request<{ ok: boolean }>(`/api/calendar/subscriptions/${segment(subscriptionId)}`, {
      method: "DELETE",
      query: calendarWorkspaceQuery(workspaceId),
    }).then(() => undefined),
  refreshSubscription: (
    subscriptionId: string,
    workspaceId?: string,
  ): Promise<CalendarSubscriptionRefreshResponse> =>
    request<CalendarSubscriptionRefreshResponse>(
      `/api/calendar/subscriptions/${segment(subscriptionId)}/refresh`,
      { method: "POST", body: {}, query: calendarWorkspaceQuery(workspaceId) },
    ),
  getCalendarEvents: (query: URLSearchParams): Promise<CalendarEventsResponse> =>
    request<CalendarEventsResponse>("/api/calendar/events", { query }),

  getMcpSettings: (): Promise<McpSettingsDto> =>
    request<McpSettingsResponse>("/api/mcp/settings").then((res) => res.settings),
  updateMcpSettings: (input: UpdateMcpSettingsRequest): Promise<McpSettingsDto> =>
    patch<McpSettingsResponse>("/api/mcp/settings", input).then((res) => res.settings),
  listMcpTokens: (): Promise<McpTokenDto[]> =>
    request<McpTokenListResponse>("/api/mcp/tokens").then((res) => res.tokens),
  createMcpToken: (input: CreateMcpTokenRequest): Promise<CreateMcpTokenResponse> =>
    ok<CreateMcpTokenResponse>("/api/mcp/tokens", input),
  revokeMcpToken: (tokenId: string): Promise<McpTokenDto> =>
    remove<RevokeMcpTokenResponse>(`/api/mcp/tokens/${segment(tokenId)}`).then((res) => res.token),
};
