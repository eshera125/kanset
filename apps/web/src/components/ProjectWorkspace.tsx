import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  ARCHIVED_FILTERS,
  TASK_PRIORITIES,
  TASK_SORT_FIELDS,
  customFieldIdFromGroupField,
  isCustomFieldGroupField,
  type ArchivedFilter,
  type BoardDto,
  type BoardGroupDto,
  type BoardGroupingField,
  type ColumnDto,
  type CreateColumnRequest,
  type ProjectDto,
  type ProjectFieldSettingDto,
  type ProjectPermissionsDto,
  type SavedViewDto,
  type SortDirection,
  type TagDto,
  type TaskDto,
  type TaskListResponse,
  type TaskPriority,
  type TaskSortField,
  type UpdateColumnRequest,
  type ViewFiltersDto,
  type ViewKind,
  type ViewSortDto,
  type WorkspaceDto,
  type WorkspaceMemberDto,
} from "@kanset/shared";
import { api } from "../api";
import { calendarScopeKey } from "../lib/calendar";
import { removeDeletedColumnFromFilters } from "../lib/columns";
import { describeApiError, errorMessage } from "../lib/errors";
import { TASK_SORT_LABELS } from "../lib/format";
import {
  buildBoardGroupingOptions,
  canManageProjectFields as hasManageFieldsPermission,
  canManageWorkspaceFields,
} from "../lib/fields";
import { decideNoteNavigationGuard } from "../lib/notes";
import {
  buildBoardParams,
  buildPaginationParams,
  buildTaskListParams,
  defaultBoardGroupField,
  fetchAllPaginatedTasks,
} from "../lib/query";
import {
  ARCHIVED_LABELS,
  applyViewToBoard,
  buildBoardFromTasks,
  buildBoardHiddenColumnOptions,
  buildBoardMoveRequest,
  buildSavedViewPayload,
  canManageSavedView,
  isMultiProjectView,
  PRIORITY_LABELS,
  resolveDialogHiddenColumns,
  resolveTaskFlagsByProject,
} from "../lib/view-utils";
import type { ResolvedTheme } from "../lib/theme";
import { validateWallpaperFile } from "../lib/wallpapers";
import { AutomationDialog } from "./AutomationDialog";
import { BoardView } from "./BoardView";
import { CalendarView } from "./CalendarView";
import { FieldSettingsPanel } from "./FieldSettingsPanel";
import { NewTaskModal } from "./NewTaskModal";
import { NotesPanel } from "./NotesPanel";
import { SavedViewDialog, type SavedViewDialogData } from "./SavedViewDialog";
import { TableView } from "./TableView";
import { WallpaperPanel } from "./WallpaperPanel";

type WorkspaceTab = "board" | "table" | "calendar" | "notes";

const WORKSPACE_TABS: readonly { value: WorkspaceTab; label: string }[] = [
  { value: "board", label: "Доска" },
  { value: "table", label: "Таблица" },
  { value: "calendar", label: "Календарь" },
  { value: "notes", label: "Заметки" },
];

interface ProjectWorkspaceProps {
  project: ProjectDto;
  projects?: ProjectDto[];
  workspace: WorkspaceDto;
  refreshToken: number;
  theme?: ResolvedTheme;
  wallpaperChecksum?: string | null;
  onOpenTask: (taskId: string) => void;
  onOpenProject?: (projectId: string, options?: { readonly discardConfirmed?: boolean }) => void;
  onNotesDirtyChange?: (dirty: boolean, noteId?: string | null, draftVersion?: number) => void;
  onColumnsChanged?: () => void;
  onProjectUpdated?: (
    project: ProjectDto,
    options?: { readonly wallpaperChecksum?: string | null },
  ) => void;
}

const defaultFilters = (): ViewFiltersDto => ({ archived: "active" });
const defaultSort = (): ViewSortDto[] => [{ field: "position", direction: "asc" }];
const firstValue = (values: readonly string[] | undefined): string => values?.[0] ?? "";
const scopeLabel = (view: SavedViewDto): string =>
  view.scopeKind === "workspace" ? "всё пространство" : "выбранные проекты";

export function ProjectWorkspace({
  project,
  projects,
  workspace,
  refreshToken,
  theme = "dark",
  wallpaperChecksum = null,
  onOpenTask,
  onOpenProject,
  onNotesDirtyChange,
  onColumnsChanged,
  onProjectUpdated,
}: ProjectWorkspaceProps) {
  const projectList = useMemo(() => projects ?? [project], [projects, project]);
  const defaultGroupField = defaultBoardGroupField(project.boardSettings.defaultGroupField);
  const resolveViewGrouping = (value: SavedViewDto["groupingField"]): BoardGroupingField =>
    value ?? defaultGroupField;
  const [tab, setTab] = useState<WorkspaceTab>("board");
  const [members, setMembers] = useState<WorkspaceMemberDto[]>([]);
  const [tags, setTags] = useState<TagDto[]>([]);
  const [columns, setColumns] = useState<ColumnDto[]>([]);
  const [permissions, setPermissions] = useState<ProjectPermissionsDto | null>(null);
  const [projectPermissions, setProjectPermissions] = useState<
    Record<string, ProjectPermissionsDto>
  >({});
  const [projectColumns, setProjectColumns] = useState<Record<string, ColumnDto[]>>({});
  const [metaLoading, setMetaLoading] = useState(true);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [views, setViews] = useState<SavedViewDto[]>([]);
  const [viewsError, setViewsError] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<SavedViewDto | null>(null);
  const [fieldSettings, setFieldSettings] = useState<ProjectFieldSettingDto[]>([]);
  const [fieldsLoaded, setFieldsLoaded] = useState(false);
  const [fieldValuesByTask, setFieldValuesByTask] = useState<
    Record<string, Record<string, unknown>>
  >({});
  const [fieldsVersion, setFieldsVersion] = useState(0);
  const [fieldsOpen, setFieldsOpen] = useState(false);
  const [automationOpen, setAutomationOpen] = useState(false);
  const [boardGroupBy, setBoardGroupBy] = useState<BoardGroupingField>(defaultGroupField);
  const [boardFilters, setBoardFilters] = useState<ViewFiltersDto>(defaultFilters);
  const [boardSort, setBoardSort] = useState<ViewSortDto[]>(defaultSort);
  const [boardSearchDraft, setBoardSearchDraft] = useState("");
  const [board, setBoard] = useState<BoardDto | null>(null);
  const [multiBoardTasks, setMultiBoardTasks] = useState<TaskDto[] | null>(null);
  const [boardLoading, setBoardLoading] = useState(false);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [showHiddenColumns, setShowHiddenColumns] = useState(false);
  const [tableFilters, setTableFilters] = useState<ViewFiltersDto>(defaultFilters);
  const [tableSort, setTableSort] = useState<ViewSortDto[]>(defaultSort);
  const [tableHiddenColumns, setTableHiddenColumns] = useState<string[]>([]);
  const [tableColumnOrder, setTableColumnOrder] = useState<string[]>([]);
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
  const [dialogMode, setDialogMode] = useState<"create" | "edit" | null>(null);
  const [wallpaperOpen, setWallpaperOpen] = useState(false);
  const [wallpaperSaving, setWallpaperSaving] = useState(false);
  const [wallpaperUploading, setWallpaperUploading] = useState(false);
  const [wallpaperError, setWallpaperError] = useState<string | null>(null);
  const [wallpaperMeta, setWallpaperMeta] = useState<{
    readonly mime: string;
    readonly size: number;
    readonly checksum: string;
  } | null>(null);

  const loadViews = useCallback(async () => {
    try {
      const [projectList, workspaceList] = await Promise.all([
        api.listProjectViews(project.id),
        api.listWorkspaceViews(workspace.id).catch(() => [] as SavedViewDto[]),
      ]);
      const merged = new Map<string, SavedViewDto>();
      for (const view of projectList) {
        merged.set(view.id, view);
      }
      for (const view of workspaceList) {
        if (
          (view.scopeKind === "workspace" || view.scopeProjectIds.includes(project.id)) &&
          !merged.has(view.id)
        ) {
          merged.set(view.id, view);
        }
      }
      const list = [...merged.values()];
      setViews(list);
      setViewsError(null);
      setActiveView((current) => {
        if (!current) {
          return null;
        }
        return list.find((view) => view.id === current.id) ?? null;
      });
    } catch (caught) {
      setViewsError(errorMessage(caught));
    }
  }, [project.id, workspace.id]);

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
    void loadViews();
    return () => {
      cancelled = true;
    };
  }, [project.id, workspace.id, loadViews, refreshToken]);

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

  useEffect(() => {
    setBoardSearchDraft(boardFilters.search ?? "");
  }, [boardFilters.search]);

  const permissionsReady = permissions !== null;
  const multiProject = isMultiProjectView(activeView);
  const isMultiBoard = tab === "board" && multiProject && activeView !== null;
  const isMultiTable = tab === "table" && multiProject && activeView !== null;
  const boardArchivedFilter = boardFilters.archived;
  const activeViewId = activeView?.id ?? null;
  const activeViewUpdatedAt = activeView?.updatedAt ?? null;
  const activeCalendarView = activeView?.kind === "calendar" ? activeView : null;
  const activeCalendarViewId = activeCalendarView?.id ?? null;
  const activeCalendarScopeKey = calendarScopeKey(project.id, activeCalendarView);

  useEffect(() => {
    if (tab !== "board" || !permissionsReady) {
      return;
    }
    let cancelled = false;
    setBoardLoading(true);
    setBoardError(null);
    if (isMultiBoard && activeViewId) {
      setBoard(null);
      fetchAllPaginatedTasks((limit, offset) =>
        api.getViewTasks(activeViewId, buildPaginationParams(limit, offset)),
      )
        .then((tasks) => {
          if (!cancelled) {
            setMultiBoardTasks(tasks);
          }
        })
        .catch((caught) => {
          if (!cancelled) {
            setMultiBoardTasks(null);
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
    }
    setMultiBoardTasks(null);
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
    isMultiBoard,
    activeViewId,
    activeViewUpdatedAt,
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
    const request =
      isMultiTable && activeViewId
        ? api.getViewTasks(activeViewId, buildPaginationParams(tableLimit, tableOffset))
        : api.listTasks(
            project.id,
            buildTaskListParams(tableFilters, tableSort, tableLimit, tableOffset),
          );
    request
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
    isMultiTable,
    activeViewId,
    activeViewUpdatedAt,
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
    const request = activeCalendarViewId
      ? fetchAllPaginatedTasks((limit, offset) =>
          api.getViewTasks(activeCalendarViewId, buildPaginationParams(limit, offset)),
        )
      : fetchAllPaginatedTasks((limit, offset) =>
          api.listTasks(
            project.id,
            buildTaskListParams(
              { archived: "active" },
              [{ field: "dueDate", direction: "asc" }],
              limit,
              offset,
            ),
          ),
        );
    request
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
  }, [
    project.id,
    tab,
    permissionsReady,
    activeCalendarViewId,
    activeCalendarScopeKey,
    localRefresh,
    refreshToken,
  ]);

  const applyView = (view: SavedViewDto) => {
    setActionError(null);
    if (view.kind === "board") {
      setActiveView(view);
      setTab("board");
      setBoardGroupBy(resolveViewGrouping(view.groupingField));
      setBoardFilters({ ...view.filters, archived: view.filters.archived ?? "active" });
      setBoardSort(view.sort.length > 0 ? view.sort : defaultSort());
      setShowHiddenColumns(false);
      return;
    }
    if (view.kind === "table") {
      setActiveView(view);
      setTab("table");
      setTableFilters({ ...view.filters, archived: view.filters.archived ?? "active" });
      setTableSort(view.sort.length > 0 ? view.sort : defaultSort());
      setTableHiddenColumns(view.hiddenColumns);
      setTableColumnOrder(view.columnOrder);
      setTableOffset(0);
      return;
    }
    if (view.kind === "calendar") {
      setActiveView(view);
      setTab("calendar");
      return;
    }
    setActionError("Неизвестный тип представления.");
  };

  const clearActiveView = () => {
    setActiveView(null);
    setBoardGroupBy(defaultGroupField);
    setBoardFilters(defaultFilters());
    setBoardSort(defaultSort());
    setShowHiddenColumns(false);
    setTableFilters(defaultFilters());
    setTableSort(defaultSort());
    setTableHiddenColumns([]);
    setTableColumnOrder([]);
    setTableOffset(0);
    setActionError(null);
  };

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
    if (activeView && activeView.kind !== nextTab) {
      setActiveView(null);
    }
    return true;
  };

  const togglePin = async () => {
    if (!activeView) {
      return;
    }
    setActionError(null);
    try {
      const updated = await api.updateView(activeView.id, { pinned: !activeView.pinned });
      setActiveView(updated);
      await loadViews();
    } catch (caught) {
      setActionError(errorMessage(caught));
    }
  };

  const deleteView = async (view: SavedViewDto) => {
    if (!window.confirm(`Удалить представление «${view.name}»?`)) {
      return;
    }
    setActionError(null);
    try {
      await api.deleteView(view.id);
      if (activeView?.id === view.id) {
        clearActiveView();
      }
      await loadViews();
    } catch (caught) {
      setActionError(errorMessage(caught));
    }
  };

  const fullColumnsByProject = useMemo<Record<string, readonly ColumnDto[]>>(() => {
    const next: Record<string, readonly ColumnDto[]> = { ...projectColumns };
    if (columns.length > 0) {
      next[project.id] = columns;
    }
    return next;
  }, [projectColumns, project.id, columns]);

  const activeBoard = useMemo(() => {
    if (isMultiBoard) {
      return multiBoardTasks
        ? buildBoardFromTasks({
            projectId: project.id,
            groupBy: boardGroupBy,
            boardSettings: project.boardSettings,
            columns,
            columnsByProject: fullColumnsByProject,
            members,
            tags,
            projects: projectList,
            fieldSettings,
            fieldValuesByTask,
            tasks: multiBoardTasks,
          })
        : null;
    }
    return board;
  }, [
    isMultiBoard,
    multiBoardTasks,
    project.id,
    project.boardSettings,
    boardGroupBy,
    columns,
    fullColumnsByProject,
    members,
    tags,
    projectList,
    fieldSettings,
    fieldValuesByTask,
    board,
  ]);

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
    return ids.join("|");
  }, [fieldSettings, boardGroupBy]);
  const cardTaskIds = useMemo(() => {
    if (!activeBoard) {
      return [];
    }
    const ids = new Set<string>();
    for (const group of activeBoard.columns) {
      for (const task of group.tasks) {
        ids.add(task.id);
      }
    }
    return [...ids].sort();
  }, [activeBoard]);
  const cardTaskIdsKey = cardTaskIds.join("|");

  useEffect(() => {
    if (!permissionsReady || trackedFieldIdsKey.length === 0 || cardTaskIdsKey.length === 0) {
      setFieldValuesByTask({});
      return;
    }
    let cancelled = false;
    const requests = cardTaskIdsKey.split("|").map((taskId) =>
      api
        .getTaskFieldValues(taskId)
        .then((response) => [taskId, response.fieldValues] as const)
        .catch(() => [taskId, {} as Record<string, unknown>] as const),
    );
    Promise.all(requests).then((entries) => {
      if (!cancelled) {
        setFieldValuesByTask(Object.fromEntries(entries));
      }
    });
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

  const handleDialogSubmit = async (data: SavedViewDialogData) => {
    const editingView = dialogMode === "edit" ? activeView : null;
    const base = buildSavedViewPayload({
      ...data,
      columnOrder:
        data.kind === "table"
          ? tableColumnOrder
          : editingView?.kind === "board"
            ? editingView.columnOrder
            : [],
      previousKind: editingView?.kind ?? null,
      previousGroupingField:
        editingView?.kind === "board" ? resolveViewGrouping(editingView.groupingField) : null,
    });
    if (dialogMode === "edit" && activeView) {
      const updated = await api.updateView(activeView.id, base);
      setDialogMode(null);
      applyView(updated);
      await loadViews();
      return;
    }
    const created =
      data.scopeKind === "workspace"
        ? await api.createWorkspaceView(workspace.id, { ...base, scopeKind: "workspace" })
        : await api.createProjectView(project.id, { ...base, scopeKind: "project" });
    setDialogMode(null);
    applyView(created);
    await loadViews();
  };

  const extraProjectIdsKey = useMemo(() => {
    if (!isMultiBoard || !multiBoardTasks) {
      return "";
    }
    const ids = new Set<string>();
    for (const task of multiBoardTasks) {
      if (task.projectId !== project.id) {
        ids.add(task.projectId);
      }
    }
    return [...ids].sort().join(",");
  }, [isMultiBoard, multiBoardTasks, project.id]);

  useEffect(() => {
    setProjectPermissions({});
    setProjectColumns({});
  }, [workspace.id, project.id, refreshToken]);

  useEffect(() => {
    if (!extraProjectIdsKey) {
      return;
    }
    let cancelled = false;
    const ids = extraProjectIdsKey.split(",");
    for (const projectId of ids) {
      api
        .getPermissions(projectId)
        .then((value) => {
          if (!cancelled) {
            setProjectPermissions((current) => ({ ...current, [projectId]: value }));
          }
        })
        .catch(() => {
          if (!cancelled) {
            setProjectPermissions((current) => {
              if (!(projectId in current)) {
                return current;
              }
              const next = { ...current };
              delete next[projectId];
              return next;
            });
          }
        });
      api
        .listColumns(projectId)
        .then((value) => {
          if (!cancelled) {
            setProjectColumns((current) => ({ ...current, [projectId]: value }));
          }
        })
        .catch(() => {
          if (!cancelled) {
            setProjectColumns((current) => {
              if (!(projectId in current)) {
                return current;
              }
              const next = { ...current };
              delete next[projectId];
              return next;
            });
          }
        });
    }
    return () => {
      cancelled = true;
    };
  }, [extraProjectIdsKey, workspace.id, project.id, refreshToken]);

  const permissionsByProject = useMemo<Record<string, ProjectPermissionsDto>>(() => {
    if (!permissions) {
      return projectPermissions;
    }
    return { ...projectPermissions, [permissions.projectId]: permissions };
  }, [permissions, projectPermissions]);

  const columnsByProject = useMemo<Record<string, readonly Pick<ColumnDto, "id">[]>>(() => {
    const next: Record<string, readonly Pick<ColumnDto, "id">[]> = { ...projectColumns };
    if (columns.length > 0) {
      next[project.id] = columns;
    } else if (board && board.projectId === project.id && board.groupBy === "status") {
      next[project.id] = board.columns
        .filter((group) => group.kind === "column")
        .map((group) => ({ id: group.id }));
    }
    return next;
  }, [projectColumns, project.id, columns, board]);

  const currentUserId = permissions?.userId ?? "";

  const handleMoveTask = async (task: TaskDto, source: BoardGroupDto, target: BoardGroupDto) => {
    if (!activeBoard || source.key === target.key) {
      return;
    }
    if (!resolveTaskFlagsByProject(permissionsByProject, task, currentUserId).edit_tasks) {
      setActionError("Недостаточно прав для перемещения этой задачи.");
      return;
    }
    const request = buildBoardMoveRequest(
      task,
      activeBoard.groupBy,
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
    const previousMultiTasks = multiBoardTasks;
    if (isMultiBoard && multiBoardTasks) {
      setMultiBoardTasks(
        multiBoardTasks.map((item) => {
          if (item.id !== task.id) {
            return item;
          }
          if (request.groupBy === "status" && request.columnId) {
            return { ...item, columnId: request.columnId };
          }
          if (request.groupBy === "priority" && request.priority) {
            return { ...item, priority: request.priority };
          }
          if (request.groupBy === "responsible") {
            return { ...item, responsible: request.responsibleUserId ?? null };
          }
          return item;
        }),
      );
    } else if (board) {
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
    }
    try {
      await api.moveBoardTask(task.projectId, request);
      setLocalRefresh((value) => value + 1);
    } catch (caught) {
      setBoard(previousBoard);
      setMultiBoardTasks(previousMultiTasks);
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

  const handleCreatedTask = (task: TaskDto) => {
    setShowNewTask(false);
    setLocalRefresh((value) => value + 1);
    onOpenTask(task.id);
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
    if (multiBoardTasks) {
      for (const task of multiBoardTasks) {
        map.set(task.id, task);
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
  }, [board, multiBoardTasks, tableResult, calendarTasks]);

  const dialogInitialName = dialogMode === "edit" && activeView ? activeView.name : "";
  const dialogInitialKind: ViewKind =
    dialogMode === "edit" && activeView ? activeView.kind : tab === "notes" ? "board" : tab;
  const dialogInitialScope: "project" | "workspace" =
    dialogMode === "edit" && activeView && activeView.scopeKind === "workspace"
      ? "workspace"
      : "project";
  const dialogInitialGrouping: BoardGroupingField = boardGroupBy;
  const dialogInitialFiltersByKind: Record<"board" | "table", ViewFiltersDto> = {
    board: boardFilters,
    table: tableFilters,
  };
  const dialogInitialSortByKind: Record<"board" | "table", ViewSortDto[]> = {
    board: boardSort,
    table: tableSort,
  };
  const dialogInitialHidden: string[] =
    dialogMode === "edit" && activeView
      ? dialogInitialKind === "calendar"
        ? []
        : resolveDialogHiddenColumns({
            kind: dialogInitialKind === "table" ? "table" : "board",
            groupingField: dialogInitialGrouping,
            previousGroupingField: resolveViewGrouping(activeView.groupingField),
            hiddenColumns: activeView.hiddenColumns,
            options: buildBoardHiddenColumnOptions({
              groupBy: dialogInitialGrouping,
              activeBoard,
              columns,
              members,
              tags,
            }),
          })
      : tab === "table"
        ? tableHiddenColumns
        : [];
  const dialogInitialPinned = dialogMode === "edit" && activeView ? activeView.pinned : false;

  const canCreateTasks = permissions?.projectFlags.edit_tasks ?? false;
  const canManageProjectBoard = permissions?.projectFlags.manage_board ?? false;
  const canManageProjectFields = hasManageFieldsPermission(permissions);
  const canManageWorkspaceFieldsRole = canManageWorkspaceFields(workspace.role);
  const handleFieldsChanged = () => {
    setFieldsVersion((value) => value + 1);
  };
  const canManageViewItem = (view: SavedViewDto): boolean =>
    canManageSavedView(view, currentUserId, workspace.role, canManageProjectBoard);
  const canManageActiveView = activeView ? canManageViewItem(activeView) : false;
  const boardPrimarySort: ViewSortDto = boardSort[0] ?? { field: "position", direction: "asc" };
  const currentWallpaperId = project.background ?? null;

  const handleSelectWallpaper = async (background: string | null) => {
    if (!canManageProjectBoard) {
      return;
    }
    if (currentWallpaperId === background) {
      setWallpaperOpen(false);
      return;
    }
    setWallpaperSaving(true);
    setWallpaperError(null);
    try {
      const updated = await api.updateProject(project.id, { background });
      setWallpaperMeta(null);
      onProjectUpdated?.(updated, { wallpaperChecksum: null });
      setWallpaperOpen(false);
    } catch (caught) {
      setWallpaperError(errorMessage(caught));
    } finally {
      setWallpaperSaving(false);
    }
  };

  const handleUploadWallpaper = async (file: File) => {
    if (!canManageProjectBoard) {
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
      const response = await api.uploadProjectWallpaper(project.id, file, validation.mime);
      setWallpaperMeta({
        mime: response.wallpaper.mime,
        size: response.wallpaper.size,
        checksum: response.wallpaper.checksum,
      });
      onProjectUpdated?.(response.project, { wallpaperChecksum: response.wallpaper.checksum });
    } catch (caught) {
      setWallpaperError(errorMessage(caught));
    } finally {
      setWallpaperUploading(false);
    }
  };

  const handleDeleteWallpaper = async () => {
    if (!canManageProjectBoard) {
      return;
    }
    setWallpaperSaving(true);
    setWallpaperError(null);
    try {
      const updated = await api.deleteProjectWallpaper(project.id);
      setWallpaperMeta(null);
      onProjectUpdated?.(updated, { wallpaperChecksum: null });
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

  const updateBoardFilters = (patch: Partial<ViewFiltersDto>) => {
    setBoardFilters((current) => ({ ...current, ...patch }));
  };

  const updateBoardPrimarySort = (next: ViewSortDto) => {
    setBoardSort((current) => (current.length > 1 ? [next, ...current.slice(1)] : [next]));
  };

  const activeBoardView = activeView?.kind === "board" ? activeView : null;
  const boardView =
    activeBoardView && activeBoard
      ? {
          ...activeBoardView,
          hiddenColumns: resolveDialogHiddenColumns({
            kind: "board",
            groupingField: activeBoard.groupBy,
            previousGroupingField: resolveViewGrouping(activeBoardView.groupingField),
            hiddenColumns: activeBoardView.hiddenColumns,
            options: buildBoardHiddenColumnOptions({
              groupBy: activeBoard.groupBy,
              activeBoard,
              columns,
              members,
              tags,
            }),
          }),
          columnOrder:
            resolveViewGrouping(activeBoardView.groupingField) === activeBoard.groupBy
              ? activeBoardView.columnOrder
              : [],
        }
      : activeBoardView;
  const displayedGroups = activeBoard
    ? applyViewToBoard(
        activeBoard,
        boardView,
        showHiddenColumns,
        isMultiBoard ? undefined : { filters: boardFilters, sort: boardSort },
      )
    : [];

  const renderViewsBar = () => (
    <section className="views-bar">
      <span className="views-label">Представления</span>
      <div className="view-chips">
        {views.map((view) => {
          const canManage = canManageViewItem(view);
          const chipClass = `view-chip ${activeView?.id === view.id ? "active" : ""}`;
          return (
            <div key={view.id} className={chipClass}>
              <button
                type="button"
                className="view-apply"
                title={`${view.kind} · ${view.scopeKind}`}
                onClick={() => applyView(view)}
              >
                {view.name}
                <span className="view-kind">
                  {view.kind === "board"
                    ? "доска"
                    : view.kind === "table"
                      ? "таблица"
                      : "календарь"}
                </span>
                {view.pinned ? <span className="pin-mark">закреплено</span> : null}
              </button>
              {canManage ? (
                <button
                  type="button"
                  className="view-delete"
                  aria-label={`Удалить ${view.name}`}
                  onClick={() => void deleteView(view)}
                >
                  ×
                </button>
              ) : null}
            </div>
          );
        })}
        {views.length === 0 ? (
          <span className="muted small">Сохранённых представлений пока нет.</span>
        ) : null}
      </div>
      <div className="view-actions">
        <button
          type="button"
          className="ghost small"
          disabled={tab === "notes"}
          title={tab === "notes" ? "Сохранение представлений недоступно для заметок." : undefined}
          onClick={() => setDialogMode("create")}
        >
          Сохранить представление
        </button>
        {activeView && canManageActiveView ? (
          <button type="button" className="ghost small" onClick={() => setDialogMode("edit")}>
            Обновить
          </button>
        ) : null}
        {activeView && canManageActiveView ? (
          <button type="button" className="ghost small" onClick={() => void togglePin()}>
            {activeView.pinned ? "Открепить" : "Закрепить"}
          </button>
        ) : null}
        {activeView ? (
          <button type="button" className="ghost small" onClick={clearActiveView}>
            Сбросить
          </button>
        ) : null}
      </div>
    </section>
  );

  const renderBoard = () => (
    <>
      {isMultiBoard && activeView ? (
        <div className="banner muted-banner">
          <span>
            Область: {scopeLabel(activeView)}. Показаны задачи из всех доступных проектов области по
            сохранённым фильтрам и сортировке.
          </span>
        </div>
      ) : null}
      <div className="toolbar">
        <label className="inline-field">
          <span>Группировка</span>
          <select
            value={boardGroupBy}
            onChange={(event) => setBoardGroupBy(event.target.value as BoardGroupingField)}
          >
            {buildBoardGroupingOptions(fieldSettings, boardGroupBy).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={showHiddenColumns}
            onChange={(event) => setShowHiddenColumns(event.target.checked)}
          />
          <span>Показать скрытые колонки</span>
        </label>
        <form
          className="search-form"
          onSubmit={(event) => {
            event.preventDefault();
            updateBoardFilters({ search: boardSearchDraft.trim() || undefined });
          }}
        >
          <input
            type="search"
            value={boardSearchDraft}
            disabled={isMultiBoard}
            onChange={(event) => setBoardSearchDraft(event.target.value)}
            placeholder="Поиск по названию и описанию"
            aria-label="Поиск задач на доске"
          />
          <button type="submit" className="ghost small" disabled={isMultiBoard}>
            Найти
          </button>
        </form>
        <label className="inline-field">
          <span>Статус</span>
          <select
            value={firstValue(boardFilters.statusIds)}
            disabled={isMultiBoard}
            onChange={(event) =>
              updateBoardFilters({
                statusIds: event.target.value ? [event.target.value] : undefined,
              })
            }
          >
            <option value="">Все</option>
            {columns.map((column) => (
              <option key={column.id} value={column.id}>
                {column.name}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>Приоритет</span>
          <select
            value={firstValue(boardFilters.priorities)}
            disabled={isMultiBoard}
            onChange={(event) =>
              updateBoardFilters({
                priorities: event.target.value ? [event.target.value as TaskPriority] : undefined,
              })
            }
          >
            <option value="">Все</option>
            {TASK_PRIORITIES.map((priority) => (
              <option key={priority} value={priority}>
                {PRIORITY_LABELS[priority]}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>Назначенный</span>
          <select
            value={firstValue(boardFilters.assigneeIds)}
            disabled={isMultiBoard}
            onChange={(event) =>
              updateBoardFilters({
                assigneeIds: event.target.value ? [event.target.value] : undefined,
              })
            }
          >
            <option value="">Все</option>
            {members.map((member) => (
              <option key={member.userId} value={member.userId}>
                {member.displayName}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>Ответственный</span>
          <select
            value={firstValue(boardFilters.responsibleIds)}
            disabled={isMultiBoard}
            onChange={(event) =>
              updateBoardFilters({
                responsibleIds: event.target.value ? [event.target.value] : undefined,
              })
            }
          >
            <option value="">Все</option>
            <option value="none">Не назначен</option>
            {members.map((member) => (
              <option key={member.userId} value={member.userId}>
                {member.displayName}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>Тег</span>
          <select
            value={firstValue(boardFilters.tagIds)}
            disabled={isMultiBoard}
            onChange={(event) =>
              updateBoardFilters({
                tagIds: event.target.value ? [event.target.value] : undefined,
              })
            }
          >
            <option value="">Все</option>
            {tags.map((tag) => (
              <option key={tag.id} value={tag.id}>
                {tag.name}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>Архив</span>
          <select
            value={boardFilters.archived ?? "active"}
            disabled={isMultiBoard}
            onChange={(event) =>
              updateBoardFilters({ archived: event.target.value as ArchivedFilter })
            }
          >
            {ARCHIVED_FILTERS.map((value) => (
              <option key={value} value={value}>
                {ARCHIVED_LABELS[value]}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>Сортировка</span>
          <select
            value={boardPrimarySort.field}
            disabled={isMultiBoard}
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
          disabled={isMultiBoard}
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
        <button
          type="button"
          className="ghost small"
          disabled={isMultiBoard}
          onClick={() => {
            setBoardSearchDraft("");
            setBoardFilters(defaultFilters());
            setBoardSort(defaultSort());
          }}
        >
          Сбросить фильтры
        </button>
        {activeBoard?.boardSettings.doneColumnId ? (
          <span className="muted small">Готовая колонка настроена</span>
        ) : null}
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
      {boardLoading && activeBoard ? <p className="muted small">Обновление доски…</p> : null}
      {boardLoading && !activeBoard ? (
        <div className="state-wrap">
          <div className="state-card">Загрузка доски…</div>
        </div>
      ) : activeBoard ? (
        <BoardView
          groups={displayedGroups}
          groupBy={activeBoard.groupBy}
          members={members}
          permissionsByProject={permissionsByProject}
          columnsByProject={columnsByProject}
          userId={permissions?.userId ?? ""}
          movingTaskId={movingTaskId}
          fieldSettings={fieldSettings}
          fieldValuesByTask={fieldValuesByTask}
          columns={columns}
          canManageColumns={canManageProjectBoard && !isMultiBoard && boardGroupBy === "status"}
          columnBusy={columnBusy}
          onCreateColumn={handleCreateColumn}
          onUpdateColumn={handleUpdateColumn}
          onDeleteColumn={handleDeleteColumn}
          onReorderColumns={handleReorderColumns}
          onOpenTask={onOpenTask}
          onMove={(task, source, target) => {
            void handleMoveTask(task, source, target);
          }}
        />
      ) : null}
    </>
  );

  const renderTable = () => (
    <>
      {isMultiTable && activeView ? (
        <div className="banner muted-banner">
          <span>
            Область: {scopeLabel(activeView)}. Показаны задачи из всех доступных проектов области по
            сохранённым фильтрам и сортировке.
          </span>
        </div>
      ) : null}
      <TableView
        result={tableResult}
        loading={tableLoading}
        error={tableError}
        filters={tableFilters}
        sort={tableSort}
        limit={tableLimit}
        offset={tableOffset}
        hiddenColumns={tableHiddenColumns}
        columnOrder={tableColumnOrder}
        columns={columns}
        projects={projectList}
        multiProject={isMultiTable}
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
    </>
  );

  const renderNotes = () => (
    <NotesPanel
      workspace={workspace}
      projectId={project.id}
      projectPermissions={permissions}
      projects={projectList}
      tasks={knownProjectTasks}
      currentUserId={permissions?.userId ?? ""}
      onOpenTask={onOpenTask}
      onOpenProject={onOpenProject}
      onDirtyChange={handleNotesDirtyChange}
    />
  );

  const calendarMatchesScope = calendarTasksScopeKey === activeCalendarScopeKey;

  const renderCalendar = () => (
    <>
      {multiProject && activeView ? (
        <div className="banner muted-banner">
          <span>
            Область: {scopeLabel(activeView)}. Показаны задачи со сроками из всех доступных проектов
            области.
          </span>
        </div>
      ) : null}
      <CalendarView
        tasks={calendarMatchesScope ? calendarTasks : []}
        loading={calendarLoading || !calendarLoaded || !calendarMatchesScope}
        error={calendarMatchesScope ? calendarError : null}
        projects={projectList}
        multiProject={multiProject}
        savedViewName={activeView?.kind === "calendar" ? activeView.name : null}
        onOpenTask={onOpenTask}
        onRetry={() => setLocalRefresh((value) => value + 1)}
      />
    </>
  );

  return (
    <section className="project-workspace">
      <header className="topbar">
        <div>
          <p className="breadcrumb">
            {workspace.name} / {project.prefix}
          </p>
          <h1 className="project-title">{project.name}</h1>
        </div>
        <div className="topbar-actions">
          <button
            type="button"
            className="ghost"
            aria-expanded={fieldsOpen}
            aria-controls="project-fields-panel"
            onClick={() => setFieldsOpen(true)}
          >
            Поля
          </button>
          {permissions === null || permissions.projectFlags.view_project ? (
            <button
              type="button"
              className="ghost"
              aria-expanded={automationOpen}
              aria-controls="project-automations-panel"
              disabled={permissions === null}
              title={permissions === null ? "Проверка прав…" : "Настройки автоматизаций проекта"}
              onClick={() => {
                setActionError(null);
                setAutomationOpen(true);
              }}
            >
              Автоматизации
            </button>
          ) : null}
          <button
            type="button"
            className="ghost"
            aria-expanded={wallpaperOpen}
            aria-controls="project-wallpaper-panel"
            onClick={() => {
              setWallpaperError(null);
              setWallpaperOpen((open) => !open);
            }}
          >
            Обои
          </button>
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
                  aria-selected={active}
                  aria-controls="workspace-tabpanel"
                  tabIndex={active ? 0 : -1}
                  className={`tab ${active ? "active" : ""}`}
                  onClick={() => switchTab(item.value)}
                  onKeyDown={(event) => handleTabKeyDown(event, item.value)}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className="primary"
            disabled={!canCreateTasks}
            title={
              permissions && !canCreateTasks ? "Недостаточно прав для создания задач." : undefined
            }
            onClick={() => setShowNewTask(true)}
          >
            Новая задача
          </button>
        </div>
      </header>

      {wallpaperOpen ? (
        <WallpaperPanel
          currentId={currentWallpaperId}
          theme={theme}
          canEdit={canManageProjectBoard}
          saving={wallpaperSaving}
          uploading={wallpaperUploading}
          error={wallpaperError}
          projectId={project.id}
          wallpaperVersion={wallpaperMeta?.checksum ?? wallpaperChecksum ?? null}
          uploadedMeta={wallpaperMeta}
          onSelect={(id) => {
            void handleSelectWallpaper(id);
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
          {viewsError ? (
            <div className="banner error">
              <span>{viewsError}</span>
              <button type="button" className="ghost small" onClick={() => void loadViews()}>
                Повторить
              </button>
            </div>
          ) : null}
          {tab !== "notes" ? renderViewsBar() : null}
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
          projectId={project.id}
          columns={columns}
          onClose={() => setShowNewTask(false)}
          onCreated={handleCreatedTask}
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
      {dialogMode ? (
        <SavedViewDialog
          key={`${dialogMode}:${activeView?.id ?? "new"}:${tab}:${boardGroupBy}`}
          mode={dialogMode}
          initialName={dialogInitialName}
          initialKind={dialogInitialKind}
          initialScopeKind={dialogInitialScope}
          initialGroupingField={dialogInitialGrouping}
          initialFiltersByKind={dialogInitialFiltersByKind}
          initialSortByKind={dialogInitialSortByKind}
          initialHiddenColumns={dialogInitialHidden}
          initialPinned={dialogInitialPinned}
          activeBoard={activeBoard}
          columns={columns}
          members={members}
          tags={tags}
          fieldSettings={fieldSettings}
          onSubmit={handleDialogSubmit}
          onClose={() => setDialogMode(null)}
        />
      ) : null}
    </section>
  );
}
