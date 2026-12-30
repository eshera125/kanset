import {
  useEffect,
  useLayoutEffect,
  useMemo,
  type ChangeEvent,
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
import { ArchiveSection } from "./ArchiveSection";
import { BottomSheet, useMobileLayout } from "./BottomSheet";
import {
  COLUMN_NAME_MAX_LENGTH,
  TASK_TITLE_MAX_LENGTH,
  filterActiveRootTasks,
  isCustomFieldGroupField,
  validateTaskTitle,
  type BoardGroupDto,
  type ArchiveDoneColumnResult,
  type BoardGroupingField,
  type BoardMoveRequest,
  type ColumnDto,
  type CreateColumnRequest,
  type ProjectFieldSettingDto,
  type ProjectPermissionsDto,
  type TaskCoverMimeType,
  type TaskDto,
  type UpdateColumnRequest,
  type WorkspaceMemberDto,
} from "@kanset/shared";
import { resolveSurfaceAppearance, resolveSurfaceTone, resolveTaskColor } from "../lib/appearance";
import {
  resolveBulkSelectionCapabilities,
  runBulkTaskBatch,
  type SelectedTaskEntry,
} from "../lib/board-selection";
import { buildBoardTaskHierarchy } from "../lib/board-subtasks";
import {
  COLUMN_COLOR_PRESETS,
  canMoveColumn,
  reorderColumnIds,
  reorderColumnIdsByTarget,
  resolveColorPresetSwatch,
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
  deleteSubtaskTemplate,
  readSubtaskTemplates,
  subtaskTemplateDraftFromTask,
  type SubtaskTemplate,
  type SubtaskTemplateInput,
} from "../lib/subtask-templates";
import { copyTextToClipboard, taskShareUrl } from "../lib/task-link";
import type { ArchiveTaskPage, ArchiveTaskQuery } from "../lib/task-archive";
import {
  buildBoardMoveRequest,
  localizeBoardGroupTitle,
  PRIORITY_LABELS,
  resolveMirrorTargetProjects,
  resolveTaskFlagsByProject,
} from "../lib/view-utils";
import { validateWallpaperFile } from "../lib/wallpapers";
import { DeleteColumnDialog, RenameColumnDialog } from "./ColumnDialog";
import { CardFieldChips } from "./FieldChips";
import { NavIcon } from "./NavIcons";
import {
  BulkDeleteTasksDialog,
  DeleteTaskDialog,
  RenameTaskDialog,
  MirrorTaskDialog,
  SubtaskTemplateDialog,
} from "./TaskDialogs";

export function positionCardMenu(
  trigger: Pick<DOMRect, "top" | "bottom" | "right">,
  menu: { width: number; height: number },
  viewport: { left: number; top: number; width: number; height: number },
) {
  const margin = 8;
  const gap = 6;
  const below = viewport.top + viewport.height - margin - trigger.bottom - gap;
  const above = trigger.top - viewport.top - margin - gap;
  const flip = below < menu.height && above > below;
  const desiredTop = flip ? trigger.top - gap - menu.height : trigger.bottom + gap;
  return {
    top: Math.max(
      viewport.top + margin,
      Math.min(desiredTop, viewport.top + viewport.height - margin - menu.height),
    ),
    left: Math.max(
      viewport.left + margin,
      Math.min(trigger.right - menu.width, viewport.left + viewport.width - margin - menu.width),
    ),
  };
}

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
  unfilteredGroups?: readonly BoardGroupDto[];
  groupBy: BoardGroupingField;
  members: WorkspaceMemberDto[];
  permissionsByProject: Readonly<Record<string, ProjectPermissionsDto | undefined>>;
  columnsByProject: Readonly<
    Record<string, readonly { readonly id: string; readonly name?: string }[] | undefined>
  >;
  mirrorColumnsByProject?: Readonly<
    Record<string, readonly { readonly id: string; readonly name?: string }[] | undefined>
  >;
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
  highlightedTaskId?: string | null;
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
  onToggleComplete?: (
    task: TaskDto,
    source: BoardGroupDto,
    target?: BoardGroupDto,
  ) => Promise<string | void> | string | void;
  onRenameTask?: (task: TaskDto, title: string) => Promise<void>;
  onTogglePinTask?: (task: TaskDto) => Promise<string | void> | string | void;
  onArchiveTask?: (task: TaskDto) => Promise<string | void> | string | void;
  onArchiveDoneTasks?: (
    group: BoardGroupDto,
  ) => Promise<ArchiveDoneColumnResult | string | void> | ArchiveDoneColumnResult | string | void;
  loadArchivedTasks?: (
    group: BoardGroupDto,
    query: ArchiveTaskQuery,
    signal?: AbortSignal,
  ) => Promise<ArchiveTaskPage>;
  archiveEnabled?: boolean;
  onDuplicateTask?: (task: TaskDto) => Promise<string | void> | string | void;
  onCreateMirror?: (
    task: TaskDto,
    projectId: string,
    columnId: string,
  ) => Promise<string | void> | string | void;
  onDeleteTask?: (task: TaskDto, hard: boolean) => Promise<void>;
  onCreateSubtask?: (parentTask: TaskDto, title: string) => Promise<void>;
  onCreateSubtaskFromTemplate?: (parentTask: TaskDto, template: SubtaskTemplate) => Promise<void>;
  onUploadTaskCover?: (
    task: TaskDto,
    file: Blob,
    mime: TaskCoverMimeType,
  ) => Promise<string | void> | string | void;
  onDeleteTaskCover?: (task: TaskDto) => Promise<string | void> | string | void;
  onBulkCompleteTasks?: (
    entries: readonly SelectedTaskEntry[],
  ) => Promise<string | void> | string | void;
  onBulkMoveTasks?: (
    entries: readonly SelectedTaskEntry[],
    target: BoardGroupDto,
  ) => Promise<string | void> | string | void;
  onBulkArchiveTasks?: (
    entries: readonly SelectedTaskEntry[],
  ) => Promise<string | void> | string | void;
  onBulkSetTaskColor?: (
    entries: readonly SelectedTaskEntry[],
    color: string | null,
  ) => Promise<string | void> | string | void;
  onBulkDeleteTasks?: (
    entries: readonly SelectedTaskEntry[],
    hard: boolean,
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
  unfilteredGroups,
  groupBy,
  members,
  permissionsByProject,
  columnsByProject,
  mirrorColumnsByProject,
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
  highlightedTaskId = null,
  onSetTaskColor,
  sortProjects,
  columnPreferences,
  onColumnPreferencesChange,
  onSetGroupColor,
  onCompleteTask,
  onToggleComplete,
  onRenameTask,
  onTogglePinTask,
  onArchiveTask,
  onArchiveDoneTasks,
  loadArchivedTasks,
  archiveEnabled = true,
  onDuplicateTask,
  onCreateMirror,
  onDeleteTask,
  onCreateSubtask,
  onCreateSubtaskFromTemplate,
  onUploadTaskCover,
  onDeleteTaskCover,
  onBulkCompleteTasks,
  onBulkMoveTasks,
  onBulkArchiveTasks,
  onBulkSetTaskColor,
  onBulkDeleteTasks,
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
    if (!highlightedTaskId) {
      return;
    }
    const card = Array.from(document.querySelectorAll<HTMLElement>("[data-task-id]")).find(
      (element) => element.dataset.taskId === highlightedTaskId,
    );
    card?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [groups, highlightedTaskId]);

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
  const [cardMenu, setCardMenu] = useState<{
    taskId: string;
    sourceKey: string;
    submenu: "main" | "move" | "templates";
    focusOnOpen: boolean;
  } | null>(null);
  const [cardMenuBusyTaskId, setCardMenuBusyTaskId] = useState<string | null>(null);
  const [cardMenuError, setCardMenuError] = useState<string | null>(null);
  const [subtaskTemplates, setSubtaskTemplates] = useState<SubtaskTemplate[]>(() =>
    readSubtaskTemplates(),
  );
  const [templateDialogDraft, setTemplateDialogDraft] = useState<SubtaskTemplateInput | null>(null);
  const coverFileInputRef = useRef<HTMLInputElement | null>(null);
  const coverTargetTaskRef = useRef<TaskDto | null>(null);
  const [coverBusyTaskId, setCoverBusyTaskId] = useState<string | null>(null);
  const [failedCoverUrls, setFailedCoverUrls] = useState<ReadonlySet<string>>(() => new Set());
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedTaskIds, setSelectedTaskIds] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [bulkMenu, setBulkMenu] = useState<"move" | "color" | null>(null);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const bulkDeleteTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [taskColorBusy, setTaskColorBusy] = useState<ReadonlySet<string>>(() => new Set());
  const taskColorBusyRef = useRef(new Set<string>());
  const [taskColorError, setTaskColorError] = useState<string | null>(null);
  const taskColorSessionRef = useRef(0);
  const taskColorRequestRef = useRef(0);
  const taskColorMountedRef = useRef(true);
  const [renameTaskTarget, setRenameTaskTarget] = useState<TaskDto | null>(null);
  const [mirrorTaskTarget, setMirrorTaskTarget] = useState<TaskDto | null>(null);
  const [mirrorBusy, setMirrorBusy] = useState(false);
  const [deleteTaskTarget, setDeleteTaskTarget] = useState<{
    task: TaskDto;
    hard: boolean;
  } | null>(null);
  const [taskDialogBusy, setTaskDialogBusy] = useState(false);
  const [toastNotice, setToastNotice] = useState<{
    id: number;
    message: string;
    kind: "success" | "error";
  } | null>(null);
  const [expandedSubtaskIds, setExpandedSubtaskIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [subtaskComposerParentId, setSubtaskComposerParentId] = useState<string | null>(null);
  const [subtaskComposerTitle, setSubtaskComposerTitle] = useState("");
  const [subtaskComposerSubmitting, setSubtaskComposerSubmitting] = useState(false);
  const subtaskComposerSubmittingRef = useRef(false);
  const [subtaskComposerError, setSubtaskComposerError] = useState<string | null>(null);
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
  const cardMenuRef = useRef<HTMLDivElement | null>(null);
  const cardMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const focusedCardMenuSessionRef = useRef<number | null>(null);
  const subtaskInputRef = useRef<HTMLInputElement | null>(null);
  const subtaskRestoreFocusRef = useRef<HTMLElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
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
    const menu = cardMenuRef.current;
    const trigger = cardMenuTriggerRef.current;
    if (!menu || !trigger || mobile || !cardMenu) return;
    const place = () => {
      const rect = trigger.getBoundingClientRect();
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0;
      const top = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      const margin = 8;
      menu.style.minWidth = "0";
      menu.style.maxWidth = `${Math.max(0, Math.min(300, width - margin * 2))}px`;
      menu.style.maxHeight = "none";
      menu.style.overflowY = "visible";
      const availableHeight = Math.max(0, height - margin * 2);
      if (menu.scrollHeight > availableHeight) {
        menu.style.maxHeight = `${availableHeight}px`;
        menu.style.overflowY = "auto";
      }
      const position = positionCardMenu(
        rect,
        { width: menu.offsetWidth, height: menu.offsetHeight },
        { left, top, width, height },
      );
      menu.style.top = `${position.top}px`;
      menu.style.bottom = "auto";
      menu.style.left = `${position.left}px`;
    };
    place();
    if (cardMenu.focusOnOpen && focusedCardMenuSessionRef.current !== taskColorSessionRef.current) {
      focusedCardMenuSessionRef.current = taskColorSessionRef.current;
      const target =
        menu.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ??
        menu.querySelector<HTMLButtonElement>("button:not(:disabled)");
      target?.focus({ preventScroll: true });
    }
    const handleScroll = (event: Event) => {
      if (event.target instanceof Node && menu.contains(event.target)) return;
      place();
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", handleScroll, true);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", handleScroll, true);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
    };
  }, [mobile, cardMenu, cardMenuError, taskColorError, subtaskTemplates, groups]);

  const memberNames = new Map(members.map((member) => [member.userId, member.displayName]));
  const cardProjectById = new Map((cardProjects ?? []).map((project) => [project.id, project]));
  const sortProjectList = sortProjects ?? cardProjects ?? projectOptions ?? [];
  const knownSortProjectIds = sortProjectList.map((project) => project.id);
  const sortProjectIds =
    knownSortProjectIds.length > 0
      ? knownSortProjectIds
      : Array.from(new Set(groups.flatMap((group) => group.tasks.map((item) => item.projectId))));
  const mirrorProjects = useMemo(() => {
    if (!mirrorTaskTarget) {
      return [];
    }
    const base = projectOptions ?? cardProjects ?? sortProjects ?? [];
    const unique = new Map<string, BoardViewProjectOption>();
    for (const project of base) {
      if (!unique.has(project.id)) {
        unique.set(project.id, project);
      }
    }
    return resolveMirrorTargetProjects(
      [...unique.values()],
      permissionsByProject,
      mirrorTaskTarget,
      userId,
    );
  }, [projectOptions, cardProjects, sortProjects, permissionsByProject, mirrorTaskTarget, userId]);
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
  const hierarchy = useMemo(() => buildBoardTaskHierarchy(groups), [groups]);
  const bulkCapabilities = useMemo(
    () =>
      selectionMode
        ? resolveBulkSelectionCapabilities({
            groups,
            selectedTaskIds,
            groupBy,
            permissionsByProject,
            columnsByProject,
            userId,
            labelFor: (group) => localizeBoardGroupTitle(group, groupBy, members),
            resolveMoveRequest,
          })
        : null,
    [
      selectionMode,
      groups,
      selectedTaskIds,
      groupBy,
      permissionsByProject,
      columnsByProject,
      userId,
      members,
      resolveMoveRequest,
    ],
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
      if (toastTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showToast = (message: string, kind: "success" | "error" = "success") => {
    if (toastTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(toastTimerRef.current);
    }
    const id = Date.now();
    setToastNotice({ id, message, kind });
    if (typeof window !== "undefined") {
      toastTimerRef.current = window.setTimeout(() => {
        setToastNotice((current) => (current?.id === id ? null : current));
      }, 3000);
    }
  };

  const closeCardMenu = (restoreFocus = false) => {
    taskColorSessionRef.current += 1;
    setCardMenu(null);
    setCardMenuError(null);
    setTaskColorError(null);
    if (restoreFocus) {
      cardMenuTriggerRef.current?.focus();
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
      onSuccess: () => closeCardMenu(true),
      onSettled: () => {
        taskColorBusyRef.current.delete(task.id);
        setTaskColorBusy(new Set(taskColorBusyRef.current));
      },
    });
  };

  const runCardMenuAction = async (
    task: TaskDto,
    action: () => Promise<string | void> | string | void,
    options?: { readonly closeOnSuccess?: boolean },
  ) => {
    if (cardMenuBusyTaskId !== null) {
      return;
    }
    setCardMenuBusyTaskId(task.id);
    setCardMenuError(null);
    try {
      const error = await Promise.resolve(action());
      if (typeof error === "string" && error) {
        setCardMenuError(error);
        return;
      }
      if (options?.closeOnSuccess !== false) {
        closeCardMenu(true);
      }
    } catch (caught) {
      setCardMenuError(errorMessage(caught));
    } finally {
      setCardMenuBusyTaskId((current) => (current === task.id ? null : current));
    }
  };

  const toggleSubtasksExpanded = (taskId: string) => {
    setExpandedSubtaskIds((current) => {
      const next = new Set(current);
      if (next.has(taskId)) {
        next.delete(taskId);
      } else {
        next.add(taskId);
      }
      return next;
    });
  };

  const openSubtaskComposer = (taskId: string, restoreEl?: HTMLElement | null) => {
    subtaskRestoreFocusRef.current = restoreEl ?? null;
    setExpandedSubtaskIds((current) => {
      if (current.has(taskId)) return current;
      const next = new Set(current);
      next.add(taskId);
      return next;
    });
    setSubtaskComposerParentId(taskId);
    setSubtaskComposerTitle("");
    setSubtaskComposerError(null);
  };

  const cancelSubtaskComposer = (hasChildren?: boolean) => {
    if (subtaskComposerSubmitting || subtaskComposerSubmittingRef.current) {
      return;
    }
    const parentId = subtaskComposerParentId;
    setSubtaskComposerParentId(null);
    setSubtaskComposerTitle("");
    setSubtaskComposerError(null);
    if (parentId && hasChildren === false) {
      setExpandedSubtaskIds((current) => {
        if (!current.has(parentId)) return current;
        const next = new Set(current);
        next.delete(parentId);
        return next;
      });
    }
    subtaskRestoreFocusRef.current?.focus();
    subtaskRestoreFocusRef.current = null;
  };
  const cancelSubtaskComposerRef = useRef(cancelSubtaskComposer);
  cancelSubtaskComposerRef.current = cancelSubtaskComposer;

  useEffect(() => {
    if (subtaskComposerParentId === null) {
      return;
    }
    subtaskInputRef.current?.focus({ preventScroll: true });
    return registerBackLayer(() => cancelSubtaskComposerRef.current(), ESCAPE_LAYER_PRIORITY.panel);
  }, [subtaskComposerParentId]);

  const handleCreateSubtaskSubmit = async (event: FormEvent, parentTask: TaskDto) => {
    event.preventDefault();
    if (!onCreateSubtask || subtaskComposerSubmittingRef.current) {
      return;
    }
    const validation = validateTaskTitle(subtaskComposerTitle);
    if (!validation.ok) {
      setSubtaskComposerError(
        validation.error === "title_too_long"
          ? `Название не длиннее ${TASK_TITLE_MAX_LENGTH} символов.`
          : "Укажите название подзадачи.",
      );
      subtaskInputRef.current?.focus();
      return;
    }
    subtaskComposerSubmittingRef.current = true;
    setSubtaskComposerSubmitting(true);
    setSubtaskComposerError(null);
    try {
      await onCreateSubtask(parentTask, validation.value);
      setSubtaskComposerParentId(null);
      setSubtaskComposerTitle("");
      setSubtaskComposerError(null);
    } catch (caught) {
      setSubtaskComposerError(errorMessage(caught));
      subtaskInputRef.current?.focus();
    } finally {
      subtaskComposerSubmittingRef.current = false;
      setSubtaskComposerSubmitting(false);
    }
  };

  useEffect(() => {
    if (mobile || cardMenu === null) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        (cardMenuRef.current?.contains(target) || cardMenuTriggerRef.current?.contains(target))
      ) {
        return;
      }
      taskColorSessionRef.current += 1;
      setCardMenu(null);
      setCardMenuError(null);
      setTaskColorError(null);
    };
    const unregisterEscape = registerBackLayer(() => {
      if (cardMenu.submenu === "move" || cardMenu.submenu === "templates") {
        const triggerSelector =
          cardMenu.submenu === "move"
            ? "[data-card-menu-move-trigger]"
            : "[data-card-menu-templates-trigger]";
        setCardMenu((current) => (current ? { ...current, submenu: "main" } : null));
        queueMicrotask(() => {
          cardMenuRef.current?.querySelector<HTMLButtonElement>(triggerSelector)?.focus();
        });
        return;
      }
      taskColorSessionRef.current += 1;
      setCardMenu(null);
      setCardMenuError(null);
      setTaskColorError(null);
      cardMenuTriggerRef.current?.focus();
    }, ESCAPE_LAYER_PRIORITY.modal + 6);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      unregisterEscape();
    };
  }, [mobile, cardMenu]);

  const exitSelectionMode = () => {
    setSelectionMode(false);
    setSelectedTaskIds(new Set());
    setBulkMenu(null);
    setBulkError(null);
    setBulkDeleteOpen(false);
  };

  const toggleTaskSelection = (taskId: string) => {
    setBulkError(null);
    setSelectedTaskIds((current) => {
      const next = new Set(current);
      if (next.has(taskId)) {
        next.delete(taskId);
      } else {
        next.add(taskId);
      }
      return next;
    });
  };

  useEffect(() => {
    if (!selectionMode) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (bulkBusy || bulkDeleteOpen) {
        return;
      }
      const target = event.target as Element | null;
      if (
        target &&
        target.closest(
          '.task-card, [data-bulk-selection-ui="true"], .modal-backdrop, .bottom-sheet, .card-menu',
        )
      ) {
        return;
      }
      exitSelectionMode();
    };
    const unregisterEscape = registerBackLayer(() => {
      if (bulkBusy) {
        return;
      }
      if (bulkMenu !== null) {
        setBulkMenu(null);
        return;
      }
      exitSelectionMode();
    }, ESCAPE_LAYER_PRIORITY.panel);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      unregisterEscape();
    };
  }, [selectionMode, bulkBusy, bulkMenu, bulkDeleteOpen]);

  useEffect(() => {
    setQuickMove(null);
    setQuickMoveIndex(0);
    taskColorSessionRef.current += 1;
    setCardMenu(null);
    setCardMenuError(null);
    setTaskColorError(null);
    setBulkMenu(null);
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
              const resolved = resolveSurfaceAppearance(item.color, defaultColumnColor);
              const hiddenStyle = resolved.tint
                ? ({ "--column-tint": resolved.tint } as CSSProperties)
                : undefined;
              return (
                <button
                  key={item.key}
                  type="button"
                  className="column-menu-item column-hidden-item"
                  data-column-surface={resolved.surface ?? undefined}
                  style={hiddenStyle}
                  disabled={disabled}
                  onClick={() => {
                    closeMenu();
                    setOpenSummaryMenuKey(null);
                    onShowOne(item.key);
                  }}
                >
                  <span
                    className="column-color"
                    data-surface-dot={resolved.tint ? undefined : (resolved.surface ?? undefined)}
                    style={{ background: resolved.tint ?? undefined }}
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
                data-surface-swatch={resolveSurfaceTone(preset.value) ?? undefined}
                style={{ background: resolveColorPresetSwatch(preset) }}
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

  const handleCoverFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    const targetTask = coverTargetTaskRef.current;
    coverTargetTaskRef.current = null;
    if (!file || !targetTask || !onUploadTaskCover) {
      return;
    }
    const validation = validateWallpaperFile(file);
    if (!validation.ok) {
      const message =
        validation.error === "wallpaper_too_large"
          ? "Файл обложки слишком большой (максимум 5 МБ)."
          : validation.error === "wallpaper_empty"
            ? "Файл обложки пустой."
            : "Для обложки поддерживаются только PNG, JPEG и WebP.";
      showToast(message, "error");
      return;
    }
    setCoverBusyTaskId(targetTask.id);
    try {
      const error = await Promise.resolve(onUploadTaskCover(targetTask, file, validation.mime));
      if (typeof error === "string" && error) {
        showToast(error, "error");
      } else {
        showToast("Обложка задачи обновлена", "success");
      }
    } catch (caught) {
      showToast(errorMessage(caught), "error");
    } finally {
      setCoverBusyTaskId((current) => (current === targetTask.id ? null : current));
    }
  };

  const handleApplySubtaskTemplate = (parentTask: TaskDto, template: SubtaskTemplate) => {
    const action = onCreateSubtaskFromTemplate
      ? () => onCreateSubtaskFromTemplate(parentTask, template)
      : onCreateSubtask
        ? () => onCreateSubtask(parentTask, template.title)
        : null;
    if (!action) {
      return;
    }
    void runCardMenuAction(parentTask, async () => {
      await action();
      setExpandedSubtaskIds((current) => {
        if (current.has(parentTask.id)) return current;
        const next = new Set(current);
        next.add(parentTask.id);
        return next;
      });
    });
  };

  const runBulkOperation = async (
    entries: readonly SelectedTaskEntry[],
    directHandler:
      ((items: readonly SelectedTaskEntry[]) => Promise<string | void> | string | void) | undefined,
    fallbackPerItem: (entry: SelectedTaskEntry) => Promise<void>,
    successMessage: string,
  ) => {
    if (bulkBusy || entries.length === 0) {
      return;
    }
    setBulkBusy(true);
    setBulkError(null);
    setBulkMenu(null);
    try {
      if (directHandler) {
        const error = await Promise.resolve(directHandler(entries));
        if (typeof error === "string" && error) {
          setBulkError(error);
          return;
        }
        exitSelectionMode();
        showToast(successMessage, "success");
        return;
      }
      const result = await runBulkTaskBatch(entries, fallbackPerItem);
      if (result.failed.length > 0) {
        const firstError = result.failed[0]!.error;
        setSelectedTaskIds(new Set(result.failed.map((item) => item.item.task.id)));
        setBulkError(
          `Не удалось обновить ${result.failed.length} из ${entries.length}: ${errorMessage(firstError)}`,
        );
        return;
      }
      exitSelectionMode();
      showToast(successMessage, "success");
    } catch (caught) {
      setBulkError(errorMessage(caught));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkComplete = () => {
    if (!bulkCapabilities || !bulkCapabilities.canComplete) {
      return;
    }
    const entries = bulkCapabilities.selectedEntries.filter(
      ({ task }) => task.completedAt === null,
    );
    void runBulkOperation(
      entries,
      onBulkCompleteTasks,
      async ({ task, sourceGroup }) => {
        const handler = onToggleComplete ?? onCompleteTask;
        if (!handler) {
          throw new Error("Действие недоступно.");
        }
        const target =
          completedColumn &&
          completedColumn.key !== sourceGroup.key &&
          resolveMove(task, sourceGroup, completedColumn) !== null
            ? completedColumn
            : undefined;
        const err = await Promise.resolve(
          onToggleComplete
            ? onToggleComplete(task, sourceGroup, target)
            : target
              ? onCompleteTask!(task, sourceGroup, target)
              : undefined,
        );
        if (typeof err === "string" && err) {
          throw new Error(err);
        }
      },
      `Завершено задач: ${entries.length}`,
    );
  };

  const handleBulkMove = (target: BoardGroupDto) => {
    if (!bulkCapabilities) {
      return;
    }
    const entries = bulkCapabilities.selectedEntries.filter(
      ({ sourceGroup }) => sourceGroup.key !== target.key,
    );
    void runBulkOperation(
      entries,
      onBulkMoveTasks ? (items) => onBulkMoveTasks(items, target) : undefined,
      async ({ task, sourceGroup }) => {
        const err = await Promise.resolve(onMove(task, sourceGroup, target, true));
        if (typeof err === "string" && err) {
          throw new Error(err);
        }
      },
      `Перемещено задач: ${entries.length}`,
    );
  };

  const handleBulkArchive = () => {
    if (!bulkCapabilities || !bulkCapabilities.canArchive) {
      return;
    }
    const entries = bulkCapabilities.selectedEntries.filter(({ task }) => task.archivedAt === null);
    void runBulkOperation(
      entries,
      onBulkArchiveTasks,
      async ({ task }) => {
        if (!onArchiveTask) {
          throw new Error("Архивация недоступна.");
        }
        const err = await Promise.resolve(onArchiveTask(task));
        if (typeof err === "string" && err) {
          throw new Error(err);
        }
      },
      `Отправлено в архив: ${entries.length}`,
    );
  };

  const handleBulkSetColor = (color: string | null) => {
    if (!bulkCapabilities || !bulkCapabilities.canColor) {
      return;
    }
    const entries = bulkCapabilities.selectedEntries;
    void runBulkOperation(
      entries,
      onBulkSetTaskColor ? (items) => onBulkSetTaskColor(items, color) : undefined,
      async ({ task }) => {
        if (!onSetTaskColor) {
          throw new Error("Изменение цвета недоступно.");
        }
        const err = await Promise.resolve(onSetTaskColor(task, color));
        if (typeof err === "string" && err) {
          throw new Error(err);
        }
      },
      color === null ? "Цвет выбранных задач сброшен" : "Цвет выбранных задач обновлён",
    );
  };

  const handleBulkDeleteConfirm = async () => {
    if (!bulkCapabilities || !bulkCapabilities.canDelete) {
      return;
    }
    const entries = bulkCapabilities.selectedEntries;
    const hard = bulkCapabilities.allManageBoard;
    if (onBulkDeleteTasks) {
      const error = await Promise.resolve(onBulkDeleteTasks(entries, hard));
      if (typeof error === "string" && error) {
        throw new Error(error);
      }
      exitSelectionMode();
      showToast(
        hard ? `Удалено задач: ${entries.length}` : `Перемещено в архив: ${entries.length}`,
      );
      return;
    }
    if (!onDeleteTask) {
      throw new Error("Удаление недоступно.");
    }
    const result = await runBulkTaskBatch(entries, ({ task }) => onDeleteTask(task, hard));
    if (result.failed.length > 0) {
      setSelectedTaskIds(new Set(result.failed.map((item) => item.item.task.id)));
      throw new Error(
        `Не удалось удалить ${result.failed.length} из ${entries.length}: ${errorMessage(result.failed[0]!.error)}`,
      );
    }
    exitSelectionMode();
    showToast(hard ? `Удалено задач: ${entries.length}` : `Перемещено в архив: ${entries.length}`);
  };

  const renderTaskCard = (task: TaskDto, group: BoardGroupDto, depth = 0): ReactNode => {
    const isSubcard = depth > 0;
    const canEdit = canEditTask(task);
    const canManageBoard = resolveTaskFlagsByProject(
      permissionsByProject,
      task,
      userId,
    ).manage_board;
    const moveTargets = canEdit
      ? buildQuickMoveTargets({
          groups: groups.filter((target) => !(target.kind === "column" && target.hidden)),
          sourceKey: group.key,
          labelFor: (target) => localizeBoardGroupTitle(target, groupBy, members),
          canMove: (target) => resolveMove(task, group, target) !== null,
        })
      : [];
    const completeHandler = onToggleComplete ?? onCompleteTask;
    const completeTarget = completedColumn;
    const canComplete =
      task.completedAt === null &&
      canEdit &&
      (onToggleComplete !== undefined ||
        (onCompleteTask !== undefined &&
          completeTarget !== undefined &&
          completeTarget.key !== group.key &&
          resolveMove(task, group, completeTarget) !== null));
    const canUncomplete = task.completedAt !== null && canEdit && onToggleComplete !== undefined;
    const showCompleteButton = canComplete || canUncomplete;
    const quickMoveOpen =
      canEdit &&
      moveTargets.length > 0 &&
      quickMove?.taskId === task.id &&
      quickMove.sourceKey === group.key;
    const activeQuickMoveIndex = Math.min(quickMoveIndex, Math.max(moveTargets.length - 1, 0));
    const cardMenuOpen = cardMenu?.taskId === task.id && cardMenu.sourceKey === group.key;
    const cardMenuBusy = cardMenuBusyTaskId === task.id;
    const dueText = task.dueDate ? formatDueDate(task.dueDate, task.dueTime) : null;
    const dueLabel = dueText ? `Срок: ${dueText}` : null;
    const dueOverdue =
      task.dueDate !== null && !task.completedAt && isDueDateOverdue(task.dueDate, task.dueTime);
    const priorityLabel = `Приоритет: ${PRIORITY_LABELS[task.priority]}`;
    const taskFieldSettings = fieldSettingsByProject?.[task.projectId] ?? fieldSettings;
    const fieldChips = buildCardFieldChips(taskFieldSettings, fieldValuesByTask[task.id], {
      members,
    });
    const chipLimits = cardChipLimits();
    const visibleTags = task.tags.slice(0, chipLimits.tags);
    const hiddenTags = task.tags.slice(chipLimits.tags);
    const cardProject = cardProjectById.get(task.projectId);
    const visibleCardProject = cardProjectVisible ? cardProject : undefined;
    const hasCardTop =
      cardCodeVisible ||
      Boolean(visibleCardProject) ||
      task.priority !== "none" ||
      Boolean(task.archivedAt);
    const effectiveTaskColor = resolveTaskColor(task.color, defaultCardColor);
    const resolvedTaskAppearance = resolveSurfaceAppearance(task.color, defaultCardColor);
    const taskColorStyle = resolvedTaskAppearance.tint
      ? ({ "--card-tint": resolvedTaskAppearance.tint } as CSSProperties)
      : undefined;
    const children = hierarchy.childrenByParentId.get(task.id) ?? [];
    const progress = hierarchy.progressByTaskId.get(task.id);
    const hasSubtasks = children.length > 0;
    const isSubtasksExpanded = expandedSubtaskIds.has(task.id);
    const isSubtaskComposing = subtaskComposerParentId === task.id;
    const showSubtaskSection = (hasSubtasks && isSubtasksExpanded) || isSubtaskComposing;
    const isSelected = selectionMode && selectedTaskIds.has(task.id);
    const hasCover = Boolean(task.coverUrl);
    const coverFailed = task.coverUrl ? failedCoverUrls.has(task.coverUrl) : false;
    const cardClass = [
      "task-card",
      isSubcard ? "task-subcard" : "",
      movingTaskId === task.id || coverBusyTaskId === task.id ? "moving" : "",
      fieldGrouping ? "field-grouping" : "",
      effectiveTaskColor ? "has-task-color" : "",
      task.completedAt ? "is-completed" : "",
      selectionMode ? "is-selection-mode" : "",
      isSelected ? "is-selected" : "",
      highlightedTaskId === task.id ? "is-highlighted" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const triggerCompleteToggle = () => {
      if (completingTaskId !== null || !completeHandler) {
        return;
      }
      if (!onToggleComplete && !completeTarget) {
        return;
      }
      setCompleteError(null);
      setCompletingTaskId(task.id);
      const promise = onToggleComplete
        ? onToggleComplete(task, group, completeTarget)
        : onCompleteTask!(task, group, completeTarget!);
      void Promise.resolve(promise)
        .then((error) => {
          if (typeof error === "string" && error) {
            setCompleteError(error);
          }
        })
        .catch((caught: unknown) => {
          setCompleteError(errorMessage(caught));
        })
        .finally(() => {
          setCompletingTaskId((current) => (current === task.id ? null : current));
        });
    };

    const handleCardMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Tab" && !mobile) {
        closeCardMenu(true);
        return;
      }
      const container = cardMenuRef.current;
      if (!container) return;
      if (
        event.key === "ArrowLeft" &&
        (cardMenu?.submenu === "move" || cardMenu?.submenu === "templates")
      ) {
        event.preventDefault();
        event.stopPropagation();
        const triggerSelector =
          cardMenu.submenu === "move"
            ? "[data-card-menu-move-trigger]"
            : "[data-card-menu-templates-trigger]";
        setCardMenu((current) => (current ? { ...current, submenu: "main" } : null));
        queueMicrotask(() => {
          cardMenuRef.current?.querySelector<HTMLButtonElement>(triggerSelector)?.focus();
        });
        return;
      }
      if (
        event.key === "ArrowRight" &&
        cardMenu?.submenu === "main" &&
        document.activeElement instanceof HTMLElement &&
        document.activeElement.hasAttribute("data-card-menu-move-trigger")
      ) {
        event.preventDefault();
        event.stopPropagation();
        setCardMenu((current) => (current ? { ...current, submenu: "move" } : null));
        queueMicrotask(() => {
          cardMenuRef.current
            ?.querySelector<HTMLButtonElement>("[data-card-move-item]:not(:disabled)")
            ?.focus();
        });
        return;
      }
      if (
        event.key === "ArrowRight" &&
        cardMenu?.submenu === "main" &&
        document.activeElement instanceof HTMLElement &&
        document.activeElement.hasAttribute("data-card-menu-templates-trigger")
      ) {
        event.preventDefault();
        event.stopPropagation();
        setCardMenu((current) => (current ? { ...current, submenu: "templates" } : null));
        queueMicrotask(() => {
          cardMenuRef.current
            ?.querySelector<HTMLButtonElement>("[data-card-template-item]:not(:disabled)")
            ?.focus();
        });
        return;
      }
      const items = Array.from(
        container.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
      );
      if (items.length === 0) return;
      const activeIndex =
        document.activeElement instanceof HTMLButtonElement
          ? items.indexOf(document.activeElement)
          : -1;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        const next = activeIndex < 0 ? 0 : (activeIndex + 1) % items.length;
        items[next]?.focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        const prev =
          activeIndex < 0 ? items.length - 1 : (activeIndex - 1 + items.length) % items.length;
        items[prev]?.focus();
      } else if (event.key === "Home") {
        event.preventDefault();
        event.stopPropagation();
        items[0]?.focus();
      } else if (event.key === "End") {
        event.preventDefault();
        event.stopPropagation();
        items[items.length - 1]?.focus();
      }
    };

    const handleCopyTaskLink = async () => {
      const url =
        typeof window !== "undefined"
          ? taskShareUrl(window.location.href, task.id)
          : `?task=${task.id}`;
      const copied = await copyTextToClipboard(url);
      closeCardMenu(true);
      showToast(
        copied ? "Ссылка на задачу скопирована" : "Не удалось скопировать ссылку",
        copied ? "success" : "error",
      );
    };

    const progressPercent =
      progress && progress.total > 0 ? Math.round((progress.completed / progress.total) * 100) : 0;

    return (
      <article
        key={task.id}
        className={cardClass}
        style={taskColorStyle}
        data-task-id={task.id}
        data-task-pinned={task.pinned ? "true" : undefined}
        data-card-surface={resolvedTaskAppearance.surface ?? undefined}
        data-task-color={
          effectiveTaskColor
            ? effectiveTaskColor === resolveTaskColor(task.color, null)
              ? "custom"
              : "default"
            : undefined
        }
        draggable={canEdit && !mobile && !selectionMode}
        onClick={
          selectionMode
            ? (event) => {
                event.stopPropagation();
                toggleTaskSelection(task.id);
              }
            : undefined
        }
        onDragStart={(event) => {
          event.stopPropagation();
          if (!canEdit || selectionMode) {
            event.preventDefault();
            return;
          }
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", task.id);
          closeQuickMove();
          closeCardMenu();
          setDrag({ task, sourceKey: group.key });
        }}
        onDragEnd={(event) => {
          event.stopPropagation();
          setDrag(null);
          setDropTargetKey(null);
        }}
      >
        {hasCover && task.coverUrl ? (
          coverFailed ? (
            <div
              className={`card-cover card-cover-fallback ${isSubcard ? "is-subcard" : ""}`.trim()}
              role="img"
              aria-label={`Обложка задачи ${task.humanId} недоступна`}
            >
              <NavIcon name="image" size={16} />
              <span>Обложка недоступна</span>
            </div>
          ) : (
            <div className={`card-cover ${isSubcard ? "is-subcard" : ""}`.trim()}>
              <img
                src={task.coverUrl}
                alt={`Обложка задачи ${task.humanId}`}
                className="card-cover-image"
                loading="lazy"
                draggable={false}
                onError={() => {
                  const failedUrl = task.coverUrl;
                  if (!failedUrl) return;
                  setFailedCoverUrls((current) => {
                    if (current.has(failedUrl)) return current;
                    const next = new Set(current);
                    next.add(failedUrl);
                    return next;
                  });
                }}
              />
            </div>
          )
        ) : null}
        <div className="card-header">
          {selectionMode ? (
            <button
              type="button"
              role="checkbox"
              aria-checked={isSelected}
              aria-label={`Выбрать задачу ${task.humanId}`}
              className={`card-select-checkbox ${isSelected ? "is-selected" : ""}`.trim()}
              onClick={(event) => {
                event.stopPropagation();
                toggleTaskSelection(task.id);
              }}
            >
              <span className="card-select-box" aria-hidden="true">
                {isSelected ? <NavIcon name="check" size={12} /> : null}
              </span>
            </button>
          ) : showCompleteButton ? (
            <button
              type="button"
              className={`card-complete ${task.completedAt ? "is-completed" : ""} ${
                completingTaskId === task.id ? "is-busy" : ""
              }`.trim()}
              aria-label={
                task.completedAt
                  ? `Вернуть задачу ${task.humanId} в работу`
                  : `Выполнить задачу ${task.humanId}`
              }
              aria-pressed={task.completedAt !== null}
              title={task.completedAt ? "Вернуть в работу" : "Выполнить задачу"}
              aria-busy={completingTaskId === task.id}
              disabled={completingTaskId !== null}
              draggable={false}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                triggerCompleteToggle();
              }}
            >
              <span className="card-complete-ring" aria-hidden="true">
                <NavIcon name="check" size={14} />
              </span>
            </button>
          ) : task.completedAt !== null ? (
            <span
              className="card-complete is-completed is-readonly"
              role="img"
              aria-label={`Задача ${task.humanId} выполнена`}
              title="Выполнено"
            >
              <span className="card-complete-ring" aria-hidden="true">
                <NavIcon name="check" size={14} />
              </span>
            </span>
          ) : null}
          <button
            type="button"
            className="card-title"
            title={task.title}
            onClick={(event) => {
              event.stopPropagation();
              if (selectionMode) {
                toggleTaskSelection(task.id);
                return;
              }
              onOpenTask(task.id);
            }}
          >
            <span>{task.title}</span>
          </button>
          {task.pinned ? (
            <span
              className="card-pin-marker"
              title="Закреплено в колонке"
              aria-label="Закреплено в колонке"
              role="img"
            >
              <NavIcon name="pin" size={14} />
            </span>
          ) : null}
          {task.mirrorOfTaskId ? (
            <button
              type="button"
              className="icon-button card-mirror-badge"
              title="Зеркало задачи — открыть оригинал"
              aria-label={
                selectionMode
                  ? `Выбрать задачу ${task.humanId}`
                  : `Зеркало задачи ${task.humanId}: открыть оригинал`
              }
              aria-pressed={selectionMode ? selectedTaskIds.has(task.id) : undefined}
              data-card-mirror-root={task.mirrorOfTaskId}
              onClick={(event) => {
                event.stopPropagation();
                if (selectionMode) {
                  toggleTaskSelection(task.id);
                  return;
                }
                if (task.mirrorOfTaskId) {
                  onOpenTask(task.mirrorOfTaskId);
                }
              }}
            >
              <NavIcon name="mirror" size={14} />
            </button>
          ) : null}
          {!selectionMode && canEdit && moveTargets.length > 0 ? (
            <div className="quick-move">
              <button
                type="button"
                className={`icon-button quick-move-trigger ${
                  quickMoveOpen ? "is-open" : ""
                }`.trim()}
                aria-label={`Переместить задачу ${task.humanId} в другую колонку`}
                aria-haspopup="menu"
                aria-expanded={quickMoveOpen}
                aria-controls={quickMoveOpen ? `quick-move-menu-${task.id}` : undefined}
                title="Переместить"
                onClick={(event) => {
                  event.stopPropagation();
                  if (quickMoveOpen) {
                    closeQuickMove();
                    return;
                  }
                  closeMenu();
                  closeCardMenu();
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
                    onKeyDown={(event) => handleQuickMoveKeyDown(event, task, group, moveTargets)}
                  >
                    <span className="quick-move-heading">Переместить в…</span>
                    {cardProject ? (
                      <span className="quick-move-project" title={`Проект: ${cardProject.name}`}>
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
          {!selectionMode ? (
            <div className="card-menu-wrap">
              <button
                type="button"
                className={`icon-button card-menu-trigger ${cardMenuOpen ? "is-open" : ""}`.trim()}
                aria-label={`Действия с задачей ${task.humanId}`}
                aria-haspopup="menu"
                aria-expanded={cardMenuOpen}
                aria-controls={cardMenuOpen ? `card-menu-${task.id}` : undefined}
                title="Действия"
                onClick={(event) => {
                  event.stopPropagation();
                  if (cardMenuOpen) {
                    closeCardMenu();
                    return;
                  }
                  closeMenu();
                  closeQuickMove();
                  taskColorSessionRef.current += 1;
                  cardMenuTriggerRef.current = event.currentTarget;
                  setCardMenuError(null);
                  setTaskColorError(null);
                  setCardMenu({
                    taskId: task.id,
                    sourceKey: group.key,
                    submenu: "main",
                    focusOnOpen: event.detail === 0,
                  });
                }}
              >
                <NavIcon name="more" size={16} />
              </button>
              {cardMenuOpen && cardMenu ? (
                <MoveMenu
                  mobile={mobile}
                  label={`Действия с задачей ${task.humanId}`}
                  onClose={() => closeCardMenu(true)}
                  restoreFocusRef={cardMenuTriggerRef}
                >
                  <div
                    ref={cardMenuRef}
                    id={`card-menu-${task.id}`}
                    className="card-menu"
                    role="menu"
                    aria-label={`Действия с задачей ${task.humanId}`}
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={handleCardMenuKeyDown}
                  >
                    {cardMenu.submenu === "move" ? (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          className="card-menu-item card-menu-back"
                          onClick={() => {
                            setCardMenuError(null);
                            setCardMenu((current) =>
                              current ? { ...current, submenu: "main" } : null,
                            );
                            queueMicrotask(() => {
                              cardMenuRef.current
                                ?.querySelector<HTMLButtonElement>("[data-card-menu-move-trigger]")
                                ?.focus();
                            });
                          }}
                        >
                          <NavIcon name="chevron-left" size={16} />
                          <span>Переместить в…</span>
                        </button>
                        <div className="column-menu-divider" role="separator" />
                        {cardMenuError ? (
                          <p className="field-error" role="alert">
                            {cardMenuError}
                          </p>
                        ) : null}
                        {moveTargets.map((option) => (
                          <button
                            key={option.key}
                            type="button"
                            role="menuitem"
                            data-card-move-item=""
                            className="card-menu-item"
                            disabled={movingTaskId !== null || cardMenuBusy}
                            onClick={() => {
                              void runCardMenuAction(task, () =>
                                onMove(task, group, option.group, true),
                              );
                            }}
                          >
                            <span>{option.label}</span>
                          </button>
                        ))}
                      </>
                    ) : cardMenu.submenu === "templates" ? (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          className="card-menu-item card-menu-back"
                          onClick={() => {
                            setCardMenuError(null);
                            setCardMenu((current) =>
                              current ? { ...current, submenu: "main" } : null,
                            );
                            queueMicrotask(() => {
                              cardMenuRef.current
                                ?.querySelector<HTMLButtonElement>(
                                  "[data-card-menu-templates-trigger]",
                                )
                                ?.focus();
                            });
                          }}
                        >
                          <NavIcon name="chevron-left" size={16} />
                          <span>Создать подзадачу по шаблону</span>
                        </button>
                        <div className="column-menu-divider" role="separator" />
                        {cardMenuError ? (
                          <p className="field-error" role="alert">
                            {cardMenuError}
                          </p>
                        ) : null}
                        {subtaskTemplates.length === 0 ? (
                          <p className="card-menu-empty muted small">Шаблонов пока нет</p>
                        ) : (
                          <div className="card-menu-templates-list">
                            {subtaskTemplates.map((template) => (
                              <div className="card-menu-template-row" key={template.id}>
                                <button
                                  type="button"
                                  role="menuitem"
                                  data-card-template-item=""
                                  className="card-menu-item card-menu-template-apply"
                                  disabled={cardMenuBusy}
                                  title={template.description || template.title}
                                  onClick={() => handleApplySubtaskTemplate(task, template)}
                                >
                                  <NavIcon name="template" size={15} />
                                  <span className="card-menu-template-title">{template.title}</span>
                                  {template.checklistItems.length > 0 ? (
                                    <span className="card-menu-template-meta">
                                      +{template.checklistItems.length}
                                    </span>
                                  ) : null}
                                </button>
                                <button
                                  type="button"
                                  className="icon-button card-menu-template-delete"
                                  aria-label={`Удалить шаблон «${template.title}»`}
                                  title="Удалить шаблон"
                                  disabled={cardMenuBusy}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setSubtaskTemplates(deleteSubtaskTemplate(template.id));
                                  }}
                                >
                                  <NavIcon name="trash" size={14} />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                        <div className="column-menu-divider" role="separator" />
                        <button
                          type="button"
                          role="menuitem"
                          className="card-menu-item"
                          disabled={cardMenuBusy}
                          onClick={() => {
                            closeCardMenu(false);
                            setTemplateDialogDraft({ title: "" });
                          }}
                        >
                          <NavIcon name="plus" size={16} />
                          <span>Новый шаблон…</span>
                        </button>
                      </>
                    ) : (
                      <>
                        {cardMenuError ? (
                          <p className="field-error" role="alert">
                            {cardMenuError}
                          </p>
                        ) : null}
                        {canEdit && onCreateSubtask ? (
                          <button
                            type="button"
                            role="menuitem"
                            className="card-menu-item"
                            disabled={cardMenuBusy}
                            onClick={() => {
                              closeCardMenu(false);
                              openSubtaskComposer(task.id, cardMenuTriggerRef.current);
                            }}
                          >
                            <NavIcon name="subtask" size={16} />
                            <span>Создать подзадачу</span>
                          </button>
                        ) : null}
                        {canEdit && (onCreateSubtaskFromTemplate || onCreateSubtask) ? (
                          <button
                            type="button"
                            role="menuitem"
                            aria-haspopup="menu"
                            data-card-menu-templates-trigger=""
                            className="card-menu-item card-menu-submenu-trigger"
                            disabled={cardMenuBusy}
                            onClick={() => {
                              setCardMenuError(null);
                              setCardMenu((current) =>
                                current ? { ...current, submenu: "templates" } : null,
                              );
                              queueMicrotask(() => {
                                cardMenuRef.current
                                  ?.querySelector<HTMLButtonElement>(
                                    "[data-card-template-item]:not(:disabled), .card-menu-item:not(.card-menu-back):not(:disabled)",
                                  )
                                  ?.focus();
                              });
                            }}
                          >
                            <NavIcon name="template" size={16} />
                            <span>Создать подзадачу по шаблону</span>
                            <NavIcon name="chevron-right" size={14} className="card-menu-chevron" />
                          </button>
                        ) : null}
                        {canEdit && onCreateMirror && !task.mirrorOfTaskId ? (
                          <button
                            type="button"
                            role="menuitem"
                            className="card-menu-item"
                            disabled={cardMenuBusy}
                            onClick={() => {
                              closeCardMenu(false);
                              setMirrorTaskTarget(task);
                            }}
                          >
                            <NavIcon name="mirror" size={16} />
                            <span>Создать зеркало</span>
                          </button>
                        ) : null}
                        {onCreateSubtask || onCreateSubtaskFromTemplate ? (
                          <button
                            type="button"
                            role="menuitem"
                            className="card-menu-item"
                            disabled={cardMenuBusy}
                            onClick={() => {
                              closeCardMenu(false);
                              setTemplateDialogDraft(subtaskTemplateDraftFromTask(task));
                            }}
                          >
                            <NavIcon name="plus" size={16} />
                            <span>Сохранить как шаблон…</span>
                          </button>
                        ) : null}
                        {showCompleteButton ? (
                          <button
                            type="button"
                            role="menuitem"
                            className="card-menu-item"
                            disabled={cardMenuBusy || completingTaskId !== null}
                            onClick={() => {
                              closeCardMenu(true);
                              triggerCompleteToggle();
                            }}
                          >
                            <NavIcon name={task.completedAt ? "undo" : "check"} size={16} />
                            <span>
                              {task.completedAt ? "Вернуть в работу" : "Отметить выполненной"}
                            </span>
                          </button>
                        ) : null}
                        {canEdit && onRenameTask ? (
                          <button
                            type="button"
                            role="menuitem"
                            className="card-menu-item"
                            disabled={cardMenuBusy}
                            onClick={() => {
                              closeCardMenu(false);
                              setRenameTaskTarget(task);
                            }}
                          >
                            <NavIcon name="edit" size={16} />
                            <span>Переименовать</span>
                          </button>
                        ) : null}
                        {canEdit && moveTargets.length > 0 ? (
                          <button
                            type="button"
                            role="menuitem"
                            aria-haspopup="menu"
                            data-card-menu-move-trigger=""
                            className="card-menu-item card-menu-submenu-trigger"
                            disabled={cardMenuBusy}
                            onClick={() => {
                              setCardMenuError(null);
                              setCardMenu((current) =>
                                current ? { ...current, submenu: "move" } : null,
                              );
                              queueMicrotask(() => {
                                cardMenuRef.current
                                  ?.querySelector<HTMLButtonElement>(
                                    "[data-card-move-item]:not(:disabled)",
                                  )
                                  ?.focus();
                              });
                            }}
                          >
                            <NavIcon name="arrow-right" size={16} />
                            <span>Переместить</span>
                            <NavIcon name="chevron-right" size={14} className="card-menu-chevron" />
                          </button>
                        ) : null}
                        {canEdit && onTogglePinTask ? (
                          <button
                            type="button"
                            role="menuitem"
                            className="card-menu-item"
                            disabled={cardMenuBusy}
                            onClick={() =>
                              void runCardMenuAction(task, () => onTogglePinTask(task))
                            }
                          >
                            <NavIcon name="pin" size={16} />
                            <span>
                              {task.pinned ? "Открепить в колонке" : "Закрепить в колонке"}
                            </span>
                          </button>
                        ) : null}
                        {canEdit && onArchiveTask ? (
                          <button
                            type="button"
                            role="menuitem"
                            className="card-menu-item"
                            disabled={cardMenuBusy}
                            onClick={() => void runCardMenuAction(task, () => onArchiveTask(task))}
                          >
                            <NavIcon name="archive" size={16} />
                            <span>{task.archivedAt ? "Разархивировать" : "Поместить в архив"}</span>
                          </button>
                        ) : null}
                        {canEdit && onDuplicateTask ? (
                          <button
                            type="button"
                            role="menuitem"
                            className="card-menu-item"
                            disabled={cardMenuBusy}
                            onClick={() =>
                              void runCardMenuAction(task, () => onDuplicateTask(task))
                            }
                          >
                            <NavIcon name="copy" size={16} />
                            <span>Дублировать</span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          role="menuitem"
                          className="card-menu-item"
                          disabled={cardMenuBusy}
                          onClick={() => void handleCopyTaskLink()}
                        >
                          <NavIcon name="link" size={16} />
                          <span>Копировать ссылку</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="card-menu-item"
                          disabled={cardMenuBusy}
                          onClick={() => {
                            closeCardMenu(false);
                            setBulkError(null);
                            setBulkMenu(null);
                            setSelectedTaskIds(new Set([task.id]));
                            setSelectionMode(true);
                          }}
                        >
                          <NavIcon name="check-square" size={16} />
                          <span>Выделить несколько</span>
                        </button>
                        {canEdit && onUploadTaskCover ? (
                          <>
                            <button
                              type="button"
                              role="menuitem"
                              className="card-menu-item"
                              disabled={cardMenuBusy || coverBusyTaskId === task.id}
                              onClick={() => {
                                coverTargetTaskRef.current = task;
                                closeCardMenu(false);
                                coverFileInputRef.current?.click();
                              }}
                            >
                              <NavIcon name="image" size={16} />
                              <span>
                                {task.coverUrl ? "Заменить обложку…" : "Загрузить обложку…"}
                              </span>
                            </button>
                            {task.coverUrl && onDeleteTaskCover ? (
                              <button
                                type="button"
                                role="menuitem"
                                className="card-menu-item"
                                disabled={cardMenuBusy || coverBusyTaskId === task.id}
                                onClick={() =>
                                  void runCardMenuAction(task, () => onDeleteTaskCover(task))
                                }
                              >
                                <NavIcon name="trash" size={16} />
                                <span>Удалить обложку</span>
                              </button>
                            ) : null}
                          </>
                        ) : null}
                        {canEdit && onSetTaskColor ? (
                          <>
                            <div className="column-menu-divider" role="separator" />
                            <div className="card-menu-color-section">
                              <span className="card-menu-section-title">Цвет задачи</span>
                              {taskColorError ? (
                                <p className="field-error" role="alert">
                                  {taskColorError}
                                </p>
                              ) : null}
                              <div
                                className="column-color-row"
                                role="group"
                                aria-label="Цвет задачи"
                              >
                                <button
                                  type="button"
                                  className={`column-color-clear ${
                                    task.color === null ? "active" : ""
                                  }`.trim()}
                                  aria-pressed={task.color === null}
                                  disabled={taskColorBusy.has(task.id) || cardMenuBusy}
                                  title="Сбросить цвет задачи к умолчанию"
                                  onClick={() => submitTaskColor(task, null)}
                                >
                                  Без цвета
                                </button>
                                {COLUMN_COLOR_PRESETS.map((preset) => {
                                  const active = task.color === preset.value;
                                  return (
                                    <button
                                      key={preset.value}
                                      type="button"
                                      className={`column-color-swatch ${
                                        active ? "active" : ""
                                      }`.trim()}
                                      data-surface-swatch={
                                        resolveSurfaceTone(preset.value) ?? undefined
                                      }
                                      style={{ background: resolveColorPresetSwatch(preset) }}
                                      aria-label={`Цвет задачи: ${preset.label}`}
                                      aria-pressed={active}
                                      title={preset.label}
                                      disabled={taskColorBusy.has(task.id) || cardMenuBusy}
                                      onClick={() => submitTaskColor(task, preset.value)}
                                    />
                                  );
                                })}
                              </div>
                            </div>
                          </>
                        ) : null}
                        {(canManageBoard || canEdit) && onDeleteTask ? (
                          <>
                            <div className="column-menu-divider" role="separator" />
                            <button
                              type="button"
                              role="menuitem"
                              className="card-menu-item danger"
                              disabled={cardMenuBusy}
                              onClick={() => {
                                closeCardMenu(false);
                                setDeleteTaskTarget({ task, hard: canManageBoard });
                              }}
                            >
                              <NavIcon name="trash" size={16} />
                              <span>Удалить</span>
                            </button>
                          </>
                        ) : null}
                      </>
                    )}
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
            {cardCodeVisible ? <span className="human-id">{task.humanId}</span> : null}
            {visibleCardProject ? (
              <span className="chip project-chip" title={`Проект: ${visibleCardProject.name}`}>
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
              <span className="chip assignee">{task.assignees.map(nameFor).join(", ")}</span>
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
                aria-label={`Ещё теги: ${hiddenTags.map((tag) => tag.name).join(", ")}`}
              >
                +{hiddenTags.length}
              </span>
            ) : null}
            <CardFieldChips chips={fieldChips} maxCount={chipLimits.fields} />
          </div>
        ) : null}
        {hasSubtasks && progress ? (
          <button
            type="button"
            className="card-subtasks-progress"
            aria-expanded={isSubtasksExpanded}
            aria-controls={`card-subtasks-${task.id}`}
            aria-label={`Подзадачи ${task.humanId}: ${progress.completed} из ${progress.total}`}
            onClick={(event) => {
              event.stopPropagation();
              toggleSubtasksExpanded(task.id);
            }}
          >
            <span className="card-subtasks-bar" aria-hidden="true">
              <span className="card-subtasks-bar-fill" style={{ width: `${progressPercent}%` }} />
            </span>
            <span className="card-subtasks-count">
              {progress.completed}/{progress.total}
            </span>
            <NavIcon
              name="chevron-down"
              size={14}
              className={`card-subtasks-chevron ${isSubtasksExpanded ? "is-expanded" : ""}`.trim()}
            />
          </button>
        ) : null}
        {showSubtaskSection ? (
          <div
            id={`card-subtasks-${task.id}`}
            className={`card-subtasks ${depth >= 3 ? "is-depth-capped" : ""}`.trim()}
            onClick={(event) => event.stopPropagation()}
          >
            {children.map((child) => {
              const childGroup =
                groups.find((candidate) => candidate.tasks.some((item) => item.id === child.id)) ??
                group;
              return renderTaskCard(child, childGroup, depth + 1);
            })}
            {canEdit && onCreateSubtask ? (
              isSubtaskComposing ? (
                <form
                  className="subtask-inline-form"
                  onSubmit={(event) => void handleCreateSubtaskSubmit(event, task)}
                >
                  <input
                    ref={subtaskInputRef}
                    type="text"
                    value={subtaskComposerTitle}
                    maxLength={TASK_TITLE_MAX_LENGTH}
                    disabled={subtaskComposerSubmitting}
                    aria-busy={subtaskComposerSubmitting}
                    placeholder="Название подзадачи"
                    aria-label={`Название подзадачи для ${task.humanId}`}
                    onChange={(event) => {
                      setSubtaskComposerTitle(event.target.value);
                      setSubtaskComposerError(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        cancelSubtaskComposer(hasSubtasks);
                      }
                    }}
                  />
                  {subtaskComposerError ? (
                    <p className="field-error subtask-inline-error" role="alert">
                      {subtaskComposerError}
                    </p>
                  ) : null}
                  <div className="subtask-inline-actions">
                    <button
                      type="submit"
                      className="primary small"
                      disabled={subtaskComposerSubmitting}
                    >
                      {subtaskComposerSubmitting ? "Создание…" : "Добавить"}
                    </button>
                    <button
                      type="button"
                      className="ghost small"
                      disabled={subtaskComposerSubmitting}
                      onClick={() => cancelSubtaskComposer(hasSubtasks)}
                    >
                      Отмена
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  className="subtask-add-trigger"
                  onClick={(event) => {
                    event.stopPropagation();
                    openSubtaskComposer(task.id, event.currentTarget);
                  }}
                >
                  <NavIcon name="plus" size={14} />
                  <span>Создать подзадачу</span>
                </button>
              )
            ) : null}
          </div>
        ) : null}
      </article>
    );
  };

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
      <input
        ref={coverFileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="sr-only"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(event) => void handleCoverFileChange(event)}
      />
      {completeError ? (
        <div className="banner error" role="alert">
          <span>{completeError}</span>
          <button type="button" className="ghost small" onClick={() => setCompleteError(null)}>
            Понятно
          </button>
        </div>
      ) : null}
      {selectionMode && bulkCapabilities ? (
        <div
          className="bulk-actions-bar"
          role="region"
          aria-label="Массовые действия"
          data-bulk-selection-ui="true"
        >
          <span className="bulk-actions-count">Выбрано: {bulkCapabilities.selectedCount}</span>
          {bulkCapabilities.editDisabledReason ? (
            <span className="bulk-actions-hint muted small">
              {bulkCapabilities.editDisabledReason}
            </span>
          ) : null}
          <div className="bulk-actions-buttons">
            <button
              type="button"
              className="ghost small"
              disabled={bulkBusy || !bulkCapabilities.canComplete}
              title={bulkCapabilities.editDisabledReason ?? undefined}
              onClick={handleBulkComplete}
            >
              <NavIcon name="check" size={15} />
              <span>Завершить</span>
            </button>
            <div className="bulk-menu-wrap">
              <button
                type="button"
                className="ghost small"
                aria-haspopup="menu"
                aria-expanded={bulkMenu === "move"}
                disabled={bulkBusy || bulkCapabilities.moveTargets.length === 0}
                title={bulkCapabilities.moveDisabledReason ?? undefined}
                onClick={() => setBulkMenu((current) => (current === "move" ? null : "move"))}
              >
                <NavIcon name="arrow-right" size={15} />
                <span>Переместить</span>
              </button>
              {bulkMenu === "move" ? (
                <div className="bulk-popover" role="menu" aria-label="Массовое перемещение">
                  {bulkCapabilities.moveTargets.map((option) => (
                    <button
                      key={option.key}
                      type="button"
                      role="menuitem"
                      className="card-menu-item"
                      disabled={bulkBusy}
                      onClick={() => handleBulkMove(option.group)}
                    >
                      <span>{option.label}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              className="ghost small"
              disabled={bulkBusy || !bulkCapabilities.canArchive}
              title={bulkCapabilities.editDisabledReason ?? undefined}
              onClick={handleBulkArchive}
            >
              <NavIcon name="archive" size={15} />
              <span>В архив</span>
            </button>
            <div className="bulk-menu-wrap">
              <button
                type="button"
                className="ghost small"
                aria-haspopup="menu"
                aria-expanded={bulkMenu === "color"}
                disabled={bulkBusy || !bulkCapabilities.canColor}
                title={bulkCapabilities.editDisabledReason ?? undefined}
                onClick={() => setBulkMenu((current) => (current === "color" ? null : "color"))}
              >
                <NavIcon name="palette" size={15} />
                <span>Цвет</span>
              </button>
              {bulkMenu === "color" ? (
                <div
                  className="bulk-popover bulk-color-popover"
                  role="group"
                  aria-label="Массовый цвет"
                >
                  <button
                    type="button"
                    className="column-color-clear"
                    disabled={bulkBusy}
                    onClick={() => handleBulkSetColor(null)}
                  >
                    Без цвета
                  </button>
                  {COLUMN_COLOR_PRESETS.map((preset) => (
                    <button
                      key={preset.value}
                      type="button"
                      className="column-color-swatch"
                      data-surface-swatch={resolveSurfaceTone(preset.value) ?? undefined}
                      style={{ background: resolveColorPresetSwatch(preset) }}
                      aria-label={`Цвет: ${preset.label}`}
                      title={preset.label}
                      disabled={bulkBusy}
                      onClick={() => handleBulkSetColor(preset.value)}
                    />
                  ))}
                </div>
              ) : null}
            </div>
            <button
              ref={bulkDeleteTriggerRef}
              type="button"
              className="danger small"
              disabled={bulkBusy || !bulkCapabilities.canDelete}
              title={bulkCapabilities.editDisabledReason ?? undefined}
              onClick={() => {
                setBulkMenu(null);
                setBulkDeleteOpen(true);
              }}
            >
              <NavIcon name="trash" size={15} />
              <span>Удалить</span>
            </button>
            <button
              type="button"
              className="ghost small"
              disabled={bulkBusy}
              onClick={exitSelectionMode}
            >
              Отмена
            </button>
          </div>
          {bulkError ? (
            <p className="field-error bulk-actions-error" role="alert">
              {bulkError}
            </p>
          ) : null}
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
            const showColumnArchive =
              archiveEnabled &&
              groupBy === "status" &&
              group.isDone &&
              (loadArchivedTasks !== undefined || onArchiveDoneTasks !== undefined);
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
            const resolvedColumnAppearance = resolveSurfaceAppearance(
              ownColumnColor,
              defaultColumnColor,
            );
            const colorStyle = resolvedColumnAppearance.tint
              ? ({ "--column-tint": resolvedColumnAppearance.tint } as CSSProperties)
              : undefined;
            const sortPreference = resolveColumnSortPreference(
              columnPreferences,
              group.key,
              sortProjectIds,
            );
            const sortedTasks = sortColumnTasks(group.tasks, sortPreference);
            const topLevelTasks = sortedTasks.filter(
              (task) => !hierarchy.nestedTaskIds.has(task.id),
            );
            const unfilteredGroup = unfilteredGroups?.find(
              (item) => item.key === group.key || item.id === group.id,
            );
            const archiveRootTasks = filterActiveRootTasks(
              unfilteredGroup ? unfilteredGroup.tasks : topLevelTasks,
            );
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
                  data-column-surface={resolvedColumnAppearance.surface ?? undefined}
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
                      data-surface-dot={
                        resolvedColumnAppearance.tint
                          ? undefined
                          : (resolvedColumnAppearance.surface ?? undefined)
                      }
                      style={{ background: resolvedColumnAppearance.tint ?? undefined }}
                      aria-hidden="true"
                    />
                    <span className="collapsed-column-title">{groupTitle}</span>
                    <span className="count">{topLevelTasks.length}</span>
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
                data-column-surface={resolvedColumnAppearance.surface ?? undefined}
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
                    data-surface-dot={
                      resolvedColumnAppearance.tint
                        ? undefined
                        : (resolvedColumnAppearance.surface ?? undefined)
                    }
                    style={{ background: resolvedColumnAppearance.tint ?? undefined }}
                    aria-hidden="true"
                  />
                  <h3>{groupTitle}</h3>
                  <span className="count">{topLevelTasks.length}</span>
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
                                      data-surface-swatch={
                                        resolveSurfaceTone(preset.value) ?? undefined
                                      }
                                      style={{ background: resolveColorPresetSwatch(preset) }}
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
                              color: column.color,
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
                                summaryHiddenItems,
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
                {showColumnArchive ? (
                  <ArchiveSection
                    columnKey={group.key}
                    columnTitle={groupTitle}
                    activeRootCount={archiveRootTasks.length}
                    canHide={
                      onArchiveDoneTasks !== undefined &&
                      archiveRootTasks.some((task) => canEditTask(task))
                    }
                    loadArchive={(query, signal) =>
                      loadArchivedTasks
                        ? loadArchivedTasks(group, query, signal)
                        : Promise.resolve({ tasks: [], total: 0 })
                    }
                    onHideCompleted={
                      onArchiveDoneTasks ? () => onArchiveDoneTasks(group) : undefined
                    }
                    onOpenTask={onOpenTask}
                    onRestore={
                      onArchiveTask
                        ? (task) => onArchiveTask(task)
                        : () => "Восстановление из архива недоступно."
                    }
                    canRestore={(task) => onArchiveTask !== undefined && canEditTask(task)}
                    projectForTask={(task) => cardProjectById.get(task.projectId)}
                  />
                ) : null}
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
                  {topLevelTasks.map((task) => renderTaskCard(task, group, 0))}
                  {topLevelTasks.length === 0 ? <p className="column-empty">Нет задач</p> : null}
                </div>
              </section>
            );
          })}
          {renderAddColumn()}
        </div>
      </div>

      {toastNotice ? (
        <div className={`board-toast ${toastNotice.kind}`} role="status" aria-live="polite">
          {toastNotice.message}
        </div>
      ) : null}

      {templateDialogDraft ? (
        <SubtaskTemplateDialog
          initialDraft={templateDialogDraft}
          restoreFocusElement={cardMenuTriggerRef.current}
          onSave={(created) => {
            setSubtaskTemplates(readSubtaskTemplates());
            showToast(`Шаблон «${created.title}» сохранён`, "success");
          }}
          onClose={() => setTemplateDialogDraft(null)}
        />
      ) : null}

      {bulkDeleteOpen && bulkCapabilities ? (
        <BulkDeleteTasksDialog
          count={bulkCapabilities.selectedCount}
          hard={bulkCapabilities.allManageBoard}
          busy={bulkBusy}
          restoreFocusElement={bulkDeleteTriggerRef.current}
          onConfirm={async () => {
            setBulkBusy(true);
            try {
              await handleBulkDeleteConfirm();
            } finally {
              setBulkBusy(false);
            }
          }}
          onClose={() => setBulkDeleteOpen(false)}
        />
      ) : null}

      {mirrorTaskTarget && onCreateMirror ? (
        <MirrorTaskDialog
          task={mirrorTaskTarget}
          projects={mirrorProjects}
          columnsByProject={mirrorColumnsByProject ?? columnsByProject}
          busy={mirrorBusy}
          restoreFocusElement={cardMenuTriggerRef.current}
          onSubmit={async ({ projectId, columnId }) => {
            setMirrorBusy(true);
            try {
              const error = await Promise.resolve(
                onCreateMirror(mirrorTaskTarget, projectId, columnId),
              );
              if (typeof error === "string" && error.length > 0) {
                throw new Error(error);
              }
            } finally {
              setMirrorBusy(false);
            }
          }}
          onClose={() => setMirrorTaskTarget(null)}
        />
      ) : null}

      {renameTaskTarget && onRenameTask ? (
        <RenameTaskDialog
          task={renameTaskTarget}
          restoreFocusElement={cardMenuTriggerRef.current}
          busy={taskDialogBusy}
          onSubmit={async (title) => {
            setTaskDialogBusy(true);
            try {
              await onRenameTask(renameTaskTarget, title);
            } finally {
              setTaskDialogBusy(false);
            }
          }}
          onClose={() => setRenameTaskTarget(null)}
        />
      ) : null}

      {deleteTaskTarget && onDeleteTask ? (
        <DeleteTaskDialog
          task={deleteTaskTarget.task}
          hard={deleteTaskTarget.hard}
          restoreFocusElement={cardMenuTriggerRef.current}
          busy={taskDialogBusy}
          onConfirm={async () => {
            setTaskDialogBusy(true);
            try {
              await onDeleteTask(deleteTaskTarget.task, deleteTaskTarget.hard);
            } finally {
              setTaskDialogBusy(false);
            }
          }}
          onClose={() => setDeleteTaskTarget(null)}
        />
      ) : null}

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
