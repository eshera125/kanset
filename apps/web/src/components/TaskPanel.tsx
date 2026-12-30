import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  PLACE_ADDRESS_MAX_LENGTH,
  TASK_PRIORITIES,
  type ActivityEventDto,
  type ChecklistDto,
  type ColumnDto,
  type CommentDto,
  type FieldDefinitionDto,
  type GeocodeResultDto,
  type MapsConfigDto,
  type NoteDto,
  type NoteLinkDto,
  type PlaceDto,
  type ProjectDto,
  type ProjectFieldSettingDto,
  type ProjectPermissionsDto,
  type TagDto,
  type TaskDto,
  type TaskPriority,
  type UpdateTaskRequest,
  type WorkspaceMemberDto,
} from "@kanset/shared";
import { api } from "../api";
import { resolveSurfaceTone } from "../lib/appearance";
import {
  COLUMN_COLOR_PRESETS,
  resolveColorPresetSwatch,
  resolveColumnForTaskDraft,
} from "../lib/columns";
import { describeApiError, errorMessage } from "../lib/errors";
import { lockScroll } from "./BottomSheet";
import { ESCAPE_LAYER_PRIORITY, registerBackLayer } from "../lib/escape-stack";
import {
  buildFieldChips,
  buildFieldEditorDrafts,
  canManageWorkspaceFields,
  fieldEditorValue,
  parseFieldEditorValue,
  resolveFieldLabel,
  toggleMultiSelectValue,
  type FieldEditorValue,
} from "../lib/fields";
import { attachFocusTrap } from "../lib/focus-trap";
import {
  activityLabel,
  formatDateTime,
  formatDueDate,
  formatDueTime,
  isDueDateOverdue,
  summarizeActivityChanges,
  taskDocumentTitle,
  type ActivityLookup,
} from "../lib/format";
import { formatBacklinkTarget, groupBacklinks } from "../lib/notes";
import {
  applyGeocodeResultToTaskLocationDraft,
  buildPlacesQuery,
  buildTaskLocationPayload,
  fetchAllPaginatedPlaces,
  formatCoordinateValue,
  formatCoordinates,
  parseCoordinatesInput,
  placeSummary,
  taskLocationDraftFromTask,
  type Coordinates,
} from "../lib/places";
import {
  DEFAULT_ACTIVITY_LIMIT,
  TASK_AUTOSAVE_DEBOUNCE_MS,
  buildChangedTaskColorPayload,
  decideTaskCloseAction,
  getDirtyCustomFields,
  getDirtyTaskFields,
  getTaskSaveStatusLabel,
  getVisibleActivity,
  reconcileSavedTaskColor,
  shouldScheduleTaskAutosave,
  validateTaskDraft,
  type TaskDraftState,
  type TaskSaveStatus,
} from "../lib/task-panel";
import { buildPaginationParams, fetchAllPaginatedTasks } from "../lib/query";
import { PRIORITY_LABELS, collectDescendantIds, resolveTaskFlags } from "../lib/view-utils";
import { validateWallpaperFile } from "../lib/wallpapers";
import { FieldChips } from "./FieldChips";
import { MultiSelectPicker } from "./MultiSelectPicker";
import { NavIcon } from "./NavIcons";
import { PlaceLocationPicker } from "./PlaceLocationPicker";
import { StickerQuickModal } from "./StickerQuickModal";
import { TaskChecklistsSection, TaskSubtasksSection } from "./TaskPanelSections";

export interface TaskPanelGuardHandle {
  readonly requestLeave: (afterLeave: () => void, onCancel?: () => void) => void;
}

interface TaskPanelProps {
  taskId: string;
  userId: string;
  columnsVersion?: number;
  guardRef?: RefObject<TaskPanelGuardHandle | null>;
  onClose: () => void;
  onChanged: () => void;
  onOpenTask: (taskId: string) => void;
  onOpenNote?: (noteId: string) => void;
}

type TaskDraft = TaskDraftState;

interface TaskPanelSectionsState {
  location: boolean;
  fields: boolean;
  relations: boolean;
  checklists: boolean;
  comments: boolean;
  history: boolean;
}

const UNAVAILABLE_USER_LABEL = "Недоступный пользователь";

const DEFAULT_OPEN_SECTIONS: TaskPanelSectionsState = {
  location: false,
  fields: true,
  relations: false,
  checklists: false,
  comments: true,
  history: false,
};

const createEmptyDraft = (): TaskDraft => ({
  title: "",
  description: "",
  priority: "none",
  color: null,
  dueDate: "",
  dueTime: "",
  columnId: "",
  assignees: [],
  responsible: "",
  tagIds: [],
  parentId: "",
  placeId: "",
  address: "",
  latitude: "",
  longitude: "",
});

const toDraft = (task: TaskDto): TaskDraft => ({
  title: task.title,
  description: task.description,
  priority: task.priority,
  color: task.color,
  dueDate: task.dueDate ? task.dueDate.slice(0, 10) : "",
  dueTime: formatDueTime(task.dueTime),
  columnId: task.columnId,
  assignees: task.assignees,
  responsible: task.responsible ?? "",
  tagIds: task.tagIds,
  parentId: task.parentId ?? "",
  ...taskLocationDraftFromTask(task),
});

export function TaskPanel({
  taskId,
  userId,
  columnsVersion = 0,
  guardRef,
  onClose,
  onChanged,
  onOpenTask,
  onOpenNote,
}: TaskPanelProps) {
  const [task, setTask] = useState<TaskDto | null>(null);
  useEffect(() => {
    if (!task) {
      return;
    }
    const previousTitle = document.title;
    document.title = taskDocumentTitle(task.humanId);
    return () => {
      document.title = previousTitle;
    };
  }, [task]);
  const [draft, setDraft] = useState<TaskDraft>(createEmptyDraft);
  const [baselineDraft, setBaselineDraft] = useState<TaskDraft>(createEmptyDraft);
  const [saveStatus, setSaveStatus] = useState<TaskSaveStatus>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [dirtyGuardOpen, setDirtyGuardOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [coverBusy, setCoverBusy] = useState(false);
  const [coverFailedUrl, setCoverFailedUrl] = useState<string | null>(null);
  const coverInputRef = useRef<HTMLInputElement | null>(null);
  const [activityExpanded, setActivityExpanded] = useState(false);
  const [openSections, setOpenSections] = useState<TaskPanelSectionsState>(DEFAULT_OPEN_SECTIONS);
  const [loadLoading, setLoadLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [permissions, setPermissions] = useState<ProjectPermissionsDto | null>(null);
  const [permissionsError, setPermissionsError] = useState<string | null>(null);
  const [columns, setColumns] = useState<ColumnDto[]>([]);
  const [tags, setTags] = useState<TagDto[]>([]);
  const [members, setMembers] = useState<WorkspaceMemberDto[]>([]);
  const [places, setPlaces] = useState<PlaceDto[]>([]);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [placesLoading, setPlacesLoading] = useState(false);
  const [placesError, setPlacesError] = useState<string | null>(null);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [mapsConfig, setMapsConfig] = useState<MapsConfigDto | null>(null);
  const [mapsConfigLoading, setMapsConfigLoading] = useState(true);
  const [mapsConfigError, setMapsConfigError] = useState<string | null>(null);
  const [projectTasks, setProjectTasks] = useState<TaskDto[]>([]);
  const [comments, setComments] = useState<CommentDto[]>([]);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [fieldSettings, setFieldSettings] = useState<ProjectFieldSettingDto[]>([]);
  const [fieldValues, setFieldValues] = useState<Record<string, unknown>>({});
  const [fieldDrafts, setFieldDrafts] = useState<Record<string, FieldEditorValue>>({});
  const [fieldsLoading, setFieldsLoading] = useState(false);
  const [fieldsError, setFieldsError] = useState<string | null>(null);
  const [fieldSaving, setFieldSaving] = useState<Record<string, boolean>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string | null>>({});
  const [flushingFields, setFlushingFields] = useState(false);
  const [stickerModalOpen, setStickerModalOpen] = useState(false);
  const [activity, setActivity] = useState<ActivityEventDto[]>([]);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [noteBacklinks, setNoteBacklinks] = useState<NoteLinkDto[]>([]);
  const [backlinkNotes, setBacklinkNotes] = useState<Record<string, NoteDto>>({});
  const [metaVersion, setMetaVersion] = useState(0);
  const [commentsVersion, setCommentsVersion] = useState(0);
  const [activityVersion, setActivityVersion] = useState(0);
  const [checklistTitle, setChecklistTitle] = useState("");
  const [itemDrafts, setItemDrafts] = useState<Record<string, string>>({});
  const [subtaskTitle, setSubtaskTitle] = useState("");
  const [mobileTab, setMobileTab] = useState("properties");
  const [commentBody, setCommentBody] = useState("");
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingCommentBody, setEditingCommentBody] = useState("");
  const mountedRef = useRef(true);
  const taskIdRef = useRef(taskId);
  const panelRef = useRef<HTMLElement | null>(null);
  const dirtyDialogRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const fieldSavePromisesRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const fieldSettingsRef = useRef<ProjectFieldSettingDto[]>(fieldSettings);
  const fieldValuesRef = useRef<Record<string, unknown>>(fieldValues);
  const fieldDraftsRef = useRef<Record<string, FieldEditorValue>>(fieldDrafts);
  const fieldErrorsRef = useRef<Record<string, string | null>>(fieldErrors);
  const draftVersionRef = useRef(0);
  const draftRef = useRef<TaskDraft>(draft);
  const baselineDraftRef = useRef<TaskDraft>(baselineDraft);
  const taskRef = useRef<TaskDto | null>(task);
  const canEditRef = useRef(false);
  const saveStatusRef = useRef<TaskSaveStatus>(saveStatus);
  const autosaveTimerRef = useRef<number | null>(null);
  const saveInFlightRef = useRef<Promise<boolean> | null>(null);
  const pendingLeaveRef = useRef<(() => void) | null>(null);
  const pendingLeaveCancelRef = useRef<(() => void) | null>(null);

  draftRef.current = draft;
  baselineDraftRef.current = baselineDraft;
  taskRef.current = task;
  saveStatusRef.current = saveStatus;

  const clearAutosaveTimer = useCallback(() => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    taskIdRef.current = taskId;
    return () => {
      mountedRef.current = false;
      clearAutosaveTimer();
      const cancel = pendingLeaveCancelRef.current;
      pendingLeaveRef.current = null;
      pendingLeaveCancelRef.current = null;
      cancel?.();
    };
  }, [taskId, clearAutosaveTimer]);

  const isCurrent = (targetTaskId: string): boolean =>
    mountedRef.current && taskIdRef.current === targetTaskId;

  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const viewport = window.visualViewport;
    const panel = panelRef.current;
    if (!viewport || !panel) return;
    const fit = () => {
      if (window.innerWidth > 900 || viewport.scale !== 1) {
        panel.style.removeProperty("height");
        panel.style.removeProperty("top");
        return;
      }
      panel.style.height = `${viewport.height}px`;
      panel.style.top = `${viewport.offsetTop}px`;
      const active = document.activeElement;
      if (active && panel.contains(active) && active.matches("input, textarea, select")) {
        active.scrollIntoView({ block: "nearest" });
      }
    };
    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    window.addEventListener("resize", fit);
    return () => {
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", fit);
      window.removeEventListener("resize", fit);
      panel.style.removeProperty("height");
      panel.style.removeProperty("top");
    };
  }, []);

  const requestLeaveRef = useRef<(afterLeave: () => void, onCancel?: () => void) => void>(() => {
    onCloseRef.current();
  });

  useEffect(() => {
    const unlock = lockScroll();
    const unregister = registerBackLayer(
      () => requestLeaveRef.current(() => onCloseRef.current()),
      ESCAPE_LAYER_PRIORITY.modal,
    );
    return () => {
      unregister();
      unlock();
    };
  }, []);

  useEffect(() => {
    if (!moreMenuOpen) {
      return;
    }
    const unregisterBack = registerBackLayer(() => {
      setMoreMenuOpen(false);
      if (
        document.activeElement instanceof Node &&
        moreMenuRef.current?.contains(document.activeElement)
      ) {
        moreMenuRef.current.querySelector<HTMLButtonElement>(".task-more-trigger")?.focus();
      }
    }, ESCAPE_LAYER_PRIORITY.modal + 10);
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (moreMenuRef.current && target instanceof Node && !moreMenuRef.current.contains(target)) {
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      unregisterBack();
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [moreMenuOpen]);

  const cancelDirtyGuard = useCallback(() => {
    const cancel = pendingLeaveCancelRef.current;
    pendingLeaveRef.current = null;
    pendingLeaveCancelRef.current = null;
    setDirtyGuardOpen(false);
    cancel?.();
  }, []);

  useEffect(() => {
    const dialog = dirtyDialogRef.current;
    if (!dirtyGuardOpen || !dialog) {
      return;
    }
    const unregisterEscape = registerBackLayer(cancelDirtyGuard, ESCAPE_LAYER_PRIORITY.drawer + 10);
    const detachTrap = attachFocusTrap({
      container: dialog,
      priority: ESCAPE_LAYER_PRIORITY.drawer + 10,
      initialFocusSelector: ".dirty-guard-save",
    });
    return () => {
      unregisterEscape();
      detachTrap();
    };
  }, [dirtyGuardOpen, cancelDirtyGuard]);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) {
      return;
    }
    return attachFocusTrap({
      container: panel,
      priority: ESCAPE_LAYER_PRIORITY.modal,
      initialFocusSelector: ".task-panel-header .icon-button",
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    clearAutosaveTimer();
    setMobileTab("properties");
    draftVersionRef.current = 0;
    pendingLeaveRef.current = null;
    pendingLeaveCancelRef.current = null;
    setDirtyGuardOpen(false);
    setMoreMenuOpen(false);
    setActivityExpanded(false);
    setOpenSections(DEFAULT_OPEN_SECTIONS);
    setSaveStatus("idle");
    setSaveError(null);
    setLoadLoading(true);
    setLoadError(null);
    setTask(null);
    setDraft(createEmptyDraft());
    setBaselineDraft(createEmptyDraft());
    setPermissions(null);
    setPermissionsError(null);
    setColumns([]);
    setTags([]);
    setMembers([]);
    setPlaces([]);
    setProjects([]);
    setPlacesLoading(false);
    setPlacesError(null);
    setLocationError(null);
    setProjectTasks([]);
    setComments([]);
    setCommentsError(null);
    setActivity([]);
    setActivityError(null);
    setNoteBacklinks([]);
    setBacklinkNotes({});
    fieldSettingsRef.current = [];
    fieldValuesRef.current = {};
    fieldDraftsRef.current = {};
    fieldErrorsRef.current = {};
    fieldSavePromisesRef.current.clear();
    setFieldSettings([]);
    setFieldValues({});
    setFieldDrafts({});
    setFieldsLoading(false);
    setFieldsError(null);
    setFieldSaving({});
    setFieldErrors({});
    setFlushingFields(false);
    setStickerModalOpen(false);
    setCoverBusy(false);
    setCoverFailedUrl(null);
    setActionError(null);
    setChecklistTitle("");
    setItemDrafts({});
    setSubtaskTitle("");
    setCommentBody("");
    setEditingCommentId(null);
    api
      .getTask(taskId)
      .then((loaded) => {
        if (cancelled) {
          return;
        }
        const loadedDraft = toDraft(loaded);
        taskRef.current = loaded;
        draftRef.current = loadedDraft;
        baselineDraftRef.current = loadedDraft;
        saveStatusRef.current = "idle";
        setTask(loaded);
        setDraft(loadedDraft);
        setBaselineDraft(loadedDraft);
        setSaveStatus("idle");
        setSaveError(null);
      })
      .catch((caught) => {
        if (!cancelled) {
          setLoadError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [taskId]);

  useEffect(() => {
    let cancelled = false;
    setMapsConfigLoading(true);
    setMapsConfigError(null);
    api
      .getMapsConfig()
      .then((config) => {
        if (!cancelled) {
          setMapsConfig(config);
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setMapsConfig(null);
          setMapsConfigError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setMapsConfigLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const targetTaskId = task?.id;
    const projectId = task?.projectId;
    if (!targetTaskId || !projectId) {
      return;
    }
    let cancelled = false;
    setFieldsLoading(true);
    setFieldsError(null);
    Promise.all([api.listProjectFields(projectId), api.getTaskFieldValues(targetTaskId)])
      .then(([settings, values]) => {
        if (cancelled) {
          return;
        }
        const visibleSettings = settings.filter((setting) => setting.visible);
        const initialDrafts = buildFieldEditorDrafts(visibleSettings, values.fieldValues);
        fieldSettingsRef.current = settings;
        fieldValuesRef.current = values.fieldValues;
        fieldDraftsRef.current = initialDrafts;
        fieldErrorsRef.current = {};
        setFieldSettings(settings);
        setFieldValues(values.fieldValues);
        setFieldDrafts(initialDrafts);
        setFieldErrors({});
      })
      .catch((caught) => {
        if (!cancelled) {
          fieldSettingsRef.current = [];
          fieldValuesRef.current = {};
          fieldDraftsRef.current = {};
          setFieldsError(errorMessage(caught));
          setFieldSettings([]);
          setFieldValues({});
          setFieldDrafts({});
        }
      })
      .finally(() => {
        if (!cancelled) {
          setFieldsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [task?.id, task?.projectId]);

  useEffect(() => {
    const projectId = task?.projectId;
    if (!projectId) {
      return;
    }
    let cancelled = false;
    api
      .getPermissions(projectId)
      .then((perms) => {
        if (cancelled) {
          return;
        }
        setPermissions(perms);
        setPermissionsError(null);
        api
          .listWorkspaceMembers(perms.workspaceId)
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
          .listTags(perms.workspaceId)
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
          .listProjects(perms.workspaceId)
          .then((list) => {
            if (!cancelled) {
              setProjects(list);
            }
          })
          .catch(() => {
            if (!cancelled) {
              setProjects([]);
            }
          });
      })
      .catch((caught) => {
        if (!cancelled) {
          setPermissions(null);
          setPermissionsError(errorMessage(caught));
        }
      });
    fetchAllPaginatedTasks((limit, offset) =>
      api.listTasks(projectId, buildPaginationParams(limit, offset)),
    )
      .then((tasks) => {
        if (!cancelled) {
          setProjectTasks(tasks);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setProjectTasks([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [task?.projectId, metaVersion]);

  useEffect(() => {
    const projectId = task?.projectId;
    if (!projectId) {
      return;
    }
    let cancelled = false;
    api
      .listColumns(projectId)
      .then((list) => {
        if (cancelled) {
          return;
        }
        setColumns(list);
        if (list.length === 0 || columnsVersion === 0) {
          return;
        }
        const currentTask = taskRef.current;
        const currentDraft = draftRef.current;
        const taskColumnMissing =
          currentTask !== null && !list.some((column) => column.id === currentTask.columnId);
        const draftColumnMissing = !list.some((column) => column.id === currentDraft.columnId);
        if (!taskColumnMissing && !draftColumnMissing) {
          return;
        }
        if (taskColumnMissing) {
          api
            .getTask(taskId)
            .then((freshTask) => {
              if (cancelled || !isCurrent(taskId)) {
                return;
              }
              taskRef.current = freshTask;
              setTask(freshTask);
              const prevBaselineColumnId = baselineDraftRef.current.columnId;
              const nextBaseline = {
                ...baselineDraftRef.current,
                columnId: freshTask.columnId,
              };
              baselineDraftRef.current = nextBaseline;
              setBaselineDraft(nextBaseline);
              if (
                !list.some((column) => column.id === draftRef.current.columnId) ||
                draftRef.current.columnId === prevBaselineColumnId
              ) {
                const resolvedColumnId = resolveColumnForTaskDraft(
                  freshTask.columnId,
                  list,
                  freshTask.columnId,
                );
                const nextDraft = { ...draftRef.current, columnId: resolvedColumnId };
                draftRef.current = nextDraft;
                setDraft(nextDraft);
              }
            })
            .catch(() => {
              if (cancelled || !isCurrent(taskId)) {
                return;
              }
              const fallbackColumnId = resolveColumnForTaskDraft(
                draftRef.current.columnId,
                list,
                taskRef.current?.columnId ?? "",
              );
              if (fallbackColumnId !== draftRef.current.columnId) {
                const nextDraft = { ...draftRef.current, columnId: fallbackColumnId };
                draftRef.current = nextDraft;
                setDraft(nextDraft);
              }
            });
          return;
        }
        const fallbackColumnId = resolveColumnForTaskDraft(
          currentDraft.columnId,
          list,
          currentTask?.columnId ?? "",
        );
        if (fallbackColumnId !== currentDraft.columnId) {
          const nextDraft = { ...currentDraft, columnId: fallbackColumnId };
          draftRef.current = nextDraft;
          setDraft(nextDraft);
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
  }, [task?.projectId, metaVersion, columnsVersion, taskId]);

  useEffect(() => {
    const workspaceId = permissions?.workspaceId;
    if (!workspaceId) {
      return;
    }
    let cancelled = false;
    setPlacesLoading(true);
    setPlacesError(null);
    fetchAllPaginatedPlaces((limit, offset) =>
      api.listPlaces(workspaceId, buildPlacesQuery({ limit, offset })),
    )
      .then((loaded) => {
        if (!cancelled) {
          setPlaces(loaded);
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setPlaces([]);
          setPlacesError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setPlacesLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [permissions?.workspaceId]);

  useEffect(() => {
    let cancelled = false;
    api
      .listComments(taskId)
      .then((list) => {
        if (!cancelled) {
          setComments(list);
          setCommentsError(null);
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setComments([]);
          setCommentsError(errorMessage(caught));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [taskId, commentsVersion]);

  useEffect(() => {
    let cancelled = false;
    api
      .listActivity(taskId)
      .then((list) => {
        if (!cancelled) {
          setActivity(list);
          setActivityError(null);
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setActivity([]);
          setActivityError(errorMessage(caught));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [taskId, activityVersion]);

  useEffect(() => {
    let cancelled = false;
    api
      .getTaskBacklinks(taskId)
      .then((links) => {
        if (!cancelled) {
          setNoteBacklinks(links);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setNoteBacklinks([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [taskId, metaVersion]);

  useEffect(() => {
    const missing = [...new Set(noteBacklinks.map((link) => link.sourceNoteId))].filter(
      (sourceId) => backlinkNotes[sourceId] === undefined,
    );
    if (missing.length === 0) {
      return;
    }
    let cancelled = false;
    Promise.all(
      missing.map((sourceId) =>
        api
          .getNote(sourceId)
          .then((note) => [sourceId, note] as const)
          .catch(() => null),
      ),
    ).then((results) => {
      if (cancelled) {
        return;
      }
      const loaded = results.filter((entry): entry is readonly [string, NoteDto] => entry !== null);
      if (loaded.length === 0) {
        return;
      }
      setBacklinkNotes((current) => {
        const next = { ...current };
        for (const [sourceId, note] of loaded) {
          next[sourceId] = note;
        }
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [noteBacklinks, backlinkNotes]);

  const flags = task ? resolveTaskFlags(permissions, task, userId) : null;
  const canEdit = flags?.edit_tasks ?? false;
  canEditRef.current = canEdit;
  const canComment = flags?.comment ?? false;
  const canManageBoard = flags?.manage_board ?? false;
  const canCreateSticker =
    canManageWorkspaceFields(permissions?.workspaceRole ?? null) &&
    (permissions?.projectFlags.manage_fields ?? false);
  const readOnly = permissions !== null && !canEdit;
  const dirtyFields = useMemo(
    () => getDirtyTaskFields(baselineDraft, draft),
    [baselineDraft, draft],
  );
  const isDirty = dirtyFields.length > 0;
  const memberNames = useMemo(
    () => new Map(members.map((member) => [member.userId, member.displayName])),
    [members],
  );
  const columnNames = useMemo(
    () => new Map(columns.map((column) => [column.id, column.name])),
    [columns],
  );
  const tagNames = useMemo(() => new Map(tags.map((tag) => [tag.id, tag.name])), [tags]);
  const placeNames = useMemo(
    () => new Map(places.map((place) => [place.id, place.name])),
    [places],
  );
  const projectNames = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );
  const activityLookup = useMemo<ActivityLookup>(
    () => ({
      columns: columnNames,
      users: memberNames,
      tags: tagNames,
      places: placeNames,
      projects: projectNames,
      tasks: new Map(
        projectTasks.map((projectTask) => [
          projectTask.id,
          { humanId: projectTask.humanId, title: projectTask.title },
        ]),
      ),
    }),
    [columnNames, memberNames, tagNames, placeNames, projectNames, projectTasks],
  );
  const nameForUser = useCallback(
    (id: string): string => memberNames.get(id) ?? UNAVAILABLE_USER_LABEL,
    [memberNames],
  );
  const assigneeOptions = useMemo(
    () =>
      members.map((member) => ({
        id: member.userId,
        label: member.displayName,
        meta: member.email,
      })),
    [members],
  );
  const tagOptions = useMemo(
    () =>
      tags.map((tag) => ({
        id: tag.id,
        label: tag.name,
        color: tag.color,
      })),
    [tags],
  );
  const descendants = useMemo(
    () => (task ? collectDescendantIds(projectTasks, task.id) : new Set<string>()),
    [projectTasks, task],
  );
  const parentOptions = projectTasks.filter((candidate) => !descendants.has(candidate.id));
  const subtasks = task ? projectTasks.filter((candidate) => candidate.parentId === task.id) : [];
  const selectedPlace = places.find((place) => place.id === draft.placeId) ?? null;
  const parsedLocationCoordinates = parseCoordinatesInput(draft.latitude, draft.longitude);
  const locationCoordinates = parsedLocationCoordinates.ok ? parsedLocationCoordinates.value : null;
  const visibleActivitySlice = useMemo(
    () => getVisibleActivity(activity, activityExpanded, DEFAULT_ACTIVITY_LIMIT),
    [activity, activityExpanded],
  );

  const toggleSection = (key: keyof TaskPanelSectionsState) => {
    setOpenSections((current) => ({ ...current, [key]: !current[key] }));
  };

  const patchDraft = (patch: Partial<TaskDraft>) => {
    draftVersionRef.current += 1;
    const nextDraft = { ...draftRef.current, ...patch };
    draftRef.current = nextDraft;
    saveStatusRef.current = "dirty";
    setDraft(nextDraft);
    setLocationError(null);
    setSaveError(null);
    setActionError(null);
    setSaveStatus("dirty");
  };

  const handlePlaceSelect = (placeId: string) => {
    if (!placeId) {
      patchDraft({ placeId: "" });
      return;
    }
    const place = places.find((item) => item.id === placeId) ?? null;
    if (!place) {
      patchDraft({ placeId });
      return;
    }
    patchDraft({
      placeId: place.id,
      address: place.address ?? "",
      latitude: place.lat === null ? "" : formatCoordinateValue(place.lat),
      longitude: place.lon === null ? "" : formatCoordinateValue(place.lon),
    });
  };

  const handleClearLocation = () => {
    patchDraft({ placeId: "", address: "", latitude: "", longitude: "" });
  };

  const handleTaskCoordinatesChange = (next: Coordinates) => {
    patchDraft({
      latitude: formatCoordinateValue(next.lat),
      longitude: formatCoordinateValue(next.lon),
    });
  };

  const handleTaskGeocodeResult = (result: GeocodeResultDto) => {
    draftVersionRef.current += 1;
    const nextDraft = applyGeocodeResultToTaskLocationDraft(draftRef.current, result);
    draftRef.current = nextDraft;
    saveStatusRef.current = "dirty";
    setDraft(nextDraft);
    setLocationError(null);
    setSaveError(null);
    setActionError(null);
    setSaveStatus("dirty");
  };

  const refreshTask = async (targetTaskId = taskId) => {
    try {
      const loaded = await api.getTask(targetTaskId);
      if (isCurrent(targetTaskId)) {
        setTask(loaded);
      }
    } catch (caught) {
      if (isCurrent(targetTaskId)) {
        setActionError(errorMessage(caught));
      }
    }
  };

  const performSave = useCallback(async (): Promise<boolean> => {
    const currentTask = taskRef.current;
    if (!currentTask || !canEditRef.current) {
      return true;
    }
    const currentDraft = draftRef.current;
    if (getDirtyTaskFields(baselineDraftRef.current, currentDraft).length === 0) {
      const nextStatus = saveStatusRef.current === "saved" ? "saved" : "idle";
      saveStatusRef.current = nextStatus;
      setSaveStatus(nextStatus);
      setSaveError(null);
      return true;
    }
    const validation = validateTaskDraft(currentDraft);
    if (!validation.ok) {
      saveStatusRef.current = "invalid";
      setSaveStatus("invalid");
      setSaveError(validation.message);
      if (validation.field === "location") {
        setLocationError(validation.message);
        setOpenSections((current) => ({ ...current, location: true }));
      } else {
        setActionError(validation.message);
      }
      return false;
    }
    setLocationError(null);
    setActionError(null);
    setSaveError(null);
    saveStatusRef.current = "saving";
    setSaveStatus("saving");
    const currentTaskId = currentTask.id;
    const savedVersion = draftVersionRef.current;
    try {
      const payload: UpdateTaskRequest = {
        title: currentDraft.title,
        description: currentDraft.description,
        priority: currentDraft.priority,
        dueDate: currentDraft.dueDate || null,
        dueTime: currentDraft.dueTime || null,
        assignees: currentDraft.assignees,
        responsible: currentDraft.responsible || null,
        tagIds: currentDraft.tagIds,
        ...buildChangedTaskColorPayload(baselineDraftRef.current, currentDraft),
        ...buildTaskLocationPayload(validation.location, currentTask, currentDraft),
      };
      if (currentDraft.columnId) {
        payload.columnId = currentDraft.columnId;
      }
      if (currentDraft.parentId !== (currentTask.parentId ?? "")) {
        payload.parentId = currentDraft.parentId || null;
      }
      const updated = await api.updateTask(currentTaskId, payload);
      const updatedDraft = toDraft(updated);
      onChanged();
      if (isCurrent(currentTaskId)) {
        taskRef.current = updated;
        baselineDraftRef.current = updatedDraft;
        setTask(updated);
        setBaselineDraft(updatedDraft);
        if (draftVersionRef.current === savedVersion) {
          draftRef.current = updatedDraft;
          saveStatusRef.current = "saved";
          setDraft(updatedDraft);
          setSaveStatus("saved");
          setSaveError(null);
        } else {
          const reconciledDraft = reconcileSavedTaskColor(
            draftRef.current,
            currentDraft.color,
            updatedDraft.color,
          );
          draftRef.current = reconciledDraft;
          setDraft(reconciledDraft);
          saveStatusRef.current = "dirty";
          setSaveStatus("dirty");
        }
        setMetaVersion((value) => value + 1);
        setActivityVersion((value) => value + 1);
      }
      return true;
    } catch (caught) {
      if (isCurrent(currentTaskId)) {
        const message = errorMessage(caught);
        saveStatusRef.current = "error";
        setSaveStatus("error");
        setSaveError(message);
        setActionError(message);
      }
      return false;
    }
  }, [onChanged]);

  const handleSave = useCallback(async (): Promise<boolean> => {
    clearAutosaveTimer();
    if (saveInFlightRef.current) {
      const previousOk = await saveInFlightRef.current;
      if (!previousOk) {
        return false;
      }
      if (getDirtyTaskFields(baselineDraftRef.current, draftRef.current).length === 0) {
        return true;
      }
    }
    const promise = performSave().finally(() => {
      if (saveInFlightRef.current === promise) {
        saveInFlightRef.current = null;
      }
    });
    saveInFlightRef.current = promise;
    const saved = await promise;
    if (
      saved &&
      mountedRef.current &&
      getDirtyTaskFields(baselineDraftRef.current, draftRef.current).length > 0
    ) {
      const followUp = performSave().finally(() => {
        if (saveInFlightRef.current === followUp) {
          saveInFlightRef.current = null;
        }
      });
      saveInFlightRef.current = followUp;
      return followUp;
    }
    return saved;
  }, [clearAutosaveTimer, performSave]);

  useEffect(() => {
    clearAutosaveTimer();
    if (!task || !shouldScheduleTaskAutosave({ canEdit, dirtyFields })) {
      return;
    }
    if (saveStatus === "error" || saveStatus === "invalid" || saveStatus === "saving") {
      return;
    }
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      void handleSave();
    }, TASK_AUTOSAVE_DEBOUNCE_MS);
    return clearAutosaveTimer;
  }, [task, canEdit, dirtyFields, saveStatus, handleSave, clearAutosaveTimer]);

  const commitFieldValue = useCallback(
    (setting: ProjectFieldSettingDto, rawValue: FieldEditorValue): Promise<boolean> => {
      const currentTask = taskRef.current;
      if (!currentTask || !canEditRef.current) {
        return Promise.resolve(true);
      }
      const fieldId = setting.fieldId;
      const existing = fieldSavePromisesRef.current.get(fieldId);
      if (existing) {
        return existing;
      }
      const parsed = parseFieldEditorValue(
        setting.field.type,
        rawValue,
        setting.field.options,
        setting.required,
      );
      if (!parsed.ok) {
        const nextErrors = {
          ...fieldErrorsRef.current,
          [fieldId]: describeApiError(400, parsed.error),
        };
        fieldErrorsRef.current = nextErrors;
        setFieldErrors(nextErrors);
        return Promise.resolve(false);
      }
      const currentTaskId = currentTask.id;
      const previousValue = fieldValuesRef.current[fieldId];
      const previousDraft = fieldDraftsRef.current[fieldId] ?? rawValue;
      const nextErrors = { ...fieldErrorsRef.current, [fieldId]: null };
      fieldErrorsRef.current = nextErrors;
      setFieldErrors(nextErrors);
      setFieldSaving((current) => ({ ...current, [fieldId]: true }));
      setFieldValues((current) => ({ ...current, [fieldId]: parsed.value }));

      const run = async (): Promise<boolean> => {
        try {
          const response = await api.updateTaskFieldValues(currentTaskId, {
            values: { [fieldId]: parsed.value },
          });
          if (!isCurrent(currentTaskId)) {
            return false;
          }
          fieldValuesRef.current = response.fieldValues;
          const nextDrafts = {
            ...fieldDraftsRef.current,
            [fieldId]: fieldEditorValue(setting, response.fieldValues[fieldId]),
          };
          fieldDraftsRef.current = nextDrafts;
          setFieldValues(response.fieldValues);
          setFieldDrafts(nextDrafts);
          setActivityVersion((value) => value + 1);
          onChanged();
          return true;
        } catch (caught) {
          if (isCurrent(currentTaskId)) {
            const revertedValues = { ...fieldValuesRef.current };
            if (previousValue === undefined) {
              delete revertedValues[fieldId];
            } else {
              revertedValues[fieldId] = previousValue;
            }
            fieldValuesRef.current = revertedValues;
            const nextDrafts = { ...fieldDraftsRef.current, [fieldId]: previousDraft };
            fieldDraftsRef.current = nextDrafts;
            const catchErrors = { ...fieldErrorsRef.current, [fieldId]: errorMessage(caught) };
            fieldErrorsRef.current = catchErrors;
            setFieldValues(revertedValues);
            setFieldDrafts(nextDrafts);
            setFieldErrors(catchErrors);
          }
          return false;
        } finally {
          if (isCurrent(currentTaskId)) {
            fieldSavePromisesRef.current.delete(fieldId);
            setFieldSaving((current) => ({ ...current, [fieldId]: false }));
          }
        }
      };

      const promise = run();
      fieldSavePromisesRef.current.set(fieldId, promise);
      return promise;
    },
    [onChanged],
  );

  const flushDirtyCustomFields = useCallback(async (): Promise<boolean> => {
    const startTaskId = taskIdRef.current;
    const inFlightEntries = [...fieldSavePromisesRef.current.entries()];
    const inFlightFieldIds = new Set(inFlightEntries.map(([id]) => id));
    const hasWork =
      inFlightEntries.length > 0 ||
      getDirtyCustomFields(fieldSettingsRef.current, fieldValuesRef.current, fieldDraftsRef.current)
        .length > 0;
    if (!hasWork) {
      return true;
    }
    setFlushingFields(true);
    try {
      let allSaved = true;
      if (inFlightEntries.length > 0) {
        const results = await Promise.all(inFlightEntries.map(([, promise]) => promise));
        if (results.some((ok) => !ok)) {
          allSaved = false;
        }
      }
      if (!mountedRef.current || taskIdRef.current !== startTaskId) {
        return false;
      }
      const pendingSettings = getDirtyCustomFields(
        fieldSettingsRef.current,
        fieldValuesRef.current,
        fieldDraftsRef.current,
      ).filter((setting) => !inFlightFieldIds.has(setting.fieldId));
      for (const setting of pendingSettings) {
        if (!mountedRef.current || taskIdRef.current !== startTaskId) {
          return false;
        }
        const draftValue = fieldDraftsRef.current[setting.fieldId];
        if (draftValue === undefined) {
          continue;
        }
        const saved = await commitFieldValue(setting, draftValue);
        if (!saved) {
          allSaved = false;
        }
      }
      return allSaved;
    } finally {
      if (mountedRef.current) {
        setFlushingFields(false);
      }
    }
  }, [commitFieldValue]);

  const requestLeave = useCallback(
    (afterLeave: () => void, onCancel?: () => void) => {
      const unsent = [
        commentBody,
        editingCommentId ? editingCommentBody : "",
        checklistTitle,
        subtaskTitle,
        ...Object.values(itemDrafts),
      ];
      if (unsent.some((text) => text.trim()) && !window.confirm("Отменить несохранённый ввод?")) {
        onCancel?.();
        return;
      }
      clearAutosaveTimer();
      const dirtyTask = getDirtyTaskFields(baselineDraftRef.current, draftRef.current).length > 0;
      const dirtyFieldsNow = getDirtyCustomFields(
        fieldSettingsRef.current,
        fieldValuesRef.current,
        fieldDraftsRef.current,
      );
      const hasInFlightFieldSave = fieldSavePromisesRef.current.size > 0;
      const currentlyDirty = dirtyTask || dirtyFieldsNow.length > 0 || hasInFlightFieldSave;
      const hasDirtyFieldError = dirtyFieldsNow.some((setting) =>
        Boolean(fieldErrorsRef.current[setting.fieldId]),
      );
      const effectiveSaveStatus: TaskSaveStatus = hasDirtyFieldError
        ? "error"
        : dirtyTask
          ? saveStatusRef.current
          : "dirty";
      const action = decideTaskCloseAction({
        canEdit: canEditRef.current,
        isDirty: currentlyDirty,
        saveStatus: effectiveSaveStatus,
      });
      if (action === "close") {
        afterLeave();
        return;
      }
      if (action === "confirm_dialog") {
        if (hasDirtyFieldError) {
          setOpenSections((current) => ({ ...current, fields: true }));
        }
        pendingLeaveRef.current = afterLeave;
        pendingLeaveCancelRef.current = onCancel ?? null;
        setDirtyGuardOpen(true);
        return;
      }
      void (async () => {
        const taskSaved =
          getDirtyTaskFields(baselineDraftRef.current, draftRef.current).length > 0
            ? await handleSave()
            : true;
        if (!mountedRef.current) {
          return;
        }
        const fieldsSaved = await flushDirtyCustomFields();
        if (!mountedRef.current) {
          return;
        }
        if (taskSaved && fieldsSaved) {
          afterLeave();
          return;
        }
        if (!fieldsSaved) {
          setOpenSections((current) => ({ ...current, fields: true }));
        }
        pendingLeaveRef.current = afterLeave;
        pendingLeaveCancelRef.current = onCancel ?? null;
        setDirtyGuardOpen(true);
      })();
    },
    [
      clearAutosaveTimer,
      handleSave,
      flushDirtyCustomFields,
      commentBody,
      editingCommentId,
      editingCommentBody,
      checklistTitle,
      subtaskTitle,
      itemDrafts,
    ],
  );

  useEffect(() => {
    requestLeaveRef.current = requestLeave;
    if (guardRef) {
      guardRef.current = { requestLeave };
    }
    return () => {
      if (guardRef) {
        guardRef.current = null;
      }
    };
  }, [guardRef, requestLeave]);

  const handleDirtyGuardSave = () => {
    const leave = pendingLeaveRef.current;
    void (async () => {
      const taskSaved =
        getDirtyTaskFields(baselineDraftRef.current, draftRef.current).length > 0
          ? await handleSave()
          : true;
      if (!mountedRef.current) {
        return;
      }
      const fieldsSaved = await flushDirtyCustomFields();
      if (!mountedRef.current) {
        return;
      }
      if (!fieldsSaved) {
        setOpenSections((current) => ({ ...current, fields: true }));
      }
      if (!taskSaved || !fieldsSaved) {
        return;
      }
      pendingLeaveRef.current = null;
      pendingLeaveCancelRef.current = null;
      setDirtyGuardOpen(false);
      leave?.();
    })();
  };

  const handleDirtyGuardDiscard = () => {
    clearAutosaveTimer();
    const leave = pendingLeaveRef.current;
    pendingLeaveRef.current = null;
    pendingLeaveCancelRef.current = null;
    draftVersionRef.current += 1;
    draftRef.current = baselineDraftRef.current;
    saveStatusRef.current = "idle";
    setDraft(baselineDraftRef.current);
    setSaveStatus("idle");
    setSaveError(null);
    setLocationError(null);
    setActionError(null);
    const visibleSettings = fieldSettingsRef.current.filter((setting) => setting.visible);
    const resetDrafts = buildFieldEditorDrafts(visibleSettings, fieldValuesRef.current);
    fieldDraftsRef.current = resetDrafts;
    fieldErrorsRef.current = {};
    setFieldDrafts(resetDrafts);
    setFieldErrors({});
    setDirtyGuardOpen(false);
    leave?.();
  };

  const handleDirtyGuardCancel = cancelDirtyGuard;

  const flushComplexFieldOnBlur = (force = false) => {
    if (!canEdit) {
      return;
    }
    if (getDirtyTaskFields(baselineDraftRef.current, draftRef.current).length === 0) {
      return;
    }
    if (!force && draftRef.current.dueTime && !draftRef.current.dueDate) {
      return;
    }
    void handleSave();
  };

  const flushCoordinatesOnBlur = () => {
    const current = draftRef.current;
    const hasLat = current.latitude.trim().length > 0;
    const hasLon = current.longitude.trim().length > 0;
    if (hasLat !== hasLon) {
      return;
    }
    flushComplexFieldOnBlur();
  };

  const handleStatusAction = async (
    action: "complete" | "uncomplete" | "archive" | "unarchive",
  ) => {
    if (!task || !canEdit) {
      return;
    }
    const currentTaskId = task.id;
    setBusy(true);
    setActionError(null);
    try {
      const saved = await handleSave();
      if (!saved || !isCurrent(currentTaskId)) {
        return;
      }
      const updated =
        action === "complete"
          ? await api.completeTask(currentTaskId)
          : action === "uncomplete"
            ? await api.uncompleteTask(currentTaskId)
            : action === "archive"
              ? await api.archiveTask(currentTaskId)
              : await api.unarchiveTaskTree(currentTaskId);
      onChanged();
      if (isCurrent(currentTaskId)) {
        clearAutosaveTimer();
        const updatedDraft = toDraft(updated);
        draftVersionRef.current += 1;
        taskRef.current = updated;
        draftRef.current = updatedDraft;
        baselineDraftRef.current = updatedDraft;
        saveStatusRef.current = "saved";
        setTask(updated);
        setDraft(updatedDraft);
        setBaselineDraft(updatedDraft);
        setSaveStatus("saved");
        setSaveError(null);
        setMetaVersion((value) => value + 1);
        setActivityVersion((value) => value + 1);
      }
    } catch (caught) {
      if (isCurrent(currentTaskId)) {
        setActionError(errorMessage(caught));
      }
    } finally {
      if (isCurrent(currentTaskId)) {
        setBusy(false);
      }
    }
  };

  const handleDelete = async () => {
    if (!task || !canManageBoard) {
      return;
    }
    if (!window.confirm("Удалить задачу навсегда? Это действие нельзя отменить.")) {
      return;
    }
    const currentTaskId = task.id;
    setBusy(true);
    setActionError(null);
    try {
      await api.deleteTask(currentTaskId, true);
      onChanged();
      if (isCurrent(currentTaskId)) {
        onClose();
      }
    } catch (caught) {
      if (isCurrent(currentTaskId)) {
        setActionError(errorMessage(caught));
      }
    } finally {
      if (isCurrent(currentTaskId)) {
        setBusy(false);
      }
    }
  };

  const afterChecklistChange = async (targetTaskId: string) => {
    await refreshTask(targetTaskId);
    if (isCurrent(targetTaskId)) {
      setActivityVersion((value) => value + 1);
    }
  };

  const handleCreateChecklist = async () => {
    if (!task || !canEdit || !checklistTitle.trim()) {
      return;
    }
    const currentTaskId = task.id;
    setBusy(true);
    setActionError(null);
    try {
      await api.createChecklist(currentTaskId, { title: checklistTitle.trim() });
      if (isCurrent(currentTaskId)) {
        setChecklistTitle("");
      }
      await afterChecklistChange(currentTaskId);
    } catch (caught) {
      if (isCurrent(currentTaskId)) {
        setActionError(errorMessage(caught));
      }
    } finally {
      if (isCurrent(currentTaskId)) {
        setBusy(false);
      }
    }
  };

  const handleDeleteChecklist = async (checklistId: string) => {
    if (!task || !canEdit) {
      return;
    }
    if (!window.confirm("Удалить чек-лист?")) {
      return;
    }
    const currentTaskId = task.id;
    setBusy(true);
    setActionError(null);
    try {
      await api.deleteChecklist(currentTaskId, checklistId);
      await afterChecklistChange(currentTaskId);
    } catch (caught) {
      if (isCurrent(currentTaskId)) {
        setActionError(errorMessage(caught));
      }
    } finally {
      if (isCurrent(currentTaskId)) {
        setBusy(false);
      }
    }
  };

  const setItemDraft = (checklistId: string, value: string) => {
    setItemDrafts((current) => ({ ...current, [checklistId]: value }));
  };

  const handleAddItem = async (checklistId: string) => {
    const value = (itemDrafts[checklistId] ?? "").trim();
    if (!task || !canEdit || !value) {
      return;
    }
    const currentTaskId = task.id;
    setBusy(true);
    setActionError(null);
    try {
      await api.createChecklistItem(currentTaskId, checklistId, { title: value });
      if (isCurrent(currentTaskId)) {
        setItemDraft(checklistId, "");
      }
      await afterChecklistChange(currentTaskId);
    } catch (caught) {
      if (isCurrent(currentTaskId)) {
        setActionError(errorMessage(caught));
      }
    } finally {
      if (isCurrent(currentTaskId)) {
        setBusy(false);
      }
    }
  };

  const handleToggleItem = async (checklistId: string, itemId: string, done: boolean) => {
    if (!task || !canEdit) {
      return;
    }
    const currentTaskId = task.id;
    setBusy(true);
    setActionError(null);
    try {
      await api.updateChecklistItem(currentTaskId, checklistId, itemId, { done });
      await afterChecklistChange(currentTaskId);
    } catch (caught) {
      if (isCurrent(currentTaskId)) {
        setActionError(errorMessage(caught));
      }
    } finally {
      if (isCurrent(currentTaskId)) {
        setBusy(false);
      }
    }
  };

  const handleDeleteItem = async (checklistId: string, itemId: string) => {
    if (!task || !canEdit) {
      return;
    }
    const currentTaskId = task.id;
    setBusy(true);
    setActionError(null);
    try {
      await api.deleteChecklistItem(currentTaskId, checklistId, itemId);
      await afterChecklistChange(currentTaskId);
    } catch (caught) {
      if (isCurrent(currentTaskId)) {
        setActionError(errorMessage(caught));
      }
    } finally {
      if (isCurrent(currentTaskId)) {
        setBusy(false);
      }
    }
  };

  const handleCoverUploadChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !task || !canEdit || coverBusy) {
      return;
    }
    const validation = validateWallpaperFile(file);
    if (!validation.ok) {
      setActionError(
        validation.error === "wallpaper_too_large"
          ? "Файл обложки слишком большой (максимум 5 МБ)."
          : validation.error === "wallpaper_empty"
            ? "Файл обложки пустой."
            : "Для обложки поддерживаются только PNG, JPEG и WebP.",
      );
      return;
    }
    const currentTaskId = task.id;
    setCoverBusy(true);
    setActionError(null);
    try {
      const result = await api.uploadTaskCover(currentTaskId, file, validation.mime);
      if (isCurrent(currentTaskId)) {
        setCoverFailedUrl(null);
        setTask(result.task);
        setActivityVersion((value) => value + 1);
      }
      onChanged();
    } catch (caught) {
      if (isCurrent(currentTaskId)) {
        setActionError(errorMessage(caught));
      }
    } finally {
      if (isCurrent(currentTaskId)) {
        setCoverBusy(false);
      }
    }
  };

  const handleDeleteCover = async () => {
    if (!task || !canEdit || coverBusy) {
      return;
    }
    const currentTaskId = task.id;
    setCoverBusy(true);
    setActionError(null);
    try {
      const updated = await api.deleteTaskCover(currentTaskId);
      if (isCurrent(currentTaskId)) {
        setCoverFailedUrl(null);
        setTask(updated);
        setActivityVersion((value) => value + 1);
      }
      onChanged();
    } catch (caught) {
      if (isCurrent(currentTaskId)) {
        setActionError(errorMessage(caught));
      }
    } finally {
      if (isCurrent(currentTaskId)) {
        setCoverBusy(false);
      }
    }
  };

  const handleAddSubtask = async () => {
    if (!task || !canEdit || !subtaskTitle.trim()) {
      return;
    }
    const currentTaskId = task.id;
    setBusy(true);
    setActionError(null);
    try {
      await api.createTask(task.projectId, { title: subtaskTitle.trim(), parentId: currentTaskId });
      onChanged();
      if (isCurrent(currentTaskId)) {
        setSubtaskTitle("");
        setMetaVersion((value) => value + 1);
      }
    } catch (caught) {
      if (isCurrent(currentTaskId)) {
        setActionError(errorMessage(caught));
      }
    } finally {
      if (isCurrent(currentTaskId)) {
        setBusy(false);
      }
    }
  };

  const handleCreateComment = async () => {
    if (!task || !canComment || !commentBody.trim()) {
      return;
    }
    const currentTaskId = task.id;
    setBusy(true);
    setActionError(null);
    try {
      await api.createComment(currentTaskId, { body: commentBody.trim() });
      if (isCurrent(currentTaskId)) {
        setCommentBody("");
        setCommentsVersion((value) => value + 1);
        setActivityVersion((value) => value + 1);
      }
    } catch (caught) {
      if (isCurrent(currentTaskId)) {
        setActionError(errorMessage(caught));
      }
    } finally {
      if (isCurrent(currentTaskId)) {
        setBusy(false);
      }
    }
  };

  const handleSaveComment = async (commentId: string) => {
    if (!task || !canComment || !editingCommentBody.trim()) {
      return;
    }
    const currentTaskId = task.id;
    setBusy(true);
    setActionError(null);
    try {
      await api.updateComment(currentTaskId, commentId, { body: editingCommentBody.trim() });
      if (isCurrent(currentTaskId)) {
        setEditingCommentId(null);
        setCommentsVersion((value) => value + 1);
        setActivityVersion((value) => value + 1);
      }
    } catch (caught) {
      if (isCurrent(currentTaskId)) {
        setActionError(errorMessage(caught));
      }
    } finally {
      if (isCurrent(currentTaskId)) {
        setBusy(false);
      }
    }
  };

  const handleDeleteComment = async (comment: CommentDto) => {
    if (!task || !canComment) {
      return;
    }
    if (!window.confirm("Удалить комментарий?")) {
      return;
    }
    const currentTaskId = task.id;
    setBusy(true);
    setActionError(null);
    try {
      await api.deleteComment(currentTaskId, comment.id);
      if (isCurrent(currentTaskId)) {
        setCommentsVersion((value) => value + 1);
        setActivityVersion((value) => value + 1);
      }
    } catch (caught) {
      if (isCurrent(currentTaskId)) {
        setActionError(errorMessage(caught));
      }
    } finally {
      if (isCurrent(currentTaskId)) {
        setBusy(false);
      }
    }
  };

  const renderChecklist = (checklist: ChecklistDto) => {
    const total = checklist.progress.total;
    const percent = total > 0 ? Math.round((checklist.progress.completed / total) * 100) : 0;
    return (
      <section key={checklist.id} className="checklist-card">
        <header className="checklist-header">
          <div>
            <h4>{checklist.title}</h4>
            <span className="muted small">
              {checklist.progress.completed} из {total} выполнено
            </span>
          </div>
          {canEdit ? (
            <button
              type="button"
              className="ghost small"
              disabled={busy}
              onClick={() => void handleDeleteChecklist(checklist.id)}
            >
              Удалить
            </button>
          ) : null}
        </header>
        <div className="progress-track" aria-hidden="true">
          <div className="progress-fill" style={{ width: `${percent}%` }} />
        </div>
        <ul className="checklist-items">
          {checklist.items.map((item) => (
            <li key={item.id}>
              <label className="checklist-item">
                <input
                  type="checkbox"
                  checked={item.done}
                  disabled={!canEdit || busy}
                  onChange={(event) => {
                    void handleToggleItem(checklist.id, item.id, event.target.checked);
                  }}
                />
                <span className={item.done ? "done" : ""}>{item.title}</span>
              </label>
              {canEdit ? (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Удалить пункт ${item.title}`}
                  title="Удалить пункт"
                  disabled={busy}
                  onClick={() => void handleDeleteItem(checklist.id, item.id)}
                >
                  <NavIcon name="close" size={16} />
                </button>
              ) : null}
            </li>
          ))}
          {checklist.items.length === 0 ? <li className="muted small">Пунктов пока нет.</li> : null}
        </ul>
        {canEdit ? (
          <div className="inline-form">
            <input
              type="text"
              value={itemDrafts[checklist.id] ?? ""}
              onChange={(event) => setItemDraft(checklist.id, event.target.value)}
              placeholder="Новый пункт"
              aria-label={`Новый пункт для ${checklist.title}`}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void handleAddItem(checklist.id);
                }
              }}
            />
            <button
              type="button"
              className="ghost small"
              disabled={busy || !(itemDrafts[checklist.id] ?? "").trim()}
              onClick={() => void handleAddItem(checklist.id)}
            >
              Добавить
            </button>
          </div>
        ) : null}
      </section>
    );
  };

  const renderComment = (comment: CommentDto) => {
    const isAuthor = comment.authorId === userId;
    const canDelete = canComment && (isAuthor || canManageBoard);
    const editing = editingCommentId === comment.id;
    return (
      <article key={comment.id} className="comment">
        <header className="comment-header">
          <strong>{nameForUser(comment.authorId)}</strong>
          <span className="muted small">
            {formatDateTime(comment.createdAt)}
            {comment.editedAt ? " · изменён" : ""}
          </span>
        </header>
        {editing ? (
          <div className="form-stack">
            <textarea
              rows={3}
              value={editingCommentBody}
              onChange={(event) => setEditingCommentBody(event.target.value)}
            />
            <div className="button-row end">
              <button
                type="button"
                className="ghost small"
                onClick={() => setEditingCommentId(null)}
              >
                Отмена
              </button>
              <button
                type="button"
                className="primary small"
                disabled={busy || !editingCommentBody.trim()}
                onClick={() => void handleSaveComment(comment.id)}
              >
                Сохранить
              </button>
            </div>
          </div>
        ) : (
          <p className="comment-body">{comment.body}</p>
        )}
        {!editing && (isAuthor || canDelete) ? (
          <div className="comment-actions">
            {isAuthor && canComment ? (
              <button
                type="button"
                className="ghost small"
                onClick={() => {
                  setEditingCommentId(comment.id);
                  setEditingCommentBody(comment.body);
                }}
              >
                Изменить
              </button>
            ) : null}
            {canDelete ? (
              <button
                type="button"
                className="ghost small"
                onClick={() => void handleDeleteComment(comment)}
              >
                Удалить
              </button>
            ) : null}
          </div>
        ) : null}
      </article>
    );
  };

  const handleStickerCreated = async (created: FieldDefinitionDto) => {
    const currentTask = taskRef.current;
    if (!currentTask) {
      setStickerModalOpen(false);
      return;
    }
    const currentTaskId = currentTask.id;
    try {
      const settings = await api.listProjectFields(currentTask.projectId);
      const setting = settings.find((item) => item.fieldId === created.id);
      if (!setting) {
        throw new Error("Стикер не добавлен в проект.");
      }
      const response = await api.updateTaskFieldValues(currentTaskId, {
        values: { [created.id]: true },
      });
      if (!isCurrent(currentTaskId)) {
        return;
      }
      fieldSettingsRef.current = settings;
      fieldValuesRef.current = response.fieldValues;
      const nextDrafts = {
        ...fieldDraftsRef.current,
        [created.id]: fieldEditorValue(setting, response.fieldValues[created.id]),
      };
      fieldDraftsRef.current = nextDrafts;
      setFieldSettings(settings);
      setFieldValues(response.fieldValues);
      setFieldDrafts(nextDrafts);
      setOpenSections((current) => ({ ...current, fields: true }));
      setStickerModalOpen(false);
      setActivityVersion((value) => value + 1);
      onChanged();
    } catch (caught) {
      if (isCurrent(currentTaskId)) {
        setActionError(errorMessage(caught));
        setStickerModalOpen(false);
      }
    }
  };

  const renderFieldEditor = (setting: ProjectFieldSettingDto) => {
    const fieldId = setting.fieldId;
    const label = resolveFieldLabel(setting);
    const requiredLabel = setting.required ? `${label} *` : label;
    const saving = fieldSaving[fieldId] === true;
    const disabled = !canEdit || saving;
    const rawDraft = fieldDrafts[fieldId] ?? fieldEditorValue(setting, fieldValues[fieldId]);
    const stringValue = typeof rawDraft === "string" ? rawDraft : "";
    const multiValue = Array.isArray(rawDraft) ? rawDraft : [];
    const boolValue = rawDraft === true;
    const updateDraft = (value: FieldEditorValue) => {
      const nextDrafts = { ...fieldDraftsRef.current, [fieldId]: value };
      fieldDraftsRef.current = nextDrafts;
      const nextErrors = { ...fieldErrorsRef.current, [fieldId]: null };
      fieldErrorsRef.current = nextErrors;
      setFieldDrafts(nextDrafts);
      setFieldErrors(nextErrors);
    };
    const commitString = (value: string) => {
      if (value === fieldEditorValue(setting, fieldValuesRef.current[fieldId])) {
        return;
      }
      void commitFieldValue(setting, value);
    };

    switch (setting.field.type) {
      case "text":
      case "number":
      case "date":
      case "link": {
        const inputType =
          setting.field.type === "text"
            ? "text"
            : setting.field.type === "link"
              ? "url"
              : setting.field.type;
        return (
          <label className="field">
            <span>{requiredLabel}</span>
            <input
              type={inputType}
              step={setting.field.type === "number" ? "any" : undefined}
              value={stringValue}
              disabled={disabled}
              placeholder={setting.field.type === "link" ? "https://" : undefined}
              onChange={(event) => updateDraft(event.target.value)}
              onBlur={(event) => commitString(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
              }}
            />
          </label>
        );
      }
      case "select":
        return (
          <label className="field">
            <span>{requiredLabel}</span>
            <select
              value={stringValue}
              disabled={disabled}
              onChange={(event) => {
                const next = event.target.value;
                updateDraft(next);
                void commitFieldValue(setting, next);
              }}
            >
              <option value="">Не выбрано</option>
              {setting.field.options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        );
      case "multi_select":
        return (
          <fieldset className="field task-field-editor" disabled={disabled}>
            <legend>{requiredLabel}</legend>
            {setting.field.options.length === 0 ? (
              <span className="muted small">Варианты не заданы.</span>
            ) : (
              <div className="field-option-grid">
                {setting.field.options.map((option) => (
                  <label key={option.id} className="checkbox sticker-option">
                    <input
                      type="checkbox"
                      checked={multiValue.includes(option.id)}
                      disabled={disabled}
                      onChange={() => {
                        const next = toggleMultiSelectValue(multiValue, option.id);
                        updateDraft(next);
                        void commitFieldValue(setting, next);
                      }}
                    />
                    <span style={option.color ? { color: option.color } : undefined}>
                      {option.icon ? `${option.icon} ` : ""}
                      {option.label}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>
        );
      case "checkbox":
        return (
          <label className="checkbox task-field-checkbox">
            <input
              type="checkbox"
              checked={boolValue}
              disabled={disabled}
              onChange={(event) => {
                const next = event.target.checked;
                updateDraft(next);
                void commitFieldValue(setting, next);
              }}
            />
            <span>{requiredLabel}</span>
          </label>
        );
      case "person":
        return (
          <label className="field">
            <span>{requiredLabel}</span>
            <select
              value={stringValue}
              disabled={disabled}
              onChange={(event) => {
                const next = event.target.value;
                updateDraft(next);
                void commitFieldValue(setting, next);
              }}
            >
              <option value="">Не выбран</option>
              {stringValue && !members.some((member) => member.userId === stringValue) ? (
                <option value={stringValue}>{nameForUser(stringValue)}</option>
              ) : null}
              {members.map((member) => (
                <option key={member.userId} value={member.userId}>
                  {member.displayName}
                </option>
              ))}
            </select>
          </label>
        );
    }
  };

  const visibleFieldSettings = fieldSettings.filter((setting) => setting.visible);
  const dirtyCustomFields = useMemo(
    () => getDirtyCustomFields(fieldSettings, fieldValues, fieldDrafts),
    [fieldSettings, fieldValues, fieldDrafts],
  );
  const dirtyFieldErrorMessage = useMemo(() => {
    for (const setting of dirtyCustomFields) {
      const message = fieldErrors[setting.fieldId];
      if (message) {
        return message;
      }
    }
    return null;
  }, [dirtyCustomFields, fieldErrors]);
  const fieldErrorId = Object.keys(fieldErrors).find((id) => fieldErrors[id]);
  useEffect(() => {
    if (dirtyGuardOpen) return;
    const invalid = validateTaskDraft(draftRef.current);
    const field = saveStatus === "invalid" && !invalid.ok ? invalid.field : null;
    if (!field && !fieldErrorId && !actionError) return;
    if (field || fieldErrorId) setMobileTab("properties");
    if (field === "location" || fieldErrorId) {
      setOpenSections((current) => ({
        ...current,
        ...(field === "location" ? { location: true } : {}),
        ...(fieldErrorId ? { fields: true } : {}),
      }));
    }
    const frame = requestAnimationFrame(() => {
      const selector = field
        ? field === "location"
          ? "#task-section-location .field-error"
          : `[data-task-field="${field}"]`
        : fieldErrorId
          ? ".task-field-row .field-error"
          : ".task-panel-body .banner.error";
      panelRef.current?.querySelector(selector)?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [saveStatus, saveError, fieldErrorId, actionError, dirtyGuardOpen]);

  const dirtyGuardBusy = saveStatus === "saving" || flushingFields;

  return (
    <div
      className="panel-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          requestLeave(onClose);
        }
      }}
    >
      <aside
        ref={panelRef}
        className="task-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Задача"
        tabIndex={-1}
      >
        <header className="task-panel-header">
          <div>
            <p className="eyebrow">{task ? task.humanId : "Задача"}</p>
            <h2>{task ? task.title : "Задача"}</h2>
            {task?.mirrorOfTaskId ? (
              <button
                type="button"
                className="task-mirror-badge"
                title="Открыть оригинал задачи"
                aria-label="Зеркало задачи: открыть оригинал"
                onClick={() => {
                  if (task?.mirrorOfTaskId) {
                    onOpenTask(task.mirrorOfTaskId);
                  }
                }}
              >
                <NavIcon name="mirror" size={14} />
                <span>Зеркало · открыть оригинал</span>
              </button>
            ) : null}
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Закрыть"
            title="Закрыть"
            onClick={() => requestLeave(onClose)}
          >
            <NavIcon name="close" size={18} />
          </button>
        </header>
        {task && !loadLoading && !loadError && (
          <nav className="task-mobile-tabs" aria-label="Разделы задачи">
            {(
              [
                ["properties", "Свойства"],
                ["description", "Описание"],
                ["discussion", "Обсуждение"],
                ["subtasks", "Подзадачи"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={mobileTab === id}
                onClick={() => {
                  setMobileTab(id);
                  setMoreMenuOpen(false);
                  if (id === "discussion" || id === "subtasks") {
                    const section = id === "discussion" ? "comments" : "relations";
                    setOpenSections((current) => ({ ...current, [section]: true }));
                  }
                  panelRef.current?.querySelector(".task-panel-body")?.scrollTo(0, 0);
                }}
              >
                {label}
              </button>
            ))}
          </nav>
        )}
        {loadLoading ? (
          <div className="task-panel-body">
            <div className="state-card">Загрузка задачи…</div>
          </div>
        ) : loadError ? (
          <div className="task-panel-body">
            <div className="state-card error">
              <p>{loadError}</p>
            </div>
          </div>
        ) : task ? (
          <div className="task-panel-body" data-tab={mobileTab}>
            {actionError ? (
              <p className="banner error" role="alert">
                {actionError}
              </p>
            ) : null}
            {permissionsError ? (
              <p className="banner warning">Права недоступны: {permissionsError}</p>
            ) : null}
            {readOnly ? (
              <p className="banner muted-banner">Только просмотр: нет прав на редактирование.</p>
            ) : null}
            <div className="task-actions">
              <button
                type="button"
                className="primary small"
                disabled={!canEdit || busy}
                onClick={() =>
                  void handleStatusAction(task.completedAt ? "uncomplete" : "complete")
                }
              >
                {task.completedAt ? "Вернуть в работу" : "Выполнить"}
              </button>
              <button
                type="button"
                className="ghost small"
                disabled={!canEdit || busy}
                onClick={() => void handleStatusAction(task.archivedAt ? "unarchive" : "archive")}
              >
                {task.archivedAt ? "Разархивировать" : "В архив"}
              </button>
              {canManageBoard ? (
                <div className="task-more-wrap" ref={moreMenuRef}>
                  <button
                    type="button"
                    className="icon-button task-more-trigger"
                    aria-label="Ещё действия"
                    aria-haspopup="menu"
                    aria-expanded={moreMenuOpen}
                    aria-controls="task-more-menu"
                    title="Ещё"
                    disabled={busy}
                    onClick={() => setMoreMenuOpen((open) => !open)}
                  >
                    <NavIcon name="more" size={18} />
                  </button>
                  {moreMenuOpen ? (
                    <div id="task-more-menu" className="task-more-menu" role="menu">
                      <button
                        type="button"
                        role="menuitem"
                        className="task-more-item danger"
                        disabled={busy}
                        onClick={() => {
                          setMoreMenuOpen(false);
                          void handleDelete();
                        }}
                      >
                        Удалить навсегда
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
            {task.completedAt ? (
              <p className="muted small">Выполнено: {formatDateTime(task.completedAt)}</p>
            ) : null}
            {task.archivedAt ? (
              <p className="muted small">В архиве: {formatDateTime(task.archivedAt)}</p>
            ) : null}

            <input
              ref={coverInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="sr-only"
              aria-hidden="true"
              tabIndex={-1}
              onChange={(event) => void handleCoverUploadChange(event)}
            />
            {task.coverUrl ? (
              <div className="task-panel-cover">
                {coverFailedUrl === task.coverUrl ? (
                  <div
                    className="card-cover card-cover-fallback"
                    role="img"
                    aria-label="Обложка недоступна"
                  >
                    <NavIcon name="image" size={16} />
                    <span>Обложка недоступна</span>
                  </div>
                ) : (
                  <img
                    src={task.coverUrl}
                    alt={`Обложка задачи ${task.humanId}`}
                    className="task-panel-cover-image"
                    onError={() => setCoverFailedUrl(task.coverUrl)}
                  />
                )}
                {canEdit ? (
                  <div className="button-row">
                    <button
                      type="button"
                      className="ghost small"
                      disabled={busy || coverBusy}
                      onClick={() => coverInputRef.current?.click()}
                    >
                      Заменить обложку
                    </button>
                    <button
                      type="button"
                      className="ghost small"
                      disabled={busy || coverBusy}
                      onClick={() => void handleDeleteCover()}
                    >
                      Удалить обложку
                    </button>
                  </div>
                ) : null}
              </div>
            ) : canEdit ? (
              <div className="task-panel-cover-actions">
                <button
                  type="button"
                  className="ghost small"
                  disabled={busy || coverBusy}
                  onClick={() => coverInputRef.current?.click()}
                >
                  <NavIcon name="image" size={15} />
                  <span>Загрузить обложку…</span>
                </button>
              </div>
            ) : null}

            <fieldset className="task-form" disabled={!canEdit || busy}>
              <label className="field">
                <span>Название</span>
                <input
                  type="text"
                  data-task-field="title"
                  value={draft.title}
                  onChange={(event) => patchDraft({ title: event.target.value })}
                />
              </label>
              <label className="field task-description">
                <span>Описание</span>
                <textarea
                  rows={4}
                  value={draft.description}
                  onChange={(event) => patchDraft({ description: event.target.value })}
                />
              </label>
              <div className="field">
                <span>Цвет задачи</span>
                <div
                  className="column-color-row task-color-row"
                  role="group"
                  aria-label="Цвет задачи"
                >
                  {COLUMN_COLOR_PRESETS.map((preset) => {
                    const active = draft.color === preset.value;
                    const surfaceTone = resolveSurfaceTone(preset.value);
                    return (
                      <button
                        key={preset.value}
                        type="button"
                        className={`column-color-swatch ${active ? "active" : ""}`.trim()}
                        data-surface-swatch={surfaceTone ?? undefined}
                        style={{ background: resolveColorPresetSwatch(preset) }}
                        aria-label={`Цвет задачи: ${preset.label}`}
                        aria-pressed={active}
                        title={preset.label}
                        onClick={() => patchDraft({ color: preset.value })}
                      />
                    );
                  })}
                  <button
                    type="button"
                    className={`column-color-clear ${draft.color === null ? "active" : ""}`.trim()}
                    aria-pressed={draft.color === null}
                    title="Сбросить цвет задачи к умолчанию"
                    onClick={() => patchDraft({ color: null })}
                  >
                    Без цвета
                  </button>
                </div>
              </div>
              <div className="field-grid">
                <label className="field">
                  <span>Приоритет</span>
                  <select
                    value={draft.priority}
                    onChange={(event) =>
                      patchDraft({ priority: event.target.value as TaskPriority })
                    }
                  >
                    {TASK_PRIORITIES.map((priority) => (
                      <option key={priority} value={priority}>
                        {PRIORITY_LABELS[priority]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Статус</span>
                  <select
                    value={draft.columnId}
                    onChange={(event) => patchDraft({ columnId: event.target.value })}
                  >
                    {columns.length === 0 ? (
                      <option value={draft.columnId}>
                        {columnNames.get(draft.columnId) ?? "Колонка недоступна"}
                      </option>
                    ) : (
                      columns.map((column) => (
                        <option key={column.id} value={column.id}>
                          {column.name}
                        </option>
                      ))
                    )}
                  </select>
                </label>
                <label className="field">
                  <span>Срок</span>
                  <input
                    type="date"
                    data-task-field="dueDate"
                    value={draft.dueDate}
                    onChange={(event) => patchDraft({ dueDate: event.target.value })}
                    onBlur={() => flushComplexFieldOnBlur()}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        flushComplexFieldOnBlur(true);
                      }
                    }}
                  />
                  {draft.dueDate ? (
                    <span
                      className={
                        !task?.completedAt && isDueDateOverdue(draft.dueDate, draft.dueTime)
                          ? "small due-overdue"
                          : "muted small"
                      }
                    >
                      {formatDueDate(draft.dueDate, draft.dueTime)}
                    </span>
                  ) : null}
                </label>
                <label className="field">
                  <span>Время</span>
                  <input
                    type="time"
                    value={draft.dueTime}
                    onChange={(event) => patchDraft({ dueTime: event.target.value })}
                    onBlur={() => flushComplexFieldOnBlur()}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        flushComplexFieldOnBlur(true);
                      }
                    }}
                  />
                </label>
                <label className="field">
                  <span>Ответственный</span>
                  <select
                    value={draft.responsible}
                    onChange={(event) => patchDraft({ responsible: event.target.value })}
                  >
                    <option value="">Не назначен</option>
                    {members.map((member) => (
                      <option key={member.userId} value={member.userId}>
                        {member.displayName}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Родительская задача</span>
                  <select
                    value={draft.parentId}
                    onChange={(event) => patchDraft({ parentId: event.target.value })}
                    onBlur={() => flushComplexFieldOnBlur()}
                  >
                    <option value="">Без родительской задачи</option>
                    {task.parentId &&
                    !parentOptions.some((candidate) => candidate.id === task.parentId) ? (
                      <option value={task.parentId}>Недоступная задача</option>
                    ) : null}
                    {parentOptions.map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>
                        {candidate.humanId} — {candidate.title}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <MultiSelectPicker
                label="Назначенные"
                dialogTitle="Назначенные"
                addAriaLabel="Добавить назначенного"
                searchPlaceholder="Поиск участника…"
                searchAriaLabel="Поиск участника"
                emptyLabel="Участников пока нет."
                options={assigneeOptions}
                selected={draft.assignees}
                disabled={!canEdit || busy}
                fallbackLabel={nameForUser}
                onChange={(assignees) => patchDraft({ assignees })}
              />
              <MultiSelectPicker
                label="Теги"
                dialogTitle="Теги"
                addAriaLabel="Добавить тег"
                searchPlaceholder="Поиск тега…"
                searchAriaLabel="Поиск тега"
                emptyLabel="Тегов пока нет."
                options={tagOptions}
                selected={draft.tagIds}
                disabled={!canEdit || busy}
                onChange={(tagIds) => patchDraft({ tagIds })}
              />
            </fieldset>
            <section className="panel-section accordion-section">
              <button
                type="button"
                className="accordion-trigger"
                aria-expanded={openSections.location}
                aria-controls="task-section-location"
                onClick={() => toggleSection("location")}
              >
                <span className="accordion-title">
                  Место
                  {selectedPlace ? (
                    <span className="muted small"> · {selectedPlace.name}</span>
                  ) : draft.address.trim() ? (
                    <span className="muted small"> · задан адрес</span>
                  ) : null}
                </span>
                <span className="accordion-chevron" aria-hidden="true">
                  {openSections.location ? "▾" : "▸"}
                </span>
              </button>
              {openSections.location ? (
                <div id="task-section-location" className="accordion-content">
                  <fieldset className="task-form task-location-form" disabled={!canEdit || busy}>
                    <label className="field">
                      <span>Сохранённое место</span>
                      <select
                        value={draft.placeId}
                        onChange={(event) => handlePlaceSelect(event.target.value)}
                        onBlur={() => flushComplexFieldOnBlur()}
                      >
                        <option value="">Не выбрано</option>
                        {draft.placeId && !places.some((place) => place.id === draft.placeId) ? (
                          <option value={draft.placeId}>
                            {placesLoading ? "Загрузка места…" : "Недоступное место"}
                          </option>
                        ) : null}
                        {places.map((place) => (
                          <option key={place.id} value={place.id}>
                            {place.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    {placesError ? (
                      <p className="banner warning">Список мест недоступен: {placesError}</p>
                    ) : null}
                    {selectedPlace ? (
                      <p className="muted small">
                        Выбрано место: <strong>{selectedPlace.name}</strong> ·{" "}
                        {placeSummary(selectedPlace)}
                      </p>
                    ) : draft.placeId ? (
                      <p className="muted small">
                        Выбрано место: <strong>{draft.placeId}</strong>
                      </p>
                    ) : (
                      <p className="muted small">Место не выбрано.</p>
                    )}
                    <label className="field">
                      <span>Адрес (ad-hoc)</span>
                      <input
                        type="text"
                        value={draft.address}
                        maxLength={PLACE_ADDRESS_MAX_LENGTH}
                        placeholder="Адрес или описание местоположения"
                        onChange={(event) => patchDraft({ address: event.target.value })}
                        onBlur={() => flushComplexFieldOnBlur()}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            flushComplexFieldOnBlur(true);
                          }
                        }}
                      />
                    </label>
                    <div className="field-grid">
                      <label className="field">
                        <span>Широта</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={draft.latitude}
                          placeholder="55.7558"
                          onChange={(event) => patchDraft({ latitude: event.target.value })}
                          onBlur={flushCoordinatesOnBlur}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") {
                              event.preventDefault();
                              flushComplexFieldOnBlur(true);
                            }
                          }}
                        />
                      </label>
                      <label className="field">
                        <span>Долгота</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={draft.longitude}
                          placeholder="37.6173"
                          onChange={(event) => patchDraft({ longitude: event.target.value })}
                          onBlur={flushCoordinatesOnBlur}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") {
                              event.preventDefault();
                              flushComplexFieldOnBlur(true);
                            }
                          }}
                        />
                      </label>
                    </div>
                    <div className="place-coordinate-row">
                      <span className="chip place-coordinate-chip">
                        {formatCoordinates(
                          locationCoordinates?.lat ?? null,
                          locationCoordinates?.lon ?? null,
                        )}
                      </span>
                      <button
                        type="button"
                        className="ghost small"
                        disabled={!canEdit || busy}
                        onClick={handleClearLocation}
                      >
                        Очистить место и адрес
                      </button>
                    </div>
                    <PlaceLocationPicker
                      config={mapsConfig}
                      configLoading={mapsConfigLoading}
                      configError={mapsConfigError}
                      coordinates={locationCoordinates}
                      disabled={!canEdit || busy}
                      compactMap
                      onCoordinatesChange={handleTaskCoordinatesChange}
                      onGeocodeResult={handleTaskGeocodeResult}
                    />
                    {locationError ? (
                      <p className="field-error small" role="alert">
                        {locationError}
                      </p>
                    ) : null}
                  </fieldset>
                </div>
              ) : null}
            </section>

            {fieldsLoading || fieldsError || visibleFieldSettings.length > 0 || canCreateSticker ? (
              <section className="panel-section accordion-section task-fields-section">
                <button
                  type="button"
                  className="accordion-trigger"
                  aria-expanded={openSections.fields}
                  aria-controls="task-section-fields"
                  onClick={() => toggleSection("fields")}
                >
                  <span className="accordion-title">
                    Поля задачи
                    {visibleFieldSettings.length > 0 ? (
                      <span className="accordion-count">{visibleFieldSettings.length}</span>
                    ) : null}
                  </span>
                  <span className="accordion-chevron" aria-hidden="true">
                    {openSections.fields ? "▾" : "▸"}
                  </span>
                </button>
                {openSections.fields ? (
                  <div id="task-section-fields" className="accordion-content">
                    {fieldsLoading ? <p className="muted small">Загрузка полей…</p> : null}
                    {fieldsError ? <p className="banner warning">{fieldsError}</p> : null}
                    {canCreateSticker ? (
                      <div className="task-fields-toolbar">
                        <button
                          type="button"
                          className="ghost small"
                          disabled={!canEdit}
                          onClick={() => setStickerModalOpen(true)}
                        >
                          + Стикер
                        </button>
                      </div>
                    ) : null}
                    {visibleFieldSettings.map((setting) => {
                      const fieldId = setting.fieldId;
                      const chips = buildFieldChips(setting, fieldValues[fieldId], { members });
                      const saving = fieldSaving[fieldId] === true;
                      const fieldError = fieldErrors[fieldId];
                      return (
                        <div key={fieldId} className="task-field-row">
                          {chips.length > 0 ? (
                            <FieldChips chips={chips} className="task-field-chips" />
                          ) : null}
                          {renderFieldEditor(setting)}
                          {saving ? <span className="muted small">Сохранение…</span> : null}
                          {fieldError ? (
                            <span className="field-error small" role="alert">
                              {fieldError}
                            </span>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </section>
            ) : null}

            <section className="panel-section accordion-section" data-section="subtasks">
              <button
                type="button"
                className="accordion-trigger"
                aria-expanded={openSections.relations}
                aria-controls="task-section-relations"
                onClick={() => toggleSection("relations")}
              >
                <span className="accordion-title">
                  Родитель и подзадачи
                  {subtasks.length + (task.parentId ? 1 : 0) > 0 ? (
                    <span className="accordion-count">
                      {subtasks.length + (task.parentId ? 1 : 0)}
                    </span>
                  ) : null}
                </span>
                <span className="accordion-chevron" aria-hidden="true">
                  {openSections.relations ? "▾" : "▸"}
                </span>
              </button>
              {openSections.relations ? (
                <div id="task-section-relations" className="accordion-content">
                  <p className="muted small">
                    Родительская задача:{" "}
                    {task.parentId
                      ? (projectTasks.find((candidate) => candidate.id === task.parentId)
                          ?.humanId ?? "Родительская задача недоступна")
                      : "нет"}
                  </p>
                  <TaskSubtasksSection
                    subtasks={subtasks}
                    canEdit={canEdit}
                    busy={busy}
                    subtaskTitle={subtaskTitle}
                    onSubtaskTitleChange={setSubtaskTitle}
                    onAddSubtask={() => void handleAddSubtask()}
                    onOpenTask={onOpenTask}
                  />
                </div>
              ) : null}
            </section>

            <section className="panel-section accordion-section" data-section="subtasks">
              <button
                type="button"
                className="accordion-trigger"
                aria-expanded={openSections.checklists}
                aria-controls="task-section-checklists"
                onClick={() => toggleSection("checklists")}
              >
                <span className="accordion-title">
                  Чек-листы
                  {task.checklists.length > 0 ? (
                    <span className="accordion-count">{task.checklists.length}</span>
                  ) : null}
                </span>
                <span className="accordion-chevron" aria-hidden="true">
                  {openSections.checklists ? "▾" : "▸"}
                </span>
              </button>
              {openSections.checklists ? (
                <div id="task-section-checklists" className="accordion-content">
                  <TaskChecklistsSection
                    hasChecklists={task.checklists.length > 0}
                    canEdit={canEdit}
                    busy={busy}
                    checklistTitle={checklistTitle}
                    onChecklistTitleChange={setChecklistTitle}
                    onCreateChecklist={() => void handleCreateChecklist()}
                  >
                    {task.checklists.map((checklist) => renderChecklist(checklist))}
                  </TaskChecklistsSection>
                </div>
              ) : null}
            </section>

            {noteBacklinks.length > 0 ? (
              <section className="panel-section">
                <h3>Упоминания в заметках</h3>
                <ul className="note-backlink-list">
                  {groupBacklinks(noteBacklinks).map((group) => {
                    const source = backlinkNotes[group.sourceNoteId];
                    const sourceLabel = source?.title ?? "Заметка недоступна";
                    return (
                      <li key={group.sourceNoteId} className="note-backlink-group">
                        {onOpenNote ? (
                          <button
                            type="button"
                            className="link-button"
                            onClick={() => onOpenNote?.(group.sourceNoteId)}
                          >
                            {sourceLabel}
                          </button>
                        ) : (
                          <span>{sourceLabel}</span>
                        )}
                        <span className="muted small">
                          {group.links
                            .map((link) =>
                              formatBacklinkTarget(link, {
                                tasks: [task, ...projectTasks],
                                notes: Object.values(backlinkNotes),
                              }),
                            )
                            .join(", ")}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null}

            <section className="panel-section accordion-section" data-section="discussion">
              <button
                type="button"
                className="accordion-trigger"
                aria-expanded={openSections.comments}
                aria-controls="task-section-comments"
                onClick={() => toggleSection("comments")}
              >
                <span className="accordion-title">
                  Комментарии
                  {comments.length > 0 ? (
                    <span className="accordion-count">{comments.length}</span>
                  ) : null}
                </span>
                <span className="accordion-chevron" aria-hidden="true">
                  {openSections.comments ? "▾" : "▸"}
                </span>
              </button>
              {openSections.comments ? (
                <div id="task-section-comments" className="accordion-content">
                  {commentsError ? <p className="banner warning">{commentsError}</p> : null}
                  {comments.length > 0 ? (
                    <div className="comments-list">
                      {comments.map((comment) => renderComment(comment))}
                    </div>
                  ) : (
                    <p className="muted small">Комментариев пока нет.</p>
                  )}
                  {canComment ? (
                    <div className="form-stack">
                      <textarea
                        rows={3}
                        value={commentBody}
                        onChange={(event) => setCommentBody(event.target.value)}
                        placeholder="Написать комментарий"
                        aria-label="Новый комментарий"
                      />
                      <div className="button-row end">
                        <button
                          type="button"
                          className="primary small"
                          disabled={busy || !commentBody.trim()}
                          onClick={() => void handleCreateComment()}
                        >
                          Отправить
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="muted small">Нет прав на комментирование.</p>
                  )}
                </div>
              ) : null}
            </section>

            <section className="panel-section accordion-section" data-section="discussion">
              <button
                type="button"
                className="accordion-trigger"
                aria-expanded={openSections.history}
                aria-controls="task-section-history"
                onClick={() => toggleSection("history")}
              >
                <span className="accordion-title">
                  История
                  {activity.length > 0 ? (
                    <span className="accordion-count">{activity.length}</span>
                  ) : null}
                </span>
                <span className="accordion-chevron" aria-hidden="true">
                  {openSections.history ? "▾" : "▸"}
                </span>
              </button>
              {openSections.history ? (
                <div id="task-section-history" className="accordion-content">
                  {activityError ? <p className="banner warning">{activityError}</p> : null}
                  {visibleActivitySlice.visible.length > 0 ? (
                    <>
                      <ul className="activity-list">
                        {visibleActivitySlice.visible.map((event) => {
                          const changes = summarizeActivityChanges(event.changes, activityLookup);
                          return (
                            <li key={event.id} className="activity-item">
                              <div className="activity-head">
                                <strong>{activityLabel(event.type)}</strong>
                                <span className="muted small">
                                  {event.actorId ? nameForUser(event.actorId) : "Система"} ·{" "}
                                  {formatDateTime(event.createdAt)}
                                </span>
                              </div>
                              {changes.length > 0 ? (
                                <ul className="activity-changes">
                                  {changes.map((line, index) => (
                                    <li key={`${event.id}-${index}`}>{line}</li>
                                  ))}
                                </ul>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                      {visibleActivitySlice.hiddenCount > 0 ? (
                        <div className="button-row">
                          <button
                            type="button"
                            className="ghost small"
                            onClick={() => setActivityExpanded(true)}
                          >
                            Показать все ({activity.length})
                          </button>
                        </div>
                      ) : activityExpanded && activity.length > DEFAULT_ACTIVITY_LIMIT ? (
                        <div className="button-row">
                          <button
                            type="button"
                            className="ghost small"
                            onClick={() => setActivityExpanded(false)}
                          >
                            Свернуть
                          </button>
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <p className="muted small">История пока пуста.</p>
                  )}
                </div>
              ) : null}
            </section>
          </div>
        ) : null}
        {task && !loadLoading && !loadError && canEdit ? (
          <footer className="task-panel-footer">
            <div
              className={`task-save-status status-${saveStatus}`}
              role="status"
              aria-live="polite"
            >
              <span className="task-save-dot" aria-hidden="true" />
              <div className="task-save-text">
                <span>{getTaskSaveStatusLabel(saveStatus)}</span>
                {saveError && (saveStatus === "error" || saveStatus === "invalid") ? (
                  <span className="task-save-error small">{saveError}</span>
                ) : null}
              </div>
            </div>
            <div className="task-footer-actions">
              {saveStatus === "error" ? (
                <button
                  type="button"
                  className="primary small"
                  disabled={busy}
                  onClick={() => void handleSave()}
                >
                  Повторить
                </button>
              ) : (
                <button
                  type="button"
                  className="primary small"
                  disabled={busy || !isDirty || saveStatus === "saving"}
                  onClick={() => void handleSave()}
                >
                  {saveStatus === "saving" ? "Сохранение…" : "Сохранить изменения"}
                </button>
              )}
            </div>
          </footer>
        ) : null}
      </aside>
      {stickerModalOpen && task && permissions && typeof document !== "undefined"
        ? createPortal(
            <StickerQuickModal
              workspaceId={permissions.workspaceId}
              projectId={task.projectId}
              onCreated={handleStickerCreated}
              onClose={() => setStickerModalOpen(false)}
            />,
            document.body,
          )
        : null}
      {dirtyGuardOpen && typeof document !== "undefined"
        ? createPortal(
            <div
              className="modal-backdrop dirty-guard-backdrop"
              role="presentation"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) {
                  handleDirtyGuardCancel();
                }
              }}
            >
              <div
                ref={dirtyDialogRef}
                className="modal dirty-guard-dialog"
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="task-dirty-guard-title"
                aria-describedby="task-dirty-guard-desc"
              >
                <h3 id="task-dirty-guard-title">Есть несохранённые изменения</h3>
                <p id="task-dirty-guard-desc" className="muted">
                  {saveError
                    ? `Не удалось сохранить задачу: ${saveError}`
                    : dirtyFieldErrorMessage
                      ? `Не удалось сохранить поле: ${dirtyFieldErrorMessage}`
                      : "Изменения задачи ещё не сохранены. Сохранить их перед закрытием?"}
                </p>
                <div className="button-row end">
                  <button
                    type="button"
                    className="ghost"
                    disabled={dirtyGuardBusy}
                    onClick={handleDirtyGuardCancel}
                  >
                    Отмена
                  </button>
                  <button
                    type="button"
                    className="danger"
                    disabled={dirtyGuardBusy}
                    onClick={handleDirtyGuardDiscard}
                  >
                    Не сохранять
                  </button>
                  <button
                    type="button"
                    className="primary dirty-guard-save"
                    disabled={dirtyGuardBusy}
                    onClick={handleDirtyGuardSave}
                  >
                    {dirtyGuardBusy
                      ? "Сохранение…"
                      : saveStatus === "error" || dirtyFieldErrorMessage
                        ? "Повторить"
                        : "Сохранить"}
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
