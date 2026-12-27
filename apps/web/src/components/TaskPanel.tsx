import { useEffect, useMemo, useRef, useState } from "react";
import {
  PLACE_ADDRESS_MAX_LENGTH,
  TASK_PRIORITIES,
  type ActivityEventDto,
  type ChecklistDto,
  type ColumnDto,
  type CommentDto,
  type GeocodeResultDto,
  type MapsConfigDto,
  type NoteDto,
  type NoteLinkDto,
  type PlaceDto,
  type ProjectFieldSettingDto,
  type ProjectPermissionsDto,
  type TagDto,
  type TaskDto,
  type TaskPriority,
  type UpdateTaskRequest,
  type WorkspaceMemberDto,
} from "@kanset/shared";
import { api } from "../api";
import { describeApiError, errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import {
  buildFieldChips,
  buildFieldEditorDrafts,
  fieldEditorValue,
  parseFieldEditorValue,
  resolveFieldLabel,
  toggleMultiSelectValue,
  type FieldEditorValue,
} from "../lib/fields";
import { attachFocusTrap } from "../lib/focus-trap";
import { activityLabel, formatDateTime, summarizeActivityChanges } from "../lib/format";
import { backlinkLabel, groupBacklinks } from "../lib/notes";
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
  validateTaskLocationDraft,
  type Coordinates,
} from "../lib/places";
import { buildPaginationParams, fetchAllPaginatedTasks } from "../lib/query";
import { PRIORITY_LABELS, collectDescendantIds, resolveTaskFlags } from "../lib/view-utils";
import { FieldChips } from "./FieldChips";
import { PlaceLocationPicker } from "./PlaceLocationPicker";

interface TaskPanelProps {
  taskId: string;
  userId: string;
  onClose: () => void;
  onChanged: () => void;
  onOpenTask: (taskId: string) => void;
  onOpenNote?: (noteId: string) => void;
}

interface TaskDraft {
  title: string;
  description: string;
  priority: TaskPriority;
  dueDate: string;
  dueTime: string;
  columnId: string;
  assignees: string[];
  responsible: string;
  tagIds: string[];
  parentId: string;
  placeId: string;
  address: string;
  latitude: string;
  longitude: string;
}

const createEmptyDraft = (): TaskDraft => ({
  title: "",
  description: "",
  priority: "none",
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
  dueDate: task.dueDate ? task.dueDate.slice(0, 10) : "",
  dueTime: task.dueTime ? task.dueTime.slice(0, 5) : "",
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
  onClose,
  onChanged,
  onOpenTask,
  onOpenNote,
}: TaskPanelProps) {
  const [task, setTask] = useState<TaskDto | null>(null);
  const [draft, setDraft] = useState<TaskDraft>(createEmptyDraft);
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
  const [commentBody, setCommentBody] = useState("");
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingCommentBody, setEditingCommentBody] = useState("");
  const mountedRef = useRef(true);
  const taskIdRef = useRef(taskId);
  const panelRef = useRef<HTMLElement | null>(null);
  const fieldSavingRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    mountedRef.current = true;
    taskIdRef.current = taskId;
    return () => {
      mountedRef.current = false;
    };
  }, [taskId]);

  const isCurrent = (targetTaskId: string): boolean =>
    mountedRef.current && taskIdRef.current === targetTaskId;

  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    return registerEscapeLayer(() => onCloseRef.current(), ESCAPE_LAYER_PRIORITY.modal);
  }, []);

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
    setLoadLoading(true);
    setLoadError(null);
    setTask(null);
    setDraft(createEmptyDraft());
    setPermissions(null);
    setPermissionsError(null);
    setColumns([]);
    setTags([]);
    setMembers([]);
    setPlaces([]);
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
    setFieldSettings([]);
    setFieldValues({});
    setFieldDrafts({});
    setFieldsLoading(false);
    setFieldsError(null);
    setFieldSaving({});
    setFieldErrors({});
    fieldSavingRef.current.clear();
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
        setTask(loaded);
        setDraft(toDraft(loaded));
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
        setFieldSettings(settings);
        setFieldValues(values.fieldValues);
        setFieldDrafts(buildFieldEditorDrafts(visibleSettings, values.fieldValues));
        setFieldErrors({});
      })
      .catch((caught) => {
        if (!cancelled) {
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
      })
      .catch((caught) => {
        if (!cancelled) {
          setPermissions(null);
          setPermissionsError(errorMessage(caught));
        }
      });
    api
      .listColumns(projectId)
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
  const canComment = flags?.comment ?? false;
  const canManageBoard = flags?.manage_board ?? false;
  const readOnly = permissions !== null && !canEdit;
  const memberNames = useMemo(
    () => new Map(members.map((member) => [member.userId, member.displayName])),
    [members],
  );
  const columnNames = useMemo(
    () => new Map(columns.map((column) => [column.id, column.name])),
    [columns],
  );
  const nameForUser = (id: string): string => memberNames.get(id) ?? id;
  const descendants = useMemo(
    () => (task ? collectDescendantIds(projectTasks, task.id) : new Set<string>()),
    [projectTasks, task],
  );
  const parentOptions = projectTasks.filter((candidate) => !descendants.has(candidate.id));
  const subtasks = task ? projectTasks.filter((candidate) => candidate.parentId === task.id) : [];
  const selectedPlace = places.find((place) => place.id === draft.placeId) ?? null;
  const parsedLocationCoordinates = parseCoordinatesInput(draft.latitude, draft.longitude);
  const locationCoordinates = parsedLocationCoordinates.ok ? parsedLocationCoordinates.value : null;

  const patchDraft = (patch: Partial<TaskDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setLocationError(null);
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
    setDraft((current) => applyGeocodeResultToTaskLocationDraft(current, result));
    setLocationError(null);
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

  const handleSave = async () => {
    if (!task || !canEdit) {
      return;
    }
    if (!draft.title.trim()) {
      setActionError("Укажите название задачи.");
      return;
    }
    if (draft.dueTime && !draft.dueDate) {
      setActionError("Укажите дату, чтобы задать время срока.");
      return;
    }
    const location = validateTaskLocationDraft({
      placeId: draft.placeId,
      address: draft.address,
      latitude: draft.latitude,
      longitude: draft.longitude,
    });
    if (!location.ok) {
      setLocationError(describeApiError(400, location.error));
      return;
    }
    setLocationError(null);
    const currentTaskId = task.id;
    setBusy(true);
    setActionError(null);
    try {
      const payload: UpdateTaskRequest = {
        title: draft.title,
        description: draft.description,
        priority: draft.priority,
        dueDate: draft.dueDate || null,
        dueTime: draft.dueTime || null,
        assignees: draft.assignees,
        responsible: draft.responsible || null,
        tagIds: draft.tagIds,
        ...buildTaskLocationPayload(location.value, task, draft),
      };
      if (draft.columnId) {
        payload.columnId = draft.columnId;
      }
      if (draft.parentId !== (task.parentId ?? "")) {
        payload.parentId = draft.parentId || null;
      }
      const updated = await api.updateTask(currentTaskId, payload);
      onChanged();
      if (isCurrent(currentTaskId)) {
        setTask(updated);
        setDraft(toDraft(updated));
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
      const updated =
        action === "complete"
          ? await api.completeTask(currentTaskId)
          : action === "uncomplete"
            ? await api.uncompleteTask(currentTaskId)
            : action === "archive"
              ? await api.archiveTask(currentTaskId)
              : await api.unarchiveTask(currentTaskId);
      onChanged();
      if (isCurrent(currentTaskId)) {
        setTask(updated);
        setDraft(toDraft(updated));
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
                  disabled={busy}
                  onClick={() => void handleDeleteItem(checklist.id, item.id)}
                >
                  ×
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

  const commitFieldValue = async (setting: ProjectFieldSettingDto, rawValue: FieldEditorValue) => {
    if (!task || !canEdit) {
      return;
    }
    const fieldId = setting.fieldId;
    if (fieldSavingRef.current.has(fieldId)) {
      return;
    }
    const parsed = parseFieldEditorValue(
      setting.field.type,
      rawValue,
      setting.field.options,
      setting.required,
    );
    if (!parsed.ok) {
      setFieldErrors((current) => ({
        ...current,
        [fieldId]: describeApiError(400, parsed.error),
      }));
      return;
    }
    const currentTaskId = task.id;
    const previousValue = fieldValues[fieldId];
    const previousDraft = fieldDrafts[fieldId];
    fieldSavingRef.current.add(fieldId);
    setFieldErrors((current) => ({ ...current, [fieldId]: null }));
    setFieldSaving((current) => ({ ...current, [fieldId]: true }));
    setFieldValues((current) => ({ ...current, [fieldId]: parsed.value }));
    try {
      const response = await api.updateTaskFieldValues(currentTaskId, {
        values: { [fieldId]: parsed.value },
      });
      if (isCurrent(currentTaskId)) {
        setFieldValues(response.fieldValues);
        setFieldDrafts((current) => ({
          ...current,
          [fieldId]: fieldEditorValue(setting, response.fieldValues[fieldId]),
        }));
        setActivityVersion((value) => value + 1);
        onChanged();
      }
    } catch (caught) {
      if (isCurrent(currentTaskId)) {
        setFieldValues((current) => {
          const next = { ...current };
          if (previousValue === undefined) {
            delete next[fieldId];
          } else {
            next[fieldId] = previousValue;
          }
          return next;
        });
        setFieldDrafts((current) => ({
          ...current,
          [fieldId]: previousDraft ?? fieldEditorValue(setting, previousValue),
        }));
        setFieldErrors((current) => ({ ...current, [fieldId]: errorMessage(caught) }));
      }
    } finally {
      fieldSavingRef.current.delete(fieldId);
      if (isCurrent(currentTaskId)) {
        setFieldSaving((current) => ({ ...current, [fieldId]: false }));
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
      setFieldDrafts((current) => ({ ...current, [fieldId]: value }));
      setFieldErrors((current) => ({ ...current, [fieldId]: null }));
    };
    const commitString = (value: string) => {
      if (value === fieldEditorValue(setting, fieldValues[fieldId])) {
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

  return (
    <div
      className="panel-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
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
          </div>
          <button type="button" className="icon-button" aria-label="Закрыть" onClick={onClose}>
            ×
          </button>
        </header>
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
          <div className="task-panel-body">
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
                <button
                  type="button"
                  className="danger small"
                  disabled={busy}
                  onClick={() => void handleDelete()}
                >
                  Удалить навсегда
                </button>
              ) : null}
            </div>
            {task.completedAt ? (
              <p className="muted small">Выполнено: {formatDateTime(task.completedAt)}</p>
            ) : null}
            {task.archivedAt ? (
              <p className="muted small">В архиве: {formatDateTime(task.archivedAt)}</p>
            ) : null}

            <fieldset className="task-form" disabled={!canEdit || busy}>
              <label className="field">
                <span>Название</span>
                <input
                  type="text"
                  value={draft.title}
                  onChange={(event) => patchDraft({ title: event.target.value })}
                />
              </label>
              <label className="field">
                <span>Описание</span>
                <textarea
                  rows={4}
                  value={draft.description}
                  onChange={(event) => patchDraft({ description: event.target.value })}
                />
              </label>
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
                        {columnNames.get(draft.columnId) ?? (draft.columnId || "По умолчанию")}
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
                    value={draft.dueDate}
                    onChange={(event) => patchDraft({ dueDate: event.target.value })}
                  />
                </label>
                <label className="field">
                  <span>Время</span>
                  <input
                    type="time"
                    value={draft.dueTime}
                    onChange={(event) => patchDraft({ dueTime: event.target.value })}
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
                  >
                    <option value="">Без родительской задачи</option>
                    {task.parentId &&
                    !parentOptions.some((candidate) => candidate.id === task.parentId) ? (
                      <option value={task.parentId}>{task.parentId}</option>
                    ) : null}
                    {parentOptions.map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>
                        {candidate.humanId} — {candidate.title}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="field">
                <span>Назначенные</span>
                <select
                  multiple
                  size={Math.min(Math.max(members.length, 2), 6)}
                  value={draft.assignees}
                  onChange={(event) =>
                    patchDraft({
                      assignees: Array.from(event.target.selectedOptions).map(
                        (option) => option.value,
                      ),
                    })
                  }
                >
                  {members.map((member) => (
                    <option key={member.userId} value={member.userId}>
                      {member.displayName}
                    </option>
                  ))}
                </select>
                <span className="muted small">Удерживайте Ctrl/Cmd для выбора нескольких.</span>
              </label>
              <label className="field">
                <span>Теги</span>
                <select
                  multiple
                  size={Math.min(Math.max(tags.length, 2), 6)}
                  value={draft.tagIds}
                  onChange={(event) => {
                    const tagIds = Array.from(event.target.selectedOptions).map(
                      (option) => option.value,
                    );
                    patchDraft({ tagIds });
                  }}
                >
                  {tags.map((tag) => (
                    <option key={tag.id} value={tag.id}>
                      {tag.name}
                    </option>
                  ))}
                </select>
              </label>
            </fieldset>
            <fieldset className="task-form task-location-form" disabled={!canEdit || busy}>
              <legend>Место</legend>
              <label className="field">
                <span>Сохранённое место</span>
                <select
                  value={draft.placeId}
                  onChange={(event) => handlePlaceSelect(event.target.value)}
                >
                  <option value="">Не выбрано</option>
                  {draft.placeId && !places.some((place) => place.id === draft.placeId) ? (
                    <option value={draft.placeId}>
                      {placesLoading ? "Загрузка места…" : draft.placeId}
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
            <div className="button-row end">
              <button
                type="button"
                className="primary"
                disabled={!canEdit || busy}
                onClick={() => void handleSave()}
              >
                Сохранить изменения
              </button>
            </div>

            {fieldsLoading || fieldsError || visibleFieldSettings.length > 0 ? (
              <section className="panel-section task-fields-section">
                <h3>Поля задачи</h3>
                {fieldsLoading ? <p className="muted small">Загрузка полей…</p> : null}
                {fieldsError ? <p className="banner warning">{fieldsError}</p> : null}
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
              </section>
            ) : null}

            <section className="panel-section">
              <h3>Родитель и подзадачи</h3>
              <p className="muted small">
                Родительская задача:{" "}
                {task.parentId
                  ? (projectTasks.find((candidate) => candidate.id === task.parentId)?.humanId ??
                    task.parentId)
                  : "нет"}
              </p>
              {subtasks.length > 0 ? (
                <ul className="subtask-list">
                  {subtasks.map((subtask) => (
                    <li key={subtask.id}>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => onOpenTask(subtask.id)}
                      >
                        {subtask.humanId} — {subtask.title}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted small">Подзадач пока нет.</p>
              )}
              {canEdit ? (
                <div className="inline-form">
                  <input
                    type="text"
                    value={subtaskTitle}
                    onChange={(event) => setSubtaskTitle(event.target.value)}
                    placeholder="Новая подзадача"
                    aria-label="Название подзадачи"
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void handleAddSubtask();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="ghost small"
                    disabled={busy || !subtaskTitle.trim()}
                    onClick={() => void handleAddSubtask()}
                  >
                    Добавить
                  </button>
                </div>
              ) : null}
            </section>

            <section className="panel-section">
              <h3>Чек-листы</h3>
              {task.checklists.length > 0 ? (
                task.checklists.map((checklist) => renderChecklist(checklist))
              ) : (
                <p className="muted small">Чек-листов пока нет.</p>
              )}
              {canEdit ? (
                <div className="inline-form">
                  <input
                    type="text"
                    value={checklistTitle}
                    onChange={(event) => setChecklistTitle(event.target.value)}
                    placeholder="Новый чек-лист"
                    aria-label="Название чек-листа"
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void handleCreateChecklist();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="ghost small"
                    disabled={busy || !checklistTitle.trim()}
                    onClick={() => void handleCreateChecklist()}
                  >
                    Создать
                  </button>
                </div>
              ) : null}
            </section>

            {noteBacklinks.length > 0 ? (
              <section className="panel-section">
                <h3>Упоминания в заметках</h3>
                <ul className="note-backlink-list">
                  {groupBacklinks(noteBacklinks).map((group) => {
                    const source = backlinkNotes[group.sourceNoteId];
                    const sourceLabel =
                      source?.title ?? `Заметка ${group.sourceNoteId.slice(0, 8)}`;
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
                          {group.links.map((link) => backlinkLabel(link)).join(", ")}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null}

            <section className="panel-section">
              <h3>Комментарии</h3>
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
            </section>

            <section className="panel-section">
              <h3>История</h3>
              {activityError ? <p className="banner warning">{activityError}</p> : null}
              {activity.length > 0 ? (
                <ul className="activity-list">
                  {activity.map((event) => {
                    const changes = summarizeActivityChanges(event.changes);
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
              ) : (
                <p className="muted small">История пока пуста.</p>
              )}
            </section>
          </div>
        ) : null}
      </aside>
    </div>
  );
}
