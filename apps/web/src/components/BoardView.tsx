import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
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
import {
  COLUMN_COLOR_PRESETS,
  canMoveColumn,
  reorderColumnIds,
  reorderColumnIdsByTarget,
  sortColumnsByPosition,
  validateColumnNameDraft,
  type ColumnDirection,
} from "../lib/columns";
import { errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { buildCardFieldChips, splitCardFieldChips } from "../lib/fields";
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
import { FieldChips } from "./FieldChips";
import { NavIcon } from "./NavIcons";

export interface BoardViewProjectOption {
  readonly id: string;
  readonly name: string;
  readonly color?: string | null;
}

interface BoardViewProps {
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
  onCreateTask?: (group: BoardGroupDto, title: string, projectId?: string) => Promise<void>;
  onOpenFullCreate?: (group: BoardGroupDto, draftTitle: string) => void;
  onOpenTask: (taskId: string) => void;
  onMove: (task: TaskDto, source: BoardGroupDto, target: BoardGroupDto) => void;
}

interface DragState {
  task: TaskDto;
  sourceKey: string;
}

const COLUMN_DRAG_MIME = "application/x-kanset-column-id";

export function BoardView({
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
  resolveMoveRequest,
  onMoveBlocked,
  openComposerRequest = null,
  onCreateColumn,
  onUpdateColumn,
  onDeleteColumn,
  onReorderColumns,
  onSetGroupCollapsed,
  onHideGroup,
  onCreateTask,
  onOpenFullCreate,
  onOpenTask,
  onMove,
}: BoardViewProps) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const [dragColumnId, setDragColumnId] = useState<string | null>(null);
  const [columnDropTargetId, setColumnDropTargetId] = useState<string | null>(null);
  const [openMenuColumnId, setOpenMenuColumnId] = useState<string | null>(null);
  const [colorPickerColumnId, setColorPickerColumnId] = useState<string | null>(null);
  const [openSummaryMenuKey, setOpenSummaryMenuKey] = useState<string | null>(null);
  const [addingColumn, setAddingColumn] = useState(false);
  const [newColumnName, setNewColumnName] = useState("");
  const [newColumnError, setNewColumnError] = useState<string | null>(null);
  const [composerGroupKey, setComposerGroupKey] = useState<string | null>(null);
  const [composerProjectId, setComposerProjectId] = useState<string | null>(null);
  const [composerTitle, setComposerTitle] = useState("");
  const [composerSubmitting, setComposerSubmitting] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [quickMoveTaskId, setQuickMoveTaskId] = useState<string | null>(null);
  const [quickMoveIndex, setQuickMoveIndex] = useState(0);
  const [renameTarget, setRenameTarget] = useState<ColumnDto | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    column: ColumnDto;
    visibleTaskCount: number;
  } | null>(null);
  const openMenuRef = useRef<HTMLDivElement | null>(null);
  const summaryMenuRef = useRef<HTMLDivElement | null>(null);
  const quickMoveMenuRef = useRef<HTMLDivElement | null>(null);
  const quickMoveTriggerRef = useRef<HTMLButtonElement | null>(null);
  const newColumnInputRef = useRef<HTMLInputElement | null>(null);
  const composerInputRef = useRef<HTMLInputElement | null>(null);
  const handledComposerRequestNonceRef = useRef<number | null>(null);

  const memberNames = new Map(members.map((member) => [member.userId, member.displayName]));
  const cardProjectById = new Map((cardProjects ?? []).map((project) => [project.id, project]));
  const nameFor = (id: string): string => memberNames.get(id) ?? "Неизвестный участник";
  const fieldGrouping = isCustomFieldGroupField(groupBy);
  const manageColumnsEnabled =
    canManageColumns &&
    groupBy === "status" &&
    onCreateColumn !== undefined &&
    onUpdateColumn !== undefined &&
    onDeleteColumn !== undefined &&
    onReorderColumns !== undefined;

  const orderedColumns = useMemo(() => sortColumnsByPosition(columns), [columns]);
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
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (openMenuRef.current && !openMenuRef.current.contains(event.target as Node | null)) {
        setOpenMenuColumnId(null);
        setColorPickerColumnId(null);
      }
    };
    const unregisterEscape = registerEscapeLayer(() => {
      setOpenMenuColumnId(null);
      setColorPickerColumnId(null);
    }, ESCAPE_LAYER_PRIORITY.modal + 5);
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      unregisterEscape();
    };
  }, [openMenuColumnId, manageColumnsEnabled, columnById]);

  useEffect(() => {
    if (!openSummaryMenuKey) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (summaryMenuRef.current && !summaryMenuRef.current.contains(event.target as Node | null)) {
        setOpenSummaryMenuKey(null);
      }
    };
    const unregisterEscape = registerEscapeLayer(() => {
      setOpenSummaryMenuKey(null);
    }, ESCAPE_LAYER_PRIORITY.modal + 5);
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      unregisterEscape();
    };
  }, [openSummaryMenuKey]);

  const closeQuickMove = (restoreFocus = false) => {
    setQuickMoveTaskId(null);
    setQuickMoveIndex(0);
    if (restoreFocus) {
      quickMoveTriggerRef.current?.focus();
    }
  };

  useEffect(() => {
    if (quickMoveTaskId === null) {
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
      setQuickMoveTaskId(null);
      setQuickMoveIndex(0);
    };
    const unregisterEscape = registerEscapeLayer(() => {
      setQuickMoveTaskId(null);
      setQuickMoveIndex(0);
      quickMoveTriggerRef.current?.focus();
    }, ESCAPE_LAYER_PRIORITY.modal + 6);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      unregisterEscape();
    };
  }, [quickMoveTaskId]);

  useEffect(() => {
    if (quickMoveTaskId === null) {
      return;
    }
    const items =
      quickMoveMenuRef.current?.querySelectorAll<HTMLButtonElement>("[data-quick-move-item]");
    if (!items || items.length === 0) {
      return;
    }
    const active = items[Math.min(quickMoveIndex, items.length - 1)];
    active?.focus();
  }, [quickMoveTaskId, quickMoveIndex]);

  useEffect(() => {
    if (addingColumn) {
      newColumnInputRef.current?.focus();
    }
  }, [addingColumn]);

  useEffect(() => {
    if (composerGroupKey !== null) {
      composerInputRef.current?.focus();
    }
  }, [composerGroupKey]);

  useEffect(() => {
    if (
      !openComposerRequest ||
      handledComposerRequestNonceRef.current === openComposerRequest.nonce ||
      !canCreateTasks ||
      !onCreateTask ||
      !groups.some((group) => group.key === openComposerRequest.groupKey)
    ) {
      return;
    }
    handledComposerRequestNonceRef.current = openComposerRequest.nonce;
    closeMenu();
    setComposerTitle("");
    setComposerError(null);
    setComposerProjectId(projectOptions?.[0]?.id ?? null);
    setComposerGroupKey(openComposerRequest.groupKey);
  }, [openComposerRequest, groups, canCreateTasks, onCreateTask, projectOptions]);

  useEffect(() => {
    setComposerGroupKey(null);
    setComposerProjectId(null);
    setComposerTitle("");
    setComposerError(null);
    setQuickMoveTaskId(null);
    setQuickMoveIndex(0);
  }, [groupBy]);

  const closeComposer = () => {
    setComposerGroupKey(null);
    setComposerProjectId(null);
    setComposerTitle("");
    setComposerError(null);
  };

  const openComposer = (groupKey: string) => {
    closeMenu();
    setComposerTitle("");
    setComposerError(null);
    setComposerProjectId(projectOptions?.[0]?.id ?? null);
    setComposerGroupKey(groupKey);
  };

  const handleCreateTaskSubmit = async (event: FormEvent, group: BoardGroupDto) => {
    event.preventDefault();
    if (!onCreateTask || composerSubmitting) {
      return;
    }
    const trimmed = composerTitle.trim();
    if (!trimmed) {
      setComposerError("Укажите название задачи.");
      return;
    }
    setComposerSubmitting(true);
    setComposerError(null);
    try {
      await onCreateTask(group, trimmed, composerProjectId ?? undefined);
      closeComposer();
    } catch (caught) {
      setComposerError(errorMessage(caught));
    } finally {
      setComposerSubmitting(false);
    }
  };

  const canEditTask = (task: TaskDto): boolean =>
    movingTaskId === null &&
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
  };

  const handleQuickMoveKeyDown = (
    event: ReactKeyboardEvent<HTMLDivElement>,
    task: TaskDto,
    source: BoardGroupDto,
    targets: readonly QuickMoveTarget<BoardGroupDto>[],
  ) => {
    if (event.key === "Tab") {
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
        closeQuickMove();
        onMove(task, source, target.group);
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
              onKeyDown={(event) => {
                if (event.key === "Escape" && !columnBusy) {
                  event.stopPropagation();
                  setAddingColumn(false);
                  setNewColumnName("");
                  setNewColumnError(null);
                }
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
                onClick={() => {
                  setAddingColumn(false);
                  setNewColumnName("");
                  setNewColumnError(null);
                }}
              >
                Отмена
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            className="ghost board-add-column-trigger"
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
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
              <path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5Z" fill="currentColor" />
            </svg>
          </button>
        )}
      </div>
    );
  };

  if (groups.length === 0) {
    return (
      <div className="board-empty state-card">
        <p>Нет колонок для отображения. Включите скрытые колонки или смените группировку.</p>
        {renderAddColumn()}
      </div>
    );
  }

  return (
    <>
      <div className={`board-scroll ${fieldGrouping ? "field-grouping-board" : ""}`.trim()}>
        <div className="board">
          {groups.map((group) => {
            const managedColumn =
              manageColumnsEnabled && group.kind === "column"
                ? columnById.get(group.id)
                : undefined;
            const dragSourceGroup = drag
              ? groups.find((item) => item.key === drag.sourceKey)
              : undefined;
            const isCollapsed = group.kind === "column" && group.hidden;
            const canDropTask =
              drag && dragSourceGroup && canEditTask(drag.task) && !isCollapsed
                ? resolveMove(drag.task, dragSourceGroup, group) !== null
                : false;
            const canDropColumn =
              dragColumnId !== null &&
              managedColumn !== undefined &&
              !columnBusy &&
              dragColumnId !== managedColumn.id;
            const isDropTarget = dropTargetKey === group.key && canDropTask;
            const isColumnDropTarget = columnDropTargetId === group.id && canDropColumn;
            const columnClass = [
              "board-column",
              isDropTarget ? "drop-target" : "",
              isColumnDropTarget ? "column-drop-target" : "",
              isCollapsed ? "column-hidden column-collapsed" : "",
            ]
              .filter(Boolean)
              .join(" ");
            const groupTitle = localizeBoardGroupTitle(group, groupBy, members);
            const menuOpen = managedColumn !== undefined && openMenuColumnId === managedColumn.id;
            const colorPickerOpen =
              managedColumn !== undefined && colorPickerColumnId === managedColumn.id;
            const summaryMenuAvailable =
              managedColumn === undefined &&
              group.kind === "column" &&
              (onSetGroupCollapsed !== undefined || onHideGroup !== undefined);
            const summaryMenuOpen = summaryMenuAvailable && openSummaryMenuKey === group.key;
            const canMoveLeft = managedColumn
              ? canMoveColumn(orderedColumns, managedColumn.id, "left")
              : false;
            const canMoveRight = managedColumn
              ? canMoveColumn(orderedColumns, managedColumn.id, "right")
              : false;
            const setGroupCollapsed = (collapsed: boolean) => {
              if (managedColumn && onUpdateColumn) {
                void onUpdateColumn(managedColumn.id, { hidden: collapsed }).catch(() => {
                  // error is reported by the parent workspace banner
                });
                return;
              }
              onSetGroupCollapsed?.(group, collapsed);
            };
            if (isCollapsed) {
              return (
                <section
                  key={group.key}
                  className={columnClass}
                  aria-label={`Свёрнутая колонка ${groupTitle}`}
                  data-group-key={group.key}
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
                      style={{ background: group.color ?? undefined }}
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
                onDragOver={(event) => {
                  if (canDropColumn) {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    setColumnDropTargetId(group.id);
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
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                    if (dropTargetKey === group.key) {
                      setDropTargetKey(null);
                    }
                    if (columnDropTargetId === group.id) {
                      setColumnDropTargetId(null);
                    }
                  }
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  setDropTargetKey(null);
                  setColumnDropTargetId(null);
                  const droppedColumnId =
                    dragColumnId ?? event.dataTransfer.getData(COLUMN_DRAG_MIME);
                  if (droppedColumnId) {
                    setDragColumnId(null);
                    if (managedColumn && onReorderColumns && !columnBusy) {
                      const nextIds = reorderColumnIdsByTarget(
                        orderedColumns,
                        droppedColumnId,
                        managedColumn.id,
                      );
                      if (nextIds) {
                        void onReorderColumns(nextIds).catch(() => {
                          // error is reported by the parent workspace banner
                        });
                      }
                    }
                    return;
                  }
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
                <header className="column-header">
                  {managedColumn ? (
                    <button
                      type="button"
                      className="column-drag-handle"
                      draggable={!columnBusy}
                      aria-label={`Перетащить колонку ${managedColumn.name}`}
                      title="Перетащить колонку"
                      onDragStart={(event) => {
                        event.stopPropagation();
                        if (columnBusy) {
                          event.preventDefault();
                          return;
                        }
                        closeMenu();
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData(COLUMN_DRAG_MIME, managedColumn.id);
                        setDragColumnId(managedColumn.id);
                      }}
                      onDragEnd={() => {
                        setDragColumnId(null);
                        setColumnDropTargetId(null);
                      }}
                    >
                      ⋮⋮
                    </button>
                  ) : null}
                  <span
                    className="column-color"
                    style={{ background: group.color ?? undefined }}
                    aria-hidden="true"
                  />
                  <h3>{groupTitle}</h3>
                  <span className="count">{group.tasks.length}</span>
                  {group.isDone ? <span className="chip done">готовая</span> : null}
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
                        onClick={() => {
                          if (menuOpen) {
                            closeMenu();
                          } else {
                            setOpenMenuColumnId(managedColumn.id);
                            setColorPickerColumnId(null);
                          }
                        }}
                      >
                        ⋯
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
                          <button
                            type="button"
                            role="menuitem"
                            className="column-menu-item"
                            disabled={columnBusy}
                            aria-expanded={colorPickerOpen}
                            onClick={() =>
                              setColorPickerColumnId((current) =>
                                current === managedColumn.id ? null : managedColumn.id,
                              )
                            }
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
                                  onClick={() => {
                                    closeMenu();
                                    void onUpdateColumn?.(managedColumn.id, {
                                      color: preset.value,
                                    }).catch(() => {
                                      // error is reported by the parent workspace banner
                                    });
                                  }}
                                />
                              ))}
                              <button
                                type="button"
                                className="column-color-clear"
                                disabled={columnBusy}
                                title="Сбросить цвет"
                                onClick={() => {
                                  closeMenu();
                                  void onUpdateColumn?.(managedColumn.id, { color: null }).catch(
                                    () => {
                                      // error is reported by the parent workspace banner
                                    },
                                  );
                                }}
                              >
                                Без
                              </button>
                            </div>
                          ) : null}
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
                        onClick={() => {
                          closeMenu();
                          setOpenSummaryMenuKey((current) =>
                            current === group.key ? null : group.key,
                          );
                        }}
                      >
                        ⋯
                      </button>
                      {summaryMenuOpen ? (
                        <div className="column-menu" role="menu">
                          {onSetGroupCollapsed ? (
                            <button
                              type="button"
                              role="menuitem"
                              className="column-menu-item"
                              onClick={() => {
                                setOpenSummaryMenuKey(null);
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
                                onHideGroup(group);
                              }}
                            >
                              Скрыть
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </header>
                <div className="column-cards">
                  {group.tasks.map((task) => {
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
                    const quickMoveOpen =
                      canEdit && moveTargets.length > 0 && quickMoveTaskId === task.id;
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
                    const chipLimits = cardChipLimits(
                      Boolean(task.dueDate),
                      task.assignees.length > 0,
                      task.tags.length,
                    );
                    const cardFieldChips = splitCardFieldChips(fieldChips, chipLimits.fields);
                    const cardProject = cardProjectById.get(task.projectId);
                    const cardClass = [
                      "task-card",
                      movingTaskId === task.id ? "moving" : "",
                      fieldGrouping ? "field-grouping" : "",
                    ]
                      .filter(Boolean)
                      .join(" ");
                    return (
                      <article
                        key={task.id}
                        className={cardClass}
                        draggable={canEdit}
                        onDragStart={(event) => {
                          if (!canEdit) {
                            event.preventDefault();
                            return;
                          }
                          event.dataTransfer.effectAllowed = "move";
                          event.dataTransfer.setData("text/plain", task.id);
                          closeQuickMove();
                          setDrag({ task, sourceKey: group.key });
                        }}
                        onDragEnd={() => {
                          setDrag(null);
                          setDropTargetKey(null);
                        }}
                      >
                        <button
                          type="button"
                          className="card-title"
                          title={task.title}
                          onClick={() => onOpenTask(task.id)}
                        >
                          {task.title}
                        </button>
                        <div className="card-top">
                          <span className="human-id">{task.humanId}</span>
                          {cardProject ? (
                            <span
                              className="chip project-chip"
                              title={`Проект: ${cardProject.name}`}
                            >
                              <span
                                className="project-dot"
                                style={{ background: cardProject.color ?? undefined }}
                                aria-hidden="true"
                              />
                              <span>{cardProject.name}</span>
                            </span>
                          ) : null}
                          {task.priority !== "none" ? (
                            <span
                              className={`chip priority-chip priority-${task.priority}`}
                              title={priorityLabel}
                              aria-label={priorityLabel}
                              role="img"
                            >
                              <svg
                                viewBox="0 0 24 24"
                                width="12"
                                height="12"
                                aria-hidden="true"
                                focusable="false"
                              >
                                <path d="M5 3h2v18H5V3Zm3 1h9l-2 4 2 4H8V4Z" fill="currentColor" />
                              </svg>
                            </span>
                          ) : null}
                          {task.completedAt ? (
                            <span
                              className="chip status-chip done"
                              title="Выполнено"
                              aria-label="Выполнено"
                              role="img"
                            >
                              <svg
                                viewBox="0 0 24 24"
                                width="12"
                                height="12"
                                aria-hidden="true"
                                focusable="false"
                              >
                                <path
                                  d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2Z"
                                  fill="currentColor"
                                />
                              </svg>
                            </span>
                          ) : null}
                          {task.archivedAt ? (
                            <span
                              className="chip status-chip archived"
                              title="В архиве"
                              aria-label="В архиве"
                              role="img"
                            >
                              <svg
                                viewBox="0 0 24 24"
                                width="12"
                                height="12"
                                aria-hidden="true"
                                focusable="false"
                              >
                                <path
                                  d="M4 4h16v4H4V4Zm1 6h14v10H5V10Zm4 2v2h6v-2H9Z"
                                  fill="currentColor"
                                />
                              </svg>
                            </span>
                          ) : null}
                          {canEdit && moveTargets.length > 0 ? (
                            <div
                              className="quick-move"
                              ref={quickMoveOpen ? quickMoveMenuRef : undefined}
                            >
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
                                  quickMoveTriggerRef.current = event.currentTarget;
                                  setQuickMoveIndex(0);
                                  setQuickMoveTaskId(task.id);
                                }}
                              >
                                <svg
                                  viewBox="0 0 24 24"
                                  width="16"
                                  height="16"
                                  aria-hidden="true"
                                  focusable="false"
                                >
                                  <path
                                    d="M4 11h13.17l-4.58-4.59L14 5l7 7-7 7-1.41-1.41L17.17 13H4v-2Z"
                                    fill="currentColor"
                                  />
                                </svg>
                              </button>
                              {quickMoveOpen ? (
                                <div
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
                                  ) : null}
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
                                        onClick={() => {
                                          closeQuickMove();
                                          onMove(task, group, option.group);
                                        }}
                                      >
                                        {option.label}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                        {task.dueDate ||
                        task.assignees.length > 0 ||
                        task.tags.length > 0 ||
                        fieldChips.length > 0 ? (
                          <div className="card-meta">
                            {dueText && dueLabel ? (
                              <span
                                className={`chip due ${dueOverdue ? "due-overdue" : ""}`.trim()}
                                title={dueLabel}
                                aria-label={dueLabel}
                              >
                                <svg
                                  className="chip-icon"
                                  viewBox="0 0 24 24"
                                  width="12"
                                  height="12"
                                  aria-hidden="true"
                                  focusable="false"
                                >
                                  <path
                                    d="M7 2h2v2h6V2h2v2h3v18H4V4h3V2Zm11 8H6v10h12V10Z"
                                    fill="currentColor"
                                  />
                                </svg>
                                <span>{dueText}</span>
                              </span>
                            ) : null}
                            {task.assignees.length > 0 ? (
                              <span className="chip assignee">
                                {task.assignees.map(nameFor).join(", ")}
                              </span>
                            ) : null}
                            {task.tags.slice(0, chipLimits.tags).map((tag) => (
                              <span
                                key={tag.id}
                                className="chip tag"
                                style={{ borderColor: tag.color ?? undefined }}
                              >
                                {tag.name}
                              </span>
                            ))}
                            <FieldChips chips={cardFieldChips.visible} />
                            {cardFieldChips.hidden.length > 0 ? (
                              <span
                                className="chip sticker-chip sticker-overflow-chip"
                                title={`Ещё стикеры: ${cardFieldChips.hidden
                                  .map((chip) =>
                                    chip.hideFieldLabel
                                      ? chip.text
                                      : `${chip.fieldLabel}: ${chip.text}`,
                                  )
                                  .join(", ")}`}
                              >
                                +{cardFieldChips.hidden.length}
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                  {group.tasks.length === 0 ? <p className="column-empty">Нет задач</p> : null}
                </div>
                {canCreateTasks && onCreateTask ? (
                  composerGroupKey === group.key ? (
                    <form
                      className="column-composer"
                      onSubmit={(event) => void handleCreateTaskSubmit(event, group)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape" && !composerSubmitting) {
                          event.stopPropagation();
                          closeComposer();
                        }
                      }}
                    >
                      {projectOptions && projectOptions.length > 0 ? (
                        <select
                          className="column-composer-project"
                          value={composerProjectId ?? ""}
                          disabled={composerSubmitting}
                          aria-label={`Проект для новой задачи в колонке ${groupTitle}`}
                          onChange={(event) => {
                            setComposerProjectId(event.target.value);
                            setComposerError(null);
                          }}
                        >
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
                          setComposerTitle(event.target.value);
                          setComposerError(null);
                        }}
                      />
                      {composerError ? (
                        <p className="field-error column-dialog-error" role="alert">
                          {composerError}
                        </p>
                      ) : null}
                      <div className="column-composer-actions">
                        <button
                          type="submit"
                          className="primary small"
                          disabled={composerSubmitting}
                        >
                          {composerSubmitting ? "Создание…" : "Добавить"}
                        </button>
                        {onOpenFullCreate ? (
                          <button
                            type="button"
                            className="icon-button column-composer-expand"
                            aria-label="Открыть полную форму задачи"
                            title="Полная форма задачи"
                            disabled={composerSubmitting}
                            onClick={() => {
                              const draftTitle = composerTitle.trim();
                              closeComposer();
                              onOpenFullCreate(group, draftTitle);
                            }}
                          >
                            <svg
                              viewBox="0 0 24 24"
                              width="15"
                              height="15"
                              aria-hidden="true"
                              focusable="false"
                            >
                              <path
                                d="M14 3h7v7h-2V6.41l-5.29 5.3-1.42-1.42L17.59 5H14V3ZM10 21H3v-7h2v3.59l5.29-5.3 1.42 1.42L6.41 19H10v2Z"
                                fill="currentColor"
                              />
                            </svg>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="icon-button column-composer-cancel"
                          aria-label="Отменить добавление задачи"
                          title="Отмена"
                          disabled={composerSubmitting}
                          onClick={closeComposer}
                        >
                          ×
                        </button>
                      </div>
                    </form>
                  ) : (
                    <button
                      type="button"
                      className="ghost column-add-task-trigger"
                      aria-label={`Добавить задачу в колонку ${groupTitle}`}
                      title="Добавить задачу"
                      onClick={() => openComposer(group.key)}
                    >
                      <svg
                        viewBox="0 0 24 24"
                        width="14"
                        height="14"
                        aria-hidden="true"
                        focusable="false"
                      >
                        <path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5Z" fill="currentColor" />
                      </svg>
                      <span>Добавить задачу</span>
                    </button>
                  )
                ) : null}
              </section>
            );
          })}
          {renderAddColumn()}
        </div>
      </div>

      {renameTarget && onUpdateColumn ? (
        <RenameColumnDialog
          column={renameTarget}
          busy={columnBusy}
          onSubmit={(name) => onUpdateColumn(renameTarget.id, { name })}
          onClose={() => setRenameTarget(null)}
        />
      ) : null}

      {deleteTarget && onDeleteColumn ? (
        <DeleteColumnDialog
          column={deleteTarget.column}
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
