import {
  useEffect,
  useLayoutEffect,
  useMemo,
  type ReactNode,
  type CSSProperties,
  type RefObject,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { BottomSheet, useMobileLayout } from "./BottomSheet";
import {
  COLUMN_NAME_MAX_LENGTH,
  TASK_TITLE_MAX_LENGTH,
  isCustomFieldGroupField,
  type BoardGroupDto,
  type BoardGroupingField,
  type BoardMoveRequest,
  type ColumnDto,
  type CreateColumnRequest,
  type ProjectFieldSettingDto,
  type ProjectPermissionsDto,
  type TaskDto,
  type UpdateColumnRequest,
  type WorkspaceMemberDto,
} from "@kanset/shared";
import { resolveTaskColor } from "../lib/appearance";
import {
  COLUMN_COLOR_PRESETS,
  canMoveColumn,
  reorderColumnIds,
  reorderColumnIdsByTarget,
  sortColumnsByPosition,
  validateColumnNameDraft,
  type ColumnDirection,
} from "../lib/columns";
import {
  confirmDiscardComposer,
  type ComposerDraftSnapshot,
  type ComposerFocusTarget,
} from "../lib/composer";
import {
  emptyColumnPreferences,
  moveColumnProject,
  resolveColumnColor,
  resolveColumnSortPreference,
  setColumnSortMode,
  sortColumnTasks,
  type ColumnPreferences,
} from "../lib/column-preferences";
import { errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerBackLayer } from "../lib/escape-stack";
import { buildCardFieldChips } from "../lib/fields";
import { cardChipLimits } from "../lib/filters";
import { formatDueDate, isDueDateOverdue } from "../lib/format";
import { applyQuickMoveKey, buildQuickMoveTargets, type QuickMoveTarget } from "../lib/quick-move";
import {
  buildBoardMoveRequest,
  localizeBoardGroupTitle,
  PRIORITY_LABELS,
  resolveTaskFlagsByProject,
} from "../lib/view-utils";
import { DeleteColumnDialog, RenameColumnDialog } from "./ColumnDialog";
import { CardFieldChips } from "./FieldChips";
import { NavIcon } from "./NavIcons";

export interface BoardViewProjectOption {
  readonly id: string;
  readonly name: string;
  readonly color?: string | null;
}

export interface BoardHiddenGroupOption {
  readonly key: string;
  readonly title: string;
  readonly color: string | null;
}

const positions = new Map<string, { left: number; top: number }>();

function MoveMenu({
  mobile,
  onClose,
  restoreFocusRef,
  label = "Переместить задачу",
  children,
}: {
  mobile: boolean;
  onClose: () => void;
  restoreFocusRef?: RefObject<HTMLElement | null>;
  label?: string;
  children: ReactNode;
}) {
  if (!mobile) return createPortal(children, document.body);
  return (
    <BottomSheet label={label} onClose={onClose} restoreFocusRef={restoreFocusRef}>
      {children}
    </BottomSheet>
  );
}

interface BoardViewProps {
  positionKey?: string;
  columnColorSource?: "server" | "local";
  projectName?: string;
  groups: BoardGroupDto[];
  groupBy: BoardGroupingField;
  members: WorkspaceMemberDto[];
  permissionsByProject: Readonly<Record<string, ProjectPermissionsDto | undefined>>;
  columnsByProject: Readonly<Record<string, readonly Pick<ColumnDto, "id">[] | undefined>>;
  userId: string;
  movingTaskId: string | null;
  fieldSettings?: readonly ProjectFieldSettingDto[];
  fieldSettingsByProject?: Readonly<Record<string, readonly ProjectFieldSettingDto[] | undefined>>;
  fieldValuesByTask?: Readonly<Record<string, Record<string, unknown> | undefined>>;
  columns?: readonly ColumnDto[];
  canManageColumns?: boolean;
  columnBusy?: boolean;
  canCreateTasks?: boolean;
  projectOptions?: readonly BoardViewProjectOption[];
  cardProjects?: readonly BoardViewProjectOption[];
  cardCodeVisible?: boolean;
  cardProjectVisible?: boolean;
  defaultCardColor?: string | null;
  defaultColumnColor?: string | null;
  onSetTaskColor?: (task: TaskDto, color: string | null) => Promise<string | void> | string | void;
  sortProjects?: readonly BoardViewProjectOption[];
  columnPreferences?: ColumnPreferences;
  onColumnPreferencesChange?: (preferences: ColumnPreferences) => void;
  onSetGroupColor?: (group: BoardGroupDto, color: string | null) => void;
  onCompleteTask?: (
    task: TaskDto,
    source: BoardGroupDto,
    target: BoardGroupDto,
  ) => Promise<string | void> | string | void;
  resolveMoveRequest?: (
    task: TaskDto,
    source: BoardGroupDto,
    target: BoardGroupDto,
  ) => BoardMoveRequest | null;
  onMoveBlocked?: (task: TaskDto, target: BoardGroupDto) => void;
  openComposerRequest?: { readonly groupKey: string; readonly nonce: number } | null;
  onCreateColumn?: (input: CreateColumnRequest) => Promise<void>;
  onUpdateColumn?: (columnId: string, input: UpdateColumnRequest) => Promise<void>;
  onDeleteColumn?: (columnId: string, moveTo?: string) => Promise<void>;
  onReorderColumns?: (columnIds: string[]) => Promise<void>;
  onSetGroupCollapsed?: (group: BoardGroupDto, collapsed: boolean) => void;
  onHideGroup?: (group: BoardGroupDto) => void;
  hiddenGroups?: readonly BoardHiddenGroupOption[];
  onShowHiddenGroup?: (groupKey: string) => void;
  onShowAllColumns?: () => void;
  onMoveGroup?: (group: BoardGroupDto, direction: ColumnDirection) => void;
  onReorderGroups?: (sourceGroupKey: string, targetGroupKey: string) => void;
  hasActiveFilters?: boolean;
  onResetFilters?: () => void;
  onCreateTask?: (group: BoardGroupDto, title: string, projectId?: string) => Promise<void>;
  onOpenFullCreate?: (
    group: BoardGroupDto,
    draftTitle: string,
    projectId?: string,
    isCurrent?: () => boolean,
    restoreFocus?: ComposerFocusTarget,
  ) => void;
  onComposerDirtyChange?: (dirty: boolean) => void;
  initialComposerDraft?: ComposerDraftSnapshot | null;
  onComposerDraftChange?: (draft: ComposerDraftSnapshot | null) => void;
  composerDiscardNonce?: number;
  composerReset?: {
    nonce: number;
    key: string;
    grouping: BoardGroupingField;
    title: string;
    isCurrent?: () => boolean;
  } | null;
  onOpenTask: (taskId: string) => void;
  onMove: (
    task: TaskDto,
    source: BoardGroupDto,
    target: BoardGroupDto,
    quick?: boolean,
  ) => void | Promise<string | void>;
}

interface DragState {
  task: TaskDto;
  sourceKey: string;
}

const COLUMN_DRAG_MIME = "application/x-kanset-column-id";

export const canSwitchComposer = (
  currentGroup: string | null,
  nextGroup: string,
  title: string,
  confirmDiscard: () => boolean = () => confirmDiscardComposer(true),
): boolean => currentGroup === nextGroup || !title.trim() || confirmDiscard();

export const isBoardComposerDirty = (
  composerTitle: string,
  addingColumn: boolean,
  newColumnName: string,
  manageColumnsEnabled = true,
): boolean =>
  Boolean(composerTitle.trim() || (manageColumnsEnabled && addingColumn && newColumnName.trim()));

export interface TaskColorRequestCallbacks {
  readonly isActive: () => boolean;
  readonly isMounted: () => boolean;
  readonly onError: (message: string) => void;
  readonly onSuccess: () => void;
  readonly onSettled: () => void;
}

export const executeTaskColorRequest = async (
  task: TaskDto,
  color: string | null,
  onSetTaskColor: (task: TaskDto, color: string | null) => Promise<string | void> | string | void,
  callbacks: TaskColorRequestCallbacks,
): Promise<void> => {
  try {
    const error = await Promise.resolve(onSetTaskColor(task, color));
    if (!callbacks.isActive()) {
      return;
    }
    if (typeof error === "string" && error) {
      callbacks.onError(error);
      return;
    }
    callbacks.onSuccess();
  } catch (caught: unknown) {
    if (!callbacks.isActive()) {
      return;
    }
    callbacks.onError(errorMessage(caught));
  } finally {
    if (callbacks.isMounted()) {
      callbacks.onSettled();
    }
  }
};

export function BoardView({
  positionKey,
  columnColorSource,
  projectName,
  groups,
  groupBy,
  members,
  permissionsByProject,
  columnsByProject,
  userId,
  movingTaskId,
  fieldSettings = [],
  fieldSettingsByProject,
  fieldValuesByTask = {},
  columns = [],
  canManageColumns = false,
  columnBusy = false,
  canCreateTasks = false,
  projectOptions,
  cardProjects,
  cardCodeVisible = true,
  cardProjectVisible = true,
  defaultCardColor = null,
  defaultColumnColor = null,
  onSetTaskColor,
  sortProjects,
  columnPreferences,
  onColumnPreferencesChange,
  onSetGroupColor,
  onCompleteTask,
  resolveMoveRequest,
  onMoveBlocked,
  openComposerRequest = null,
  onCreateColumn,
  onUpdateColumn,
  onDeleteColumn,
  onReorderColumns,
  onSetGroupCollapsed,
  onHideGroup,
  hiddenGroups,
  onShowHiddenGroup,
  onShowAllColumns,
  onMoveGroup,
  onReorderGroups,
  hasActiveFilters = false,
  onResetFilters,
  onCreateTask,
  onOpenFullCreate,
  onComposerDirtyChange,
  initialComposerDraft = null,
  onComposerDraftChange,
  composerDiscardNonce = 0,
  composerReset,
  onOpenTask,
  onMove,
}: BoardViewProps) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const [dragColumnKey, setDragColumnKey] = useState<string | null>(null);
  const [columnDropTargetKey, setColumnDropTargetKey] = useState<string | null>(null);
  const [openMenuColumnId, setOpenMenuColumnId] = useState<string | null>(null);
  const [colorPickerColumnId, setColorPickerColumnId] = useState<string | null>(null);
  const [hiddenPickerColumnKey, setHiddenPickerColumnKey] = useState<string | null>(null);
  const [openSummaryMenuKey, setOpenSummaryMenuKey] = useState<string | null>(null);
  const [addingColumn, setAddingColumn] = useState(false);
  const [newColumnName, setNewColumnName] = useState("");
  const [newColumnError, setNewColumnError] = useState<string | null>(null);
  const [composer, setComposer] = useState<{ key: string; grouping: BoardGroupingField } | null>(
    () =>
      initialComposerDraft
        ? { key: initialComposerDraft.key, grouping: initialComposerDraft.grouping }
        : null,
  );
  const composerGroupKey = composer?.grouping === groupBy ? composer.key : null;
  const [composerProjectId, setComposerProjectId] = useState<string | null>(
    () => initialComposerDraft?.projectId ?? null,
  );
  const [composerTitle, setComposerTitle] = useState(() => initialComposerDraft?.title ?? "");
  const [composerSubmitting, setComposerSubmitting] = useState(false);
  const composerSubmittingRef = useRef(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const processedComposerReset = useRef(0);
  const processedDiscardNonce = useRef(composerDiscardNonce);
  const composerRevision = useRef(0);
  const hadDraftRef = useRef(Boolean(initialComposerDraft?.title.trim()));
  const pendingDiscard = composerDiscardNonce !== processedDiscardNonce.current;
  const manageColumnsEnabled =
    canManageColumns &&
    groupBy === "status" &&
    onCreateColumn !== undefined &&
    onUpdateColumn !== undefined &&
    onDeleteColumn !== undefined &&
    onReorderColumns !== undefined;
  useEffect(
    () => () => {
      composerRevision.current += 1;
    },
    [],
  );
  useEffect(() => {
    if (!pendingDiscard) return;
    processedDiscardNonce.current = composerDiscardNonce;
    composerRevision.current += 1;
    hadDraftRef.current = false;
    setComposer(null);
    setComposerProjectId(null);
    setComposerTitle("");
    setComposerError(null);
    setAddingColumn(false);
    setNewColumnName("");
    setNewColumnError(null);
    onComposerDraftChange?.(null);
    onComposerDirtyChange?.(false);
  }, [pendingDiscard, composerDiscardNonce, onComposerDraftChange, onComposerDirtyChange]);

  useEffect(() => {
    if (pendingDiscard) return;
    onComposerDirtyChange?.(
      isBoardComposerDirty(composerTitle, addingColumn, newColumnName, manageColumnsEnabled),
    );
  }, [
    pendingDiscard,
    composerTitle,
    addingColumn,
    newColumnName,
    manageColumnsEnabled,
    onComposerDirtyChange,
  ]);

  useEffect(() => {
    if (pendingDiscard) return;
    if (composer && composerTitle.trim()) {
      hadDraftRef.current = true;
      onComposerDraftChange?.({
        userId,
        key: composer.key,
        grouping: composer.grouping,
        title: composerTitle,
        projectId: composerProjectId,
      });
    } else if (hadDraftRef.current) {
      hadDraftRef.current = false;
      onComposerDraftChange?.(null);
    }
  }, [pendingDiscard, composer, composerTitle, composerProjectId, userId, onComposerDraftChange]);

  useEffect(() => () => onComposerDirtyChange?.(false), [onComposerDirtyChange]);

  useEffect(() => {
    if (!composerReset || composerReset.nonce === processedComposerReset.current) return;
    processedComposerReset.current = composerReset.nonce;
    if (
      composer?.key !== composerReset.key ||
      composer.grouping !== composerReset.grouping ||
      composerTitle.trim() !== composerReset.title ||
      (composerReset.isCurrent && !composerReset.isCurrent())
    ) {
      return;
    }
    composerRevision.current += 1;
    setComposer(null);
    setComposerProjectId(null);
    setComposerTitle("");
    setComposerError(null);
  }, [composerReset, composer, composerTitle]);
  const [quickMove, setQuickMove] = useState<{ taskId: string; sourceKey: string } | null>(null);
  const [taskColorPicker, setTaskColorPicker] = useState<{
    taskId: string;
    sourceKey: string;
    focusOnOpen: boolean;
  } | null>(null);
  const [taskColorBusy, setTaskColorBusy] = useState<ReadonlySet<string>>(() => new Set());
  const taskColorBusyRef = useRef(new Set<string>());
  const [taskColorError, setTaskColorError] = useState<string | null>(null);
  const taskColorSessionRef = useRef(0);
  const taskColorRequestRef = useRef(0);
  const taskColorMountedRef = useRef(true);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [completingTaskId, setCompletingTaskId] = useState<string | null>(null);
  const [completeError, setCompleteError] = useState<string | null>(null);
  const [quickMoveIndex, setQuickMoveIndex] = useState(0);
  const [renameTarget, setRenameTarget] = useState<ColumnDto | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    column: ColumnDto;
    visibleTaskCount: number;
  } | null>(null);
  const openMenuRef = useRef<HTMLDivElement | null>(null);
  const columnMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const colorPickerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const hiddenPickerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const summaryMenuRef = useRef<HTMLDivElement | null>(null);
  const summaryMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const quickMoveMenuRef = useRef<HTMLDivElement | null>(null);
  const quickMoveTriggerRef = useRef<HTMLButtonElement | null>(null);
  const taskColorPopoverRef = useRef<HTMLDivElement | null>(null);
  const taskColorTriggerRef = useRef<HTMLButtonElement | null>(null);
  const focusedTaskColorSessionRef = useRef<number | null>(null);
  const newColumnInputRef = useRef<HTMLInputElement | null>(null);
  const composerInputRef = useRef<HTMLInputElement | null>(null);
  const composerSelectionRef = useRef<{
    start: number | null;
    end: number | null;
    direction: "forward" | "backward" | "none" | null;
  } | null>(null);
  const handledComposerRequestNonceRef = useRef<number | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressClickRef = useRef(0);
  const mobile = useMobileLayout();
  const scrollRef = useRef<HTMLDivElement>(null);
  const positionId =
    groups.length > 0 && positionKey && JSON.stringify([userId, positionKey, groupBy]);

  useEffect(() => {
    if (manageColumnsEnabled) return;
    setRenameTarget(null);
    setDeleteTarget(null);
    setAddingColumn(false);
    setNewColumnName("");
    setNewColumnError(null);
    columnMenuTriggerRef.current = null;
  }, [manageColumnsEnabled]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || !positionId) return;
    const saved = positions.get(positionId);
    if (saved) {
      element.scrollLeft = saved.left;
      window.scrollTo(window.scrollX, saved.top);
    }
    const remember = () => {
      positions.set(positionId, { left: element.scrollLeft, top: window.scrollY });
    };
    element.addEventListener("scroll", remember);
    window.addEventListener("scroll", remember);
    return () => {
      remember();
      element.removeEventListener("scroll", remember);
      window.removeEventListener("scroll", remember);
    };
  }, [positionId]);

  useLayoutEffect(() => {
    const menu = quickMoveMenuRef.current;
    const trigger = quickMoveTriggerRef.current;
    if (!menu || !trigger || mobile || !quickMove) return;
    const place = () => {
      const rect = trigger.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom;
      const above = rect.top;
      const flip = below < menu.scrollHeight + 14 && above > below;
      menu.style.maxHeight = `${Math.min(300, Math.max(0, (flip ? above : below) - 14))}px`;
      menu.style.top = flip ? "auto" : `${rect.bottom + 6}px`;
      menu.style.bottom = flip ? `${window.innerHeight - rect.top + 6}px` : "auto";
      const right = Math.min(rect.right, window.innerWidth - 8);
      menu.style.left = `${Math.max(8, right - menu.offsetWidth)}px`;
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [mobile, quickMove]);

  useLayoutEffect(() => {
    const popover = taskColorPopoverRef.current;
    const trigger = taskColorTriggerRef.current;
    if (!popover || !trigger || mobile || !taskColorPicker) return;
    const place = () => {
      const rect = trigger.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom;
      const above = rect.top;
      const flip = below < popover.scrollHeight + 14 && above > below;
      popover.style.top = flip ? "auto" : `${rect.bottom + 6}px`;
      popover.style.bottom = flip ? `${window.innerHeight - rect.top + 6}px` : "auto";
      const right = Math.min(rect.right, window.innerWidth - 8);
      popover.style.left = `${Math.max(8, right - popover.offsetWidth)}px`;
    };
    place();
    if (
      taskColorPicker.focusOnOpen &&
      focusedTaskColorSessionRef.current !== taskColorSessionRef.current
    ) {
      focusedTaskColorSessionRef.current = taskColorSessionRef.current;
      const target =
        popover.querySelector<HTMLButtonElement>(".column-color-swatch.active:not(:disabled)") ??
        popover.querySelector<HTMLButtonElement>(".column-color-swatch:not(:disabled)") ??
        popover.querySelector<HTMLButtonElement>(".column-color-clear:not(:disabled)");
      target?.focus({ preventScroll: true });
    }
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [mobile, taskColorPicker]);

  const memberNames = new Map(members.map((member) => [member.userId, member.displayName]));
  const cardProjectById = new Map((cardProjects ?? []).map((project) => [project.id, project]));
  const sortProjectList = sortProjects ?? cardProjects ?? projectOptions ?? [];
  const knownSortProjectIds = sortProjectList.map((project) => project.id);
  const sortProjectIds =
    knownSortProjectIds.length > 0
      ? knownSortProjectIds
      : Array.from(new Set(groups.flatMap((group) => group.tasks.map((item) => item.projectId))));
  const nameFor = (id: string): string => memberNames.get(id) ?? "Неизвестный участник";
  const fieldGrouping = isCustomFieldGroupField(groupBy);

  const orderedColumns = useMemo(() => sortColumnsByPosition(columns), [columns]);
  const hiddenManagedColumns = useMemo(
    () => orderedColumns.filter((column) => column.hidden),
    [orderedColumns],
  );
  const columnGroups = useMemo(() => groups.filter((item) => item.kind === "column"), [groups]);
  const columnById = useMemo(
    () => new Map(orderedColumns.map((column) => [column.id, column])),
    [orderedColumns],
  );

  useEffect(() => {
    if (!openMenuColumnId) {
      return;
    }
    if (!manageColumnsEnabled || !columnById.has(openMenuColumnId)) {
      setOpenMenuColumnId(null);
      setColorPickerColumnId(null);
      setHiddenPickerColumnKey(null);
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (openMenuRef.current && !openMenuRef.current.contains(event.target as Node | null)) {
        setOpenMenuColumnId(null);
        setColorPickerColumnId(null);
        setHiddenPickerColumnKey(null);
      }
    };
    const unregisterEscape = registerBackLayer(() => {
      if (colorPickerColumnId) {
        setColorPickerColumnId(null);
        colorPickerTriggerRef.current?.focus();
        return;
      }
      if (hiddenPickerColumnKey) {
        setHiddenPickerColumnKey(null);
        hiddenPickerTriggerRef.current?.focus();
        return;
      }
      setOpenMenuColumnId(null);
      setColorPickerColumnId(null);
      setHiddenPickerColumnKey(null);
      columnMenuTriggerRef.current?.focus();
    }, ESCAPE_LAYER_PRIORITY.modal + 5);
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      unregisterEscape();
    };
  }, [
    openMenuColumnId,
    colorPickerColumnId,
    hiddenPickerColumnKey,
    manageColumnsEnabled,
    columnById,
  ]);

  useEffect(() => {
    if (!openSummaryMenuKey) {
      return;
    }
    if (
      groupBy !== "status" ||
      !groups.some((item) => item.kind === "column" && item.key === openSummaryMenuKey)
    ) {
      setOpenSummaryMenuKey(null);
      setColorPickerColumnId(null);
      setHiddenPickerColumnKey(null);
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (summaryMenuRef.current && !summaryMenuRef.current.contains(event.target as Node | null)) {
        setOpenSummaryMenuKey(null);
        setColorPickerColumnId(null);
        setHiddenPickerColumnKey(null);
      }
    };
    const unregisterEscape = registerBackLayer(() => {
      if (colorPickerColumnId) {
        setColorPickerColumnId(null);
        colorPickerTriggerRef.current?.focus();
        return;
      }
      if (hiddenPickerColumnKey) {
        setHiddenPickerColumnKey(null);
        hiddenPickerTriggerRef.current?.focus();
        return;
      }
      setOpenSummaryMenuKey(null);
      setColorPickerColumnId(null);
      setHiddenPickerColumnKey(null);
      summaryMenuTriggerRef.current?.focus();
    }, ESCAPE_LAYER_PRIORITY.modal + 5);
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      unregisterEscape();
    };
  }, [openSummaryMenuKey, colorPickerColumnId, hiddenPickerColumnKey, groupBy, groups]);

  const closeQuickMove = (restoreFocus = false) => {
    setQuickMove(null);
    setQuickMoveIndex(0);
    if (restoreFocus) {
      quickMoveTriggerRef.current?.focus();
    }
  };

  useEffect(() => {
    if (mobile || quickMove === null) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        quickMoveMenuRef.current?.contains(target) ||
        quickMoveTriggerRef.current?.contains(target)
      ) {
        return;
      }
      setQuickMove(null);
      setQuickMoveIndex(0);
    };
    const unregisterEscape = registerBackLayer(() => {
      setQuickMove(null);
      setQuickMoveIndex(0);
      quickMoveTriggerRef.current?.focus();
    }, ESCAPE_LAYER_PRIORITY.modal + 6);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      unregisterEscape();
    };
  }, [mobile, quickMove]);

  useEffect(() => {
    if (quickMove === null) {
      return;
    }
    const items =
      quickMoveMenuRef.current?.querySelectorAll<HTMLButtonElement>("[data-quick-move-item]");
    if (!items || items.length === 0) {
      return;
    }
    const active = items[Math.min(quickMoveIndex, items.length - 1)];
    active?.focus();
  }, [quickMove, quickMoveIndex]);

  useEffect(() => {
    if (addingColumn) {
      newColumnInputRef.current?.focus();
      newColumnInputRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  }, [addingColumn]);

  useEffect(() => {
    if (composerGroupKey !== null) {
      composerInputRef.current?.focus({ preventScroll: true });
    }
  }, [composerGroupKey]);

  useEffect(() => {
    if (
      composerSubmitting ||
      composerSubmittingRef.current ||
      !openComposerRequest ||
      handledComposerRequestNonceRef.current === openComposerRequest.nonce ||
      !canCreateTasks ||
      !onCreateTask ||
      !groups.some((group) => group.key === openComposerRequest.groupKey)
    ) {
      return;
    }
    handledComposerRequestNonceRef.current = openComposerRequest.nonce;
    if (!canSwitchComposer(composerGroupKey, openComposerRequest.groupKey, composerTitle)) {
      return;
    }
    if (composerGroupKey === openComposerRequest.groupKey) {
      composerInputRef.current?.focus();
      return;
    }
    closeMenu();
    composerRevision.current += 1;
    setComposerTitle("");
    setComposerError(null);
    setComposerProjectId(projectOptions?.[0]?.id ?? null);
    setComposer({ key: openComposerRequest.groupKey, grouping: groupBy });
  }, [
    openComposerRequest,
    composerSubmitting,
    groupBy,
    groups,
    canCreateTasks,
    onCreateTask,
    projectOptions,
    composerGroupKey,
    composerTitle,
  ]);

  useEffect(() => {
    taskColorMountedRef.current = true;
    return () => {
      taskColorMountedRef.current = false;
      taskColorSessionRef.current += 1;
      taskColorRequestRef.current += 1;
    };
  }, []);

  const closeTaskColorPicker = (restoreFocus = false) => {
    taskColorSessionRef.current += 1;
    setTaskColorPicker(null);
    setTaskColorError(null);
    if (restoreFocus) {
      taskColorTriggerRef.current?.focus();
    }
  };

  const submitTaskColor = (task: TaskDto, color: string | null) => {
    if (!onSetTaskColor || taskColorBusyRef.current.has(task.id)) {
      return;
    }
    taskColorBusyRef.current.add(task.id);
    const requestId = taskColorRequestRef.current + 1;
    taskColorRequestRef.current = requestId;
    const sessionId = taskColorSessionRef.current;
    const isActive = () =>
      taskColorMountedRef.current &&
      taskColorRequestRef.current === requestId &&
      taskColorSessionRef.current === sessionId;
    setTaskColorBusy(new Set(taskColorBusyRef.current));
    setTaskColorError(null);
    void executeTaskColorRequest(task, color, onSetTaskColor, {
      isActive,
      isMounted: () => taskColorMountedRef.current,
      onError: (message) => setTaskColorError(message),
      onSuccess: () => closeTaskColorPicker(true),
      onSettled: () => {
        taskColorBusyRef.current.delete(task.id);
        setTaskColorBusy(new Set(taskColorBusyRef.current));
      },
    });
  };

  useEffect(() => {
    if (mobile || taskColorPicker === null) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        (taskColorPopoverRef.current?.contains(target) ||
          taskColorTriggerRef.current?.contains(target))
      ) {
        return;
      }
      taskColorSessionRef.current += 1;
      setTaskColorPicker(null);
      setTaskColorError(null);
    };
    const unregisterEscape = registerBackLayer(() => {
      taskColorSessionRef.current += 1;
      setTaskColorPicker(null);
      setTaskColorError(null);
      taskColorTriggerRef.current?.focus();
    }, ESCAPE_LAYER_PRIORITY.modal + 6);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      unregisterEscape();
    };
  }, [mobile, taskColorPicker]);

  useEffect(() => {
    setQuickMove(null);
    setQuickMoveIndex(0);
    taskColorSessionRef.current += 1;
    setTaskColorPicker(null);
    setTaskColorError(null);
  }, [groupBy]);

  const captureComposerSelection = (input: HTMLInputElement | null) => {
    if (!input) {
      return;
    }
    composerSelectionRef.current = {
      start: input.selectionStart,
      end: input.selectionEnd,
      direction: input.selectionDirection,
    };
  };

  const hasProjectOptions = projectOptions !== undefined;
  const composerProjectRevoked =
    composer !== null &&
    hasProjectOptions &&
    composerProjectId !== null &&
    !projectOptions.some((option) => option.id === composerProjectId);
  const composerProjectMissing = hasProjectOptions && !composerProjectId;

  const closeComposer = () => {
    composerRevision.current += 1;
    composerSelectionRef.current = null;
    setComposer(null);
    setComposerProjectId(null);
    setComposerTitle("");
    setComposerError(null);
  };

  const cancelComposer = () => {
    if (composerSubmitting || composerSubmittingRef.current) return;
    if (confirmDiscardComposer(Boolean(composerTitle.trim()))) {
      closeComposer();
    }
  };
  const cancelComposerRef = useRef(cancelComposer);
  cancelComposerRef.current = cancelComposer;

  useEffect(() => {
    if (!composerGroupKey) return;
    return registerBackLayer(() => cancelComposerRef.current(), ESCAPE_LAYER_PRIORITY.panel);
  }, [composerGroupKey]);

  const openComposer = (groupKey: string) => {
    if (composerSubmitting || composerSubmittingRef.current) return;
    if (composerGroupKey === groupKey) {
      composerInputRef.current?.focus();
      return;
    }
    if (!canSwitchComposer(composerGroupKey, groupKey, composerTitle)) {
      return;
    }
    closeMenu();
    composerRevision.current += 1;
    setComposerTitle("");
    setComposerError(null);
    setComposerProjectId(projectOptions?.[0]?.id ?? null);
    setComposer({ key: groupKey, grouping: groupBy });
  };

  const handleCreateTaskSubmit = async (event: FormEvent, group: BoardGroupDto) => {
    event.preventDefault();
    if (!onCreateTask || composerSubmittingRef.current) {
      return;
    }
    const trimmed = composerTitle.trim();
    if (!trimmed) {
      setComposerError("Укажите название задачи.");
      return;
    }
    if (composerProjectRevoked || composerProjectMissing) {
      setComposerError(
        composerProjectRevoked
          ? "Нет прав на создание задач в выбранном проекте. Выберите другой доступный проект."
          : "Выберите доступный проект для новой задачи.",
      );
      return;
    }
    composerSubmittingRef.current = true;
    setComposerSubmitting(true);
    setComposerError(null);
    const revision = composerRevision.current;
    try {
      await onCreateTask(group, trimmed, composerProjectId ?? undefined);
      if (composerRevision.current === revision) closeComposer();
    } catch (caught) {
      setComposerError(errorMessage(caught));
    } finally {
      composerSubmittingRef.current = false;
      setComposerSubmitting(false);
    }
  };

  const canEditTask = (task: TaskDto): boolean =>
    (movingTaskId === null || quickMove?.taskId === task.id) &&
    !fieldGrouping &&
    resolveTaskFlagsByProject(permissionsByProject, task, userId).edit_tasks;

  const resolveMove = (
    task: TaskDto,
    source: BoardGroupDto,
    target: BoardGroupDto,
  ): BoardMoveRequest | null =>
    resolveMoveRequest
      ? resolveMoveRequest(task, source, target)
      : buildBoardMoveRequest(task, groupBy, source.key, target, columnsByProject);

  const closeMenu = () => {
    setOpenMenuColumnId(null);
    setColorPickerColumnId(null);
    setHiddenPickerColumnKey(null);
  };

  const showAllManagedColumns = async () => {
    if (!onUpdateColumn || columnBusy || hiddenManagedColumns.length === 0) {
      return;
    }
    closeMenu();
    for (const column of hiddenManagedColumns) {
      try {
        await onUpdateColumn(column.id, { hidden: false });
      } catch {
        // error is reported by the parent workspace banner
        break;
      }
    }
  };

  const startColumnDrag = (
    event: ReactDragEvent<HTMLElement>,
    columnKey: string,
    fromHeader: boolean,
  ) => {
    if (fromHeader) {
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest("button:not(.column-drag-handle), input, select, a")
      ) {
        event.preventDefault();
        return;
      }
    }
    event.stopPropagation();
    if (columnBusy) {
      event.preventDefault();
      return;
    }
    closeMenu();
    setOpenSummaryMenuKey(null);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(COLUMN_DRAG_MIME, columnKey);
    setDragColumnKey(columnKey);
  };

  const renderHiddenColumnsSection = (
    menuKey: string,
    items: readonly BoardHiddenGroupOption[],
    onShowOne: (key: string) => void,
    onShowAll: (() => void) | undefined,
    disabled: boolean,
  ) => {
    if (items.length === 0) {
      return null;
    }
    const open = hiddenPickerColumnKey === menuKey;
    return (
      <>
        <button
          type="button"
          role="menuitem"
          className="column-menu-item"
          data-column-action="hidden"
          disabled={disabled}
          aria-expanded={open}
          ref={hiddenPickerTriggerRef}
          onClick={() => {
            setColorPickerColumnId(null);
            setHiddenPickerColumnKey((current) => (current === menuKey ? null : menuKey));
          }}
        >
          Показать скрытые ({items.length})
        </button>
        {open ? (
          <div className="column-hidden-list" role="group" aria-label="Скрытые колонки">
            {items.map((item) => {
              const color = resolveTaskColor(item.color, defaultColumnColor);
              return (
                <button
                  key={item.key}
                  type="button"
                  className="column-menu-item column-hidden-item"
                  style={color ? ({ "--column-tint": color } as CSSProperties) : undefined}
                  disabled={disabled}
                  onClick={() => {
                    closeMenu();
                    setOpenSummaryMenuKey(null);
                    onShowOne(item.key);
                  }}
                >
                  <span
                    className="column-color"
                    style={{ background: color ?? undefined }}
                    aria-hidden="true"
                  />
                  <span className="column-hidden-item-name">{item.title}</span>
                </button>
              );
            })}
            {onShowAll ? (
              <button
                type="button"
                className="column-menu-item column-hidden-show-all"
                disabled={disabled}
                onClick={() => {
                  closeMenu();
                  setOpenSummaryMenuKey(null);
                  onShowAll();
                }}
              >
                Показать все
              </button>
            ) : null}
          </div>
        ) : null}
      </>
    );
  };

  const updateManagedColumnColor = (columnId: string, color: string | null) => {
    closeMenu();
    if (!onUpdateColumn) {
      return;
    }
    void onUpdateColumn(columnId, { color }).catch(() => {
      // error is reported by the parent workspace banner
    });
  };

  const renderSortSection = (columnKey: string) => {
    const updatePreferences = onColumnPreferencesChange;
    if (!updatePreferences) {
      return null;
    }
    const preferences = columnPreferences ?? emptyColumnPreferences();
    const preference = resolveColumnSortPreference(preferences, columnKey, sortProjectIds);
    return (
      <div className="column-sort-section" role="group" aria-label="Сортировка задач в колонке">
        <span className="column-menu-label">Сортировка</span>
        <button
          type="button"
          role="menuitemradio"
          aria-checked={preference.mode === "default"}
          className={`column-menu-item column-sort-option ${
            preference.mode === "default" ? "active" : ""
          }`.trim()}
          onClick={() => {
            updatePreferences(setColumnSortMode(preferences, columnKey, "default", sortProjectIds));
          }}
        >
          По умолчанию
        </button>
        <button
          type="button"
          role="menuitemradio"
          aria-checked={preference.mode === "project"}
          className={`column-menu-item column-sort-option ${
            preference.mode === "project" ? "active" : ""
          }`.trim()}
          onClick={() => {
            updatePreferences(setColumnSortMode(preferences, columnKey, "project", sortProjectIds));
          }}
        >
          По проектам
        </button>
        {preference.mode === "project" && sortProjectList.length > 0 ? (
          <div className="column-project-order" role="group" aria-label="Порядок проектов">
            {preference.projectOrder.map((projectId, index) => {
              const project = sortProjectList.find((item) => item.id === projectId);
              if (!project) {
                return null;
              }
              return (
                <div className="column-project-order-row" key={projectId}>
                  <span className="column-project-order-name" title={project.name}>
                    {project.name}
                  </span>
                  <div className="column-project-order-actions">
                    <button
                      type="button"
                      className="icon-button column-project-order-btn"
                      aria-label={`Поднять проект ${project.name}`}
                      title="Выше"
                      disabled={index === 0}
                      onClick={() => {
                        updatePreferences(
                          moveColumnProject(
                            preferences,
                            columnKey,
                            projectId,
                            "up",
                            sortProjectIds,
                          ),
                        );
                      }}
                    >
                      <span aria-hidden="true">↑</span>
                    </button>
                    <button
                      type="button"
                      className="icon-button column-project-order-btn"
                      aria-label={`Опустить проект ${project.name}`}
                      title="Ниже"
                      disabled={index === preference.projectOrder.length - 1}
                      onClick={() => {
                        updatePreferences(
                          moveColumnProject(
                            preferences,
                            columnKey,
                            projectId,
                            "down",
                            sortProjectIds,
                          ),
                        );
                      }}
                    >
                      <span aria-hidden="true">↓</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    );
  };

  const renderGroupColorSection = (group: BoardGroupDto, effectiveColor: string | null) => {
    const updateColor = onSetGroupColor;
    if (!updateColor) {
      return null;
    }
    const open = colorPickerColumnId === group.key;
    return (
      <>
        <button
          type="button"
          role="menuitem"
          className="column-menu-item"
          aria-expanded={open}
          ref={colorPickerTriggerRef}
          onClick={() => {
            setHiddenPickerColumnKey(null);
            setColorPickerColumnId((current) => (current === group.key ? null : group.key));
          }}
        >
          Цвет
        </button>
        {open ? (
          <div className="column-color-row" role="group" aria-label="Цвет колонки">
            {COLUMN_COLOR_PRESETS.map((preset) => (
              <button
                key={preset.value}
                type="button"
                className={`column-color-swatch ${
                  effectiveColor === preset.value ? "active" : ""
                }`.trim()}
                style={{ background: preset.value }}
                aria-label={preset.label}
                title={preset.label}
                onClick={() => {
                  closeMenu();
                  setOpenSummaryMenuKey(null);
                  updateColor(group, preset.value);
                }}
              />
            ))}
            <button
              type="button"
              className="column-color-clear"
              title="Сбросить цвет"
              onClick={() => {
                closeMenu();
                setOpenSummaryMenuKey(null);
                updateColor(group, null);
              }}
            >
              Без
            </button>
          </div>
        ) : null}
      </>
    );
  };

  const submitMove = async (task: TaskDto, source: BoardGroupDto, target: BoardGroupDto) => {
    if (movingTaskId) return;
    setMoveError(null);
    try {
      const error = await onMove(task, source, target, true);
      if (error) setMoveError(error);
      else closeQuickMove(true);
    } catch (caught) {
      setMoveError(errorMessage(caught));
    }
  };

  const handleQuickMoveKeyDown = (
    event: ReactKeyboardEvent<HTMLDivElement>,
    task: TaskDto,
    source: BoardGroupDto,
    targets: readonly QuickMoveTarget<BoardGroupDto>[],
  ) => {
    if (event.key === "Tab" && !mobile) {
      closeQuickMove(true);
      return;
    }
    const result = applyQuickMoveKey(event.key, quickMoveIndex, targets.length);
    if (!result) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (result.action === "close") {
      closeQuickMove(true);
      return;
    }
    if (result.action === "select") {
      const target = targets[result.index];
      if (target) {
        void submitMove(task, source, target.group);
      }
      return;
    }
    setQuickMoveIndex(result.index);
  };

  const handleMoveColumnStep = (columnId: string, direction: ColumnDirection) => {
    if (!onReorderColumns || columnBusy) {
      return;
    }
    const nextIds = reorderColumnIds(orderedColumns, columnId, direction);
    if (!nextIds) {
      return;
    }
    closeMenu();
    void onReorderColumns(nextIds).catch(() => {
      // error is reported by the parent workspace banner
    });
  };

  const handleCreateColumnSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!onCreateColumn || columnBusy) {
      return;
    }
    const validation = validateColumnNameDraft(newColumnName);
    if (!validation.ok) {
      setNewColumnError(validation.error);
      return;
    }
    setNewColumnError(null);
    try {
      await onCreateColumn({ name: validation.value });
      setNewColumnName("");
      setAddingColumn(false);
    } catch (caught) {
      setNewColumnError(errorMessage(caught));
    }
  };

  const cancelAddColumn = () => {
    if (columnBusy) return;
    if (newColumnName.trim() && !window.confirm("Отменить создание колонки?")) return;
    setAddingColumn(false);
    setNewColumnName("");
    setNewColumnError(null);
  };
  const cancelAddColumnRef = useRef(cancelAddColumn);
  cancelAddColumnRef.current = cancelAddColumn;

  useEffect(() => {
    if (!addingColumn || !manageColumnsEnabled) return;
    return registerBackLayer(() => cancelAddColumnRef.current(), ESCAPE_LAYER_PRIORITY.panel + 1);
  }, [addingColumn, manageColumnsEnabled]);

  const renderAddColumn = () => {
    if (!manageColumnsEnabled) {
      return null;
    }
    return (
      <div className={`board-add-column ${addingColumn ? "is-open" : ""}`.trim()}>
        {addingColumn ? (
          <form
            className="board-add-column-form"
            onSubmit={(event) => void handleCreateColumnSubmit(event)}
          >
            <input
              ref={newColumnInputRef}
              type="text"
              value={newColumnName}
              maxLength={COLUMN_NAME_MAX_LENGTH}
              disabled={columnBusy}
              placeholder="Название колонки"
              aria-label="Название новой колонки"
              onChange={(event) => {
                setNewColumnName(event.target.value);
                setNewColumnError(null);
              }}
            />
            {newColumnError ? (
              <p className="field-error column-dialog-error" role="alert">
                {newColumnError}
              </p>
            ) : null}
            <div className="board-add-column-actions">
              <button type="submit" className="primary small" disabled={columnBusy}>
                {columnBusy ? "Добавление…" : "Добавить"}
              </button>
              <button
                type="button"
                className="ghost small"
                disabled={columnBusy}
                onClick={cancelAddColumn}
              >
                Отмена
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            className="icon-button board-add-column-trigger"
            aria-label="Добавить колонку"
            title="Добавить колонку"
            data-tooltip="Добавить колонку"
            disabled={columnBusy}
            onClick={() => {
              closeMenu();
              setNewColumnError(null);
              setAddingColumn(true);
            }}
          >
            <NavIcon name="plus" size={18} />
          </button>
        )}
      </div>
    );
  };

  const completedColumn = groups.find((group) => group.kind === "column" && group.isDone);

  if (groups.length === 0) {
    return (
      <div className="board-empty state-card">
        <p>
          {onShowAllColumns
            ? "Все колонки скрыты. Покажите колонки, чтобы увидеть задачи."
            : "Нет колонок для отображения. Включите скрытые колонки или смените группировку."}
        </p>
        <div className="button-row">
          {onShowAllColumns ? (
            <button type="button" className="primary" onClick={onShowAllColumns}>
              Показать все
            </button>
          ) : null}
          {renderAddColumn()}
        </div>
      </div>
    );
  }

  if (hasActiveFilters && onResetFilters && groups.every((group) => group.tasks.length === 0)) {
    return (
      <div className="board-empty state-card">
        <p>По выбранным фильтрам задач не найдено.</p>
        <div className="button-row">
          <button type="button" className="primary" onClick={onResetFilters}>
            Сбросить фильтры
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      {completeError ? (
        <div className="banner error" role="alert">
          <span>{completeError}</span>
          <button type="button" className="ghost small" onClick={() => setCompleteError(null)}>
            Понятно
          </button>
        </div>
      ) : null}
      <div
        ref={scrollRef}
        className={`board-scroll ${fieldGrouping ? "field-grouping-board" : ""}`.trim()}
        onTouchStart={(event) => {
          const touch = event.touches[0];
          if (touch) touchStartRef.current = { x: touch.clientX, y: touch.clientY };
          suppressClickRef.current = 0;
        }}
        onTouchMove={(event) => {
          const touch = event.touches[0];
          const start = touchStartRef.current;
          if (touch && start && Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > 10) {
            suppressClickRef.current = Infinity;
          }
        }}
        onTouchEnd={() => {
          touchStartRef.current = null;
          if (suppressClickRef.current) suppressClickRef.current = Date.now() + 400;
        }}
        onTouchCancel={() => {
          touchStartRef.current = null;
          suppressClickRef.current = 0;
        }}
        onClickCapture={(event) => {
          if (event.detail > 0 && suppressClickRef.current > Date.now()) {
            event.preventDefault();
            event.stopPropagation();
            suppressClickRef.current = 0;
          }
        }}
      >
        <div className="board">
          {groups.map((group) => {
            const managedColumn =
              manageColumnsEnabled && group.kind === "column"
                ? columnById.get(group.id)
                : undefined;
            const summaryReorderEnabled =
              managedColumn === undefined &&
              groupBy === "status" &&
              group.kind === "column" &&
              (onMoveGroup !== undefined || onReorderGroups !== undefined);
            const summaryCanDragReorder =
              managedColumn === undefined &&
              groupBy === "status" &&
              group.kind === "column" &&
              onReorderGroups !== undefined;
            const canDragColumn = managedColumn !== undefined || summaryCanDragReorder;
            const currentColumnDragKey = managedColumn ? managedColumn.id : group.key;
            const dragSourceGroup = drag
              ? groups.find((item) => item.key === drag.sourceKey)
              : undefined;
            const isCollapsed = group.kind === "column" && group.hidden;
            const canDropTask =
              drag && dragSourceGroup && canEditTask(drag.task) && !isCollapsed
                ? resolveMove(drag.task, dragSourceGroup, group) !== null
                : false;
            const canDropColumn =
              dragColumnKey !== null &&
              canDragColumn &&
              !columnBusy &&
              dragColumnKey !== currentColumnDragKey;
            const isDropTarget = dropTargetKey === group.key && canDropTask;
            const isColumnDropTarget =
              columnDropTargetKey === currentColumnDragKey && canDropColumn;
            const columnClass = [
              "board-column",
              isDropTarget ? "drop-target" : "",
              isColumnDropTarget ? "column-drop-target" : "",
              isCollapsed ? "column-hidden column-collapsed" : "",
            ]
              .filter(Boolean)
              .join(" ");
            const groupTitle = localizeBoardGroupTitle(group, groupBy, members);
            const projectColumn = columnById.get(group.id);
            const usesServerColumnColors =
              columnColorSource === "server" ||
              (columnColorSource === undefined && managedColumn !== undefined);
            const ownColumnColor = usesServerColumnColors
              ? projectColumn
                ? projectColumn.color
                : group.color
              : resolveColumnColor(columnPreferences, group.key, group.color);
            const effectiveColor = resolveTaskColor(ownColumnColor, defaultColumnColor);
            const colorStyle = effectiveColor
              ? ({ "--column-tint": effectiveColor } as CSSProperties)
              : undefined;
            const sortPreference = resolveColumnSortPreference(
              columnPreferences,
              group.key,
              sortProjectIds,
            );
            const sortedTasks = sortColumnTasks(group.tasks, sortPreference);
            const menuOpen = managedColumn !== undefined && openMenuColumnId === managedColumn.id;
            const colorPickerOpen =
              managedColumn !== undefined && colorPickerColumnId === managedColumn.id;
            const summaryHiddenItems = hiddenGroups ?? [];
            const summaryMenuAvailable =
              managedColumn === undefined &&
              group.kind === "column" &&
              (onColumnPreferencesChange !== undefined ||
                onSetGroupColor !== undefined ||
                onSetGroupCollapsed !== undefined ||
                onHideGroup !== undefined ||
                onMoveGroup !== undefined ||
                (summaryHiddenItems.length > 0 && onShowHiddenGroup !== undefined));
            const summaryMenuOpen = summaryMenuAvailable && openSummaryMenuKey === group.key;
            const canMoveLeft = managedColumn
              ? canMoveColumn(orderedColumns, managedColumn.id, "left")
              : false;
            const canMoveRight = managedColumn
              ? canMoveColumn(orderedColumns, managedColumn.id, "right")
              : false;
            const summaryGroupIndex = summaryReorderEnabled
              ? columnGroups.findIndex((item) => item.key === group.key)
              : -1;
            const canMoveSummaryLeft = summaryGroupIndex > 0;
            const canMoveSummaryRight =
              summaryGroupIndex >= 0 && summaryGroupIndex < columnGroups.length - 1;
            const setGroupCollapsed = (collapsed: boolean) => {
              if (managedColumn && onUpdateColumn) {
                void onUpdateColumn(managedColumn.id, { hidden: collapsed }).catch(() => {
                  // error is reported by the parent workspace banner
                });
                return;
              }
              onSetGroupCollapsed?.(group, collapsed);
            };
            const handleColumnDragOver = (event: ReactDragEvent<HTMLElement>) => {
              if (canDropColumn) {
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setColumnDropTargetKey(currentColumnDragKey);
                return true;
              }
              return false;
            };
            const handleColumnDragLeave = (event: ReactDragEvent<HTMLElement>) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                if (dropTargetKey === group.key) {
                  setDropTargetKey(null);
                }
                if (columnDropTargetKey === currentColumnDragKey) {
                  setColumnDropTargetKey(null);
                }
              }
            };
            const handleColumnDrop = (event: ReactDragEvent<HTMLElement>) => {
              const droppedColumnKey =
                dragColumnKey ?? event.dataTransfer.getData(COLUMN_DRAG_MIME);
              if (!droppedColumnKey) {
                return false;
              }
              event.preventDefault();
              setDropTargetKey(null);
              setColumnDropTargetKey(null);
              setDragColumnKey(null);
              if (managedColumn && onReorderColumns && !columnBusy) {
                const nextIds = reorderColumnIdsByTarget(
                  orderedColumns,
                  droppedColumnKey,
                  managedColumn.id,
                );
                if (nextIds) {
                  void onReorderColumns(nextIds).catch(() => {
                    // error is reported by the parent workspace banner
                  });
                }
              } else if (
                summaryCanDragReorder &&
                onReorderGroups &&
                droppedColumnKey !== group.key
              ) {
                onReorderGroups(droppedColumnKey, group.key);
              }
              return true;
            };
            if (isCollapsed) {
              return (
                <section
                  key={group.key}
                  className={columnClass}
                  style={colorStyle}
                  aria-label={`Свёрнутая колонка ${groupTitle}`}
                  data-group-key={group.key}
                  onDragOver={(event) => {
                    handleColumnDragOver(event);
                  }}
                  onDragLeave={handleColumnDragLeave}
                  onDrop={(event) => {
                    handleColumnDrop(event);
                  }}
                >
                  <button
                    type="button"
                    className="collapsed-column-toggle"
                    aria-label={`Развернуть колонку ${groupTitle}`}
                    title={`Развернуть колонку «${groupTitle}»`}
                    onClick={() => setGroupCollapsed(false)}
                  >
                    <span
                      className="column-color"
                      style={{ background: effectiveColor ?? undefined }}
                      aria-hidden="true"
                    />
                    <span className="collapsed-column-title">{groupTitle}</span>
                    <span className="count">{group.tasks.length}</span>
                    <NavIcon name="chevron-right" size={16} />
                  </button>
                </section>
              );
            }
            return (
              <section
                key={group.key}
                className={columnClass}
                style={colorStyle}
                onDragOver={(event) => {
                  if (handleColumnDragOver(event)) {
                    return;
                  }
                  if (drag && canEditTask(drag.task)) {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = canDropTask || onMoveBlocked ? "move" : "none";
                    if (canDropTask) {
                      setDropTargetKey(group.key);
                    }
                  }
                }}
                onDragLeave={handleColumnDragLeave}
                onDrop={(event) => {
                  if (handleColumnDrop(event)) {
                    return;
                  }
                  event.preventDefault();
                  setDropTargetKey(null);
                  setColumnDropTargetKey(null);
                  if (drag) {
                    const source = groups.find((item) => item.key === drag.sourceKey);
                    if (canEditTask(drag.task) && source) {
                      const request = resolveMove(drag.task, source, group);
                      if (request) {
                        onMove(drag.task, source, group);
                      } else if (source.key !== group.key) {
                        onMoveBlocked?.(drag.task, group);
                      }
                    }
                  }
                  setDrag(null);
                }}
              >
                <header
                  className="column-header"
                  draggable={canDragColumn && !columnBusy && !mobile}
                  onDragStart={
                    canDragColumn
                      ? (event) => startColumnDrag(event, currentColumnDragKey, true)
                      : undefined
                  }
                  onDragEnd={
                    canDragColumn
                      ? () => {
                          setDragColumnKey(null);
                          setColumnDropTargetKey(null);
                        }
                      : undefined
                  }
                >
                  {canDragColumn ? (
                    <button
                      type="button"
                      className="column-drag-handle"
                      draggable={!columnBusy}
                      aria-label={`Перетащить колонку ${groupTitle}`}
                      title="Перетащить колонку"
                      onDragStart={(event) => startColumnDrag(event, currentColumnDragKey, false)}
                      onDragEnd={() => {
                        setDragColumnKey(null);
                        setColumnDropTargetKey(null);
                      }}
                    >
                      <NavIcon name="grip" size={16} />
                    </button>
                  ) : null}
                  <span
                    className="column-color"
                    style={{ background: effectiveColor ?? undefined }}
                    aria-hidden="true"
                  />
                  <h3>{groupTitle}</h3>
                  <span className="count">{group.tasks.length}</span>
                  {canCreateTasks && onCreateTask && composerGroupKey !== group.key ? (
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Добавить задачу в начало колонки ${groupTitle}`}
                      title="Добавить задачу"
                      onClick={() => openComposer(group.key)}
                    >
                      <NavIcon name="plus" size={16} />
                    </button>
                  ) : null}
                  {group.hidden ? <span className="chip muted-chip">скрыта</span> : null}
                  {managedColumn ? (
                    <div className="column-menu-wrap" ref={menuOpen ? openMenuRef : undefined}>
                      <button
                        type="button"
                        className="icon-button column-menu-trigger"
                        aria-label={`Действия с колонкой ${managedColumn.name}`}
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                        aria-controls={menuOpen ? `column-menu-${managedColumn.id}` : undefined}
                        title="Меню колонки"
                        disabled={columnBusy}
                        onClick={(event) => {
                          columnMenuTriggerRef.current = event.currentTarget;
                          if (menuOpen) {
                            closeMenu();
                          } else {
                            setOpenSummaryMenuKey(null);
                            setOpenMenuColumnId(managedColumn.id);
                            setColorPickerColumnId(null);
                            setHiddenPickerColumnKey(null);
                          }
                        }}
                      >
                        <NavIcon name="more" size={16} />
                      </button>
                      {menuOpen ? (
                        <div
                          id={`column-menu-${managedColumn.id}`}
                          className="column-menu"
                          role="menu"
                        >
                          <button
                            type="button"
                            role="menuitem"
                            className="column-menu-item"
                            disabled={columnBusy}
                            onClick={() => {
                              closeMenu();
                              setRenameTarget(managedColumn);
                            }}
                          >
                            Переименовать
                          </button>
                          {onSetGroupColor ? (
                            renderGroupColorSection(group, ownColumnColor)
                          ) : (
                            <>
                              <button
                                type="button"
                                role="menuitem"
                                className="column-menu-item"
                                disabled={columnBusy}
                                aria-expanded={colorPickerOpen}
                                ref={colorPickerTriggerRef}
                                onClick={() => {
                                  setHiddenPickerColumnKey(null);
                                  setColorPickerColumnId((current) =>
                                    current === managedColumn.id ? null : managedColumn.id,
                                  );
                                }}
                              >
                                Цвет
                              </button>
                              {colorPickerOpen ? (
                                <div
                                  className="column-color-row"
                                  role="group"
                                  aria-label="Цвет колонки"
                                >
                                  {COLUMN_COLOR_PRESETS.map((preset) => (
                                    <button
                                      key={preset.value}
                                      type="button"
                                      className={`column-color-swatch ${
                                        managedColumn.color === preset.value ? "active" : ""
                                      }`.trim()}
                                      style={{ background: preset.value }}
                                      aria-label={preset.label}
                                      title={preset.label}
                                      disabled={columnBusy}
                                      onClick={() =>
                                        updateManagedColumnColor(managedColumn.id, preset.value)
                                      }
                                    />
                                  ))}
                                  <button
                                    type="button"
                                    className="column-color-clear"
                                    disabled={columnBusy}
                                    title="Сбросить цвет"
                                    onClick={() => updateManagedColumnColor(managedColumn.id, null)}
                                  >
                                    Без
                                  </button>
                                </div>
                              ) : null}
                            </>
                          )}
                          {renderSortSection(group.key)}
                          <button
                            type="button"
                            role="menuitem"
                            className="column-menu-item"
                            disabled={columnBusy}
                            onClick={() => {
                              closeMenu();
                              void onUpdateColumn?.(managedColumn.id, {
                                hidden: !managedColumn.hidden,
                              }).catch(() => {
                                // error is reported by the parent workspace banner
                              });
                            }}
                          >
                            {managedColumn.hidden ? "Показать" : "Скрыть"}
                          </button>
                          {renderHiddenColumnsSection(
                            managedColumn.id,
                            hiddenManagedColumns.map((column) => ({
                              key: column.id,
                              title: column.name,
                              color: column.color ?? defaultColumnColor ?? null,
                            })),
                            (columnId) => {
                              void onUpdateColumn?.(columnId, { hidden: false }).catch(() => {
                                // error is reported by the parent workspace banner
                              });
                            },
                            () => {
                              void showAllManagedColumns();
                            },
                            columnBusy,
                          )}
                          <button
                            type="button"
                            role="menuitem"
                            className="column-menu-item"
                            disabled={columnBusy}
                            onClick={() => {
                              closeMenu();
                              void onUpdateColumn?.(managedColumn.id, {
                                isDoneColumn: !managedColumn.isDoneColumn,
                              }).catch(() => {
                                // error is reported by the parent workspace banner
                              });
                            }}
                          >
                            {managedColumn.isDoneColumn ? "Снять «готовая»" : "Сделать готовой"}
                          </button>
                          <div className="column-menu-divider" role="separator" />
                          <button
                            type="button"
                            role="menuitem"
                            className="column-menu-item"
                            disabled={columnBusy || !canMoveLeft}
                            onClick={() => handleMoveColumnStep(managedColumn.id, "left")}
                          >
                            Переместить влево
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className="column-menu-item"
                            disabled={columnBusy || !canMoveRight}
                            onClick={() => handleMoveColumnStep(managedColumn.id, "right")}
                          >
                            Переместить вправо
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className="column-menu-item"
                            disabled={columnBusy}
                            onClick={() => {
                              closeMenu();
                              setNewColumnError(null);
                              setAddingColumn(true);
                            }}
                          >
                            Добавить колонку
                          </button>
                          <div className="column-menu-divider" role="separator" />
                          <button
                            type="button"
                            role="menuitem"
                            className="column-menu-item danger"
                            disabled={columnBusy}
                            onClick={() => {
                              closeMenu();
                              setDeleteTarget({
                                column: managedColumn,
                                visibleTaskCount: group.tasks.length,
                              });
                            }}
                          >
                            Удалить
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  {summaryMenuAvailable ? (
                    <div
                      className="column-menu-wrap"
                      ref={summaryMenuOpen ? summaryMenuRef : undefined}
                    >
                      <button
                        type="button"
                        className="icon-button column-menu-trigger"
                        aria-label={`Действия с колонкой ${groupTitle}`}
                        aria-haspopup="menu"
                        aria-expanded={summaryMenuOpen}
                        title="Меню колонки"
                        onClick={(event) => {
                          closeMenu();
                          summaryMenuTriggerRef.current = event.currentTarget;
                          setColorPickerColumnId(null);
                          setHiddenPickerColumnKey(null);
                          setOpenSummaryMenuKey((current) =>
                            current === group.key ? null : group.key,
                          );
                        }}
                      >
                        <NavIcon name="more" size={16} />
                      </button>
                      {summaryMenuOpen ? (
                        <div className="column-menu" role="menu">
                          {renderGroupColorSection(group, ownColumnColor)}
                          {renderSortSection(group.key)}
                          {onSetGroupCollapsed ? (
                            <button
                              type="button"
                              role="menuitem"
                              className="column-menu-item"
                              onClick={() => {
                                setOpenSummaryMenuKey(null);
                                setColorPickerColumnId(null);
                                setHiddenPickerColumnKey(null);
                                setGroupCollapsed(true);
                              }}
                            >
                              Свернуть
                            </button>
                          ) : null}
                          {onHideGroup ? (
                            <button
                              type="button"
                              role="menuitem"
                              className="column-menu-item"
                              onClick={() => {
                                setOpenSummaryMenuKey(null);
                                setColorPickerColumnId(null);
                                setHiddenPickerColumnKey(null);
                                onHideGroup(group);
                              }}
                            >
                              Скрыть
                            </button>
                          ) : null}
                          {onShowHiddenGroup
                            ? renderHiddenColumnsSection(
                                group.key,
                                summaryHiddenItems.map((item) => ({
                                  ...item,
                                  color: item.color ?? defaultColumnColor ?? null,
                                })),
                                onShowHiddenGroup,
                                onShowAllColumns,
                                false,
                              )
                            : null}
                          {summaryReorderEnabled && onMoveGroup ? (
                            <>
                              <div className="column-menu-divider" role="separator" />
                              <button
                                type="button"
                                role="menuitem"
                                className="column-menu-item"
                                disabled={!canMoveSummaryLeft}
                                onClick={() => {
                                  setOpenSummaryMenuKey(null);
                                  setColorPickerColumnId(null);
                                  setHiddenPickerColumnKey(null);
                                  onMoveGroup(group, "left");
                                }}
                              >
                                Переместить влево
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                className="column-menu-item"
                                disabled={!canMoveSummaryRight}
                                onClick={() => {
                                  setOpenSummaryMenuKey(null);
                                  setColorPickerColumnId(null);
                                  setHiddenPickerColumnKey(null);
                                  onMoveGroup(group, "right");
                                }}
                              >
                                Переместить вправо
                              </button>
                            </>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </header>
                {canCreateTasks && onCreateTask && composerGroupKey === group.key ? (
                  <form
                    className="column-composer"
                    onSubmit={(event) => void handleCreateTaskSubmit(event, group)}
                  >
                    {projectOptions && projectOptions.length > 0 ? (
                      <select
                        className="column-composer-project"
                        value={composerProjectRevoked ? "" : (composerProjectId ?? "")}
                        disabled={composerSubmitting}
                        aria-label={`Проект для новой задачи в колонке ${groupTitle}`}
                        onChange={(event) => {
                          composerRevision.current += 1;
                          setComposerProjectId(event.target.value);
                          setComposerError(null);
                        }}
                      >
                        {composerProjectRevoked || !composerProjectId ? (
                          <option value="" disabled>
                            Выберите доступный проект…
                          </option>
                        ) : null}
                        {projectOptions.map((option) => (
                          <option key={option.id} value={option.id}>
                            {option.name}
                          </option>
                        ))}
                      </select>
                    ) : null}
                    <input
                      ref={composerInputRef}
                      type="text"
                      value={composerTitle}
                      maxLength={TASK_TITLE_MAX_LENGTH}
                      disabled={composerSubmitting}
                      placeholder="Название задачи"
                      aria-label={`Название новой задачи в колонке ${groupTitle}`}
                      onChange={(event) => {
                        composerRevision.current += 1;
                        captureComposerSelection(event.currentTarget);
                        setComposerTitle(event.target.value);
                        setComposerError(null);
                      }}
                      onSelect={(event) => captureComposerSelection(event.currentTarget)}
                      onKeyUp={(event) => captureComposerSelection(event.currentTarget)}
                      onMouseUp={(event) => captureComposerSelection(event.currentTarget)}
                      onBlur={(event) => captureComposerSelection(event.currentTarget)}
                    />
                    {composerProjectRevoked ? (
                      <p className="field-error column-dialog-error" role="alert">
                        Нет прав на создание задач в выбранном проекте. Выберите другой доступный
                        проект.
                      </p>
                    ) : composerError ? (
                      <p className="field-error column-dialog-error" role="alert">
                        {composerError}
                      </p>
                    ) : null}
                    <div className="column-composer-actions">
                      <button
                        type="submit"
                        className="primary small"
                        disabled={
                          composerSubmitting || composerProjectRevoked || composerProjectMissing
                        }
                      >
                        {composerSubmitting ? "Создание…" : "Добавить"}
                      </button>
                      {onOpenFullCreate ? (
                        <button
                          type="button"
                          className="icon-button column-composer-expand"
                          aria-label="Открыть полную форму задачи"
                          title="Полная форма задачи"
                          disabled={
                            composerSubmitting || composerProjectRevoked || composerProjectMissing
                          }
                          onClick={() => {
                            const draftTitle = composerTitle.trim();
                            const revision = composerRevision.current;
                            const inputEl = composerInputRef.current;
                            const savedSelection = composerSelectionRef.current;
                            const isCurrent = () => composerRevision.current === revision;
                            const restoreFocus: ComposerFocusTarget = {
                              element: inputEl,
                              selectionStart:
                                savedSelection?.start ?? inputEl?.selectionStart ?? null,
                              selectionEnd: savedSelection?.end ?? inputEl?.selectionEnd ?? null,
                              selectionDirection:
                                savedSelection?.direction ?? inputEl?.selectionDirection ?? null,
                              isCurrent,
                            };
                            onOpenFullCreate(
                              group,
                              draftTitle,
                              composerProjectId ?? undefined,
                              isCurrent,
                              restoreFocus,
                            );
                          }}
                        >
                          <NavIcon name="expand" size={16} />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="icon-button column-composer-cancel"
                        aria-label="Отменить добавление задачи"
                        title="Отмена"
                        disabled={composerSubmitting}
                        onClick={cancelComposer}
                      >
                        <NavIcon name="close" size={16} />
                      </button>
                    </div>
                  </form>
                ) : null}
                <div className="column-cards">
                  {sortedTasks.map((task) => {
                    const canEdit = canEditTask(task);
                    const moveTargets = canEdit
                      ? buildQuickMoveTargets({
                          groups: groups.filter(
                            (target) => !(target.kind === "column" && target.hidden),
                          ),
                          sourceKey: group.key,
                          labelFor: (target) => localizeBoardGroupTitle(target, groupBy, members),
                          canMove: (target) => resolveMove(task, group, target) !== null,
                        })
                      : [];
                    const completeHandler = onCompleteTask;
                    const completeTarget = completedColumn;
                    const canComplete =
                      completeHandler !== undefined &&
                      completeTarget !== undefined &&
                      completeTarget.key !== group.key &&
                      !task.completedAt &&
                      canEdit &&
                      resolveMove(task, group, completeTarget) !== null;
                    const quickMoveOpen =
                      canEdit &&
                      moveTargets.length > 0 &&
                      quickMove?.taskId === task.id &&
                      quickMove.sourceKey === group.key;
                    const activeQuickMoveIndex = Math.min(
                      quickMoveIndex,
                      Math.max(moveTargets.length - 1, 0),
                    );
                    const dueText = task.dueDate ? formatDueDate(task.dueDate, task.dueTime) : null;
                    const dueLabel = dueText ? `Срок: ${dueText}` : null;
                    const dueOverdue =
                      task.dueDate !== null &&
                      !task.completedAt &&
                      isDueDateOverdue(task.dueDate, task.dueTime);
                    const priorityLabel = `Приоритет: ${PRIORITY_LABELS[task.priority]}`;
                    const taskFieldSettings =
                      fieldSettingsByProject?.[task.projectId] ?? fieldSettings;
                    const fieldChips = buildCardFieldChips(
                      taskFieldSettings,
                      fieldValuesByTask[task.id],
                      { members },
                    );
                    const chipLimits = cardChipLimits();
                    const visibleTags = task.tags.slice(0, chipLimits.tags);
                    const hiddenTags = task.tags.slice(chipLimits.tags);
                    const cardProject = cardProjectById.get(task.projectId);
                    const visibleCardProject = cardProjectVisible ? cardProject : undefined;
                    const hasCardTop =
                      cardCodeVisible ||
                      Boolean(visibleCardProject) ||
                      task.priority !== "none" ||
                      Boolean(task.completedAt) ||
                      Boolean(task.archivedAt);
                    const effectiveTaskColor = resolveTaskColor(task.color, defaultCardColor);
                    const taskColorStyle = effectiveTaskColor
                      ? ({ "--card-tint": effectiveTaskColor } as CSSProperties)
                      : undefined;
                    const taskColorOpen =
                      canEdit &&
                      onSetTaskColor !== undefined &&
                      taskColorPicker?.taskId === task.id &&
                      taskColorPicker.sourceKey === group.key;
                    const cardClass = [
                      "task-card",
                      movingTaskId === task.id ? "moving" : "",
                      fieldGrouping ? "field-grouping" : "",
                      effectiveTaskColor ? "has-task-color" : "",
                    ]
                      .filter(Boolean)
                      .join(" ");
                    return (
                      <article
                        key={task.id}
                        className={cardClass}
                        style={taskColorStyle}
                        data-task-color={
                          effectiveTaskColor
                            ? effectiveTaskColor === resolveTaskColor(task.color, null)
                              ? "custom"
                              : "default"
                            : undefined
                        }
                        draggable={canEdit && !mobile}
                        onDragStart={(event) => {
                          if (!canEdit) {
                            event.preventDefault();
                            return;
                          }
                          event.dataTransfer.effectAllowed = "move";
                          event.dataTransfer.setData("text/plain", task.id);
                          closeQuickMove();
                          closeTaskColorPicker();
                          setDrag({ task, sourceKey: group.key });
                        }}
                        onDragEnd={() => {
                          setDrag(null);
                          setDropTargetKey(null);
                        }}
                      >
                        <div className="card-header">
                          {canComplete && completeTarget && completeHandler ? (
                            <button
                              type="button"
                              className={`card-complete ${
                                completingTaskId === task.id ? "is-busy" : ""
                              }`.trim()}
                              aria-label={`Выполнить задачу ${task.humanId}`}
                              title="Выполнить задачу"
                              aria-busy={completingTaskId === task.id}
                              disabled={completingTaskId !== null}
                              draggable={false}
                              onClick={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                if (completingTaskId !== null) {
                                  return;
                                }
                                const complete = completeHandler;
                                const target = completeTarget;
                                if (!complete || !target) {
                                  return;
                                }
                                setCompleteError(null);
                                setCompletingTaskId(task.id);
                                void Promise.resolve(complete(task, group, target))
                                  .then((error) => {
                                    if (typeof error === "string" && error) {
                                      setCompleteError(error);
                                    }
                                  })
                                  .catch((caught: unknown) => {
                                    setCompleteError(errorMessage(caught));
                                  })
                                  .finally(() => {
                                    setCompletingTaskId((current) =>
                                      current === task.id ? null : current,
                                    );
                                  });
                              }}
                            >
                              <NavIcon name="check" size={14} />
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="card-title"
                            title={task.title}
                            onClick={() => onOpenTask(task.id)}
                          >
                            <span>{task.title}</span>
                          </button>
                          {canEdit && onSetTaskColor ? (
                            <div className="card-color-wrap">
                              <button
                                type="button"
                                className={`icon-button card-color-trigger ${
                                  taskColorOpen ? "is-open" : ""
                                }`.trim()}
                                aria-label={`Цвет задачи ${task.humanId}`}
                                aria-haspopup="dialog"
                                aria-expanded={taskColorOpen}
                                aria-controls={
                                  taskColorOpen ? `card-color-popover-${task.id}` : undefined
                                }
                                title="Цвет задачи"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  if (taskColorOpen) {
                                    closeTaskColorPicker();
                                    return;
                                  }
                                  closeMenu();
                                  closeQuickMove();
                                  taskColorSessionRef.current += 1;
                                  taskColorTriggerRef.current = event.currentTarget;
                                  setTaskColorError(null);
                                  setTaskColorPicker({
                                    taskId: task.id,
                                    sourceKey: group.key,
                                    focusOnOpen: event.detail === 0,
                                  });
                                }}
                              >
                                <NavIcon name="palette" size={16} />
                              </button>
                              {taskColorOpen ? (
                                <MoveMenu
                                  mobile={mobile}
                                  label={`Цвет задачи ${task.humanId}`}
                                  onClose={() => closeTaskColorPicker(true)}
                                  restoreFocusRef={taskColorTriggerRef}
                                >
                                  <div
                                    ref={taskColorPopoverRef}
                                    id={`card-color-popover-${task.id}`}
                                    className="card-color-popover"
                                    role={mobile ? "group" : "dialog"}
                                    aria-label={`Цвет задачи ${task.humanId}`}
                                  >
                                    <span className="quick-move-heading">Цвет задачи</span>
                                    {taskColorError ? (
                                      <p className="field-error" role="alert">
                                        {taskColorError}
                                      </p>
                                    ) : null}
                                    <div className="column-color-row">
                                      {COLUMN_COLOR_PRESETS.map((preset) => {
                                        const active = task.color === preset.value;
                                        return (
                                          <button
                                            key={preset.value}
                                            type="button"
                                            className={`column-color-swatch ${
                                              active ? "active" : ""
                                            }`.trim()}
                                            style={{ background: preset.value }}
                                            aria-label={`Цвет задачи: ${preset.label}`}
                                            aria-pressed={active}
                                            title={preset.label}
                                            disabled={taskColorBusy.has(task.id)}
                                            onClick={() => submitTaskColor(task, preset.value)}
                                          />
                                        );
                                      })}
                                      <button
                                        type="button"
                                        className={`column-color-clear ${
                                          task.color === null ? "active" : ""
                                        }`.trim()}
                                        aria-pressed={task.color === null}
                                        disabled={taskColorBusy.has(task.id)}
                                        title="Сбросить цвет задачи к умолчанию"
                                        onClick={() => submitTaskColor(task, null)}
                                      >
                                        Без цвета
                                      </button>
                                    </div>
                                  </div>
                                </MoveMenu>
                              ) : null}
                            </div>
                          ) : null}
                          {canEdit && moveTargets.length > 0 ? (
                            <div className="quick-move">
                              <button
                                type="button"
                                className={`icon-button quick-move-trigger ${
                                  quickMoveOpen ? "is-open" : ""
                                }`.trim()}
                                aria-label={`Переместить задачу ${task.humanId} в другую колонку`}
                                aria-haspopup="menu"
                                aria-expanded={quickMoveOpen}
                                aria-controls={
                                  quickMoveOpen ? `quick-move-menu-${task.id}` : undefined
                                }
                                title="Переместить"
                                onClick={(event) => {
                                  if (quickMoveOpen) {
                                    closeQuickMove();
                                    return;
                                  }
                                  closeMenu();
                                  closeTaskColorPicker();
                                  quickMoveTriggerRef.current = event.currentTarget;
                                  setQuickMoveIndex(0);
                                  setMoveError(null);
                                  setQuickMove({ taskId: task.id, sourceKey: group.key });
                                }}
                              >
                                <NavIcon name="arrow-right" size={16} />
                              </button>
                              {quickMoveOpen ? (
                                <MoveMenu
                                  mobile={mobile}
                                  onClose={() => closeQuickMove(true)}
                                  restoreFocusRef={quickMoveTriggerRef}
                                >
                                  <div
                                    ref={quickMoveMenuRef}
                                    id={`quick-move-menu-${task.id}`}
                                    className="quick-move-menu"
                                    role="menu"
                                    aria-label={`Колонки для задачи ${task.humanId}`}
                                    onKeyDown={(event) =>
                                      handleQuickMoveKeyDown(event, task, group, moveTargets)
                                    }
                                  >
                                    <span className="quick-move-heading">Переместить в…</span>
                                    {cardProject ? (
                                      <span
                                        className="quick-move-project"
                                        title={`Проект: ${cardProject.name}`}
                                      >
                                        <span
                                          className="project-dot"
                                          style={{ background: cardProject.color ?? undefined }}
                                          aria-hidden="true"
                                        />
                                        <span>{cardProject.name}</span>
                                      </span>
                                    ) : projectName ? (
                                      <span className="quick-move-project">{projectName}</span>
                                    ) : null}
                                    {moveError && (
                                      <p className="field-error" role="alert">
                                        {moveError} Выберите колонку повторно.
                                      </p>
                                    )}
                                    <div className="quick-move-options">
                                      {moveTargets.map((option, index) => (
                                        <button
                                          key={option.key}
                                          type="button"
                                          role="menuitem"
                                          data-quick-move-item=""
                                          tabIndex={index === activeQuickMoveIndex ? 0 : -1}
                                          className={`quick-move-option ${
                                            index === activeQuickMoveIndex ? "active" : ""
                                          }`.trim()}
                                          disabled={movingTaskId !== null}
                                          onClick={() => void submitMove(task, group, option.group)}
                                        >
                                          {option.label}
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                </MoveMenu>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                        {hasCardTop ||
                        task.dueDate ||
                        task.assignees.length > 0 ||
                        task.tags.length > 0 ||
                        fieldChips.length > 0 ? (
                          <div className={hasCardTop ? "card-meta card-top" : "card-meta"}>
                            {cardCodeVisible ? (
                              <span className="human-id">{task.humanId}</span>
                            ) : null}
                            {visibleCardProject ? (
                              <span
                                className="chip project-chip"
                                title={`Проект: ${visibleCardProject.name}`}
                              >
                                <span
                                  className="project-dot"
                                  style={{ background: visibleCardProject.color ?? undefined }}
                                  aria-hidden="true"
                                />
                                <span>{visibleCardProject.name}</span>
                              </span>
                            ) : null}
                            {task.priority !== "none" ? (
                              <span
                                className={`chip priority-chip priority-${task.priority}`}
                                title={priorityLabel}
                                aria-label={priorityLabel}
                                role="img"
                              >
                                <NavIcon name="priority" size={16} />
                              </span>
                            ) : null}
                            {task.completedAt ? (
                              <span
                                className="chip status-chip done"
                                title="Выполнено"
                                aria-label="Выполнено"
                                role="img"
                              >
                                <NavIcon name="check" size={16} />
                              </span>
                            ) : null}
                            {task.archivedAt ? (
                              <span
                                className="chip status-chip archived"
                                title="В архиве"
                                aria-label="В архиве"
                                role="img"
                              >
                                <NavIcon name="archive" size={16} />
                              </span>
                            ) : null}
                            {dueText && dueLabel ? (
                              <span
                                className={`chip due ${dueOverdue ? "due-overdue" : ""}`.trim()}
                                title={dueLabel}
                                aria-label={dueLabel}
                              >
                                <NavIcon className="chip-icon" name="calendar" size={16} />
                                <span>{dueText}</span>
                              </span>
                            ) : null}
                            {task.assignees.length > 0 ? (
                              <span className="chip assignee">
                                {task.assignees.map(nameFor).join(", ")}
                              </span>
                            ) : null}
                            {visibleTags.map((tag) => (
                              <span
                                key={tag.id}
                                className="chip tag"
                                style={{ borderColor: tag.color ?? undefined }}
                              >
                                {tag.name}
                              </span>
                            ))}
                            {hiddenTags.length > 0 ? (
                              <span
                                className="chip tag tag-overflow-chip"
                                title={`Ещё теги: ${hiddenTags.map((tag) => tag.name).join(", ")}`}
                                aria-label={`Ещё теги: ${hiddenTags
                                  .map((tag) => tag.name)
                                  .join(", ")}`}
                              >
                                +{hiddenTags.length}
                              </span>
                            ) : null}
                            <CardFieldChips chips={fieldChips} maxCount={chipLimits.fields} />
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                  {group.tasks.length === 0 ? <p className="column-empty">Нет задач</p> : null}
                </div>
              </section>
            );
          })}
          {renderAddColumn()}
        </div>
      </div>

      {manageColumnsEnabled && renameTarget && onUpdateColumn ? (
        <RenameColumnDialog
          column={renameTarget}
          restoreFocusElement={columnMenuTriggerRef.current}
          busy={columnBusy}
          onSubmit={(name) => onUpdateColumn(renameTarget.id, { name })}
          onClose={() => setRenameTarget(null)}
        />
      ) : null}

      {manageColumnsEnabled && deleteTarget && onDeleteColumn ? (
        <DeleteColumnDialog
          column={deleteTarget.column}
          restoreFocusElement={columnMenuTriggerRef.current}
          allColumns={orderedColumns}
          visibleTaskCount={deleteTarget.visibleTaskCount}
          busy={columnBusy}
          onConfirm={(moveTo) => onDeleteColumn(deleteTarget.column.id, moveTo)}
          onClose={() => setDeleteTarget(null)}
        />
      ) : null}
    </>
  );
}
