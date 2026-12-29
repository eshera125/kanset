import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  TASK_SORT_FIELDS,
  customFieldIdFromGroupField,
  isCustomFieldGroupField,
  type BoardDto,
  type BoardGroupDto,
  type BoardGroupingField,
  type ColumnDto,
  type CreateColumnRequest,
  type ProjectDto,
  type ProjectFieldSettingDto,
  type ProjectPermissionsDto,
  type SortDirection,
  type TagDto,
  type TaskDto,
  type TaskListResponse,
  type TaskSortField,
  type UpdateColumnRequest,
  type ViewFiltersDto,
  type ViewSortDto,
  type WorkspaceDto,
  type WorkspaceMemberDto,
} from "@kanset/shared";
import { api } from "../api";
import { removeDeletedColumnFromFilters } from "../lib/columns";
import { describeApiError, errorMessage } from "../lib/errors";
import { TASK_SORT_LABELS } from "../lib/format";
import {
  buildBoardGroupingOptions,
  canManageProjectFields as hasManageFieldsPermission,
  canManageWorkspaceFields,
  collectBoardTaskIds,
  loadTaskFieldValuesBatch,
} from "../lib/fields";
import { decideNoteNavigationGuard } from "../lib/notes";
import {
  buildBoardParams,
  buildTaskListParams,
  defaultBoardGroupField,
  fetchAllPaginatedTasks,
} from "../lib/query";
import {
  applyViewToBoard,
  buildBoardGroupCreatePayload,
  buildBoardMoveRequest,
  resolveTaskFlagsByProject,
} from "../lib/view-utils";
import type { ResolvedTheme } from "../lib/theme";
import {
  validateWallpaperFile,
  wallpaperUploadWorkspaceId,
  type WallpaperScope,
} from "../lib/wallpapers";
import { AutomationDialog } from "./AutomationDialog";
import { BoardView } from "./BoardView";
import { CalendarView } from "./CalendarView";
import { ColumnsManagerMenu } from "./ColumnsManagerMenu";
import { DetailsMenu } from "./DetailsMenu";
import { FieldSettingsPanel } from "./FieldSettingsPanel";
import { NewTaskModal } from "./NewTaskModal";
import { NotesPanel } from "./NotesPanel";
import { ProjectSettingsDialog } from "./ProjectSettingsDialog";
import { TableView } from "./TableView";
import { TaskFilterBar } from "./TaskFilterBar";
import { WallpaperPanel } from "./WallpaperPanel";
import { canOpenProjectAction, type ProjectMenuAction } from "../lib/project-menu";

type WorkspaceTab = "board" | "table" | "calendar" | "notes";

const WORKSPACE_TABS: readonly { value: WorkspaceTab; label: string }[] = [
  { value: "board", label: "Доска" },
  { value: "table", label: "Таблица" },
  { value: "calendar", label: "Календарь" },
  { value: "notes", label: "Заметки" },
];

const SORT_OPTIONS = TASK_SORT_FIELDS.map((field) => ({
  value: field,
  label: TASK_SORT_LABELS[field],
}));

const renderTabIcon = (tab: WorkspaceTab) => {
  switch (tab) {
    case "board":
      return (
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
          <path
            d="M4 5a1 1 0 0 1 1-1h4v16H5a1 1 0 0 1-1-1V5Zm6-1h4v11h-4V4Zm6 0h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-3V4Z"
            fill="currentColor"
          />
        </svg>
      );
    case "table":
      return (
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
          <path
            d="M4 5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5Zm2 4h5v4H6V9Zm7 0h5v4h-5V9Zm-7 6h5v3H6v-3Zm7 0h5v3h-5v-3Z"
            fill="currentColor"
          />
        </svg>
      );
    case "calendar":
      return (
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
          <path
            d="M7 2h2v2h6V2h2v2h2a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2V2Zm12 8H5v9h14v-9Zm-9 2h3v3h-3v-3Z"
            fill="currentColor"
          />
        </svg>
      );
    case "notes":
      return (
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
          <path
            d="M6 3h9l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm8 2v3h3l-3-3ZM8 11v2h8v-2H8Zm0 4v2h6v-2H8Z"
            fill="currentColor"
          />
        </svg>
      );
  }
};

interface ProjectWorkspaceProps {
  project: ProjectDto;
  projects?: ProjectDto[];
  workspace: WorkspaceDto;
  refreshToken: number;
  action: { projectId: string; action: ProjectMenuAction } | null;
  onActionHandled: () => void;
  theme?: ResolvedTheme;
  wallpaperChecksum?: string | null;
  workspaceWallpaperChecksum?: string | null;
  onOpenTask: (taskId: string) => void;
  onOpenProject?: (projectId: string, options?: { readonly discardConfirmed?: boolean }) => void;
  onNotesDirtyChange?: (dirty: boolean, noteId?: string | null, draftVersion?: number) => void;
  onColumnsChanged?: () => void;
  onProjectUpdated?: (
    project: ProjectDto,
    options?: { readonly wallpaperChecksum?: string | null },
  ) => void;
  onWorkspaceUpdated?: (
    workspace: WorkspaceDto,
    options?: { readonly wallpaperChecksum?: string | null },
  ) => void;
  onRequestDeleteProject?: (project: ProjectDto) => void;
}

const defaultFilters = (): ViewFiltersDto => ({ archived: "active" });
const defaultSort = (): ViewSortDto[] => [{ field: "position", direction: "asc" }];

export function ProjectWorkspace({
  project,
  projects,
  workspace,
  refreshToken,
  action,
  onActionHandled,
  theme = "dark",
  wallpaperChecksum = null,
  workspaceWallpaperChecksum = null,
  onOpenTask,
  onOpenProject,
  onNotesDirtyChange,
  onColumnsChanged,
  onProjectUpdated,
  onWorkspaceUpdated,
  onRequestDeleteProject,
}: ProjectWorkspaceProps) {
  const projectList = useMemo(() => projects ?? [project], [projects, project]);
  const defaultGroupField = defaultBoardGroupField(project.boardSettings.defaultGroupField);
  const [tab, setTab] = useState<WorkspaceTab>("board");
  const [members, setMembers] = useState<WorkspaceMemberDto[]>([]);
  const [tags, setTags] = useState<TagDto[]>([]);
  const [columns, setColumns] = useState<ColumnDto[]>([]);
  const [permissions, setPermissions] = useState<ProjectPermissionsDto | null>(null);
  const [metaLoading, setMetaLoading] = useState(true);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [fieldSettings, setFieldSettings] = useState<ProjectFieldSettingDto[]>([]);
  const [fieldsLoaded, setFieldsLoaded] = useState(false);
  const [fieldValuesByTask, setFieldValuesByTask] = useState<
    Record<string, Record<string, unknown>>
  >({});
  const [fieldsVersion, setFieldsVersion] = useState(0);
  const [fieldsOpen, setFieldsOpen] = useState(false);
  const [automationOpen, setAutomationOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [boardGroupBy, setBoardGroupBy] = useState<BoardGroupingField>(defaultGroupField);
  const [boardFilters, setBoardFilters] = useState<ViewFiltersDto>(defaultFilters);
  const [boardSort, setBoardSort] = useState<ViewSortDto[]>(defaultSort);
  const [board, setBoard] = useState<BoardDto | null>(null);
  const [boardLoading, setBoardLoading] = useState(false);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [tableFilters, setTableFilters] = useState<ViewFiltersDto>(defaultFilters);
  const [tableSort, setTableSort] = useState<ViewSortDto[]>(defaultSort);
  const [tableLimit, setTableLimit] = useState(25);
  const [tableOffset, setTableOffset] = useState(0);
  const [tableResult, setTableResult] = useState<TaskListResponse | null>(null);
  const [tableLoading, setTableLoading] = useState(false);
  const [tableError, setTableError] = useState<string | null>(null);
  const [calendarTasks, setCalendarTasks] = useState<TaskDto[]>([]);
  const [calendarTasksScopeKey, setCalendarTasksScopeKey] = useState<string | null>(null);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [calendarLoaded, setCalendarLoaded] = useState(false);
  const [calendarError, setCalendarError] = useState<string | null>(null);
  const calendarScopeKeyRef = useRef<string | null>(null);
  const notesDirtyRef = useRef(false);
  const handleNotesDirtyChange = useCallback(
    (dirty: boolean, noteId: string | null = null, draftVersion: number = 0) => {
      notesDirtyRef.current = dirty;
      onNotesDirtyChange?.(dirty, noteId, draftVersion);
    },
    [onNotesDirtyChange],
  );
  const [localRefresh, setLocalRefresh] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);
  const [movingTaskId, setMovingTaskId] = useState<string | null>(null);
  const [columnBusy, setColumnBusy] = useState(false);
  const [showNewTask, setShowNewTask] = useState(false);
  const [newTaskInitialTitle, setNewTaskInitialTitle] = useState("");
  const [newTaskInitialColumnId, setNewTaskInitialColumnId] = useState<string | undefined>(
    undefined,
  );
  const [wallpaperOpen, setWallpaperOpen] = useState(false);
  const [wallpaperSaving, setWallpaperSaving] = useState(false);
  const [wallpaperUploading, setWallpaperUploading] = useState(false);
  const [wallpaperError, setWallpaperError] = useState<string | null>(null);
  const [wallpaperMeta, setWallpaperMeta] = useState<{
    readonly mime: string;
    readonly size: number;
    readonly checksum: string;
  } | null>(null);
  const [workspaceWallpaperMeta, setWorkspaceWallpaperMeta] = useState<{
    readonly mime: string;
    readonly size: number;
    readonly checksum: string;
  } | null>(null);

  useEffect(() => {
    setShowNewTask(false);
    setNewTaskInitialTitle("");
    setNewTaskInitialColumnId(undefined);
  }, [project.id]);

  useEffect(() => {
    let cancelled = false;
    setMetaLoading(true);
    setMetaError(null);
    api
      .getPermissions(project.id)
      .then((permissionsValue) => {
        if (!cancelled) {
          setPermissions(permissionsValue);
        }
      })
      .catch((caught) => {
        if (cancelled) {
          return;
        }
        setPermissions(null);
        setMetaError(errorMessage(caught));
      })
      .finally(() => {
        if (!cancelled) {
          setMetaLoading(false);
        }
      });
    api
      .listWorkspaceMembers(workspace.id)
      .then((list) => {
        if (!cancelled) {
          setMembers(list);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMembers([]);
        }
      });
    api
      .listTags(workspace.id)
      .then((list) => {
        if (!cancelled) {
          setTags(list);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTags([]);
        }
      });
    api
      .listColumns(project.id)
      .then((list) => {
        if (!cancelled) {
          setColumns(list);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setColumns([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, workspace.id, refreshToken]);

  useEffect(() => {
    let cancelled = false;
    setFieldsLoaded(false);
    api
      .listProjectFields(project.id)
      .then((list) => {
        if (!cancelled) {
          setFieldSettings(list);
          setFieldsLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFieldSettings([]);
          setFieldsLoaded(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, refreshToken, fieldsVersion]);

  useEffect(() => {
    if (!fieldsLoaded || !isCustomFieldGroupField(boardGroupBy)) {
      return;
    }
    const fieldId = customFieldIdFromGroupField(boardGroupBy);
    const enabled =
      fieldId !== null &&
      fieldSettings.some((setting) => setting.fieldId === fieldId && setting.visible);
    if (!enabled) {
      setBoardGroupBy(defaultGroupField);
    }
  }, [fieldsLoaded, fieldSettings, boardGroupBy, defaultGroupField]);

  const permissionsReady = permissions !== null;
  const boardArchivedFilter = boardFilters.archived;
  const activeCalendarScopeKey = `project:${project.id}`;

  useEffect(() => {
    if (tab !== "board" || !permissionsReady) {
      return;
    }
    let cancelled = false;
    setBoardLoading(true);
    setBoardError(null);
    const params = buildBoardParams(boardGroupBy, boardArchivedFilter);
    api
      .getBoard(project.id, params)
      .then((data) => {
        if (!cancelled) {
          setBoard(data);
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setBoard(null);
          setBoardError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setBoardLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    project.id,
    tab,
    boardGroupBy,
    boardArchivedFilter,
    permissionsReady,
    localRefresh,
    refreshToken,
  ]);

  useEffect(() => {
    if (tab !== "table" || !permissionsReady) {
      return;
    }
    let cancelled = false;
    setTableLoading(true);
    setTableError(null);
    api
      .listTasks(project.id, buildTaskListParams(tableFilters, tableSort, tableLimit, tableOffset))
      .then((data) => {
        if (!cancelled) {
          setTableResult(data);
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setTableResult(null);
          setTableError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setTableLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    project.id,
    tab,
    permissionsReady,
    tableFilters,
    tableSort,
    tableLimit,
    tableOffset,
    localRefresh,
    refreshToken,
  ]);

  useEffect(() => {
    if (tab !== "calendar" || !permissionsReady) {
      return;
    }
    let cancelled = false;
    if (calendarScopeKeyRef.current !== activeCalendarScopeKey) {
      calendarScopeKeyRef.current = activeCalendarScopeKey;
      setCalendarTasks([]);
      setCalendarTasksScopeKey(null);
    }
    setCalendarLoading(true);
    setCalendarLoaded(false);
    setCalendarError(null);
    fetchAllPaginatedTasks((limit, offset) =>
      api.listTasks(
        project.id,
        buildTaskListParams(
          { archived: "active" },
          [{ field: "dueDate", direction: "asc" }],
          limit,
          offset,
        ),
      ),
    )
      .then((tasks) => {
        if (!cancelled) {
          setCalendarTasks(tasks);
          setCalendarTasksScopeKey(activeCalendarScopeKey);
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setCalendarTasks([]);
          setCalendarTasksScopeKey(activeCalendarScopeKey);
          setCalendarError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setCalendarLoading(false);
          setCalendarLoaded(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, tab, permissionsReady, activeCalendarScopeKey, localRefresh, refreshToken]);

  const switchTab = (nextTab: WorkspaceTab): boolean => {
    if (nextTab === tab) {
      return false;
    }
    if (tab === "notes") {
      const decision = decideNoteNavigationGuard({
        isDirty: notesDirtyRef.current,
        switchesEditorHost: true,
      });
      if (decision === "confirm_required") {
        const confirmed = window.confirm("Есть несохранённые изменения. Переключить вкладку?");
        if (
          decideNoteNavigationGuard({
            isDirty: notesDirtyRef.current,
            switchesEditorHost: true,
            confirmedDiscard: confirmed,
          }) === "blocked_dirty"
        ) {
          return false;
        }
      }
    }
    setTab(nextTab);
    return true;
  };

  const trackedFieldIdsKey = useMemo(() => {
    const ids = fieldSettings
      .filter((setting) => setting.visible && setting.showOnCard)
      .map((setting) => setting.fieldId);
    if (isCustomFieldGroupField(boardGroupBy)) {
      const groupingFieldId = customFieldIdFromGroupField(boardGroupBy);
      if (
        groupingFieldId &&
        fieldSettings.some((setting) => setting.fieldId === groupingFieldId && setting.visible) &&
        !ids.includes(groupingFieldId)
      ) {
        ids.push(groupingFieldId);
      }
    }
    for (const fieldId of Object.keys(boardFilters.fieldFilters ?? {})) {
      if (
        fieldSettings.some((setting) => setting.fieldId === fieldId && setting.visible) &&
        !ids.includes(fieldId)
      ) {
        ids.push(fieldId);
      }
    }
    return ids.join("|");
  }, [fieldSettings, boardGroupBy, boardFilters.fieldFilters]);
  const cardTaskIds = useMemo(() => collectBoardTaskIds(board), [board]);
  const cardTaskIdsKey = cardTaskIds.join("|");

  useEffect(() => {
    if (!permissionsReady || trackedFieldIdsKey.length === 0 || cardTaskIdsKey.length === 0) {
      setFieldValuesByTask({});
      return;
    }
    let cancelled = false;
    void loadTaskFieldValuesBatch(cardTaskIdsKey.split("|"), api.getTaskFieldValuesBatch).then(
      (merged) => {
        if (!cancelled) {
          setFieldValuesByTask(merged);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [
    permissionsReady,
    project.id,
    trackedFieldIdsKey,
    cardTaskIdsKey,
    refreshToken,
    fieldsVersion,
  ]);

  const permissionsByProject = useMemo<Record<string, ProjectPermissionsDto>>(() => {
    if (!permissions) {
      return {};
    }
    return { [permissions.projectId]: permissions };
  }, [permissions]);

  const columnsByProject = useMemo<Record<string, readonly Pick<ColumnDto, "id">[]>>(() => {
    if (columns.length > 0) {
      return { [project.id]: columns };
    }
    if (board && board.projectId === project.id && board.groupBy === "status") {
      return {
        [project.id]: board.columns
          .filter((group) => group.kind === "column")
          .map((group) => ({ id: group.id })),
      };
    }
    return {};
  }, [project.id, columns, board]);

  const currentUserId = permissions?.userId ?? "";

  const handleMoveTask = async (task: TaskDto, source: BoardGroupDto, target: BoardGroupDto) => {
    if (!board || source.key === target.key) {
      return;
    }
    if (!resolveTaskFlagsByProject(permissionsByProject, task, currentUserId).edit_tasks) {
      setActionError("Недостаточно прав для перемещения этой задачи.");
      return;
    }
    const request = buildBoardMoveRequest(
      task,
      board.groupBy,
      source.key,
      target,
      columnsByProject,
    );
    if (!request) {
      setActionError("Перемещение в эту колонку недоступно.");
      return;
    }
    setActionError(null);
    setMovingTaskId(task.id);
    const previousBoard = board;
    setBoard({
      ...board,
      columns: board.columns.map((group) => {
        if (group.key === source.key) {
          return { ...group, tasks: group.tasks.filter((item) => item.id !== task.id) };
        }
        if (group.key === target.key) {
          return {
            ...group,
            tasks: [...group.tasks.filter((item) => item.id !== task.id), task],
          };
        }
        return group;
      }),
    });
    try {
      await api.moveBoardTask(task.projectId, request);
      setLocalRefresh((value) => value + 1);
    } catch (caught) {
      setBoard(previousBoard);
      setActionError(errorMessage(caught));
      setLocalRefresh((value) => value + 1);
    } finally {
      setMovingTaskId(null);
    }
  };

  const refreshAfterColumnChange = useCallback(async () => {
    const freshColumns = await api.listColumns(project.id);
    setColumns(freshColumns);
    setLocalRefresh((value) => value + 1);
    onColumnsChanged?.();
  }, [project.id, onColumnsChanged]);

  const handleCreateColumn = async (input: CreateColumnRequest): Promise<void> => {
    if (!canManageProjectBoard) {
      return;
    }
    setActionError(null);
    setColumnBusy(true);
    try {
      await api.createColumn(project.id, input);
      await refreshAfterColumnChange();
    } catch (caught) {
      setActionError(errorMessage(caught));
      throw caught;
    } finally {
      setColumnBusy(false);
    }
  };

  const handleUpdateColumn = async (
    columnId: string,
    input: UpdateColumnRequest,
  ): Promise<void> => {
    if (!canManageProjectBoard) {
      return;
    }
    setActionError(null);
    setColumnBusy(true);
    try {
      await api.updateColumn(project.id, columnId, input);
      await refreshAfterColumnChange();
    } catch (caught) {
      setActionError(errorMessage(caught));
      throw caught;
    } finally {
      setColumnBusy(false);
    }
  };

  const handleDeleteColumn = async (columnId: string, moveTo?: string): Promise<void> => {
    if (!canManageProjectBoard) {
      return;
    }
    setActionError(null);
    setColumnBusy(true);
    try {
      await api.deleteColumn(project.id, columnId, moveTo);
      setBoardFilters((current) => removeDeletedColumnFromFilters(current, columnId));
      setTableFilters((current) => removeDeletedColumnFromFilters(current, columnId));
      await refreshAfterColumnChange();
    } catch (caught) {
      setActionError(errorMessage(caught));
      throw caught;
    } finally {
      setColumnBusy(false);
    }
  };

  const handleReorderColumns = async (columnIds: string[]): Promise<void> => {
    if (!canManageProjectBoard) {
      return;
    }
    setActionError(null);
    setColumnBusy(true);
    try {
      const updated = await api.reorderColumns(project.id, { columnIds });
      setColumns(updated);
      setLocalRefresh((value) => value + 1);
      onColumnsChanged?.();
    } catch (caught) {
      setActionError(errorMessage(caught));
      throw caught;
    } finally {
      setColumnBusy(false);
    }
  };

  const closeNewTaskModal = () => {
    setShowNewTask(false);
    setNewTaskInitialTitle("");
    setNewTaskInitialColumnId(undefined);
  };

  const handleCreatedTask = (task: TaskDto) => {
    closeNewTaskModal();
    setLocalRefresh((value) => value + 1);
    onOpenTask(task.id);
  };

  const handleInlineCreateTask = async (group: BoardGroupDto, title: string): Promise<void> => {
    if (!canCreateTasks) {
      throw new Error("Недостаточно прав для создания задач.");
    }
    setActionError(null);
    const payload = buildBoardGroupCreatePayload(title, boardGroupBy, group, fieldSettings);
    const created = await api.createTask(project.id, payload);
    setBoard((current) => {
      if (!current) {
        return current;
      }
      return {
        ...current,
        columns: current.columns.map((item) => {
          const matchesTarget =
            current.groupBy === "status"
              ? item.kind === "column" && item.id === created.columnId
              : item.key === group.key;
          if (!matchesTarget) {
            return item;
          }
          if (item.tasks.some((task) => task.id === created.id)) {
            return item;
          }
          return { ...item, tasks: [...item.tasks, created] };
        }),
      };
    });
    setLocalRefresh((value) => value + 1);
  };

  const handleOpenFullCreate = (group?: BoardGroupDto, draftTitle = "") => {
    setNewTaskInitialTitle(draftTitle);
    setNewTaskInitialColumnId(
      group && boardGroupBy === "status" && group.kind === "column" ? group.id : undefined,
    );
    setShowNewTask(true);
  };

  const knownProjectTasks = useMemo(() => {
    const map = new Map<string, TaskDto>();
    if (board) {
      for (const group of board.columns) {
        for (const task of group.tasks) {
          map.set(task.id, task);
        }
      }
    }
    if (tableResult) {
      for (const task of tableResult.tasks) {
        map.set(task.id, task);
      }
    }
    for (const task of calendarTasks) {
      map.set(task.id, task);
    }
    return [...map.values()];
  }, [board, tableResult, calendarTasks]);

  const canCreateTasks = permissions?.projectFlags.edit_tasks ?? false;
  const canManageProjectBoard = permissions?.projectFlags.manage_board ?? false;
  const canManageProjectFields = hasManageFieldsPermission(permissions);
  const canManageWorkspaceFieldsRole = canManageWorkspaceFields(workspace.role);
  useEffect(() => {
    if (!action || action.projectId !== project.id || (!permissions && metaLoading)) return;
    if (permissions && permissions.projectId !== project.id) return;
    if (canOpenProjectAction(action.action, permissions, canManageWorkspaceFieldsRole)) {
      if (action.action === "settings") {
        setSettingsOpen(true);
      } else if (action.action === "fields") {
        setFieldsOpen(true);
      } else if (action.action === "automations") {
        setActionError(null);
        setAutomationOpen(true);
      } else if (action.action === "wallpaper") {
        setWallpaperError(null);
        setWallpaperOpen(true);
      }
    }
    onActionHandled();
  }, [action, project.id, permissions, metaLoading, canManageWorkspaceFieldsRole, onActionHandled]);
  const handleFieldsChanged = () => {
    setFieldsVersion((value) => value + 1);
  };
  const boardPrimarySort: ViewSortDto = boardSort[0] ?? { field: "position", direction: "asc" };
  const boardSortActive =
    boardPrimarySort.field !== "position" || boardPrimarySort.direction !== "asc";
  const boardGroupActive = boardGroupBy !== defaultGroupField;
  const groupOptions = useMemo(
    () => buildBoardGroupingOptions(fieldSettings, boardGroupBy),
    [fieldSettings, boardGroupBy],
  );
  const currentWallpaperId = project.background ?? null;
  const canManageWorkspaceWallpaper =
    workspace.kind === "team" && (workspace.role === "owner" || workspace.role === "admin");

  const handleSelectWallpaper = async (background: string | null, scope: WallpaperScope) => {
    if (scope === "workspace") {
      if (!canManageWorkspaceWallpaper) {
        return;
      }
      const currentWorkspaceBackground = workspace.background ?? null;
      if (background !== null && currentWorkspaceBackground === background) {
        setWallpaperOpen(false);
        return;
      }
      if (background === null && currentWorkspaceBackground === null) {
        setWallpaperOpen(false);
        return;
      }
      setWallpaperSaving(true);
      setWallpaperError(null);
      try {
        if (
          background === null &&
          wallpaperUploadWorkspaceId(currentWorkspaceBackground) !== null
        ) {
          const updated = await api.deleteWorkspaceWallpaper(workspace.id);
          setWorkspaceWallpaperMeta(null);
          onWorkspaceUpdated?.(updated, { wallpaperChecksum: null });
        } else {
          const updated = await api.updateWorkspace(workspace.id, { background });
          setWorkspaceWallpaperMeta(null);
          onWorkspaceUpdated?.(updated, { wallpaperChecksum: null });
        }
        setWallpaperOpen(false);
      } catch (caught) {
        setWallpaperError(errorMessage(caught));
      } finally {
        setWallpaperSaving(false);
      }
      return;
    }
    if (!canManageProjectBoard) {
      return;
    }
    const nextBackground = background ?? "none";
    if (currentWallpaperId === nextBackground) {
      setWallpaperOpen(false);
      return;
    }
    setWallpaperSaving(true);
    setWallpaperError(null);
    try {
      const updated = await api.updateProject(project.id, { background: nextBackground });
      setWallpaperMeta(null);
      onProjectUpdated?.(updated, { wallpaperChecksum: null });
      setWallpaperOpen(false);
    } catch (caught) {
      setWallpaperError(errorMessage(caught));
    } finally {
      setWallpaperSaving(false);
    }
  };

  const handleUploadWallpaper = async (file: File, scope: WallpaperScope) => {
    const allowed = scope === "workspace" ? canManageWorkspaceWallpaper : canManageProjectBoard;
    if (!allowed) {
      return;
    }
    const validation = validateWallpaperFile(file);
    if (!validation.ok) {
      setWallpaperError(describeApiError(400, validation.error));
      return;
    }
    setWallpaperUploading(true);
    setWallpaperError(null);
    try {
      if (scope === "workspace") {
        const response = await api.uploadWorkspaceWallpaper(workspace.id, file, validation.mime);
        setWorkspaceWallpaperMeta({
          mime: response.wallpaper.mime,
          size: response.wallpaper.size,
          checksum: response.wallpaper.checksum,
        });
        onWorkspaceUpdated?.(response.workspace, {
          wallpaperChecksum: response.wallpaper.checksum,
        });
      } else {
        const response = await api.uploadProjectWallpaper(project.id, file, validation.mime);
        setWallpaperMeta({
          mime: response.wallpaper.mime,
          size: response.wallpaper.size,
          checksum: response.wallpaper.checksum,
        });
        onProjectUpdated?.(response.project, { wallpaperChecksum: response.wallpaper.checksum });
      }
    } catch (caught) {
      setWallpaperError(errorMessage(caught));
    } finally {
      setWallpaperUploading(false);
    }
  };

  const handleDeleteWallpaper = async (scope: WallpaperScope) => {
    const allowed = scope === "workspace" ? canManageWorkspaceWallpaper : canManageProjectBoard;
    if (!allowed) {
      return;
    }
    setWallpaperSaving(true);
    setWallpaperError(null);
    try {
      if (scope === "workspace") {
        const updated = await api.deleteWorkspaceWallpaper(workspace.id);
        setWorkspaceWallpaperMeta(null);
        onWorkspaceUpdated?.(updated, { wallpaperChecksum: null });
      } else {
        const updated = await api.deleteProjectWallpaper(project.id);
        setWallpaperMeta(null);
        onProjectUpdated?.(updated, { wallpaperChecksum: null });
      }
    } catch (caught) {
      setWallpaperError(errorMessage(caught));
    } finally {
      setWallpaperSaving(false);
    }
  };

  const handleTabKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    currentTab: WorkspaceTab,
  ) => {
    const currentIndex = WORKSPACE_TABS.findIndex((item) => item.value === currentTab);
    let nextIndex = -1;
    if (event.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % WORKSPACE_TABS.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + WORKSPACE_TABS.length) % WORKSPACE_TABS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = WORKSPACE_TABS.length - 1;
    }
    if (nextIndex < 0) {
      return;
    }
    event.preventDefault();
    const nextTab = WORKSPACE_TABS[nextIndex];
    if (!nextTab) {
      return;
    }
    if (!switchTab(nextTab.value)) {
      return;
    }
    const target = event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(
      `button[role="tab"][data-tab="${nextTab.value}"]`,
    );
    target?.focus();
  };

  const updateBoardPrimarySort = (next: ViewSortDto) => {
    setBoardSort((current) => (current.length > 1 ? [next, ...current.slice(1)] : [next]));
  };

  const displayedGroups = board
    ? applyViewToBoard(board, null, false, {
        filters: boardFilters,
        sort: boardSort,
        fieldValuesByTask,
      })
    : [];
  const columnTaskCounts = useMemo<Record<string, number>>(() => {
    if (!board) {
      return {};
    }
    const counts: Record<string, number> = {};
    for (const group of board.columns) {
      if (group.kind === "column") {
        counts[group.id] = group.tasks.length;
      }
    }
    return counts;
  }, [board]);

  const boardGroupTriggerClass =
    `icon-button toolbar-icon-btn ${boardGroupActive ? "has-active" : ""}`.trim();
  const boardSortTriggerClass =
    `icon-button toolbar-icon-btn ${boardSortActive ? "has-active" : ""}`.trim();

  const renderBoard = () => (
    <>
      <div className="toolbar board-toolbar">
        <TaskFilterBar
          filters={boardFilters}
          columns={columns}
          members={members}
          tags={tags}
          fieldSettings={fieldSettings}
          onChange={setBoardFilters}
          sort={boardPrimarySort}
          sortOptions={SORT_OPTIONS}
          onSortChange={updateBoardPrimarySort}
          groupBy={boardGroupBy}
          groupOptions={groupOptions}
          defaultGroupBy={defaultGroupField}
          onGroupByChange={setBoardGroupBy}
        />
        {canManageProjectBoard && boardGroupBy === "status" ? (
          <ColumnsManagerMenu
            columns={columns}
            taskCountByColumn={columnTaskCounts}
            busy={columnBusy}
            onCreate={handleCreateColumn}
            onUpdate={handleUpdateColumn}
            onDelete={handleDeleteColumn}
            onReorder={handleReorderColumns}
          />
        ) : null}
        <DetailsMenu className="toolbar-menu board-sort-menu">
          <summary
            className={boardSortTriggerClass}
            aria-label="Сортировка"
            title="Сортировка"
            data-tooltip="Сортировка"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
              <path
                d="M7 4v14l-3-3-1.4 1.4L8 21.8l5.4-5.4L12 15l-3 3V4H7Zm10 16V6l3 3 1.4-1.4L16 2.2l-5.4 5.4L12 9l3-3v14h2Z"
                fill="currentColor"
              />
            </svg>
            {boardSortActive ? <span className="toolbar-active-dot" aria-hidden="true" /> : null}
          </summary>
          <div className="toolbar-menu-content">
            <label className="inline-field">
              <span>Поле</span>
              <select
                value={boardPrimarySort.field}
                onChange={(event) =>
                  updateBoardPrimarySort({
                    field: event.target.value as TaskSortField,
                    direction: boardPrimarySort.direction,
                  })
                }
              >
                {TASK_SORT_FIELDS.map((field) => (
                  <option key={field} value={field}>
                    {TASK_SORT_LABELS[field]}
                  </option>
                ))}
              </select>
            </label>
            <select
              aria-label="Направление сортировки на доске"
              value={boardPrimarySort.direction}
              onChange={(event) =>
                updateBoardPrimarySort({
                  field: boardPrimarySort.field,
                  direction: event.target.value as SortDirection,
                })
              }
            >
              <option value="asc">По возрастанию</option>
              <option value="desc">По убыванию</option>
            </select>
          </div>
        </DetailsMenu>
        <DetailsMenu className="toolbar-menu board-group-menu">
          <summary
            className={boardGroupTriggerClass}
            aria-label="Группировка"
            title="Группировка"
            data-tooltip="Группировка"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
              <path
                d="M4 5h6v6H4V5Zm10 0h6v6h-6V5ZM4 13h6v6H4v-6Zm10 0h6v6h-6v-6Z"
                fill="currentColor"
              />
            </svg>
            {boardGroupActive ? <span className="toolbar-active-dot" aria-hidden="true" /> : null}
          </summary>
          <div className="toolbar-menu-content toolbar-group-options" role="menu">
            {groupOptions.map((option) => {
              const active = option.value === boardGroupBy;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  className={`ghost small toolbar-menu-option ${active ? "active" : ""}`.trim()}
                  onClick={() => setBoardGroupBy(option.value)}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </DetailsMenu>
        <DetailsMenu className="toolbar-menu">
          <summary
            className="icon-button toolbar-icon-btn"
            aria-label="Дополнительные действия"
            title="Дополнительные действия"
            data-tooltip="Дополнительные действия"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
              <path
                d="M6 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm6 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm6 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z"
                fill="currentColor"
              />
            </svg>
          </summary>
          <div className="toolbar-menu-content">
            <button
              type="button"
              className="ghost small toolbar-menu-option"
              disabled={!canCreateTasks}
              title={
                permissions && !canCreateTasks ? "Недостаточно прав для создания задач." : undefined
              }
              onClick={() => handleOpenFullCreate()}
            >
              Новая задача (полная форма)
            </button>
          </div>
        </DetailsMenu>
      </div>
      {isCustomFieldGroupField(boardGroupBy) ? (
        <p className="board-hint muted small" role="note">
          Группировка по пользовательскому полю: перетаскивание карточек недоступно. Откройте
          задачу, чтобы изменить поле.
        </p>
      ) : null}
      {boardError ? (
        <div className="banner error">
          <span>{boardError}</span>
          <button
            type="button"
            className="ghost small"
            onClick={() => setLocalRefresh((value) => value + 1)}
          >
            Повторить
          </button>
        </div>
      ) : null}
      {boardLoading && board ? <p className="muted small">Обновление доски…</p> : null}
      {boardLoading && !board ? (
        <div className="state-wrap">
          <div className="state-card">Загрузка доски…</div>
        </div>
      ) : board ? (
        <BoardView
          groups={displayedGroups}
          groupBy={board.groupBy}
          members={members}
          permissionsByProject={permissionsByProject}
          columnsByProject={columnsByProject}
          userId={permissions?.userId ?? ""}
          movingTaskId={movingTaskId}
          fieldSettings={fieldSettings}
          fieldValuesByTask={fieldValuesByTask}
          columns={columns}
          canManageColumns={canManageProjectBoard && boardGroupBy === "status"}
          columnBusy={columnBusy}
          canCreateTasks={canCreateTasks}
          onCreateColumn={handleCreateColumn}
          onUpdateColumn={handleUpdateColumn}
          onDeleteColumn={handleDeleteColumn}
          onReorderColumns={handleReorderColumns}
          onCreateTask={handleInlineCreateTask}
          onOpenFullCreate={handleOpenFullCreate}
          onOpenTask={onOpenTask}
          onMove={(task, source, target) => {
            void handleMoveTask(task, source, target);
          }}
        />
      ) : null}
    </>
  );

  const renderTable = () => (
    <TableView
      result={tableResult}
      loading={tableLoading}
      error={tableError}
      filters={tableFilters}
      sort={tableSort}
      limit={tableLimit}
      offset={tableOffset}
      hiddenColumns={[]}
      columnOrder={[]}
      columns={columns}
      projects={projectList}
      fieldSettings={fieldSettings}
      multiProject={false}
      members={members}
      tags={tags}
      onFiltersChange={(filtersValue) => {
        setTableFilters(filtersValue);
        setTableOffset(0);
      }}
      onSortChange={(sortValue) => {
        setTableSort(sortValue);
        setTableOffset(0);
      }}
      onPageChange={(offsetValue, limitValue) => {
        setTableOffset(offsetValue);
        setTableLimit(limitValue);
      }}
      onOpenTask={onOpenTask}
      onRetry={() => setLocalRefresh((value) => value + 1)}
    />
  );

  const renderNotes = () => (
    <NotesPanel
      workspace={workspace}
      projectId={project.id}
      projectPermissions={permissions}
      projects={projectList}
      tasks={knownProjectTasks}
      refreshToken={refreshToken}
      currentUserId={permissions?.userId ?? ""}
      onOpenTask={onOpenTask}
      onOpenProject={onOpenProject}
      onDirtyChange={handleNotesDirtyChange}
    />
  );

  const calendarMatchesScope = calendarTasksScopeKey === activeCalendarScopeKey;

  const renderCalendar = () => (
    <CalendarView
      tasks={calendarMatchesScope ? calendarTasks : []}
      loading={calendarLoading || !calendarLoaded || !calendarMatchesScope}
      error={calendarMatchesScope ? calendarError : null}
      projects={projectList}
      multiProject={false}
      onOpenTask={onOpenTask}
      onRetry={() => setLocalRefresh((value) => value + 1)}
    />
  );

  return (
    <section className="project-workspace">
      <header className="topbar">
        <div>
          <p className="breadcrumb">
            {workspace.name} / {project.prefix}
          </p>
          <h1 className="project-title">
            {project.name}
            {project.archivedAt ? (
              <>
                {" "}
                <span className="chip archived">В архиве</span>
              </>
            ) : null}
          </h1>
        </div>
        <div className="topbar-actions">
          <div className="tabs" role="tablist" aria-label="Вид проекта">
            {WORKSPACE_TABS.map((item) => {
              const active = tab === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  role="tab"
                  id={`workspace-tab-${item.value}`}
                  data-tab={item.value}
                  data-tooltip={item.label}
                  aria-label={item.label}
                  aria-selected={active}
                  aria-controls="workspace-tabpanel"
                  title={item.label}
                  tabIndex={active ? 0 : -1}
                  className={`tab tab-icon-btn ${active ? "active" : ""}`}
                  onClick={() => switchTab(item.value)}
                  onKeyDown={(event) => handleTabKeyDown(event, item.value)}
                >
                  {renderTabIcon(item.value)}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {wallpaperOpen ? (
        <WallpaperPanel
          currentId={currentWallpaperId}
          workspaceCurrentId={workspace.background ?? null}
          theme={theme}
          canEdit={canManageProjectBoard}
          canEditWorkspace={canManageWorkspaceWallpaper}
          saving={wallpaperSaving}
          uploading={wallpaperUploading}
          error={wallpaperError}
          projectId={project.id}
          workspaceId={workspace.id}
          wallpaperVersion={wallpaperMeta?.checksum ?? wallpaperChecksum ?? null}
          workspaceWallpaperVersion={
            workspaceWallpaperMeta?.checksum ?? workspaceWallpaperChecksum ?? null
          }
          uploadedMeta={wallpaperMeta}
          workspaceUploadedMeta={workspaceWallpaperMeta}
          onSelect={(id, scope) => {
            void handleSelectWallpaper(id, scope);
          }}
          onUpload={handleUploadWallpaper}
          onDeleteUpload={handleDeleteWallpaper}
          onClose={() => setWallpaperOpen(false)}
        />
      ) : null}

      {metaLoading && !permissions ? (
        <div className="state-wrap">
          <div className="state-card">Загрузка проекта…</div>
        </div>
      ) : metaError && !permissions ? (
        <div className="state-wrap">
          <div className="state-card error">
            <h2>Проект недоступен</h2>
            <p>{metaError}</p>
          </div>
        </div>
      ) : (
        <>
          {actionError ? (
            <div className="banner error">
              <span>{actionError}</span>
              <button type="button" className="ghost small" onClick={() => setActionError(null)}>
                Закрыть
              </button>
            </div>
          ) : null}
          <div
            role="tabpanel"
            id="workspace-tabpanel"
            aria-labelledby={`workspace-tab-${tab}`}
            className="tab-panel"
          >
            {tab === "board"
              ? renderBoard()
              : tab === "table"
                ? renderTable()
                : tab === "calendar"
                  ? renderCalendar()
                  : renderNotes()}
          </div>
        </>
      )}

      {showNewTask ? (
        <NewTaskModal
          key={`${project.id}:${newTaskInitialColumnId ?? ""}:${newTaskInitialTitle}`}
          projectId={project.id}
          workspaceId={workspace.id}
          canManageStickers={canManageWorkspaceFieldsRole}
          columns={columns}
          initialTitle={newTaskInitialTitle}
          initialColumnId={newTaskInitialColumnId}
          onClose={closeNewTaskModal}
          onCreated={handleCreatedTask}
          onFieldsChanged={handleFieldsChanged}
        />
      ) : null}
      {fieldsOpen ? (
        <FieldSettingsPanel
          project={project}
          workspace={workspace}
          canManageProjectFields={canManageProjectFields}
          canManageWorkspaceFields={canManageWorkspaceFieldsRole}
          onClose={() => setFieldsOpen(false)}
          onFieldsChanged={handleFieldsChanged}
        />
      ) : null}
      {settingsOpen ? (
        <ProjectSettingsDialog
          key={project.id}
          project={project}
          workspace={workspace}
          permissions={permissions}
          onClose={() => setSettingsOpen(false)}
          onProjectUpdated={(updated) => onProjectUpdated?.(updated)}
          onRequestDeleteProject={
            onRequestDeleteProject
              ? (target) => {
                  setSettingsOpen(false);
                  onRequestDeleteProject(target);
                }
              : undefined
          }
        />
      ) : null}
      {automationOpen && permissions ? (
        <AutomationDialog
          project={project}
          workspace={workspace}
          permissions={permissions}
          columns={columns}
          fieldSettings={fieldSettings}
          members={members}
          onClose={() => setAutomationOpen(false)}
        />
      ) : null}
    </section>
  );
}
