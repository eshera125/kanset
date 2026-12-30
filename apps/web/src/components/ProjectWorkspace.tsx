import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  TASK_SORT_FIELDS,
  customFieldIdFromGroupField,
  isCustomFieldGroupField,
  type ArchiveDoneColumnResult,
  type BoardDto,
  type BoardGroupDto,
  type BoardGroupingField,
  type ColumnDto,
  type CreateColumnRequest,
  type CreateTaskRequest,
  type ProjectDto,
  type ProjectFieldSettingDto,
  type ProjectPermissionsDto,
  type SortDirection,
  type TagDto,
  type TaskCoverMimeType,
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
import {
  confirmDiscardComposer,
  matchesExpandedComposerGroup,
  resolveRestorableComposerDraft,
  type ComposerDraftSnapshot,
  type ComposerFocusTarget,
  type ExpandedComposerTarget,
} from "../lib/composer";
import { removeDeletedColumnFromFilters } from "../lib/columns";
import {
  columnPreferencesStorageKey,
  emptyColumnPreferences,
  readStoredColumnPreferences,
  writeStoredColumnPreferences,
  type ColumnPreferences,
} from "../lib/column-preferences";
import { ApiError, errorMessage, isAccessError } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY } from "../lib/escape-stack";
import { TASK_SORT_LABELS } from "../lib/format";
import {
  buildBoardGroupingOptions,
  canManageProjectFields as hasManageFieldsPermission,
  canManageWorkspaceFields,
  collectBoardTaskIds,
  loadTaskFieldValuesBatch,
} from "../lib/fields";
import { activeFilterCount, resetTaskFilters } from "../lib/filters";
import { type SelectedTaskEntry } from "../lib/board-selection";
import { decideNoteNavigationGuard } from "../lib/notes";
import type { SubtaskTemplate } from "../lib/subtask-templates";
import {
  createSubtaskFromTemplateApi,
  patchBoardTask,
  runWorkspaceBulkBatch,
} from "../lib/task-actions";
import {
  buildBoardParams,
  buildTaskListParams,
  defaultBoardGroupField,
  fetchAllPaginatedTasks,
} from "../lib/query";
import {
  buildArchiveTaskParams,
  type ArchiveTaskPage,
  type ArchiveTaskQuery,
} from "../lib/task-archive";
import {
  applyViewToBoard,
  buildBoardGroupCreatePayload,
  buildBoardMoveRequest,
  resolveTaskFlagsByProject,
} from "../lib/view-utils";
import { AutomationDialog } from "./AutomationDialog";
import { createPortal } from "react-dom";
import { useMobileLayout } from "./BottomSheet";
import { PopoverMenu } from "./PopoverMenu";
import { BoardView } from "./BoardView";
import { CalendarView } from "./CalendarView";
import { DetailsMenu } from "./DetailsMenu";
import { FieldSettingsPanel } from "./FieldSettingsPanel";
import { NavIcon } from "./NavIcons";
import { NewTaskModal } from "./NewTaskModal";
import { NotesPanel } from "./NotesPanel";
import { ProjectSettingsDialog } from "./ProjectSettingsDialog";
import { TableView } from "./TableView";
import { ActiveFilterChips, TaskFilterBar } from "./TaskFilterBar";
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
      return <NavIcon name="board" size={16} />;
    case "table":
      return <NavIcon name="table" size={16} />;
    case "calendar":
      return <NavIcon name="calendar" size={16} />;
    case "notes":
      return <NavIcon name="notes" size={16} />;
  }
};

interface ProjectWorkspaceProps {
  columnsSlot?: HTMLElement | null;
  project: ProjectDto;
  projects?: ProjectDto[];
  workspace: WorkspaceDto;
  refreshToken: number;
  banners?: ReactNode;
  action: { projectId: string; action: ProjectMenuAction } | null;
  onActionHandled: () => void;
  onOpenTask: (taskId: string) => void;
  onOpenProject?: (projectId: string, options?: { readonly discardConfirmed?: boolean }) => void;
  onNotesDirtyChange?: (dirty: boolean, noteId?: string | null, draftVersion?: number) => void;
  onComposerDirtyChange?: (dirty: boolean) => void;
  onColumnsChanged?: () => void;
  onProjectUpdated?: (project: ProjectDto) => void;
  onRequestDeleteProject?: (project: ProjectDto) => void;
  cardCodeVisible?: boolean;
  cardProjectVisible?: boolean;
  defaultCardColor?: string | null;
  defaultColumnColor?: string | null;
}

const defaultFilters = (): ViewFiltersDto => ({ archived: "active" });
const defaultSort = (): ViewSortDto[] => [{ field: "position", direction: "asc" }];

export function ProjectWorkspace({
  columnsSlot,
  project,
  projects,
  workspace,
  refreshToken,
  banners,
  action,
  onActionHandled,
  onOpenTask,
  onOpenProject,
  onNotesDirtyChange,
  onComposerDirtyChange,
  onColumnsChanged,
  onProjectUpdated,
  onRequestDeleteProject,
  cardCodeVisible = true,
  cardProjectVisible = true,
  defaultCardColor = null,
  defaultColumnColor = null,
}: ProjectWorkspaceProps) {
  const projectList = useMemo(() => projects ?? [project], [projects, project]);
  const defaultGroupField = defaultBoardGroupField(project.boardSettings.defaultGroupField);
  const [tab, setTab] = useState<WorkspaceTab>("board");
  const [members, setMembers] = useState<WorkspaceMemberDto[]>([]);
  const [tags, setTags] = useState<TagDto[]>([]);
  const [columns, setColumns] = useState<ColumnDto[]>([]);
  const [mirrorColumnsByProject, setMirrorColumnsByProject] = useState<
    Record<string, readonly { readonly id: string; readonly name: string }[]>
  >({});
  const [mirrorPermissionsByProject, setMirrorPermissionsByProject] = useState<
    Record<string, ProjectPermissionsDto>
  >({});
  const [permissions, setPermissions] = useState<ProjectPermissionsDto | null>(null);
  const [metaLoading, setMetaLoading] = useState(true);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [metaRetryToken, setMetaRetryToken] = useState(0);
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
  const [columnPreferences, setColumnPreferences] =
    useState<ColumnPreferences>(emptyColumnPreferences);
  const columnPreferencesKeyRef = useRef<string | null>(null);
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
  const [highlightedTaskId, setHighlightedTaskId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [movingTaskId, setMovingTaskId] = useState<string | null>(null);
  const [columnBusy, setColumnBusy] = useState(false);
  const [showNewTask, setShowNewTask] = useState(false);
  const [composerDiscardNonce, setComposerDiscardNonce] = useState(0);
  const [composerReset, setComposerReset] = useState<{
    nonce: number;
    key: string;
    grouping: BoardGroupingField;
    title: string;
    isCurrent?: () => boolean;
  } | null>(null);
  const [expandedComposer, setExpandedComposer] = useState<ExpandedComposerTarget | null>(null);
  const composerDirtyRef = useRef(false);
  const savedComposerDraftRef = useRef<ComposerDraftSnapshot | null>(null);
  const handleComposerDirtyChange = useCallback(
    (dirty: boolean) => {
      composerDirtyRef.current = dirty;
      onComposerDirtyChange?.(dirty);
    },
    [onComposerDirtyChange],
  );
  const handleComposerDraftChange = useCallback((draft: ComposerDraftSnapshot | null) => {
    savedComposerDraftRef.current = draft;
  }, []);
  const [newTaskInitialTitle, setNewTaskInitialTitle] = useState("");
  const [newTaskInitialColumnId, setNewTaskInitialColumnId] = useState<string | undefined>(
    undefined,
  );

  useEffect(() => {
    setShowNewTask(false);
    setNewTaskInitialTitle("");
    setNewTaskInitialColumnId(undefined);
    setExpandedComposer(null);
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
        if (isAccessError(caught)) {
          setPermissions(null);
          setBoard(null);
          setShowNewTask(false);
        }
        if (caught instanceof ApiError && caught.status === 401) {
          savedComposerDraftRef.current = null;
        }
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
  }, [project.id, workspace.id, refreshToken, metaRetryToken]);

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
          if (isAccessError(caught)) {
            setBoard(null);
            setShowNewTask(false);
          }
          if (caught instanceof ApiError && caught.status === 401) {
            savedComposerDraftRef.current = null;
          }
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
    if (nextTab === tab || !confirmDiscardComposer(composerDirtyRef.current)) {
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
    savedComposerDraftRef.current = null;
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
    const merged: Record<string, ProjectPermissionsDto> = { ...mirrorPermissionsByProject };
    if (permissions) {
      merged[permissions.projectId] = permissions;
    }
    return merged;
  }, [permissions, mirrorPermissionsByProject]);

  const columnsByProject = useMemo<
    Record<string, readonly { readonly id: string; readonly name?: string }[]>
  >(() => {
    if (columns.length > 0) {
      return {
        [project.id]: columns.map((column) => ({ id: column.id, name: column.name })),
      };
    }
    if (board && board.projectId === project.id && board.groupBy === "status") {
      return {
        [project.id]: board.columns
          .filter((group) => group.kind === "column")
          .map((group) => ({ id: group.id, name: group.title })),
      };
    }
    return {};
  }, [project.id, columns, board]);

  const projectListKey = projectList.map((item) => item.id).join("|");
  useEffect(() => {
    let cancelled = false;
    const activeProjects = projectList.filter((item) => item.archivedAt === null);
    type MirrorProjectEntry = {
      readonly id: string;
      readonly columns: readonly { readonly id: string; readonly name: string }[];
      readonly permissions: ProjectPermissionsDto | null;
    };
    Promise.all(
      activeProjects.map(async (item): Promise<MirrorProjectEntry> => {
        if (item.id === project.id) {
          return {
            id: item.id,
            columns: columns
              .filter((column) => !column.hidden)
              .map((column) => ({ id: column.id, name: column.name })),
            permissions: null,
          };
        }
        try {
          const [list, projectPermissions] = await Promise.all([
            api.listColumns(item.id),
            api.getPermissions(item.id),
          ]);
          return {
            id: item.id,
            columns: list
              .filter((column) => !column.hidden)
              .map((column) => ({ id: column.id, name: column.name })),
            permissions: projectPermissions,
          };
        } catch {
          return {
            id: item.id,
            columns: [],
            permissions: null,
          };
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      const nextColumns: Record<string, readonly { readonly id: string; readonly name: string }[]> =
        {};
      for (const entry of entries) {
        nextColumns[entry.id] = entry.columns;
      }
      setMirrorColumnsByProject(nextColumns);
      const nextPermissions: Record<string, ProjectPermissionsDto> = {};
      for (const entry of entries) {
        if (entry.permissions !== null) {
          nextPermissions[entry.id] = entry.permissions;
        }
      }
      setMirrorPermissionsByProject(nextPermissions);
    });
    return () => {
      cancelled = true;
    };
    // projectListKey captures the ids of the available project list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, projectListKey, columns, refreshToken]);

  useEffect(() => {
    if (!highlightedTaskId) {
      return;
    }
    const timer = window.setTimeout(() => setHighlightedTaskId(null), 2600);
    return () => window.clearTimeout(timer);
  }, [highlightedTaskId]);

  const currentUserId = permissions?.userId ?? "";
  const columnPreferencesKey = currentUserId
    ? columnPreferencesStorageKey(currentUserId, `project:${project.id}`)
    : null;

  useEffect(() => {
    if (!columnPreferencesKey) {
      columnPreferencesKeyRef.current = null;
      setColumnPreferences(emptyColumnPreferences());
      return;
    }
    if (columnPreferencesKeyRef.current === columnPreferencesKey) {
      return;
    }
    columnPreferencesKeyRef.current = columnPreferencesKey;
    setColumnPreferences(readStoredColumnPreferences(columnPreferencesKey));
  }, [columnPreferencesKey]);

  const updateColumnPreferences = (next: ColumnPreferences) => {
    setColumnPreferences(next);
    if (columnPreferencesKey) {
      writeStoredColumnPreferences(columnPreferencesKey, next);
    }
  };

  const sortProjects = useMemo(
    () => projectList.map((item) => ({ id: item.id, name: item.name, color: item.color })),
    [projectList],
  );

  const handleMoveTask = async (
    task: TaskDto,
    source: BoardGroupDto,
    target: BoardGroupDto,
    quick = false,
  ) => {
    if (!board || source.key === target.key) {
      return;
    }
    if (!resolveTaskFlagsByProject(permissionsByProject, task, currentUserId).edit_tasks) {
      const message = "Недостаточно прав для перемещения этой задачи.";
      if (quick) return message;
      setActionError(message);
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
      const message = "Перемещение в эту колонку недоступно.";
      if (quick) return message;
      setActionError(message);
      return;
    }
    setActionError(null);
    setMovingTaskId(task.id);
    const previousBoard = board;
    const optimisticBoard = !quick
      ? {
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
        }
      : null;
    if (optimisticBoard) setBoard(optimisticBoard);
    try {
      await api.moveBoardTask(task.projectId, request);
      setLocalRefresh((value) => value + 1);
    } catch (caught) {
      if (quick) return errorMessage(caught);
      setBoard((current) => (current === optimisticBoard ? previousBoard : current));
      setActionError(errorMessage(caught));
      setLocalRefresh((value) => value + 1);
    } finally {
      setMovingTaskId(null);
    }
  };

  const handleCompleteTask = async (
    task: TaskDto,
    source: BoardGroupDto,
    target: BoardGroupDto,
  ): Promise<string | void> => {
    if (!board || source.key === target.key) {
      return;
    }
    if (!resolveTaskFlagsByProject(permissionsByProject, task, currentUserId).edit_tasks) {
      return "Недостаточно прав для выполнения этой задачи.";
    }
    if (movingTaskId !== null) {
      return "Дождитесь завершения предыдущего действия.";
    }
    if (target.kind !== "column") {
      return "Колонка «Выполнено» недоступна.";
    }
    const doneColumnId = target.id;
    const optimisticTask: TaskDto = {
      ...task,
      completedAt: new Date().toISOString(),
      columnId: doneColumnId,
      status: doneColumnId,
    };
    setActionError(null);
    setMovingTaskId(task.id);
    const previousBoard = board;
    const optimisticBoard = {
      ...board,
      columns: board.columns.map((group) => {
        if (group.key === source.key) {
          return { ...group, tasks: group.tasks.filter((item) => item.id !== task.id) };
        }
        if (group.key === target.key) {
          return {
            ...group,
            tasks: [...group.tasks.filter((item) => item.id !== task.id), optimisticTask],
          };
        }
        return group;
      }),
    };
    setBoard(optimisticBoard);
    try {
      const completed = await api.completeTask(task.id);
      if (completed.columnId !== doneColumnId) {
        const moveRequest = buildBoardMoveRequest(
          completed,
          board.groupBy,
          completed.columnId,
          target,
          columnsByProject,
        );
        if (!moveRequest) {
          throw new Error("Не удалось определить колонку «Выполнено».");
        }
        await api.moveBoardTask(task.projectId, moveRequest);
      }
      setLocalRefresh((value) => value + 1);
    } catch (caught) {
      setBoard((current) => (current === optimisticBoard ? previousBoard : current));
      setLocalRefresh((value) => value + 1);
      return `Не удалось выполнить задачу: ${errorMessage(caught)}`;
    } finally {
      setMovingTaskId(null);
    }
  };

  const handleSetTaskColor = async (
    task: TaskDto,
    color: string | null,
  ): Promise<string | void> => {
    if (!board) {
      return;
    }
    if (!resolveTaskFlagsByProject(permissionsByProject, task, currentUserId).edit_tasks) {
      return "Недостаточно прав для изменения цвета задачи.";
    }
    setActionError(null);
    setBoard((current) =>
      current
        ? {
            ...current,
            columns: current.columns.map((group) => ({
              ...group,
              tasks: group.tasks.map((item) => (item.id === task.id ? { ...item, color } : item)),
            })),
          }
        : current,
    );
    try {
      const updated = await api.updateTask(task.id, { color });
      setBoard((current) =>
        current
          ? {
              ...current,
              columns: current.columns.map((group) => ({
                ...group,
                tasks: group.tasks.map((item) =>
                  item.id === updated.id && item.color === color
                    ? { ...item, color: updated.color }
                    : item,
                ),
              })),
            }
          : current,
      );
      setLocalRefresh((value) => value + 1);
    } catch (caught) {
      setBoard((current) =>
        current
          ? {
              ...current,
              columns: current.columns.map((group) => ({
                ...group,
                tasks: group.tasks.map((item) =>
                  item.id === task.id && item.color === color
                    ? { ...item, color: task.color }
                    : item,
                ),
              })),
            }
          : current,
      );
      return `Не удалось изменить цвет задачи: ${errorMessage(caught)}`;
    }
  };

  const handleToggleCompleteTask = async (
    task: TaskDto,
    source: BoardGroupDto,
    target?: BoardGroupDto,
  ): Promise<string | void> => {
    if (!board) {
      return;
    }
    if (!resolveTaskFlagsByProject(permissionsByProject, task, currentUserId).edit_tasks) {
      return "Недостаточно прав для изменения статуса задачи.";
    }
    if (movingTaskId !== null) {
      return "Дождитесь завершения предыдущего действия.";
    }
    if (task.completedAt !== null) {
      setActionError(null);
      setMovingTaskId(task.id);
      const previousBoard = board;
      setBoard((current) =>
        current
          ? {
              ...current,
              columns: current.columns.map((group) => ({
                ...group,
                tasks: group.tasks.map((item) =>
                  item.id === task.id ? { ...item, completedAt: null } : item,
                ),
              })),
            }
          : current,
      );
      try {
        await api.uncompleteTask(task.id);
        setLocalRefresh((value) => value + 1);
      } catch (caught) {
        setBoard(previousBoard);
        setLocalRefresh((value) => value + 1);
        return `Не удалось вернуть задачу в работу: ${errorMessage(caught)}`;
      } finally {
        setMovingTaskId(null);
      }
      return;
    }
    const moveTarget =
      target &&
      target.kind === "column" &&
      target.key !== source.key &&
      buildBoardMoveRequest(task, board.groupBy, source.key, target, columnsByProject) !== null
        ? target
        : undefined;
    if (moveTarget) {
      return handleCompleteTask(task, source, moveTarget);
    }
    setActionError(null);
    setMovingTaskId(task.id);
    const previousBoard = board;
    const optimisticCompletedAt = new Date().toISOString();
    setBoard((current) =>
      current
        ? {
            ...current,
            columns: current.columns.map((group) => ({
              ...group,
              tasks: group.tasks.map((item) =>
                item.id === task.id ? { ...item, completedAt: optimisticCompletedAt } : item,
              ),
            })),
          }
        : current,
    );
    try {
      await api.completeTask(task.id);
      setLocalRefresh((value) => value + 1);
    } catch (caught) {
      setBoard(previousBoard);
      setLocalRefresh((value) => value + 1);
      return `Не удалось выполнить задачу: ${errorMessage(caught)}`;
    } finally {
      setMovingTaskId(null);
    }
  };

  const handleRenameTask = async (task: TaskDto, title: string): Promise<void> => {
    if (!resolveTaskFlagsByProject(permissionsByProject, task, currentUserId).edit_tasks) {
      throw new Error("Недостаточно прав для переименования задачи.");
    }
    const updated = await api.updateTask(task.id, { title });
    setBoard((current) =>
      current
        ? {
            ...current,
            columns: current.columns.map((group) => ({
              ...group,
              tasks: group.tasks.map((item) =>
                item.id === updated.id ? { ...item, title: updated.title } : item,
              ),
            })),
          }
        : current,
    );
    setLocalRefresh((value) => value + 1);
  };

  const handleTogglePinTask = async (task: TaskDto): Promise<string | void> => {
    if (!resolveTaskFlagsByProject(permissionsByProject, task, currentUserId).edit_tasks) {
      return "Недостаточно прав для закрепления задачи.";
    }
    const nextPinned = !task.pinned;
    setActionError(null);
    setBoard((current) =>
      current
        ? {
            ...current,
            columns: current.columns.map((group) => ({
              ...group,
              tasks: group.tasks.map((item) =>
                item.id === task.id ? { ...item, pinned: nextPinned } : item,
              ),
            })),
          }
        : current,
    );
    try {
      const updated = await api.updateTask(task.id, { pinned: nextPinned });
      setBoard((current) =>
        current
          ? {
              ...current,
              columns: current.columns.map((group) => ({
                ...group,
                tasks: group.tasks.map((item) =>
                  item.id === updated.id ? { ...item, pinned: updated.pinned } : item,
                ),
              })),
            }
          : current,
      );
      setLocalRefresh((value) => value + 1);
    } catch (caught) {
      setBoard((current) =>
        current
          ? {
              ...current,
              columns: current.columns.map((group) => ({
                ...group,
                tasks: group.tasks.map((item) =>
                  item.id === task.id ? { ...item, pinned: task.pinned } : item,
                ),
              })),
            }
          : current,
      );
      return `Не удалось обновить закрепление задачи: ${errorMessage(caught)}`;
    }
  };

  const handleArchiveTask = async (task: TaskDto): Promise<string | void> => {
    if (!resolveTaskFlagsByProject(permissionsByProject, task, currentUserId).edit_tasks) {
      return "Недостаточно прав для архивации задачи.";
    }
    setActionError(null);
    try {
      const updated = task.archivedAt
        ? await api.unarchiveTaskTree(task.id)
        : await api.archiveTask(task.id);
      setBoard((current) => {
        if (!current) return current;
        const hideArchived = (boardFilters.archived ?? "active") === "active";
        return {
          ...current,
          columns: current.columns.map((group) => ({
            ...group,
            tasks:
              hideArchived && updated.archivedAt
                ? group.tasks.filter((item) => item.id !== updated.id)
                : group.tasks.map((item) => (item.id === updated.id ? updated : item)),
          })),
        };
      });
      setLocalRefresh((value) => value + 1);
    } catch (caught) {
      return `Не удалось изменить архивный статус: ${errorMessage(caught)}`;
    }
  };

  const handleArchiveDoneTasks = useCallback(
    async (group: BoardGroupDto): Promise<ArchiveDoneColumnResult | string> => {
      if (boardGroupBy !== "status") {
        return "Архивация выполненных доступна только в группировке по статусу.";
      }
      if (!permissions?.projectFlags.edit_tasks) {
        return "Недостаточно прав для архивации выполненных задач.";
      }
      try {
        const result = await api.archiveDoneColumn(project.id, group.id);
        setLocalRefresh((value) => value + 1);
        return result;
      } catch (caught) {
        return errorMessage(caught);
      }
    },
    [boardGroupBy, permissions, project.id],
  );

  const loadArchivedTasks = useCallback(
    async (
      group: BoardGroupDto,
      query: ArchiveTaskQuery,
      signal?: AbortSignal,
    ): Promise<ArchiveTaskPage> => {
      const params = buildArchiveTaskParams([group.id], query);
      const result = await api.listTasks(project.id, params, { signal });
      return { tasks: result.tasks, total: result.total };
    },
    [project.id],
  );

  const handleDuplicateTask = async (task: TaskDto): Promise<string | void> => {
    if (!resolveTaskFlagsByProject(permissionsByProject, task, currentUserId).edit_tasks) {
      return "Недостаточно прав для дублирования задачи.";
    }
    setActionError(null);
    try {
      const duplicated = await api.duplicateTask(task.id);
      setBoard((current) =>
        current
          ? {
              ...current,
              columns: current.columns.map((group) => {
                const matches =
                  current.groupBy === "status"
                    ? group.kind === "column" && group.id === duplicated.columnId
                    : group.tasks.some((item) => item.id === task.id);
                if (!matches || group.tasks.some((item) => item.id === duplicated.id)) {
                  return group;
                }
                return { ...group, tasks: [...group.tasks, duplicated] };
              }),
            }
          : current,
      );
      setLocalRefresh((value) => value + 1);
    } catch (caught) {
      return `Не удалось дублировать задачу: ${errorMessage(caught)}`;
    }
  };

  const handleCreateMirrorTask = async (
    task: TaskDto,
    projectId: string,
    columnId: string,
  ): Promise<string | void> => {
    if (!resolveTaskFlagsByProject(permissionsByProject, task, currentUserId).edit_tasks) {
      return "Недостаточно прав для создания зеркала задачи.";
    }
    setActionError(null);
    try {
      const created = await api.createTaskMirror(task.id, { projectId, columnId });
      if (created.projectId === project.id) {
        setBoard((current) =>
          current
            ? {
                ...current,
                columns: current.columns.map((group) => {
                  const matches =
                    current.groupBy === "status"
                      ? group.kind === "column" && group.id === created.columnId
                      : group.tasks.some((item) => item.id === task.id);
                  if (!matches || group.tasks.some((item) => item.id === created.id)) {
                    return group;
                  }
                  return { ...group, tasks: [...group.tasks, created] };
                }),
              }
            : current,
        );
        setHighlightedTaskId(created.id);
      } else {
        onOpenProject?.(created.projectId);
      }
      setLocalRefresh((value) => value + 1);
      onOpenTask(created.id);
    } catch (caught) {
      return `Не удалось создать зеркало задачи: ${errorMessage(caught)}`;
    }
  };

  const handleDeleteTask = async (task: TaskDto, hard: boolean): Promise<void> => {
    const flags = resolveTaskFlagsByProject(permissionsByProject, task, currentUserId);
    if (hard ? !flags.manage_board : !flags.edit_tasks) {
      throw new Error("Недостаточно прав для удаления задачи.");
    }
    await api.deleteTask(task.id, hard);
    setBoard((current) =>
      current
        ? {
            ...current,
            columns: current.columns.map((group) => ({
              ...group,
              tasks: group.tasks
                .filter((item) => item.id !== task.id)
                .map((item) =>
                  hard && item.parentId === task.id ? { ...item, parentId: null } : item,
                ),
            })),
          }
        : current,
    );
    setLocalRefresh((value) => value + 1);
  };

  const handleCreateSubtask = async (parentTask: TaskDto, title: string): Promise<void> => {
    if (!resolveTaskFlagsByProject(permissionsByProject, parentTask, currentUserId).edit_tasks) {
      throw new Error("Недостаточно прав для создания подзадачи.");
    }
    setActionError(null);
    const created = await api.createTask(parentTask.projectId, {
      title,
      parentId: parentTask.id,
      columnId: parentTask.columnId || undefined,
    });
    setBoard((current) =>
      current
        ? {
            ...current,
            columns: current.columns.map((group) => {
              const matches =
                current.groupBy === "status"
                  ? group.kind === "column" && group.id === created.columnId
                  : group.tasks.some((item) => item.id === parentTask.id);
              if (!matches || group.tasks.some((item) => item.id === created.id)) {
                return group;
              }
              return { ...group, tasks: [...group.tasks, created] };
            }),
          }
        : current,
    );
    setLocalRefresh((value) => value + 1);
  };

  const handleCreateSubtaskFromTemplate = async (
    parentTask: TaskDto,
    template: SubtaskTemplate,
  ): Promise<void> => {
    if (!resolveTaskFlagsByProject(permissionsByProject, parentTask, currentUserId).edit_tasks) {
      throw new Error("Недостаточно прав для создания подзадачи.");
    }
    setActionError(null);
    const created = await createSubtaskFromTemplateApi(parentTask, template);
    setBoard((current) =>
      current
        ? {
            ...current,
            columns: current.columns.map((group) => {
              const matches =
                current.groupBy === "status"
                  ? group.kind === "column" && group.id === created.columnId
                  : group.tasks.some((item) => item.id === parentTask.id);
              if (!matches || group.tasks.some((item) => item.id === created.id)) {
                return group;
              }
              return { ...group, tasks: [...group.tasks, created] };
            }),
          }
        : current,
    );
    setLocalRefresh((value) => value + 1);
  };

  const handleUploadTaskCover = async (
    task: TaskDto,
    file: Blob,
    mime: TaskCoverMimeType,
  ): Promise<string | void> => {
    if (!resolveTaskFlagsByProject(permissionsByProject, task, currentUserId).edit_tasks) {
      return "Недостаточно прав для загрузки обложки.";
    }
    setActionError(null);
    try {
      const result = await api.uploadTaskCover(task.id, file, mime);
      setBoard((current) => patchBoardTask(current, result.task));
      setLocalRefresh((value) => value + 1);
    } catch (caught) {
      return `Не удалось загрузить обложку: ${errorMessage(caught)}`;
    }
  };

  const handleDeleteTaskCover = async (task: TaskDto): Promise<string | void> => {
    if (!resolveTaskFlagsByProject(permissionsByProject, task, currentUserId).edit_tasks) {
      return "Недостаточно прав для удаления обложки.";
    }
    setActionError(null);
    try {
      const updated = await api.deleteTaskCover(task.id);
      setBoard((current) => patchBoardTask(current, updated));
      setLocalRefresh((value) => value + 1);
    } catch (caught) {
      return `Не удалось удалить обложку: ${errorMessage(caught)}`;
    }
  };

  const handleBulkCompleteTasks = async (
    entries: readonly SelectedTaskEntry[],
  ): Promise<string | void> => {
    setActionError(null);
    const completedById = new Map<string, TaskDto>();
    const err = await runWorkspaceBulkBatch(
      entries,
      async ({ task }) => {
        const updated = await api.completeTask(task.id);
        completedById.set(updated.id, updated);
      },
      "Не удалось завершить задачи",
    );
    if (completedById.size > 0) {
      setBoard((current) =>
        current
          ? {
              ...current,
              columns: current.columns.map((group) => ({
                ...group,
                tasks: group.tasks.map((item) => completedById.get(item.id) ?? item),
              })),
            }
          : current,
      );
      setLocalRefresh((value) => value + 1);
    }
    return err;
  };

  const handleBulkMoveTasks = async (
    entries: readonly SelectedTaskEntry[],
    target: BoardGroupDto,
  ): Promise<string | void> => {
    if (!board) {
      return;
    }
    setActionError(null);
    const err = await runWorkspaceBulkBatch(
      entries,
      async ({ task, sourceGroup }) => {
        const request = buildBoardMoveRequest(
          task,
          board.groupBy,
          sourceGroup.key,
          target,
          columnsByProject,
        );
        if (!request) {
          throw new Error("Перемещение в выбранную колонку недоступно.");
        }
        await api.moveBoardTask(task.projectId, request);
      },
      "Не удалось переместить задачи",
    );
    setLocalRefresh((value) => value + 1);
    return err;
  };

  const handleBulkArchiveTasks = async (
    entries: readonly SelectedTaskEntry[],
  ): Promise<string | void> => {
    setActionError(null);
    const updatedById = new Map<string, TaskDto>();
    const err = await runWorkspaceBulkBatch(
      entries,
      async ({ task }) => {
        const updated = await api.archiveTask(task.id);
        updatedById.set(updated.id, updated);
      },
      "Не удалось архивировать задачи",
    );
    if (updatedById.size > 0) {
      const hideArchived = (boardFilters.archived ?? "active") === "active";
      setBoard((current) =>
        current
          ? {
              ...current,
              columns: current.columns.map((group) => ({
                ...group,
                tasks: hideArchived
                  ? group.tasks.filter((item) => !updatedById.has(item.id))
                  : group.tasks.map((item) => updatedById.get(item.id) ?? item),
              })),
            }
          : current,
      );
      setLocalRefresh((value) => value + 1);
    }
    return err;
  };

  const handleBulkSetTaskColor = async (
    entries: readonly SelectedTaskEntry[],
    color: string | null,
  ): Promise<string | void> => {
    setActionError(null);
    const updatedById = new Map<string, TaskDto>();
    const err = await runWorkspaceBulkBatch(
      entries,
      async ({ task }) => {
        const updated = await api.updateTask(task.id, { color });
        updatedById.set(updated.id, updated);
      },
      "Не удалось изменить цвет задач",
    );
    if (updatedById.size > 0) {
      setBoard((current) =>
        current
          ? {
              ...current,
              columns: current.columns.map((group) => ({
                ...group,
                tasks: group.tasks.map((item) => updatedById.get(item.id) ?? item),
              })),
            }
          : current,
      );
      setLocalRefresh((value) => value + 1);
    }
    return err;
  };

  const handleBulkDeleteTasks = async (
    entries: readonly SelectedTaskEntry[],
    hard: boolean,
  ): Promise<string | void> => {
    setActionError(null);
    const deletedIds = new Set<string>();
    const err = await runWorkspaceBulkBatch(
      entries,
      async ({ task }) => {
        await api.deleteTask(task.id, hard);
        deletedIds.add(task.id);
      },
      "Не удалось удалить задачи",
    );
    if (deletedIds.size > 0) {
      setBoard((current) =>
        current
          ? {
              ...current,
              columns: current.columns.map((group) => ({
                ...group,
                tasks: group.tasks
                  .filter((item) => !deletedIds.has(item.id))
                  .map((item) =>
                    hard && item.parentId && deletedIds.has(item.parentId)
                      ? { ...item, parentId: null }
                      : item,
                  ),
              })),
            }
          : current,
      );
      setLocalRefresh((value) => value + 1);
    }
    return err;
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
    const hasColorChange = input.color !== undefined;
    const optimisticColor = input.color ?? null;
    const previousColumnColor = hasColorChange
      ? columns.find((item) => item.id === columnId)?.color
      : undefined;
    const previousGroupColor = hasColorChange
      ? board?.columns.find((group) => group.kind === "column" && group.id === columnId)?.color
      : undefined;
    const patchColumnColor = (nextColor: string | null, expectedColor?: string | null) => {
      setColumns((current) =>
        current.map((item) =>
          item.id === columnId && (expectedColor === undefined || item.color === expectedColor)
            ? { ...item, color: nextColor }
            : item,
        ),
      );
      setBoard((current) =>
        current
          ? {
              ...current,
              columns: current.columns.map((group) =>
                group.kind === "column" &&
                group.id === columnId &&
                (expectedColor === undefined || group.color === expectedColor)
                  ? { ...group, color: nextColor }
                  : group,
              ),
            }
          : current,
      );
    };
    if (hasColorChange) {
      patchColumnColor(optimisticColor);
    }
    let patched = false;
    try {
      const updated = await api.updateColumn(project.id, columnId, input);
      patched = true;
      if (hasColorChange) {
        patchColumnColor(updated.color, optimisticColor);
      }
      await refreshAfterColumnChange();
    } catch (caught) {
      if (hasColorChange && !patched) {
        if (previousColumnColor !== undefined) {
          setColumns((current) =>
            current.map((item) =>
              item.id === columnId && item.color === optimisticColor
                ? { ...item, color: previousColumnColor }
                : item,
            ),
          );
        }
        if (previousGroupColor !== undefined) {
          setBoard((current) =>
            current
              ? {
                  ...current,
                  columns: current.columns.map((group) =>
                    group.kind === "column" &&
                    group.id === columnId &&
                    group.color === optimisticColor
                      ? { ...group, color: previousGroupColor }
                      : group,
                  ),
                }
              : current,
          );
        }
      }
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
    setExpandedComposer(null);
  };

  const handleCreatedTask = (task: TaskDto, submittedPayload?: CreateTaskRequest) => {
    if (
      expandedComposer &&
      (!expandedComposer.isCurrent || expandedComposer.isCurrent()) &&
      matchesExpandedComposerGroup(task, submittedPayload, expandedComposer)
    ) {
      setComposerReset((current) => ({
        key: expandedComposer.key,
        grouping: expandedComposer.grouping,
        title: expandedComposer.title,
        isCurrent: expandedComposer.isCurrent,
        nonce: (current?.nonce ?? 0) + 1,
      }));
    }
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

  const handleOpenFullCreate = (
    group?: BoardGroupDto,
    draftTitle = "",
    projectId?: string,
    isCurrent?: () => boolean,
    restoreFocus?: ComposerFocusTarget,
  ) => {
    if (!canCreateTasks) {
      return;
    }
    const targetProjectId = projectId ?? project.id;
    const initialPayload = group
      ? buildBoardGroupCreatePayload(draftTitle, boardGroupBy, group, fieldSettings)
      : undefined;
    setExpandedComposer(
      group
        ? {
            projectId: targetProjectId,
            key: group.key,
            grouping: boardGroupBy,
            title: draftTitle,
            columnId: initialPayload?.columnId,
            initialPayload,
            isCurrent,
            restoreFocus,
          }
        : null,
    );
    setNewTaskInitialTitle(draftTitle);
    setNewTaskInitialColumnId(initialPayload?.columnId);
    setShowNewTask(true);
  };

  const handleGroupByChange = (value: BoardGroupingField): boolean => {
    if (value === boardGroupBy) return true;
    if (!confirmDiscardComposer(composerDirtyRef.current)) {
      return false;
    }
    savedComposerDraftRef.current = null;
    composerDirtyRef.current = false;
    setExpandedComposer(null);
    setComposerDiscardNonce((nonce) => nonce + 1);
    setBoardGroupBy(value);
    return true;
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
  useEffect(() => {
    if (!canCreateTasks) {
      setShowNewTask(false);
      setExpandedComposer(null);
    }
  }, [canCreateTasks]);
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
  const restorableComposerDraft =
    board && permissions
      ? resolveRestorableComposerDraft({
          draft: savedComposerDraftRef.current,
          userId: permissions.userId,
          groupBy: board.groupBy,
          canCreateTasks,
          availableGroupKeys: displayedGroups.map((group) => group.key),
        })
      : null;

  useEffect(() => {
    if (
      board &&
      permissions &&
      !metaLoading &&
      !boardLoading &&
      !metaError &&
      !boardError &&
      savedComposerDraftRef.current &&
      !restorableComposerDraft
    ) {
      savedComposerDraftRef.current = null;
    }
  }, [
    board,
    permissions,
    metaLoading,
    boardLoading,
    metaError,
    boardError,
    restorableComposerDraft,
  ]);
  const boardGroupTriggerClass =
    `icon-button toolbar-icon-btn ${boardGroupActive ? "has-active" : ""}`.trim();
  const boardSortTriggerClass =
    `icon-button toolbar-icon-btn ${boardSortActive ? "has-active" : ""}`.trim();

  const mobile = useMobileLayout() && Boolean(columnsSlot);
  const renderBoardFilter = (chipsOnly = false) => {
    const Filter = chipsOnly ? ActiveFilterChips : TaskFilterBar;
    return (
      <Filter
        showActiveChips={!mobile}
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
        onGroupByChange={handleGroupByChange}
      />
    );
  };
  const renderBoardTools = (close?: () => void) => (
    <>
      <DetailsMenu
        className="toolbar-menu board-sort-menu"
        escapePriority={mobile ? ESCAPE_LAYER_PRIORITY.modal + 5 : undefined}
      >
        <summary
          tabIndex={0}
          className={boardSortTriggerClass}
          aria-label="Сортировка"
          title="Сортировка"
          data-tooltip="Сортировка"
        >
          <NavIcon name="sort" size={16} />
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
      <DetailsMenu
        className="toolbar-menu board-group-menu"
        escapePriority={mobile ? ESCAPE_LAYER_PRIORITY.modal + 5 : undefined}
      >
        <summary
          tabIndex={0}
          className={boardGroupTriggerClass}
          aria-label="Группировка"
          title="Группировка"
          data-tooltip="Группировка"
        >
          <NavIcon name="group" size={16} />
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
                onClick={() => handleGroupByChange(option.value)}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </DetailsMenu>
      <DetailsMenu
        className="toolbar-menu"
        escapePriority={mobile ? ESCAPE_LAYER_PRIORITY.modal + 5 : undefined}
      >
        <summary
          tabIndex={0}
          className="icon-button toolbar-icon-btn"
          aria-label="Дополнительные действия"
          title="Дополнительные действия"
          data-tooltip="Дополнительные действия"
        >
          <NavIcon name="more" size={16} />
        </summary>
        <div className="toolbar-menu-content">
          <button
            type="button"
            className="ghost small toolbar-menu-option"
            disabled={!canCreateTasks}
            title={
              permissions && !canCreateTasks ? "Недостаточно прав для создания задач." : undefined
            }
            onClick={() => {
              close?.();
              handleOpenFullCreate();
            }}
          >
            Новая задача (полная форма)
          </button>
        </div>
      </DetailsMenu>
    </>
  );

  const mobileActions = (
    <>
      {tab === "board" && renderBoardFilter()}
      <PopoverMenu
        label="Действия проекта"
        triggerClassName="icon-button"
        triggerContent={<NavIcon name="more" size={16} />}
      >
        {(close) => (
          <div className="project-mobile-actions">
            {tab === "board" && renderBoardFilter(true)}
            {tab === "board" ? (
              renderBoardTools(close)
            ) : canCreateTasks ? (
              <button
                type="button"
                className="ghost"
                onClick={() => {
                  close();
                  handleOpenFullCreate();
                }}
              >
                Новая задача
              </button>
            ) : null}
            {WORKSPACE_TABS.map((item) => (
              <button
                key={item.value}
                type="button"
                className="ghost"
                aria-pressed={tab === item.value}
                onClick={() => {
                  close();
                  switchTab(item.value);
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}
      </PopoverMenu>
    </>
  );

  const renderBoard = () => (
    <>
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
          positionKey={`project:${project.id}`}
          columnColorSource="server"
          projectName={project.name}
          cardProjects={[{ id: project.id, name: project.name, color: project.color }]}
          cardCodeVisible={cardCodeVisible}
          cardProjectVisible={cardProjectVisible}
          defaultCardColor={defaultCardColor}
          defaultColumnColor={defaultColumnColor}
          highlightedTaskId={highlightedTaskId}
          onSetTaskColor={handleSetTaskColor}
          groups={displayedGroups}
          unfilteredGroups={board.columns}
          groupBy={board.groupBy}
          members={members}
          permissionsByProject={permissionsByProject}
          columnsByProject={columnsByProject}
          mirrorColumnsByProject={mirrorColumnsByProject}
          projectOptions={projectList
            .filter((item) => item.archivedAt === null)
            .map((item) => ({ id: item.id, name: item.name, color: item.color }))}
          sortProjects={sortProjects}
          columnPreferences={columnPreferences}
          onColumnPreferencesChange={updateColumnPreferences}
          onCompleteTask={handleCompleteTask}
          onToggleComplete={handleToggleCompleteTask}
          onRenameTask={handleRenameTask}
          onTogglePinTask={handleTogglePinTask}
          onArchiveTask={handleArchiveTask}
          onArchiveDoneTasks={handleArchiveDoneTasks}
          loadArchivedTasks={loadArchivedTasks}
          archiveEnabled={(boardFilters.archived ?? "active") === "active"}
          onDuplicateTask={handleDuplicateTask}
          onCreateMirror={handleCreateMirrorTask}
          onDeleteTask={handleDeleteTask}
          onCreateSubtask={handleCreateSubtask}
          onCreateSubtaskFromTemplate={handleCreateSubtaskFromTemplate}
          onUploadTaskCover={handleUploadTaskCover}
          onDeleteTaskCover={handleDeleteTaskCover}
          onBulkCompleteTasks={handleBulkCompleteTasks}
          onBulkMoveTasks={handleBulkMoveTasks}
          onBulkArchiveTasks={handleBulkArchiveTasks}
          onBulkSetTaskColor={handleBulkSetTaskColor}
          onBulkDeleteTasks={handleBulkDeleteTasks}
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
          onComposerDirtyChange={handleComposerDirtyChange}
          initialComposerDraft={restorableComposerDraft}
          onComposerDraftChange={handleComposerDraftChange}
          composerDiscardNonce={composerDiscardNonce}
          composerReset={composerReset}
          hasActiveFilters={activeFilterCount(boardFilters) > 0}
          onResetFilters={() => setBoardFilters(resetTaskFilters())}
          onOpenTask={onOpenTask}
          onMove={handleMoveTask}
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
    <section
      className={`project-workspace ${mobile && columnsSlot ? "has-mobile-header" : ""}`.trim()}
    >
      {mobile && columnsSlot && permissions && createPortal(mobileActions, columnsSlot)}
      <header className="topbar">
        <div>
          <p className="breadcrumb">{project.prefix}</p>
          <h1 className="project-title">
            <span className="project-title-name">{project.name}</span>
            {project.archivedAt ? (
              <>
                {" "}
                <span className="chip archived">В архиве</span>
              </>
            ) : null}
          </h1>
        </div>
        <div className="topbar-actions">
          {!mobile && permissions && tab === "board" && (
            <>
              {renderBoardFilter()}
              {renderBoardTools()}
            </>
          )}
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
      {banners}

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
          {metaError ? (
            <div className="banner error" role="alert">
              <span>{metaError}</span>
              <button
                type="button"
                className="ghost small"
                onClick={() => {
                  setMetaRetryToken((value) => value + 1);
                  setLocalRefresh((value) => value + 1);
                }}
              >
                Повторить
              </button>
            </div>
          ) : null}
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

      {showNewTask && canCreateTasks ? (
        <NewTaskModal
          key={[
            project.id,
            expandedComposer?.grouping ?? "",
            expandedComposer?.key ?? "",
            newTaskInitialColumnId ?? "",
            newTaskInitialTitle,
          ].join(":")}
          projectId={project.id}
          workspaceId={workspace.id}
          canManageStickers={canManageWorkspaceFieldsRole}
          columns={columns}
          initialTitle={newTaskInitialTitle}
          initialColumnId={newTaskInitialColumnId}
          initialPayload={expandedComposer?.initialPayload}
          restoreFocus={expandedComposer?.restoreFocus}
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
