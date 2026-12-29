import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  TASK_SORT_FIELDS,
  type BoardDto,
  type BoardGroupDto,
  type BoardMoveRequest,
  type ColumnDto,
  type ProjectDto,
  type ProjectPermissionsDto,
  type TaskDto,
  type ViewFiltersDto,
  type ViewSortDto,
  type WorkspaceDto,
  type WorkspaceMemberDto,
  type WorkspaceSummaryBoardDto,
} from "@kanset/shared";
import { api } from "../api";
import { ApiError, errorMessage, isAccessError } from "../lib/errors";
import {
  type ComposerDraftSnapshot,
  type ComposerFocusTarget,
  resolveRestorableComposerDraft,
} from "../lib/composer";
import {
  emptyColumnPreferences,
  parseColumnPreferences,
  serializeColumnPreferences,
  setColumnColorPreference,
  summaryColumnPreferencesStorageKey,
  type ColumnPreferences,
} from "../lib/column-preferences";
import { activeFilterCount, isCustomSort, resetTaskFilters } from "../lib/filters";
import { canManageWorkspaceFields } from "../lib/fields";
import { displayWorkspaceName, TASK_SORT_LABELS } from "../lib/format";
import { buildSummaryBoardParams } from "../lib/query";
import {
  emptySummaryColumnPrefs,
  mergeSummaryBoards,
  normalizeSummarySelection,
  parseSummaryColumnPrefs,
  parseSummarySelection,
  resolveSummaryCreateTask,
  resolveSummaryMoveRequest,
  resolveSummaryProjectIds,
  resolveSummaryTargetProject,
  selectAllSummaryProjects,
  serializeSummaryColumnPrefs,
  serializeSummarySelection,
  setSummaryColumnCollapsed,
  setSummaryColumnHidden,
  summaryBoardCanCreateTasks,
  summaryBoardCardProjects,
  summaryBoardFieldSettings,
  summaryBoardPermissionsByProject,
  summaryBoardProjectName,
  summaryBoardProjectOptions,
  summaryColumnsStorageKey,
  summarySelectionStorageKey,
  toggleSummaryProject,
  toggleSummaryWorkspace,
  type SummaryColumnPrefs,
  type SummarySelection,
} from "../lib/summary-board";
import { applyViewToBoard, resolveTaskFlagsByProject } from "../lib/view-utils";
import { BoardView } from "./BoardView";
import { NavIcon } from "./NavIcons";
import { PopoverMenu } from "./PopoverMenu";
import { BottomSheet, useMobileLayout } from "./BottomSheet";
import { NewTaskModal } from "./NewTaskModal";
import { TaskFilterBar } from "./TaskFilterBar";

interface SummaryBoardWorkspaceProps {
  scope: Scope;
  readonly onComposerDirtyChange?: (dirty: boolean) => void;
  onSettings: () => void;
  columnsSlot: HTMLElement | null;
  readonly workspace: WorkspaceDto;
  readonly workspaces: readonly WorkspaceDto[];
  readonly userId: string;
  readonly refreshToken: number;
  readonly onOpenTask: (taskId: string) => void;
  readonly onCreateProject: (name: string, prefix: string | undefined) => Promise<void>;
  readonly filtersOpen?: boolean;
  readonly onFiltersOpenChange?: (open: boolean) => void;
  readonly onActiveFilterCountChange?: (count: number) => void;
  readonly cardCodeVisible?: boolean;
  readonly cardProjectVisible?: boolean;
}

const DEFAULT_SORT: ViewSortDto = { field: "position", direction: "asc" };
const SORT_OPTIONS = TASK_SORT_FIELDS.map((field) => ({
  value: field,
  label: TASK_SORT_LABELS[field],
}));

const readLocal = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeLocal = (key: string, value: string): void => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // storage may be unavailable
  }
};

const sameSummarySelection = (left: SummarySelection, right: SummarySelection): boolean =>
  left.workspaceIds.length === right.workspaceIds.length &&
  left.workspaceIds.every((id, index) => id === right.workspaceIds[index]) &&
  (left.projectSelection === "all" || right.projectSelection === "all"
    ? left.projectSelection === right.projectSelection
    : left.projectSelection.length === right.projectSelection.length &&
      left.projectSelection.every((id, index) => id === right.projectSelection[index]));

export function useSummaryScope(
  userId: string,
  workspaceId: string | null,
  workspaces: readonly WorkspaceDto[],
  refreshToken: number,
  enabled: boolean,
  workspacesLoaded: boolean,
  canChangeSelection: () => boolean,
) {
  const [catalog, setCatalog] = useState<Record<string, readonly ProjectDto[]>>({});
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogAccessError, setCatalogAccessError] = useState(false);
  const [catalogErrorStatus, setCatalogErrorStatus] = useState<number | null>(null);
  const [selection, setSelection] = useState<SummarySelection | null>(null);
  const [localRefresh, setLocalRefresh] = useState(0);
  const storedSelectionRef = useRef<SummarySelection | null | undefined>(undefined);
  const workspacesKey = workspaces.map((item) => `${item.id}:${item.kind}`).join("|");
  const catalogKey = JSON.stringify([userId, workspacesKey, refreshToken, localRefresh]);
  const catalogLoaded = enabled && workspacesLoaded && loadedKey === catalogKey;

  useEffect(() => {
    storedSelectionRef.current = parseSummarySelection(
      readLocal(summarySelectionStorageKey(userId)),
    );
    setSelection(null);
    setLoadedKey(null);
  }, [userId]);

  useEffect(() => {
    let cancelled = false;
    setLoadedKey(null);
    setCatalogError(null);
    setCatalogAccessError(false);
    setCatalogErrorStatus(null);
    if (!enabled || !workspacesLoaded || !userId) return;
    const availableWorkspaces = workspaces;
    Promise.all(
      availableWorkspaces.map(async (item) => {
        const list = await api.listProjects(item.id);
        return [item.id, list.filter((project) => project.archivedAt === null)] as const;
      }),
    )
      .then((entries) => {
        if (cancelled) {
          return;
        }
        setCatalog(Object.fromEntries(entries));
        setLoadedKey(catalogKey);
      })
      .catch((caught) => {
        if (!cancelled) {
          setLoadedKey(null);
          setCatalog({});
          setCatalogError(errorMessage(caught));
          setCatalogAccessError(isAccessError(caught));
          setCatalogErrorStatus(caught instanceof ApiError ? caught.status : null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, workspacesLoaded, userId, workspacesKey, refreshToken, localRefresh, catalogKey]);

  const activeProjectIdsByWorkspace = useMemo<Record<string, string[]>>(() => {
    const map: Record<string, string[]> = {};
    for (const item of workspaces) {
      map[item.id] = (catalog[item.id] ?? [])
        .filter((project) => project.archivedAt === null)
        .map((project) => project.id);
    }
    return map;
  }, [workspaces, catalog]);

  useEffect(() => {
    if (!catalogLoaded) {
      return;
    }
    if (selection === null && !workspaceId && workspaces.length === 0) {
      return;
    }
    const source = selection ?? storedSelectionRef.current ?? null;
    const next = normalizeSummarySelection({
      stored: source,
      currentWorkspaceId: workspaceId,
      workspaces,
      activeProjectIdsByWorkspace,
    });
    setSelection((current) => (current && sameSummarySelection(current, next) ? current : next));
  }, [catalogLoaded, selection, workspaceId, workspaces, activeProjectIdsByWorkspace]);

  const applySelection = (next: SummarySelection) => {
    if (!catalogLoaded || !canChangeSelection()) return;
    setSelection(next);
    writeLocal(summarySelectionStorageKey(userId), serializeSummarySelection(next));
  };

  return {
    selection,
    catalog,
    catalogLoaded,
    catalogError,
    catalogAccessError,
    catalogErrorStatus,
    activeProjectIdsByWorkspace,
    applySelection,
    localRefresh,
    setLocalRefresh,
    workspaces,
  };
}
type Scope = ReturnType<typeof useSummaryScope>;
export function SummarySettings({ scope, onClose }: { scope: Scope; onClose: () => void }) {
  const {
    selection,
    catalog,
    catalogLoaded,
    catalogError,
    activeProjectIdsByWorkspace,
    applySelection,
    workspaces,
  } = scope;
  const selectedProjectIds = selection
    ? resolveSummaryProjectIds(selection, activeProjectIdsByWorkspace)
    : [];
  return (
    <BottomSheet label="Настройки сводной" onClose={onClose}>
      <div className="summary-settings">
        <header>
          <strong>Настройки сводной</strong>
        </header>
        {catalogError ? (
          <div role="alert">
            <p>{catalogError}</p>
            <button type="button" onClick={() => scope.setLocalRefresh((value) => value + 1)}>
              Повторить
            </button>
          </div>
        ) : !catalogLoaded ? (
          <p>Загрузка проектов…</p>
        ) : selection ? (
          <SummaryScopePicker
            workspaces={workspaces}
            catalog={catalog}
            catalogLoaded={catalogLoaded}
            selection={selection}
            activeProjectIdsByWorkspace={activeProjectIdsByWorkspace}
            selectedProjectCount={selectedProjectIds.length}
            onToggleWorkspace={(workspaceId) =>
              applySelection(
                toggleSummaryWorkspace(selection, workspaceId, activeProjectIdsByWorkspace),
              )
            }
            onToggleProject={(projectId) =>
              applySelection(
                toggleSummaryProject(selection, projectId, activeProjectIdsByWorkspace),
              )
            }
            onSelectAllProjects={() => applySelection(selectAllSummaryProjects(selection))}
            onClearAllToExplicit={() =>
              applySelection({
                ...selection,
                projectSelection: resolveSummaryProjectIds(selection, activeProjectIdsByWorkspace),
              })
            }
          />
        ) : (
          <p>Загрузка проектов…</p>
        )}
      </div>
    </BottomSheet>
  );
}
export function SummaryBoardWorkspace({
  scope,
  onComposerDirtyChange,
  onSettings,
  columnsSlot,
  workspace,
  workspaces,
  userId,
  refreshToken,
  onOpenTask,
  onCreateProject,
  filtersOpen,
  onFiltersOpenChange,
  onActiveFilterCountChange,
  cardCodeVisible = true,
  cardProjectVisible = true,
}: SummaryBoardWorkspaceProps) {
  const { selection, catalog, activeProjectIdsByWorkspace, localRefresh, setLocalRefresh } = scope;
  const [rawBoard, setBoard] = useState<WorkspaceSummaryBoardDto | null>(null);
  const [columnPrefs, setColumnPrefs] = useState<SummaryColumnPrefs>(emptySummaryColumnPrefs);
  const [columnPreferences, setColumnPreferences] =
    useState<ColumnPreferences>(emptyColumnPreferences);
  const [members, setMembers] = useState<WorkspaceMemberDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [filters, setFilters] = useState<ViewFiltersDto>({ archived: "active" });
  const [sort, setSort] = useState<ViewSortDto[]>([DEFAULT_SORT]);
  const [movingTaskId, setMovingTaskId] = useState<string | null>(null);
  const [internalFiltersOpen, setInternalFiltersOpen] = useState(false);
  const resolvedFiltersOpen = filtersOpen ?? internalFiltersOpen;
  const setFiltersOpenState = onFiltersOpenChange ?? setInternalFiltersOpen;
  const filterTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mobileFilterTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [projectFormOpen, setProjectFormOpen] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [projectPrefix, setProjectPrefix] = useState("");
  const [projectSubmitting, setProjectSubmitting] = useState(false);
  const [projectFormError, setProjectFormError] = useState<string | null>(null);
  const [expandedDraft, setExpandedDraft] = useState<{
    projectId: string;
    workspaceId: string;
    columns: ColumnDto[];
    columnId: string;
    key: string;
    title: string;
    isCurrent?: () => boolean;
    restoreFocus?: ComposerFocusTarget;
  } | null>(null);
  const [composerReset, setComposerReset] = useState<{
    nonce: number;
    key: string;
    grouping: "status";
    title: string;
    isCurrent?: () => boolean;
  } | null>(null);
  const fullCreateRequestRef = useRef(0);
  const savedComposerDraftRef = useRef<ComposerDraftSnapshot | null>(null);
  const handleComposerDraftChange = useCallback((draft: ComposerDraftSnapshot | null) => {
    savedComposerDraftRef.current = draft;
  }, []);
  useEffect(
    () => () => {
      fullCreateRequestRef.current += 1;
    },
    [],
  );
  const columnStorageKeyRef = useRef<string | null>(null);
  const columnPreferencesKeyRef = useRef<string | null>(null);

  const selectedWorkspaceIds = useMemo(() => {
    if (!selection) {
      return [];
    }
    const allowed = new Set(workspaces.map((item) => item.id));
    return selection.workspaceIds.filter((id) => allowed.has(id));
  }, [selection, workspaces]);
  const selectedWorkspaceIdsKey = selectedWorkspaceIds.join(",");
  const selectedTeamWorkspaceIds = useMemo(() => {
    const teamIds = new Set(
      workspaces.filter((item) => item.kind === "team").map((item) => item.id),
    );
    return selectedWorkspaceIds.filter((id) => teamIds.has(id));
  }, [selectedWorkspaceIds, workspaces]);
  const selectedTeamWorkspaceIdsKey = selectedTeamWorkspaceIds.join(",");
  const selectedProjectIds = useMemo(
    () => (selection ? resolveSummaryProjectIds(selection, activeProjectIdsByWorkspace) : []),
    [selection, activeProjectIdsByWorkspace],
  );
  const selectedProjectIdsKey = selectedProjectIds.join(",");
  const board = useMemo(
    () =>
      rawBoard
        ? mergeSummaryBoards([rawBoard], {
            selectedProjectIds: new Set(selectedProjectIds),
          })
        : null,
    [rawBoard, selectedProjectIds],
  );
  const selectionKey = selection
    ? `${selectedWorkspaceIdsKey}|${
        selection.projectSelection === "all" ? "all" : selection.projectSelection.join(",")
      }`
    : "";
  const fullCreateContextRef = useRef({
    userId,
    selectionKey,
    selectedProjectIdsKey,
    board,
    catalogLoaded: scope.catalogLoaded,
    catalogAccessError: scope.catalogAccessError,
  });
  const prevDraftUserRef = useRef(userId);
  const prevSelectionKeyRef = useRef("");
  if (prevDraftUserRef.current !== userId) {
    prevDraftUserRef.current = userId;
    prevSelectionKeyRef.current = "";
    savedComposerDraftRef.current = null;
  } else if (
    prevSelectionKeyRef.current &&
    selectionKey &&
    prevSelectionKeyRef.current !== selectionKey
  ) {
    savedComposerDraftRef.current = null;
  }
  if (selectionKey) {
    prevSelectionKeyRef.current = selectionKey;
  }
  if (
    fullCreateContextRef.current.userId !== userId ||
    fullCreateContextRef.current.selectionKey !== selectionKey ||
    fullCreateContextRef.current.selectedProjectIdsKey !== selectedProjectIdsKey ||
    (fullCreateContextRef.current.catalogLoaded && !scope.catalogLoaded) ||
    fullCreateContextRef.current.catalogAccessError !== scope.catalogAccessError
  ) {
    fullCreateRequestRef.current += 1;
  }
  fullCreateContextRef.current = {
    userId,
    selectionKey,
    selectedProjectIdsKey,
    board,
    catalogLoaded: scope.catalogLoaded,
    catalogAccessError: scope.catalogAccessError,
  };

  useEffect(() => {
    if (scope.catalogAccessError) {
      setBoard(null);
    }
    if (scope.catalogErrorStatus === 401) {
      savedComposerDraftRef.current = null;
    }
  }, [scope.catalogAccessError, scope.catalogErrorStatus]);

  const columnStorageKey = useMemo(
    () => (selection ? summaryColumnsStorageKey(userId, selection.workspaceIds) : null),
    [userId, selection],
  );

  useEffect(() => {
    if (!columnStorageKey) {
      columnStorageKeyRef.current = null;
      setColumnPrefs(emptySummaryColumnPrefs());
      return;
    }
    if (columnStorageKeyRef.current === columnStorageKey) {
      return;
    }
    columnStorageKeyRef.current = columnStorageKey;
    setColumnPrefs(parseSummaryColumnPrefs(readLocal(columnStorageKey)));
  }, [columnStorageKey]);

  const updateColumnPrefs = (next: SummaryColumnPrefs) => {
    setColumnPrefs(next);
    if (columnStorageKey) {
      writeLocal(columnStorageKey, serializeSummaryColumnPrefs(next));
    }
  };

  // Summary columns merge projects, so sort and color overrides are view-level per column.
  const columnPreferencesKey = useMemo(
    () => (selection ? summaryColumnPreferencesStorageKey(userId, selection.workspaceIds) : null),
    [userId, selection],
  );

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
    setColumnPreferences(parseColumnPreferences(readLocal(columnPreferencesKey)));
  }, [columnPreferencesKey]);

  const updateColumnPreferences = (next: ColumnPreferences) => {
    setColumnPreferences(next);
    if (columnPreferencesKey) {
      writeLocal(columnPreferencesKey, serializeColumnPreferences(next));
    }
  };

  const filterCount = activeFilterCount(filters);
  useEffect(() => {
    onActiveFilterCountChange?.(filterCount);
  }, [filterCount, onActiveFilterCountChange]);
  useEffect(() => {
    return () => {
      onActiveFilterCountChange?.(0);
    };
  }, [onActiveFilterCountChange]);

  useEffect(() => {
    if (board && board.projects.length === 0 && resolvedFiltersOpen) {
      setFiltersOpenState(false);
    }
  }, [board, resolvedFiltersOpen, setFiltersOpenState]);

  useEffect(() => {
    if (!selection || !scope.catalogLoaded) {
      return;
    }
    const explicitEmpty = selection.projectSelection !== "all" && selectedProjectIds.length === 0;
    if (selectedTeamWorkspaceIds.length === 0 || explicitEmpty) {
      setBoard(mergeSummaryBoards([]));
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    const params = buildSummaryBoardParams(filters.archived);
    Promise.all(
      selectedTeamWorkspaceIds.map((workspaceId) => api.getSummaryBoard(workspaceId, params)),
    )
      .then((boards) => {
        if (cancelled) {
          return;
        }
        const allowed = new Set(selectedProjectIds);
        setBoard(mergeSummaryBoards(boards, { selectedProjectIds: allowed }));
      })
      .catch((caught) => {
        if (!cancelled) {
          if (isAccessError(caught)) {
            setBoard(null);
          }
          if (caught instanceof ApiError && caught.status === 401) {
            savedComposerDraftRef.current = null;
          }
          setError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
    // selectionKey and selectedProjectIdsKey capture all selection changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectionKey,
    scope.catalogLoaded,
    selectedTeamWorkspaceIdsKey,
    selectedProjectIdsKey,
    filters.archived,
    refreshToken,
    localRefresh,
  ]);

  useEffect(() => {
    if (selectedTeamWorkspaceIds.length === 0) {
      setMembers([]);
      return;
    }
    let cancelled = false;
    Promise.all(
      selectedTeamWorkspaceIds.map((workspaceId) =>
        api.listWorkspaceMembers(workspaceId).catch(() => [] as WorkspaceMemberDto[]),
      ),
    ).then((lists) => {
      if (cancelled) {
        return;
      }
      const byUserId = new Map<string, WorkspaceMemberDto>();
      for (const list of lists) {
        for (const member of list) {
          if (!byUserId.has(member.userId)) {
            byUserId.set(member.userId, member);
          }
        }
      }
      setMembers([...byUserId.values()]);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedTeamWorkspaceIdsKey, refreshToken, localRefresh]);

  const projects = board?.projects ?? [];
  const currentUserId = userId || projects[0]?.permissions.userId || "";
  const permissionsByProject = useMemo<Record<string, ProjectPermissionsDto>>(
    () => summaryBoardPermissionsByProject(projects),
    [projects],
  );
  const columnsByProject = useMemo<Record<string, readonly Pick<ColumnDto, "id">[]>>(
    () =>
      Object.fromEntries(
        projects.map((project) => [
          project.id,
          project.columns.map((column) => ({ id: column.id })),
        ]),
      ),
    [projects],
  );
  const projectOptions = useMemo(
    () => summaryBoardProjectOptions(projects, workspaces),
    [projects, workspaces],
  );
  const cardProjects = useMemo(
    () => summaryBoardCardProjects(projects, workspaces),
    [projects, workspaces],
  );
  const workspaceNames = useMemo(
    () => Object.fromEntries(workspaces.map((item) => [item.id, displayWorkspaceName(item)])),
    [workspaces],
  );
  const tags = useMemo(() => board?.tags ?? [], [board?.tags]);
  const fieldSettingsByProject = useMemo(
    () => board?.fieldSettingsByProject ?? {},
    [board?.fieldSettingsByProject],
  );
  const fieldValuesByTask = useMemo(
    () => board?.fieldValuesByTask ?? {},
    [board?.fieldValuesByTask],
  );
  const filterFieldSettings = useMemo(
    () => summaryBoardFieldSettings(fieldSettingsByProject),
    [fieldSettingsByProject],
  );
  const canCreateTasks = useMemo(() => summaryBoardCanCreateTasks(projects), [projects]);
  const expandedProject =
    expandedDraft && !scope.catalogAccessError
      ? (board?.projects.find(
          (project) =>
            project.id === expandedDraft.projectId && project.permissions.projectFlags.edit_tasks,
        ) ?? null)
      : null;
  const canManageExpandedStickers = expandedProject
    ? canManageWorkspaceFields(expandedProject.permissions.workspaceRole)
    : false;
  useEffect(() => {
    if (expandedDraft && !expandedProject) {
      setExpandedDraft(null);
    }
  }, [expandedDraft, expandedProject]);
  const collapsedKeys = useMemo(() => new Set(columnPrefs.collapsed), [columnPrefs.collapsed]);
  const hiddenKeys = useMemo(() => new Set(columnPrefs.hidden), [columnPrefs.hidden]);
  const pseudoBoard = useMemo<BoardDto | null>(() => {
    if (!board) {
      return null;
    }
    return {
      projectId: `summary:${selectedWorkspaceIdsKey || workspace.id}`,
      groupBy: "status",
      boardSettings: { defaultGroupField: "status", doneColumnId: null },
      columns: board.columns.map((column) => ({
        id: column.id,
        key: column.key,
        kind: "column",
        title: column.title,
        color: column.color,
        position: column.position,
        isDone: column.isDone,
        hidden: collapsedKeys.has(column.key),
        tasks: column.tasks,
      })),
    };
  }, [board, collapsedKeys, selectedWorkspaceIdsKey, workspace.id]);
  const displayedGroups = useMemo(() => {
    if (!pseudoBoard) {
      return [];
    }
    return applyViewToBoard(pseudoBoard, null, false, {
      filters,
      sort,
      fieldValuesByTask,
    }).filter((group) => !hiddenKeys.has(group.key));
  }, [pseudoBoard, filters, sort, fieldValuesByTask, hiddenKeys]);
  const editableProjectIds = useMemo(
    () =>
      projects
        .filter((project) => project.permissions.projectFlags.edit_tasks)
        .map((project) => project.id),
    [projects],
  );
  const restorableComposerDraft = board
    ? resolveRestorableComposerDraft({
        draft: savedComposerDraftRef.current,
        userId: currentUserId,
        groupBy: "status",
        canCreateTasks,
        availableGroupKeys: displayedGroups.map((group) => group.key),
        availableProjectIds: editableProjectIds,
      })
    : null;

  useEffect(() => {
    if (
      board &&
      scope.catalogLoaded &&
      !loading &&
      !error &&
      !scope.catalogError &&
      savedComposerDraftRef.current &&
      !restorableComposerDraft
    ) {
      savedComposerDraftRef.current = null;
    }
  }, [board, scope.catalogLoaded, loading, error, scope.catalogError, restorableComposerDraft]);

  const handleInlineCreateTask = async (
    group: BoardGroupDto,
    title: string,
    projectId?: string,
  ): Promise<void> => {
    const catalogProjects = board?.projects ?? [];
    const target = resolveSummaryTargetProject(catalogProjects, projectId);
    if (!target.ok) {
      setActionError(target.message);
      throw new Error(target.message);
    }
    const created = resolveSummaryCreateTask({
      projects: catalogProjects,
      projectId: target.project.id,
      columnKey: group.key,
      title,
    });
    if (!created) {
      const message = "Не удалось определить колонку для новой задачи.";
      setActionError(message);
      throw new Error(message);
    }
    setActionError(null);
    try {
      await api.createTask(created.projectId, created.payload);
      setLocalRefresh((value) => value + 1);
    } catch (caught) {
      const message = errorMessage(caught);
      setActionError(message);
      throw caught;
    }
  };

  const handleOpenFullCreate = async (
    group: BoardGroupDto,
    title: string,
    projectId?: string,
    isCurrent?: () => boolean,
    restoreFocus?: ComposerFocusTarget,
  ) => {
    const request = ++fullCreateRequestRef.current;
    const context = fullCreateContextRef.current;
    const catalogProjects = board?.projects ?? [];
    const target = resolveSummaryTargetProject(catalogProjects, projectId);
    if (!target.ok) {
      setActionError(target.message);
      return;
    }
    const { project } = target;
    const source = Object.values(catalog)
      .flat()
      .find((item) => item.id === project.id);
    const targetWorkspaceId = source?.workspaceId ?? project.permissions.workspaceId;
    const created = resolveSummaryCreateTask({
      projects: [project],
      projectId: project.id,
      columnKey: group.key,
      title,
    });
    try {
      const columns = await api.listColumns(project.id);
      const current = fullCreateContextRef.current;
      if (
        request !== fullCreateRequestRef.current ||
        (isCurrent && !isCurrent()) ||
        !current.catalogLoaded ||
        current.catalogAccessError ||
        current.userId !== context.userId ||
        current.selectionKey !== context.selectionKey ||
        current.selectedProjectIdsKey !== context.selectedProjectIdsKey ||
        !current.board?.projects.some(
          (item) => item.id === project.id && item.permissions.projectFlags.edit_tasks,
        )
      ) {
        return;
      }
      const targetColumnId = created?.payload.columnId ?? columns[0]?.id ?? "";
      setExpandedDraft({
        projectId: project.id,
        workspaceId: targetWorkspaceId,
        columns,
        columnId: targetColumnId,
        key: group.key,
        title,
        isCurrent,
        restoreFocus,
      });
    } catch (caught) {
      const current = fullCreateContextRef.current;
      if (
        request === fullCreateRequestRef.current &&
        (!isCurrent || isCurrent()) &&
        current.userId === context.userId &&
        current.selectionKey === context.selectionKey &&
        current.selectedProjectIdsKey === context.selectedProjectIdsKey
      ) {
        setActionError(errorMessage(caught));
      }
    }
  };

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
    const request = resolveSummaryMoveRequest(board.projects, task, target.key);
    if (!request || !request.columnId) {
      const projectName = summaryBoardProjectName(board.projects, task.projectId);
      const message =
        `Нельзя переместить задачу в колонку «${target.title}»: ` +
        `в проекте «${projectName}» нет такой колонки.`;
      if (quick) return message;
      setActionError(message);
      return;
    }
    const targetColumnId = request.columnId ?? task.columnId;
    setActionError(null);
    setMovingTaskId(task.id);
    const previousBoard = board;
    const optimisticBoard = !quick
      ? {
          ...board,
          columns: board.columns.map((column) => {
            if (column.key === source.key) {
              return {
                ...column,
                tasks: column.tasks.filter((item) => item.id !== task.id),
              };
            }
            if (column.key === target.key) {
              return {
                ...column,
                tasks: [
                  ...column.tasks.filter((item) => item.id !== task.id),
                  { ...task, columnId: targetColumnId },
                ],
              };
            }
            return column;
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
    const request = resolveSummaryMoveRequest(board.projects, task, target.key);
    if (!request || !request.columnId) {
      const projectName = summaryBoardProjectName(board.projects, task.projectId);
      return `Нельзя выполнить задачу: в проекте «${projectName}» нет колонки «${target.title}».`;
    }
    const doneColumnId = request.columnId;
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
      columns: board.columns.map((column) => {
        if (column.key === source.key) {
          return {
            ...column,
            tasks: column.tasks.filter((item) => item.id !== task.id),
          };
        }
        if (column.key === target.key) {
          return {
            ...column,
            tasks: [...column.tasks.filter((item) => item.id !== task.id), optimisticTask],
          };
        }
        return column;
      }),
    };
    setBoard(optimisticBoard);
    try {
      const completed = await api.completeTask(task.id);
      if (completed.columnId !== doneColumnId) {
        await api.moveBoardTask(task.projectId, request);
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

  const handleMoveBlocked = (task: TaskDto, target: BoardGroupDto): void => {
    const projectName = summaryBoardProjectName(board?.projects ?? [], task.projectId);
    setActionError(
      `Нельзя переместить задачу в колонку «${target.title}»: в проекте «${projectName}» нет такой колонки.`,
    );
  };

  const handleResolveMove = (
    task: TaskDto,
    _source: BoardGroupDto,
    target: BoardGroupDto,
  ): BoardMoveRequest | null => {
    return resolveSummaryMoveRequest(board?.projects ?? [], task, target.key);
  };

  const handleCreateProjectSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const name = projectName.trim();
    if (!name) {
      setProjectFormError("Укажите название проекта.");
      return;
    }
    setProjectSubmitting(true);
    setProjectFormError(null);
    try {
      await onCreateProject(name, projectPrefix.trim() || undefined);
      setProjectName("");
      setProjectPrefix("");
      setProjectFormOpen(false);
      setLocalRefresh((value) => value + 1);
    } catch (caught) {
      setProjectFormError(errorMessage(caught));
    } finally {
      setProjectSubmitting(false);
    }
  };

  const updateSort = (next: ViewSortDto) => {
    setSort([next]);
  };

  const setColumnCollapsed = (key: string, collapsed: boolean) =>
    updateColumnPrefs(setSummaryColumnCollapsed(columnPrefs, key, collapsed));
  const setColumnHidden = (key: string, hidden: boolean) =>
    updateColumnPrefs(setSummaryColumnHidden(columnPrefs, key, hidden));
  const showAllColumns = () => updateColumnPrefs({ ...columnPrefs, hidden: [] });
  const columnsMenu =
    board && board.columns.length > 0 ? (
      <SummaryColumnsMenu
        columns={board.columns}
        prefs={columnPrefs}
        onSetCollapsed={setColumnCollapsed}
        onSetHidden={setColumnHidden}
        onShowAll={showAllColumns}
      />
    ) : null;
  const customSortActive = isCustomSort(sort[0] ?? DEFAULT_SORT);
  const filterLabel =
    filterCount > 0 && customSortActive
      ? `Фильтры (${filterCount}) и нестандартная сортировка`
      : filterCount > 0
        ? `Фильтры и сортировка (${filterCount})`
        : customSortActive
          ? "Фильтры и нестандартная сортировка"
          : "Фильтры и сортировка";
  const allWorkspacesEmpty = workspaces.every(
    (item) =>
      (catalog[item.id] ?? []).filter((project) => project.archivedAt === null).length === 0,
  );
  const selectedProjectsEmpty =
    selection !== null &&
    (selection.projectSelection !== "all" ? selectedProjectIds.length === 0 : false);
  const hasActiveProjectSelection = (board?.projects.length ?? 0) > 0;
  const mobile = useMobileLayout();
  const mobileActions =
    mobile && columnsSlot
      ? createPortal(
          <>
            {hasActiveProjectSelection ? (
              <button
                ref={mobileFilterTriggerRef}
                type="button"
                className={`icon-button toolbar-icon-btn filter-trigger-btn ${
                  filterCount > 0 ? "has-active" : ""
                } ${customSortActive ? "has-custom-sort" : ""}`.trim()}
                aria-label={filterLabel}
                aria-expanded={resolvedFiltersOpen}
                aria-haspopup="dialog"
                title={filterLabel}
                onClick={() => setFiltersOpenState(!resolvedFiltersOpen)}
              >
                <NavIcon name="filter" size={16} />
                {filterCount > 0 ? (
                  <span className="filter-badge" aria-hidden="true">
                    {filterCount}
                  </span>
                ) : customSortActive ? (
                  <span className="toolbar-active-dot" aria-hidden="true" />
                ) : null}
              </button>
            ) : null}
            <PopoverMenu
              label="Действия сводной"
              title="Действия сводной"
              triggerClassName="icon-button"
              triggerContent={<NavIcon name="more" size={16} />}
            >
              {(close) => (
                <div className="project-mobile-actions">
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => {
                      close();
                      onSettings();
                    }}
                  >
                    Настройки сводной
                  </button>
                  {board && board.columns.length > 0 ? (
                    <SummaryColumnsPanel
                      columns={board.columns}
                      prefs={columnPrefs}
                      onSetCollapsed={setColumnCollapsed}
                      onSetHidden={setColumnHidden}
                      onShowAll={showAllColumns}
                    />
                  ) : null}
                </div>
              )}
            </PopoverMenu>
          </>,
          columnsSlot,
        )
      : null;

  const showCatalogErrorCard = scope.catalogError !== null && (!selection || !board);

  return (
    <section className="project-workspace summary-board-workspace">
      {showCatalogErrorCard ? (
        <>
          {mobileActions}
          <div className="state-wrap">
            <div className="state-card error" role="alert">
              <p>{scope.catalogError}</p>
              <div className="button-row">
                <button
                  type="button"
                  className="primary"
                  onClick={() => setLocalRefresh((value) => value + 1)}
                >
                  Повторить
                </button>
              </div>
            </div>
          </div>
        </>
      ) : !selection || (loading && !board) ? (
        <>
          {mobileActions}
          {error && !board ? (
            <div className="state-wrap">
              <div className="state-card error" role="alert">
                <p>{error}</p>
                <div className="button-row">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => setLocalRefresh((value) => value + 1)}
                  >
                    Повторить
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="state-wrap">
              <div className="state-card">Загрузка сводной доски…</div>
            </div>
          )}
        </>
      ) : (
        <>
          {mobileActions}
          {scope.catalogError ? (
            <div className="banner error" role="alert">
              <span>{scope.catalogError}</span>
              <button
                type="button"
                className="ghost small"
                onClick={() => setLocalRefresh((value) => value + 1)}
              >
                Повторить
              </button>
            </div>
          ) : null}
          {error ? (
            <div className="banner error" role="alert">
              <span>{error}</span>
              <button
                type="button"
                className="ghost small"
                onClick={() => setLocalRefresh((value) => value + 1)}
              >
                Повторить
              </button>
            </div>
          ) : null}
          {actionError ? (
            <div className="banner warning" role="alert">
              <span>{actionError}</span>
              <button type="button" className="ghost small" onClick={() => setActionError(null)}>
                Закрыть
              </button>
            </div>
          ) : null}
          <header className="summary-compact-header">
            <h1 className="summary-compact-title">Сводная</h1>
            <div className="summary-compact-actions">
              {columnsMenu}
              <button
                ref={filterTriggerRef}
                type="button"
                className={`icon-button toolbar-icon-btn filter-trigger-btn ${
                  filterCount > 0 ? "has-active" : ""
                } ${customSortActive ? "has-custom-sort" : ""}`.trim()}
                aria-label={filterLabel}
                aria-expanded={resolvedFiltersOpen}
                aria-haspopup="dialog"
                title={filterLabel}
                data-tooltip={filterLabel}
                onClick={() => setFiltersOpenState(!resolvedFiltersOpen)}
              >
                <NavIcon name="filter" size={16} />
                {filterCount > 0 ? (
                  <span className="filter-badge" aria-hidden="true">
                    {filterCount}
                  </span>
                ) : customSortActive ? (
                  <span className="toolbar-active-dot" aria-hidden="true" />
                ) : null}
              </button>
            </div>
          </header>
          <TaskFilterBar
            filters={filters}
            columns={[]}
            members={members}
            tags={tags}
            fieldSettings={filterFieldSettings}
            workspaceNames={workspaceNames}
            showStatusFilter={false}
            onChange={(next) => {
              setFilters(next);
            }}
            sort={sort[0] ?? DEFAULT_SORT}
            sortOptions={SORT_OPTIONS}
            onSortChange={updateSort}
            open={resolvedFiltersOpen}
            onOpenChange={setFiltersOpenState}
            hideTrigger
            showActiveChips={!mobile}
            resetHint="Сброс условий очищает только фильтры; состав сводной, сортировка и скрытые колонки не меняются."
            anchorRef={mobile ? mobileFilterTriggerRef : filterTriggerRef}
          />
          {loading ? <p className="muted small">Обновление сводной доски…</p> : null}
          {!hasActiveProjectSelection && selectedProjectsEmpty && board ? (
            <div className="state-wrap">
              <div className="state-card">
                <h2>Проекты не выбраны</h2>
                <p className="muted small">
                  Откройте настройки сводной и отметьте нужные проекты или включите «Все проекты».
                </p>
                <div className="button-row">
                  <button type="button" className="primary" onClick={onSettings}>
                    Изменить выбор
                  </button>
                </div>
              </div>
            </div>
          ) : null}
          {!hasActiveProjectSelection &&
          !selectedProjectsEmpty &&
          board &&
          allWorkspacesEmpty &&
          workspace.kind === "team" ? (
            <div className="state-wrap">
              <div className="state-card onboarding-card">
                <p className="eyebrow">{workspace.name}</p>
                <h1>Сводная доска пуста</h1>
                <p>
                  Пока нет доступных проектов. Создайте проект, чтобы видеть задачи всех проектов
                  пространства на одной доске.
                </p>
                {projectFormOpen ? (
                  <form
                    className="form-stack onboarding-form"
                    onSubmit={(event) => void handleCreateProjectSubmit(event)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        event.preventDefault();
                        setProjectFormOpen(false);
                        setProjectFormError(null);
                      }
                    }}
                  >
                    <label className="field">
                      <span>Название проекта</span>
                      <input
                        type="text"
                        autoFocus
                        value={projectName}
                        disabled={projectSubmitting}
                        onChange={(event) => setProjectName(event.target.value)}
                      />
                    </label>
                    <label className="field">
                      <span>Префикс (необязательно)</span>
                      <input
                        type="text"
                        value={projectPrefix}
                        disabled={projectSubmitting}
                        onChange={(event) => setProjectPrefix(event.target.value)}
                      />
                    </label>
                    {projectFormError ? (
                      <p className="form-error" role="alert">
                        {projectFormError}
                      </p>
                    ) : null}
                    <div className="form-row">
                      <button type="submit" className="primary" disabled={projectSubmitting}>
                        {projectSubmitting ? "Создание…" : "Создать проект"}
                      </button>
                      <button
                        type="button"
                        className="ghost"
                        disabled={projectSubmitting}
                        onClick={() => {
                          setProjectFormOpen(false);
                          setProjectFormError(null);
                        }}
                      >
                        Отмена
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="button-row">
                    <button
                      type="button"
                      className="primary"
                      onClick={() => {
                        setProjectFormError(null);
                        setProjectFormOpen(true);
                      }}
                    >
                      Создать проект
                    </button>
                  </div>
                )}
              </div>
            </div>
          ) : null}
          {!hasActiveProjectSelection &&
          !selectedProjectsEmpty &&
          board &&
          allWorkspacesEmpty &&
          workspace.kind !== "team" ? (
            <div className="state-wrap">
              <div className="state-card">
                <p className="muted small">
                  Пока нет доступных проектов. Создайте проект в командном пространстве или выберите
                  пространство в настройках сводной.
                </p>
                <div className="button-row">
                  <button type="button" className="primary" onClick={onSettings}>
                    Выбрать пространство
                  </button>
                </div>
              </div>
            </div>
          ) : null}
          {!hasActiveProjectSelection && !selectedProjectsEmpty && board && !allWorkspacesEmpty ? (
            <div className="state-wrap">
              <div className="state-card">
                <p className="muted small">
                  В выбранных пространствах нет доступных активных проектов. Выберите другое
                  пространство или проект в настройках сводной.
                </p>
                <div className="button-row">
                  <button type="button" className="primary" onClick={onSettings}>
                    Настройки сводной
                  </button>
                </div>
              </div>
            </div>
          ) : null}
          {hasActiveProjectSelection && board && board.columns.length === 0 ? (
            <div className="state-wrap">
              <div className="state-card">В доступных проектах нет колонок.</div>
            </div>
          ) : null}
          {hasActiveProjectSelection && board && board.columns.length > 0 ? (
            <BoardView
              key={selectionKey}
              onComposerDirtyChange={onComposerDirtyChange}
              initialComposerDraft={restorableComposerDraft}
              onComposerDraftChange={handleComposerDraftChange}
              positionKey={`summary:${workspace.id}`}
              groups={displayedGroups}
              groupBy="status"
              members={members}
              permissionsByProject={permissionsByProject}
              columnsByProject={columnsByProject}
              userId={currentUserId}
              movingTaskId={movingTaskId}
              fieldSettings={filterFieldSettings}
              fieldSettingsByProject={fieldSettingsByProject}
              fieldValuesByTask={fieldValuesByTask}
              columns={[]}
              canManageColumns={false}
              canCreateTasks={canCreateTasks}
              projectOptions={projectOptions}
              cardProjects={cardProjects}
              cardCodeVisible={cardCodeVisible}
              cardProjectVisible={cardProjectVisible}
              sortProjects={cardProjects}
              columnPreferences={columnPreferences}
              onColumnPreferencesChange={updateColumnPreferences}
              onSetGroupColor={(group, color) =>
                updateColumnPreferences(
                  setColumnColorPreference(columnPreferences, group.key, color),
                )
              }
              onCompleteTask={handleCompleteTask}
              resolveMoveRequest={handleResolveMove}
              onMoveBlocked={handleMoveBlocked}
              onCreateTask={handleInlineCreateTask}
              onOpenFullCreate={(group, title, projectId, isCurrent, restoreFocus) => {
                void handleOpenFullCreate(group, title, projectId, isCurrent, restoreFocus);
              }}
              composerReset={composerReset}
              onOpenTask={onOpenTask}
              onSetGroupCollapsed={(group, collapsed) =>
                updateColumnPrefs(setSummaryColumnCollapsed(columnPrefs, group.key, collapsed))
              }
              onHideGroup={(group) =>
                updateColumnPrefs(setSummaryColumnHidden(columnPrefs, group.key, true))
              }
              onShowAllColumns={columnPrefs.hidden.length > 0 ? showAllColumns : undefined}
              hasActiveFilters={filterCount > 0}
              onResetFilters={() => setFilters(resetTaskFilters())}
              onMove={handleMoveTask}
            />
          ) : null}
        </>
      )}
      {expandedDraft && expandedProject ? (
        <NewTaskModal
          key={`${expandedDraft.projectId}:${expandedDraft.columnId}:${expandedDraft.title}`}
          projectId={expandedDraft.projectId}
          workspaceId={expandedDraft.workspaceId}
          canManageStickers={canManageExpandedStickers}
          columns={expandedDraft.columns}
          initialTitle={expandedDraft.title}
          initialColumnId={expandedDraft.columnId}
          restoreFocus={expandedDraft.restoreFocus}
          onFieldsChanged={() => setLocalRefresh((value) => value + 1)}
          onClose={() => setExpandedDraft(null)}
          onCreated={(task) => {
            if (
              (!expandedDraft.isCurrent || expandedDraft.isCurrent()) &&
              task.projectId === expandedDraft.projectId &&
              task.columnId === expandedDraft.columnId
            ) {
              setComposerReset((current) => ({
                nonce: (current?.nonce ?? 0) + 1,
                key: expandedDraft.key,
                grouping: "status",
                title: expandedDraft.title,
                isCurrent: expandedDraft.isCurrent,
              }));
            }
            setExpandedDraft(null);
            setLocalRefresh((value) => value + 1);
            onOpenTask(task.id);
          }}
        />
      ) : null}
    </section>
  );
}

interface SummaryScopePickerProps {
  readonly workspaces: readonly WorkspaceDto[];
  readonly catalog: Readonly<Record<string, readonly ProjectDto[]>>;
  readonly catalogLoaded: boolean;
  readonly selection: SummarySelection;
  readonly activeProjectIdsByWorkspace: Readonly<Record<string, readonly string[]>>;
  readonly selectedProjectCount: number;
  readonly onToggleWorkspace: (workspaceId: string) => void;
  readonly onToggleProject: (projectId: string) => void;
  readonly onSelectAllProjects: () => void;
  readonly onClearAllToExplicit: () => void;
}

function SummaryScopePicker({
  workspaces,
  catalog,
  catalogLoaded,
  selection,
  activeProjectIdsByWorkspace,
  selectedProjectCount,
  onToggleWorkspace,
  onToggleProject,
  onSelectAllProjects,
  onClearAllToExplicit,
}: SummaryScopePickerProps) {
  const allActiveIds = selection.workspaceIds.flatMap(
    (workspaceId) => activeProjectIdsByWorkspace[workspaceId] ?? [],
  );
  return (
    <div className="summary-scope">
      <div className="summary-scope-head">
        <strong>Пространства и проекты</strong>
        <span className="muted small">
          {selectedProjectCount} из {allActiveIds.length}
        </span>
      </div>
      {!catalogLoaded ? <p className="muted small">Загрузка проектов…</p> : null}
      <label className="checkbox summary-scope-all">
        <input
          type="checkbox"
          checked={selection.projectSelection === "all"}
          onChange={(event) => {
            if (event.target.checked) {
              onSelectAllProjects();
            } else {
              onClearAllToExplicit();
            }
          }}
        />
        <span>Все проекты в выбранных пространствах</span>
      </label>
      <p className="muted small summary-scope-hint">
        {selection.projectSelection === "all"
          ? "Автоматический режим: новые проекты в выбранных пространствах добавляются сами. Снятие галочки зафиксирует текущий список как ручной."
          : `Ручной список: выбрано ${selectedProjectCount} из ${allActiveIds.length}. Новые проекты не добавляются автоматически.`}
      </p>
      <div className="summary-scope-list">
        {workspaces.map((item) => {
          const projects = (catalog[item.id] ?? []).filter(
            (project) => project.archivedAt === null,
          );
          const workspaceSelected = selection.workspaceIds.includes(item.id);
          const workspaceLocked = workspaceSelected && selection.workspaceIds.length <= 1;
          const workspaceUnavailable = !workspaceSelected && item.kind === "personal";
          return (
            <div className="summary-scope-workspace" key={item.id}>
              <label className="checkbox summary-scope-workspace-toggle">
                <input
                  type="checkbox"
                  checked={workspaceSelected}
                  disabled={workspaceLocked || workspaceUnavailable}
                  onChange={() => onToggleWorkspace(item.id)}
                />
                <span className="summary-scope-workspace-name">{displayWorkspaceName(item)}</span>
                <span className={`badge kind-${item.kind}`}>
                  {item.kind === "team" ? "команда" : "личное"}
                </span>
                <span className="item-prefix">{projects.length}</span>
              </label>
              {workspaceUnavailable ? (
                <p className="muted small summary-scope-empty">
                  Личное пространство недоступно для сводной доски.
                </p>
              ) : null}
              {workspaceSelected && projects.length > 0 ? (
                <div className="summary-scope-projects">
                  {projects.map((project) => {
                    const checked =
                      selection.projectSelection === "all" ||
                      selection.projectSelection.includes(project.id);
                    return (
                      <label className="checkbox summary-scope-project" key={project.id}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => onToggleProject(project.id)}
                        />
                        <span
                          className="project-dot"
                          style={{ background: project.color ?? undefined }}
                          aria-hidden="true"
                        />
                        <span className="summary-scope-project-name">{project.name}</span>
                        <span className="item-prefix">{project.prefix}</span>
                      </label>
                    );
                  })}
                </div>
              ) : null}
              {workspaceSelected && projects.length === 0 && catalogLoaded ? (
                <p className="muted small summary-scope-empty">Нет доступных активных проектов.</p>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface SummaryColumnsMenuProps {
  readonly columns: WorkspaceSummaryBoardDto["columns"];
  readonly prefs: SummaryColumnPrefs;
  readonly onSetCollapsed: (columnKey: string, collapsed: boolean) => void;
  readonly onSetHidden: (columnKey: string, hidden: boolean) => void;
  readonly onShowAll: () => void;
}

function SummaryColumnsMenu({
  columns,
  prefs,
  onSetCollapsed,
  onSetHidden,
  onShowAll,
}: SummaryColumnsMenuProps) {
  return (
    <PopoverMenu
      label="Колонки сводной"
      title="Колонки сводной"
      triggerClassName="ghost small summary-columns-trigger"
      triggerContent={
        <>
          <NavIcon name="columns" size={16} />
          <span className="summary-columns-trigger-label">Колонки</span>
          {prefs.hidden.length > 0 ? (
            <span className="badge" aria-hidden="true">
              {prefs.hidden.length}
            </span>
          ) : null}
        </>
      }
      panelClassName="compact-popover-panel summary-columns-panel"
      panelLabel="Настройка колонок сводной"
    >
      {() => (
        <SummaryColumnsPanel
          columns={columns}
          prefs={prefs}
          onSetCollapsed={onSetCollapsed}
          onSetHidden={onSetHidden}
          onShowAll={onShowAll}
        />
      )}
    </PopoverMenu>
  );
}

function SummaryColumnsPanel({
  columns,
  prefs,
  onSetCollapsed,
  onSetHidden,
  onShowAll,
}: SummaryColumnsMenuProps) {
  const visibleCount = columns.filter((column) => !prefs.hidden.includes(column.key)).length;
  return (
    <div className="summary-columns">
      <div className="summary-scope-head">
        <strong>Колонки сводной</strong>
        <span className="muted small">
          {visibleCount} из {columns.length}
        </span>
      </div>
      {prefs.hidden.length > 0 ? (
        <button type="button" className="ghost small" onClick={onShowAll}>
          Показать все колонки
        </button>
      ) : null}
      {columns.length === 0 ? (
        <p className="muted small">Колонок пока нет.</p>
      ) : (
        <div className="summary-columns-list">
          {columns.map((column) => {
            const hidden = prefs.hidden.includes(column.key);
            const collapsed = prefs.collapsed.includes(column.key);
            return (
              <div className="summary-columns-row" key={column.key}>
                <span
                  className="column-color"
                  style={{ background: column.color ?? undefined }}
                  aria-hidden="true"
                />
                <span className="summary-columns-name" title={column.title}>
                  {column.title}
                </span>
                <span className="count">{column.tasks.length}</span>
                <button
                  type="button"
                  className="ghost small"
                  disabled={hidden}
                  aria-label={
                    collapsed
                      ? `Развернуть колонку «${column.title}»`
                      : `Свернуть колонку «${column.title}»`
                  }
                  onClick={() => onSetCollapsed(column.key, !collapsed)}
                >
                  {collapsed ? "Развернуть" : "Свернуть"}
                </button>
                <button
                  type="button"
                  className="ghost small"
                  aria-label={
                    hidden
                      ? `Показать колонку «${column.title}»`
                      : `Скрыть колонку «${column.title}»`
                  }
                  onClick={() => onSetHidden(column.key, !hidden)}
                >
                  {hidden ? "Показать" : "Скрыть"}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
