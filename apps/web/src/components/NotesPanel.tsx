import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent as ReactFormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  NOTE_LIST_MAX_LIMIT,
  NOTE_SEARCH_MAX_LENGTH,
  NOTE_TITLE_MAX_LENGTH,
  type NoteDto,
  type NoteLinkDto,
  type NoteLinkTargetKind,
  type ProjectDto,
  type ProjectPermissionsDto,
  type TaskDto,
  type WorkspaceDto,
} from "@kanset/shared";
import { api } from "../api";
import { ApiError, errorMessage } from "../lib/errors";
import { buildPaginationParams, fetchAllPaginatedTasks } from "../lib/query";
import {
  applyNoteToolbarAction,
  buildNoteListQuery,
  canActivateInitialNoteFromAsyncResult,
  canActivateNoteFromAsyncResult,
  canEditNote,
  decideInitialNoteNavigation,
  decideProjectWikiNavigation,
  filterAndSortNotes,
  findResolvedNoteLink,
  findTaskIdByHumanId,
  formatBacklinkTarget,
  formatNoteMeta,
  groupBacklinks,
  hasMoreNotes,
  isActiveNoteMutation,
  isNoteDraftDirty,
  isNoteDraftValid,
  isNoteEditorLocked,
  isNoteLinkTasksCacheValid,
  isNoteMutationBlocked,
  matchScopedNoteByTitle,
  mergeNoteLinkTasks,
  mergeNotePages,
  NOTE_SEARCH_DEBOUNCE_MS,
  NOTE_TOOLBAR_ACTIONS,
  noteDraftFromNote,
  type NoteLinkEntities,
  type NoteLinkTasksCacheKey,
  noteExcerpt,
  noteFocusKey,
  noteMatchesSearch,
  notesHaveTaskLinks,
  projectNotesWritable,
  reconcileNotesAfterSave,
  renderNoteMarkdown,
  replaceNoteIfPresent,
  resolveDraftAfterPin,
  resolveDraftAfterSave,
  resolveEffectiveProjectPermissions,
  resolveNoteTitleSearchScope,
  shouldHandleNoteFocus,
  shouldReloadNotesAfterSave,
  type NoteDraft,
  type NoteFocusRequest,
  type NoteMutationKind,
  type NoteToolbarAction,
} from "../lib/notes";

interface NotesPanelProps {
  workspace: WorkspaceDto;
  projectId?: string | null;
  projectPermissions?: ProjectPermissionsDto | null;
  projects?: readonly ProjectDto[];
  tasks?: readonly TaskDto[];
  refreshToken?: number;
  currentUserId: string;
  initialNoteFocus?: NoteFocusRequest | null;
  createNoteNonce?: number;
  onCreateNoteHandled?: () => void;
  onManualNoteSelect?: () => void;
  onOpenTask: (taskId: string) => void;
  onOpenProject?: (projectId: string, options?: { readonly discardConfirmed?: boolean }) => void;
  onDirtyChange?: (dirty: boolean, noteId?: string | null, draftVersion?: number) => void;
  onNotesChanged?: () => void;
}

interface ListErrorState {
  readonly status: number;
  readonly message: string;
}

const makeScopeKey = (workspaceId: string, projectId: string | null): string =>
  `${workspaceId}:${projectId ?? "workspace"}`;

const buildLinkTaskQuery = (limit: number, offset: number): URLSearchParams => {
  const params = buildPaginationParams(limit, offset);
  params.set("archived", "all");
  return params;
};

const withoutNoteFlag = (
  current: Readonly<Record<string, boolean>>,
  noteId: string,
): Record<string, boolean> => {
  if (!current[noteId]) {
    return { ...current };
  }
  const next = { ...current };
  delete next[noteId];
  return next;
};

export function NotesPanel({
  workspace,
  projectId = null,
  projectPermissions = null,
  projects,
  tasks,
  refreshToken = 0,
  currentUserId,
  initialNoteFocus = null,
  createNoteNonce = 0,
  onCreateNoteHandled,
  onManualNoteSelect,
  onOpenTask,
  onOpenProject,
  onDirtyChange,
  onNotesChanged,
}: NotesPanelProps) {
  const scopeProjectId = projectId ?? null;
  const scopeKey = makeScopeKey(workspace.id, scopeProjectId);
  const [notes, setNotes] = useState<NoteDto[]>([]);
  const [listTotal, setListTotal] = useState(0);
  const [nextOffset, setNextOffset] = useState(0);
  const [listLoading, setListLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<ListErrorState | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [relationsVersion, setRelationsVersion] = useState(0);
  const [search, setSearch] = useState("");
  const [searchState, setSearchState] = useState<{
    readonly scopeKey: string;
    readonly value: string;
  }>({ scopeKey, value: "" });
  const appliedSearch = searchState.scopeKey === scopeKey ? searchState.value : "";
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [activeNoteSnapshot, setActiveNoteSnapshot] = useState<NoteDto | null>(null);
  const [draft, setDraft] = useState<NoteDraft | null>(null);
  const [editorTab, setEditorTab] = useState<"edit" | "preview">("edit");
  const [savingNoteIds, setSavingNoteIds] = useState<Record<string, boolean>>({});
  const [pinSavingNoteIds, setPinSavingNoteIds] = useState<Record<string, boolean>>({});
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [noteLinks, setNoteLinks] = useState<NoteLinkDto[]>([]);
  const [backlinks, setBacklinks] = useState<NoteLinkDto[]>([]);
  const [relationsLoading, setRelationsLoading] = useState(false);
  const [relationsError, setRelationsError] = useState<string | null>(null);
  const [sourceNotes, setSourceNotes] = useState<Record<string, NoteDto | null>>({});
  const [linkTasks, setLinkTasks] = useState<TaskDto[]>([]);
  const linkTasksCacheRef = useRef<NoteLinkTasksCacheKey | null>(null);
  const [selectedProjectPermissions, setSelectedProjectPermissions] =
    useState<ProjectPermissionsDto | null>(null);
  const [pendingSelection, setPendingSelection] = useState<{
    readonly start: number;
    readonly end: number;
  } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const initialNoteHandledRef = useRef<string | null>(null);
  const notesRef = useRef<NoteDto[]>(notes);
  const activeNoteIdRef = useRef<string | null>(selectedNoteId);
  const scopeKeyRef = useRef<string>(scopeKey);
  const appliedSearchRef = useRef<string>(appliedSearch);
  const listRequestSeqRef = useRef(0);
  const draftVersionRef = useRef(0);
  const [draftVersion, setDraftVersion] = useState(0);
  const activationSeqRef = useRef(0);
  const openRequestSeqRef = useRef(0);
  const dirtyRef = useRef(false);
  const onDirtyChangeRef = useRef(onDirtyChange);
  const inFlightMutationRef = useRef<Map<string, NoteMutationKind>>(new Map());

  onDirtyChangeRef.current = onDirtyChange;

  useEffect(() => {
    notesRef.current = notes;
  }, [notes]);

  useEffect(() => {
    activeNoteIdRef.current = selectedNoteId;
  }, [selectedNoteId]);

  scopeKeyRef.current = scopeKey;
  appliedSearchRef.current = appliedSearch;

  const captureNavigationOrigin = () => {
    const requestOpenSeq = openRequestSeqRef.current + 1;
    openRequestSeqRef.current = requestOpenSeq;
    return {
      requestScope: scopeKeyRef.current,
      requestNoteId: activeNoteIdRef.current,
      requestDraftVersion: draftVersionRef.current,
      requestSequence: activationSeqRef.current,
      requestOpenSeq,
    };
  };

  const isNavigationOriginCurrent = (origin: {
    readonly requestScope: string;
    readonly requestNoteId: string | null;
    readonly requestDraftVersion: number;
    readonly requestSequence: number;
    readonly requestOpenSeq: number;
  }): boolean =>
    canActivateNoteFromAsyncResult({
      requestScope: origin.requestScope,
      activeScope: scopeKeyRef.current,
      requestNoteId: origin.requestNoteId,
      activeNoteId: activeNoteIdRef.current,
      requestDraftVersion: origin.requestDraftVersion,
      activeDraftVersion: draftVersionRef.current,
      requestSequence: origin.requestSequence,
      activeSequence: activationSeqRef.current,
      requestOpenSeq: origin.requestOpenSeq,
      activeOpenSeq: openRequestSeqRef.current,
    });

  const activateNote = (note: NoteDto | null): void => {
    const nextId = note?.id ?? null;
    const switched = activeNoteIdRef.current !== nextId;
    activationSeqRef.current += 1;
    activeNoteIdRef.current = nextId;
    setSelectedNoteId(nextId);
    setActiveNoteSnapshot(note);
    setDraft(note ? noteDraftFromNote(note) : null);
    setEditorTab("edit");
    setSaveError(null);
    if (switched) {
      setNoteLinks([]);
      setBacklinks([]);
      setRelationsError(null);
    }
  };

  const selectedNote =
    notes.find((note) => note.id === selectedNoteId) ??
    (activeNoteSnapshot?.id === selectedNoteId ? activeNoteSnapshot : null);
  const selectedProjectId = selectedNote?.projectId ?? null;
  const savingSelected = selectedNoteId !== null && Boolean(savingNoteIds[selectedNoteId]);
  const pinSavingSelected = selectedNoteId !== null && Boolean(pinSavingNoteIds[selectedNoteId]);
  const selectedInFlightMutation =
    selectedNoteId !== null ? (inFlightMutationRef.current.get(selectedNoteId) ?? null) : null;
  const selectedMutationLock = {
    savingSelected,
    pinSavingSelected,
    deleting,
    inFlight: selectedInFlightMutation,
  };
  const editorLocked = isNoteEditorLocked(selectedMutationLock);

  useEffect(() => {
    listRequestSeqRef.current += 1;
    activationSeqRef.current += 1;
    openRequestSeqRef.current += 1;
    draftVersionRef.current = 0;
    setDraftVersion(0);
    inFlightMutationRef.current.clear();
    activeNoteIdRef.current = null;
    setNotes([]);
    setListTotal(0);
    setNextOffset(0);
    setLoadingMore(false);
    setSelectedNoteId(null);
    setActiveNoteSnapshot(null);
    setDraft(null);
    setEditorTab("edit");
    setSavingNoteIds({});
    setPinSavingNoteIds({});
    setDeleting(false);
    setSaveError(null);
    setActionError(null);
    setInfoMessage(null);
    setSearch("");
    setSearchState({ scopeKey, value: "" });
    setNoteLinks([]);
    setBacklinks([]);
    setRelationsError(null);
    setSourceNotes({});
    setLinkTasks([]);
    linkTasksCacheRef.current = null;
    setSelectedProjectPermissions(null);
    initialNoteHandledRef.current = null;
  }, [scopeKey]);

  useEffect(() => {
    const normalized = search.trim();
    if (normalized === appliedSearch) {
      return;
    }
    if (normalized.length === 0) {
      setSearchState({ scopeKey, value: "" });
      return;
    }
    const timer = window.setTimeout(() => {
      setSearchState({ scopeKey, value: normalized });
    }, NOTE_SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [search, appliedSearch, scopeKey]);

  useEffect(() => {
    let cancelled = false;
    const requestSeq = listRequestSeqRef.current + 1;
    listRequestSeqRef.current = requestSeq;
    const query = buildNoteListQuery({
      search: appliedSearch,
      limit: NOTE_LIST_MAX_LIMIT,
      offset: 0,
    });
    setListLoading(true);
    setLoadingMore(false);
    setListError(null);
    const request = scopeProjectId
      ? api.listProjectNotes(scopeProjectId, query)
      : api.listWorkspaceNotes(workspace.id, query);
    request
      .then((response) => {
        if (cancelled || listRequestSeqRef.current !== requestSeq) {
          return;
        }
        setNotes(response.notes);
        setListTotal(response.total);
        setNextOffset(response.offset + response.notes.length);
      })
      .catch((caught) => {
        if (cancelled || listRequestSeqRef.current !== requestSeq) {
          return;
        }
        setNotes([]);
        setListTotal(0);
        setNextOffset(0);
        setListError({
          status: caught instanceof ApiError ? caught.status : 0,
          message: errorMessage(caught),
        });
      })
      .finally(() => {
        if (!cancelled && listRequestSeqRef.current === requestSeq) {
          setListLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workspace.id, scopeProjectId, appliedSearch, reloadVersion]);

  useEffect(() => {
    if (listLoading) {
      return;
    }
    if (shouldHandleNoteFocus(initialNoteFocus, initialNoteHandledRef.current)) {
      return;
    }
    if (
      selectedNoteId &&
      (notes.some((note) => note.id === selectedNoteId) ||
        activeNoteSnapshot?.id === selectedNoteId)
    ) {
      return;
    }
    if (appliedSearch.length > 0) {
      return;
    }
    if (notes.length === 0) {
      if (selectedNoteId) {
        activateNote(null);
      }
      return;
    }
    const ordered = filterAndSortNotes(notes, "");
    const first = ordered[0] ?? notes[0];
    if (!first) {
      return;
    }
    activateNote(first);
  }, [notes, listLoading, selectedNoteId, activeNoteSnapshot, initialNoteFocus, appliedSearch]);

  useEffect(() => {
    if (!initialNoteFocus || listLoading || listError) {
      return;
    }
    const focusKey = noteFocusKey(initialNoteFocus);
    if (!shouldHandleNoteFocus(initialNoteFocus, initialNoteHandledRef.current)) {
      return;
    }
    const targetNoteId = initialNoteFocus.id;
    const decision = decideInitialNoteNavigation({
      targetNoteId,
      activeNoteId: activeNoteIdRef.current,
      isDirty: dirtyRef.current,
      confirmedDiscard: initialNoteFocus.discardConfirmed ? true : undefined,
    });
    if (decision === "already_active") {
      initialNoteHandledRef.current = focusKey;
      return;
    }
    let discardConfirmed = Boolean(initialNoteFocus.discardConfirmed);
    if (decision === "confirm_required") {
      const confirmed = window.confirm("Есть несохранённые изменения. Переключить заметку?");
      const afterConfirm = decideInitialNoteNavigation({
        targetNoteId,
        activeNoteId: activeNoteIdRef.current,
        isDirty: dirtyRef.current,
        confirmedDiscard: confirmed,
      });
      if (afterConfirm === "blocked_dirty") {
        initialNoteHandledRef.current = focusKey;
        setInfoMessage("Переход к заметке отменён: есть несохранённые изменения.");
        return;
      }
      discardConfirmed = confirmed;
    }
    const existing = notesRef.current.find((note) => note.id === targetNoteId);
    if (existing) {
      initialNoteHandledRef.current = focusKey;
      activateNote(existing);
      setInfoMessage(null);
      return;
    }
    let cancelled = false;
    const origin = {
      ...captureNavigationOrigin(),
      draftDirtyAtRequest: dirtyRef.current,
      discardConfirmed,
    };
    api
      .getNote(targetNoteId)
      .then((loaded) => {
        if (cancelled || scopeKeyRef.current !== origin.requestScope) {
          return;
        }
        initialNoteHandledRef.current = focusKey;
        const allowed = canActivateInitialNoteFromAsyncResult({
          requestScope: origin.requestScope,
          activeScope: scopeKeyRef.current,
          requestNoteId: origin.requestNoteId,
          activeNoteId: activeNoteIdRef.current,
          requestDraftVersion: origin.requestDraftVersion,
          activeDraftVersion: draftVersionRef.current,
          requestSequence: origin.requestSequence,
          activeSequence: activationSeqRef.current,
          requestOpenSeq: origin.requestOpenSeq,
          activeOpenSeq: openRequestSeqRef.current,
          draftDirtyAtRequest: origin.draftDirtyAtRequest,
          draftDirtyNow: dirtyRef.current,
          discardConfirmed: origin.discardConfirmed,
        });
        if (allowed) {
          activateNote(loaded);
          setInfoMessage(null);
        } else if (
          dirtyRef.current &&
          origin.requestNoteId === activeNoteIdRef.current &&
          openRequestSeqRef.current === origin.requestOpenSeq &&
          activationSeqRef.current === origin.requestSequence
        ) {
          setInfoMessage("Переход к заметке отменён: есть несохранённые изменения.");
        }
      })
      .catch((caught) => {
        if (!cancelled && scopeKeyRef.current === origin.requestScope) {
          initialNoteHandledRef.current = focusKey;
          if (
            canActivateInitialNoteFromAsyncResult({
              requestScope: origin.requestScope,
              activeScope: scopeKeyRef.current,
              requestNoteId: origin.requestNoteId,
              activeNoteId: activeNoteIdRef.current,
              requestDraftVersion: origin.requestDraftVersion,
              activeDraftVersion: draftVersionRef.current,
              requestSequence: origin.requestSequence,
              activeSequence: activationSeqRef.current,
              requestOpenSeq: origin.requestOpenSeq,
              activeOpenSeq: openRequestSeqRef.current,
              draftDirtyAtRequest: origin.draftDirtyAtRequest,
              draftDirtyNow: dirtyRef.current,
              discardConfirmed: origin.discardConfirmed,
            })
          ) {
            setActionError(errorMessage(caught));
          }
        }
      });
    return () => {
      cancelled = true;
    };
  }, [initialNoteFocus, listLoading, listError, scopeKey]);

  useEffect(() => {
    if (!selectedNoteId) {
      setNoteLinks([]);
      setBacklinks([]);
      setRelationsLoading(false);
      setRelationsError(null);
      return;
    }
    let cancelled = false;
    setRelationsLoading(true);
    setRelationsError(null);
    const linksRequest = api.getNoteLinks(selectedNoteId).catch(() => [] as NoteLinkDto[]);
    const backlinksRequest = api.getNoteBacklinks(selectedNoteId).catch((caught) => {
      if (!cancelled) {
        setRelationsError(errorMessage(caught));
      }
      return [] as NoteLinkDto[];
    });
    Promise.all([linksRequest, backlinksRequest]).then(([links, incoming]) => {
      if (cancelled) {
        return;
      }
      setNoteLinks(links);
      setBacklinks(incoming);
      setRelationsLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedNoteId, reloadVersion, relationsVersion]);

  useEffect(() => {
    if (!selectedProjectId) {
      setSelectedProjectPermissions(null);
      return;
    }
    if (projectPermissions && projectPermissions.projectId === selectedProjectId) {
      setSelectedProjectPermissions(projectPermissions);
      return;
    }
    let cancelled = false;
    setSelectedProjectPermissions((current) =>
      current?.projectId === selectedProjectId ? current : null,
    );
    api
      .getPermissions(selectedProjectId)
      .then((permissions) => {
        if (!cancelled) {
          setSelectedProjectPermissions(permissions);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSelectedProjectPermissions(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedNoteId, selectedProjectId, projectPermissions]);

  useEffect(() => {
    const missing = [...new Set(backlinks.map((link) => link.sourceNoteId))].filter(
      (sourceId) =>
        !notes.some((note) => note.id === sourceId) && sourceNotes[sourceId] === undefined,
    );
    if (missing.length === 0) {
      return;
    }
    let cancelled = false;
    Promise.all(
      missing.map((sourceId) =>
        api
          .getNote(sourceId)
          .then((note): readonly [string, NoteDto | null] => [sourceId, note])
          .catch((): readonly [string, NoteDto | null] => [sourceId, null]),
      ),
    ).then((results) => {
      if (cancelled) {
        return;
      }
      setSourceNotes((current) => {
        const next = { ...current };
        for (const [sourceId, note] of results) {
          next[sourceId] = note;
        }
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [backlinks, notes, sourceNotes]);

  const tasksForLinks = useMemo(() => mergeNoteLinkTasks(tasks, linkTasks), [tasks, linkTasks]);

  const tasksForLinksRef = useRef(tasksForLinks);
  tasksForLinksRef.current = tasksForLinks;

  const draftHasTaskLink = notesHaveTaskLinks([{ body: draft?.body ?? "" }]);
  const linksNeedTasks = useMemo(() => {
    const knownTaskIds = new Set(tasksForLinksRef.current.map((task) => task.id));
    const hasMissingTaskLink = [...noteLinks, ...backlinks].some(
      (link) => link.targetKind === "task" && !knownTaskIds.has(link.targetId),
    );
    return hasMissingTaskLink || draftHasTaskLink || notesHaveTaskLinks(notes);
  }, [noteLinks, backlinks, draftHasTaskLink, notes]);

  useEffect(() => {
    if (!linksNeedTasks) {
      return;
    }
    const cacheKey: NoteLinkTasksCacheKey = { scopeKey, tasks, refreshToken };
    if (isNoteLinkTasksCacheValid(linkTasksCacheRef.current, cacheKey)) {
      return;
    }
    let cancelled = false;
    const request = fetchAllPaginatedTasks((limit, offset) =>
      api.listWorkspaceTasks(workspace.id, buildLinkTaskQuery(limit, offset)),
    );
    request
      .then((loaded) => {
        if (!cancelled) {
          setLinkTasks(loaded);
          linkTasksCacheRef.current = cacheKey;
        }
      })
      .catch(() => {
        // A later change may retry the request.
      });
    return () => {
      cancelled = true;
    };
  }, [linksNeedTasks, scopeKey, tasks, refreshToken, workspace.id]);

  useEffect(() => {
    if (!pendingSelection) {
      return;
    }
    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }
    textarea.focus();
    textarea.setSelectionRange(pendingSelection.start, pendingSelection.end);
    setPendingSelection(null);
  }, [pendingSelection, draft?.body, editorTab]);

  const effectiveProjectPermissions = resolveEffectiveProjectPermissions(
    selectedProjectId,
    projectPermissions,
    selectedProjectPermissions,
  );
  const canEditSelected = selectedNote
    ? canEditNote(selectedNote, currentUserId, workspace.role, effectiveProjectPermissions)
    : false;
  const canCreate = scopeProjectId
    ? projectNotesWritable(projectPermissions ?? null)
    : workspace.role !== "guest";
  const dirty = isNoteDraftDirty(selectedNote, draft);
  dirtyRef.current = dirty;

  useEffect(() => {
    onDirtyChangeRef.current?.(dirty, selectedNoteId, draftVersion);
  }, [dirty, selectedNoteId, draftVersion]);

  useEffect(() => {
    return () => {
      onDirtyChangeRef.current?.(false, null, 0);
    };
  }, []);
  const noteLinkEntities = useMemo<NoteLinkEntities>(() => {
    const mergedNotes = new Map<string, Pick<NoteDto, "id" | "title">>();
    for (const note of notes) {
      mergedNotes.set(note.id, note);
    }
    if (selectedNote) {
      mergedNotes.set(selectedNote.id, selectedNote);
    }
    for (const note of Object.values(sourceNotes)) {
      if (note) {
        mergedNotes.set(note.id, note);
      }
    }
    return {
      projects: projects ?? [],
      tasks: tasksForLinks,
      notes: [...mergedNotes.values()],
    };
  }, [projects, tasksForLinks, notes, selectedNote, sourceNotes]);
  const previewHtml = useMemo(
    () => renderNoteMarkdown(draft?.body ?? "", noteLinkEntities),
    [draft?.body, noteLinkEntities],
  );
  const visibleNotes = useMemo(() => filterAndSortNotes(notes, ""), [notes]);
  const pinnedNotes = visibleNotes.filter((note) => note.pinned);
  const regularNotes = visibleNotes.filter((note) => !note.pinned);
  const backlinkGroups = useMemo(() => groupBacklinks(backlinks), [backlinks]);
  const canLoadMore = hasMoreNotes(nextOffset, listTotal);

  const confirmDiscard = (): boolean =>
    !dirty || window.confirm("Есть несохранённые изменения. Переключить заметку?");

  const selectNote = (note: NoteDto): void => {
    openRequestSeqRef.current += 1;
    if (selectedNoteId === note.id) {
      return;
    }
    if (!confirmDiscard()) {
      return;
    }
    initialNoteHandledRef.current = noteFocusKey(initialNoteFocus);
    activateNote(note);
    setInfoMessage(null);
    if (initialNoteFocus) {
      onManualNoteSelect?.();
    }
  };

  const openNoteById = async (
    noteId: string,
    existingOrigin?: {
      readonly requestScope: string;
      readonly requestNoteId: string | null;
      readonly requestDraftVersion: number;
      readonly requestSequence: number;
      readonly requestOpenSeq: number;
    },
  ): Promise<void> => {
    setActionError(null);
    setInfoMessage(null);
    const existing = notesRef.current.find((note) => note.id === noteId);
    if (existing) {
      if (existingOrigin) {
        if (isNavigationOriginCurrent(existingOrigin)) {
          activateNote(existing);
        }
        return;
      }
      selectNote(existing);
      return;
    }
    if (!existingOrigin && !confirmDiscard()) {
      return;
    }
    const origin = existingOrigin ?? captureNavigationOrigin();
    try {
      const loaded = await api.getNote(noteId);
      if (!isNavigationOriginCurrent(origin)) {
        return;
      }
      activateNote(loaded);
    } catch (caught) {
      if (
        scopeKeyRef.current === origin.requestScope &&
        openRequestSeqRef.current === origin.requestOpenSeq
      ) {
        setActionError(errorMessage(caught));
      }
    }
  };

  const handleSearchSubmit = (event: ReactFormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const normalized = search.trim();
    if (normalized === appliedSearch) {
      setReloadVersion((value) => value + 1);
      return;
    }
    setSearchState({ scopeKey, value: normalized });
  };

  const handleLoadMore = async (): Promise<void> => {
    if (loadingMore || listLoading || !canLoadMore) {
      return;
    }
    const requestSeq = listRequestSeqRef.current;
    const requestScope = scopeKey;
    const query = buildNoteListQuery({
      search: appliedSearch,
      limit: NOTE_LIST_MAX_LIMIT,
      offset: nextOffset,
    });
    setLoadingMore(true);
    setActionError(null);
    try {
      const response = scopeProjectId
        ? await api.listProjectNotes(scopeProjectId, query)
        : await api.listWorkspaceNotes(workspace.id, query);
      if (listRequestSeqRef.current !== requestSeq || scopeKeyRef.current !== requestScope) {
        return;
      }
      setNotes((current) => mergeNotePages(current, response.notes));
      setListTotal(response.total);
      setNextOffset(
        response.notes.length === 0 ? response.total : response.offset + response.notes.length,
      );
    } catch (caught) {
      if (listRequestSeqRef.current === requestSeq && scopeKeyRef.current === requestScope) {
        setActionError(errorMessage(caught));
      }
    } finally {
      if (listRequestSeqRef.current === requestSeq && scopeKeyRef.current === requestScope) {
        setLoadingMore(false);
      }
    }
  };

  const openProjectTarget = (target: string): void => {
    const targetProject = projects?.find((project) => project.id === target);
    if (targetProject) {
      if (!onOpenProject) {
        setInfoMessage(`Проект «${targetProject.name}»: переключение недоступно в этом окне.`);
        return;
      }
      const decision = decideProjectWikiNavigation({
        scopeProjectId,
        targetProjectId: target,
        isDirty: dirtyRef.current,
      });
      if (decision === "same_project") {
        setInfoMessage(`Вы уже в проекте «${targetProject.name}».`);
        return;
      }
      let discardConfirmed = false;
      if (decision === "confirm_required") {
        const confirmed = window.confirm("Есть несохранённые изменения. Перейти к проекту?");
        const afterConfirm = decideProjectWikiNavigation({
          scopeProjectId,
          targetProjectId: target,
          isDirty: dirtyRef.current,
          confirmedDiscard: confirmed,
        });
        if (afterConfirm === "blocked_dirty") {
          setInfoMessage("Переход к проекту отменён: есть несохранённые изменения.");
          return;
        }
        discardConfirmed = confirmed;
      }
      if (discardConfirmed) {
        onOpenProject(target, { discardConfirmed: true });
      } else {
        onOpenProject(target);
      }
      return;
    }
    setInfoMessage(projects ? `Проект ${target} не найден.` : `Проект: ${target}`);
  };

  const navigateResolvedTarget = (targetKind: NoteLinkTargetKind, targetId: string): void => {
    if (targetKind === "note") {
      void openNoteById(targetId);
      return;
    }
    if (targetKind === "task") {
      onOpenTask(targetId);
      return;
    }
    openProjectTarget(targetId);
  };

  const resolveTaskReference = async (target: string): Promise<void> => {
    const localTaskId = findTaskIdByHumanId(tasksForLinksRef.current, target);
    if (localTaskId) {
      onOpenTask(localTaskId);
      return;
    }
    const requestScope = scopeKey;
    try {
      const query = new URLSearchParams();
      query.set("limit", "500");
      query.set("offset", "0");
      const result = await api.listWorkspaceTasks(workspace.id, query);
      if (scopeKeyRef.current !== requestScope) {
        return;
      }
      const remoteTaskId = findTaskIdByHumanId(result.tasks, target);
      if (remoteTaskId) {
        onOpenTask(remoteTaskId);
        return;
      }
    } catch {
      // fall through to the informational message
    }
    if (dirty) {
      setInfoMessage(`Сохраните заметку, чтобы перейти к задаче ${target}.`);
      return;
    }
    setInfoMessage(`Задача ${target} не найдена в доступных задачах.`);
  };

  const resolveNoteTitleReference = async (target: string): Promise<void> => {
    const sourceNote = selectedNote;
    const searchScope = resolveNoteTitleSearchScope({
      scopeProjectId,
      sourceNote,
      hasMore: hasMoreNotes(nextOffset, listTotal),
      activeSearch: appliedSearch,
    });
    if (searchScope.useLocalList) {
      const localMatch = matchScopedNoteByTitle(notesRef.current, target, sourceNote);
      if (localMatch.status === "found") {
        void openNoteById(localMatch.noteId);
        return;
      }
      if (localMatch.status === "ambiguous") {
        setInfoMessage(`Найдено несколько заметок с названием «${target}».`);
        return;
      }
      setInfoMessage(`Заметка «${target}» не найдена.`);
      return;
    }
    if (!confirmDiscard()) {
      return;
    }
    const origin = captureNavigationOrigin();
    const targetProjectId = searchScope.targetProjectId;
    const candidates: NoteDto[] = [];
    let offset = 0;
    try {
      for (;;) {
        const query = buildNoteListQuery({
          search: target,
          limit: NOTE_LIST_MAX_LIMIT,
          offset,
        });
        const response = targetProjectId
          ? await api.listProjectNotes(targetProjectId, query)
          : await api.listWorkspaceNotes(workspace.id, query);
        if (!isNavigationOriginCurrent(origin)) {
          return;
        }
        candidates.push(...response.notes);
        offset = response.offset + response.notes.length;
        if (response.notes.length === 0 || offset >= response.total) {
          break;
        }
      }
    } catch (caught) {
      if (
        scopeKeyRef.current === origin.requestScope &&
        openRequestSeqRef.current === origin.requestOpenSeq
      ) {
        setActionError(errorMessage(caught));
      }
      return;
    }
    const remoteMatch = matchScopedNoteByTitle(candidates, target, sourceNote);
    if (remoteMatch.status === "found") {
      void openNoteById(remoteMatch.noteId, origin);
      return;
    }
    if (remoteMatch.status === "ambiguous") {
      setInfoMessage(`Найдено несколько заметок с названием «${target}».`);
      return;
    }
    setInfoMessage(`Заметка «${target}» не найдена.`);
  };

  const navigateWiki = (kind: string, target: string, raw: string): void => {
    setInfoMessage(null);
    setActionError(null);
    const resolvedLink =
      kind === "note" ||
      kind === "task" ||
      kind === "project" ||
      kind === "task_ref" ||
      kind === "note_title"
        ? findResolvedNoteLink(noteLinks, kind, target, raw)
        : null;
    if (resolvedLink) {
      navigateResolvedTarget(resolvedLink.targetKind, resolvedLink.targetId);
      return;
    }
    if (kind === "note") {
      void openNoteById(target);
      return;
    }
    if (kind === "task") {
      onOpenTask(target);
      return;
    }
    if (kind === "project") {
      openProjectTarget(target);
      return;
    }
    if (kind === "task_ref") {
      void resolveTaskReference(target);
      return;
    }
    if (kind === "note_title") {
      void resolveNoteTitleReference(target);
      return;
    }
    setInfoMessage(`Ссылка ${raw} не разрешена.`);
  };

  const navigateLink = (link: NoteLinkDto): void => {
    setInfoMessage(null);
    setActionError(null);
    navigateResolvedTarget(link.targetKind, link.targetId);
  };

  const handlePreviewClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const targetElement = event.target;
    if (!(targetElement instanceof Element)) {
      return;
    }
    const wikiLink = targetElement.closest<HTMLAnchorElement>("a[data-wiki-kind]");
    if (!wikiLink) {
      return;
    }
    event.preventDefault();
    const kind = wikiLink.dataset.wikiKind;
    const target = wikiLink.dataset.wikiTarget;
    if (!kind || !target) {
      return;
    }
    navigateWiki(kind, target, wikiLink.dataset.wikiRaw ?? wikiLink.textContent ?? "");
  };

  const handleCreate = async (): Promise<void> => {
    if (creating) {
      return;
    }
    if (!canCreate) {
      setActionError("Недостаточно прав для создания заметок.");
      return;
    }
    if (!confirmDiscard()) {
      return;
    }
    const origin = captureNavigationOrigin();
    setCreating(true);
    setActionError(null);
    setInfoMessage(null);
    setSaveError(null);
    try {
      const input = { title: "Новая заметка", body: "", pinned: false };
      const created = scopeProjectId
        ? await api.createProjectNote(scopeProjectId, input)
        : await api.createWorkspaceNote(workspace.id, input);
      if (scopeKeyRef.current !== origin.requestScope) {
        return;
      }
      if (noteMatchesSearch(created, appliedSearchRef.current)) {
        setNotes((current) => mergeNotePages([created], current));
        setListTotal((current) => current + 1);
        setNextOffset((current) => current + 1);
      }
      if (isNavigationOriginCurrent(origin)) {
        activateNote(created);
      } else {
        setInfoMessage(`Заметка «${created.title}» создана.`);
      }
      setRelationsVersion((value) => value + 1);
      onNotesChanged?.();
    } catch (caught) {
      if (scopeKeyRef.current === origin.requestScope) {
        setActionError(errorMessage(caught));
      }
    } finally {
      if (scopeKeyRef.current === origin.requestScope) {
        setCreating(false);
      }
    }
  };

  const handledCreateNonceRef = useRef(0);
  const handleCreateRef = useRef(handleCreate);
  handleCreateRef.current = handleCreate;
  const onCreateNoteHandledRef = useRef(onCreateNoteHandled);
  onCreateNoteHandledRef.current = onCreateNoteHandled;

  useEffect(() => {
    if (!createNoteNonce || handledCreateNonceRef.current === createNoteNonce) {
      return;
    }
    if (listLoading) {
      return;
    }
    handledCreateNonceRef.current = createNoteNonce;
    onCreateNoteHandledRef.current?.();
    if (!listError && canCreate) {
      void handleCreateRef.current();
    }
  }, [createNoteNonce, listLoading, listError, canCreate]);

  const handleSave = async (): Promise<void> => {
    if (!selectedNote || !draft || !canEditSelected) {
      return;
    }
    const requestNoteId = selectedNote.id;
    const requestScope = scopeKey;
    const requestDraft = draft;
    if (
      isNoteMutationBlocked("save", {
        savingSelected,
        pinSavingSelected,
        deleting,
        inFlight: inFlightMutationRef.current.get(requestNoteId) ?? null,
      })
    ) {
      return;
    }
    if (!isNoteDraftValid(requestDraft)) {
      setSaveError("Укажите название заметки.");
      return;
    }
    inFlightMutationRef.current.set(requestNoteId, "save");
    setSavingNoteIds((current) => ({ ...current, [requestNoteId]: true }));
    setSaveError(null);
    setActionError(null);
    try {
      const updated = await api.updateNote(requestNoteId, {
        title: requestDraft.title.trim(),
        body: requestDraft.body,
        pinned: requestDraft.pinned,
      });
      if (scopeKeyRef.current !== requestScope) {
        return;
      }
      const activeSearch = appliedSearchRef.current;
      const mustReloadList = shouldReloadNotesAfterSave(activeSearch);
      setNotes((current) => reconcileNotesAfterSave(current, updated, activeSearch));
      setActiveNoteSnapshot((current) => (current?.id === updated.id ? updated : current));
      setDraft((current) =>
        resolveDraftAfterSave(current, updated, {
          requestNoteId,
          requestScope,
          activeNoteId: activeNoteIdRef.current,
          activeScope: scopeKeyRef.current,
        }),
      );
      if (mustReloadList) {
        setReloadVersion((value) => value + 1);
      } else {
        setRelationsVersion((value) => value + 1);
      }
      onNotesChanged?.();
    } catch (caught) {
      if (
        isActiveNoteMutation({
          requestNoteId,
          requestScope,
          activeNoteId: activeNoteIdRef.current,
          activeScope: scopeKeyRef.current,
        })
      ) {
        setSaveError(errorMessage(caught));
      }
    } finally {
      inFlightMutationRef.current.delete(requestNoteId);
      if (scopeKeyRef.current === requestScope) {
        setSavingNoteIds((current) => withoutNoteFlag(current, requestNoteId));
      }
    }
  };

  const handleTogglePin = async (): Promise<void> => {
    if (!selectedNote || !canEditSelected) {
      return;
    }
    const requestNoteId = selectedNote.id;
    const requestScope = scopeKey;
    const nextPinned = !selectedNote.pinned;
    if (
      isNoteMutationBlocked("pin", {
        savingSelected,
        pinSavingSelected,
        deleting,
        inFlight: inFlightMutationRef.current.get(requestNoteId) ?? null,
      })
    ) {
      return;
    }
    inFlightMutationRef.current.set(requestNoteId, "pin");
    setPinSavingNoteIds((current) => ({ ...current, [requestNoteId]: true }));
    setSaveError(null);
    setActionError(null);
    try {
      const updated = await api.updateNote(requestNoteId, {
        pinned: nextPinned,
      });
      if (scopeKeyRef.current !== requestScope) {
        return;
      }
      setNotes((current) => replaceNoteIfPresent(current, updated));
      setActiveNoteSnapshot((current) => (current?.id === updated.id ? updated : current));
      setDraft((current) =>
        resolveDraftAfterPin(current, updated, {
          requestNoteId,
          requestScope,
          activeNoteId: activeNoteIdRef.current,
          activeScope: scopeKeyRef.current,
        }),
      );
      onNotesChanged?.();
    } catch (caught) {
      if (
        isActiveNoteMutation({
          requestNoteId,
          requestScope,
          activeNoteId: activeNoteIdRef.current,
          activeScope: scopeKeyRef.current,
        })
      ) {
        setSaveError(errorMessage(caught));
      }
    } finally {
      inFlightMutationRef.current.delete(requestNoteId);
      if (scopeKeyRef.current === requestScope) {
        setPinSavingNoteIds((current) => withoutNoteFlag(current, requestNoteId));
      }
    }
  };

  const handleDelete = async (note: NoteDto): Promise<void> => {
    const requestNoteId = note.id;
    if (
      isNoteMutationBlocked("delete", {
        savingSelected,
        pinSavingSelected,
        deleting,
        inFlight: inFlightMutationRef.current.get(requestNoteId) ?? null,
      })
    ) {
      return;
    }
    if (!window.confirm(`Удалить заметку «${note.title}»?`)) {
      return;
    }
    const requestScope = scopeKey;
    inFlightMutationRef.current.set(requestNoteId, "delete");
    setDeleting(true);
    setActionError(null);
    setSaveError(null);
    try {
      await api.deleteNote(requestNoteId);
      if (scopeKeyRef.current !== requestScope) {
        return;
      }
      const wasListed = notesRef.current.some((item) => item.id === requestNoteId);
      if (wasListed) {
        setNotes((current) => current.filter((item) => item.id !== requestNoteId));
        setListTotal((current) => Math.max(0, current - 1));
        setNextOffset((current) => Math.max(0, current - 1));
      }
      setActiveNoteSnapshot((current) => (current?.id === requestNoteId ? null : current));
      setRelationsVersion((value) => value + 1);
      if (activeNoteIdRef.current === requestNoteId) {
        activateNote(null);
      }
      onNotesChanged?.();
    } catch (caught) {
      if (scopeKeyRef.current === requestScope) {
        setActionError(errorMessage(caught));
      }
    } finally {
      inFlightMutationRef.current.delete(requestNoteId);
      if (scopeKeyRef.current === requestScope) {
        setDeleting(false);
      }
    }
  };

  const applyToolbar = (action: NoteToolbarAction): void => {
    if (!draft || !canEditSelected || editorLocked) {
      return;
    }
    const textarea = textareaRef.current;
    const start = textarea ? textarea.selectionStart : draft.body.length;
    const end = textarea ? textarea.selectionEnd : draft.body.length;
    const result = applyNoteToolbarAction(draft.body, start, end, action);
    draftVersionRef.current += 1;
    setDraftVersion(draftVersionRef.current);
    setDraft({ ...draft, body: result.value });
    setPendingSelection({ start: result.selectionStart, end: result.selectionEnd });
    setSaveError(null);
  };

  const handleEditorKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void handleSave();
    }
  };

  const sourceTitle = (sourceId: string): string =>
    notes.find((note) => note.id === sourceId)?.title ??
    (activeNoteSnapshot?.id === sourceId ? activeNoteSnapshot.title : undefined) ??
    sourceNotes[sourceId]?.title ??
    `Заметка ${sourceId.slice(0, 8)}`;

  const renderNoteCard = (note: NoteDto) => (
    <li key={note.id}>
      <button
        type="button"
        className={`note-card ${note.id === selectedNoteId ? "active" : ""}`}
        aria-current={note.id === selectedNoteId ? "true" : undefined}
        onClick={() => selectNote(note)}
      >
        <span className="note-card-head">
          <span className="note-card-title">{note.title}</span>
          {note.pinned ? <span className="note-pin">Закреплена</span> : null}
        </span>
        <span className="note-card-excerpt">
          {noteExcerpt(note.body, undefined, noteLinkEntities) || "Пустой текст"}
        </span>
        <span className="note-card-meta muted small">{formatNoteMeta(note)}</span>
      </button>
    </li>
  );

  if (listError) {
    return (
      <section className="notes-panel notes-panel-state" aria-label="Заметки">
        <div className="state-card error" role="alert">
          <h2>
            {listError.status === 403
              ? "Нет доступа к заметкам"
              : listError.status === 404
                ? "Заметки не найдены или недоступны"
                : "Заметки недоступны"}
          </h2>
          <p>{listError.message}</p>
          <button
            type="button"
            className="ghost small"
            onClick={() => setReloadVersion((value) => value + 1)}
          >
            Повторить
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="notes-panel" aria-label="Заметки">
      <header className="notes-header">
        <div className="notes-header-title">
          <span className="muted small">
            {scopeProjectId ? "Заметки проекта" : "Заметки пространства"} ·{" "}
            {listTotal > notes.length ? `${notes.length} из ${listTotal}` : listTotal}
          </span>
        </div>
        <button
          type="button"
          className="primary small"
          disabled={creating || !canCreate}
          title={!canCreate ? "Недостаточно прав для создания заметок." : undefined}
          onClick={() => void handleCreate()}
        >
          {creating ? "Создание…" : "Новая заметка"}
        </button>
      </header>
      {!canCreate ? (
        <p className="banner muted-banner">
          Только просмотр: нет прав на создание и редактирование заметок.
        </p>
      ) : null}
      {actionError ? (
        <div className="banner error" role="alert">
          <span>{actionError}</span>
          <button type="button" className="ghost small" onClick={() => setActionError(null)}>
            Закрыть
          </button>
        </div>
      ) : null}
      {infoMessage ? (
        <div className="banner muted-banner" role="status">
          <span>{infoMessage}</span>
          <button type="button" className="ghost small" onClick={() => setInfoMessage(null)}>
            Закрыть
          </button>
        </div>
      ) : null}
      <div className="notes-layout">
        <aside className="notes-list" aria-label="Список заметок">
          <form className="note-search-form" role="search" onSubmit={handleSearchSubmit}>
            <input
              type="search"
              className="note-search-input"
              value={search}
              maxLength={NOTE_SEARCH_MAX_LENGTH}
              placeholder="Поиск заметок"
              aria-label="Поиск заметок"
              onChange={(event) => setSearch(event.target.value)}
            />
          </form>
          {listLoading ? (
            <p className="muted small">Загрузка заметок…</p>
          ) : visibleNotes.length === 0 ? (
            <p className="muted small">
              {appliedSearch.length > 0
                ? "Ничего не найдено."
                : "Заметок пока нет. Создайте первую."}
            </p>
          ) : (
            <div className="notes-sections">
              {pinnedNotes.length > 0 ? (
                <section className="notes-group" aria-label="Закреплённые заметки">
                  <h3>Закреплённые</h3>
                  <ul className="note-cards">{pinnedNotes.map(renderNoteCard)}</ul>
                </section>
              ) : null}
              {regularNotes.length > 0 ? (
                <section className="notes-group" aria-label="Остальные заметки">
                  {pinnedNotes.length > 0 ? <h3>Остальные</h3> : null}
                  <ul className="note-cards">{regularNotes.map(renderNoteCard)}</ul>
                </section>
              ) : null}
              {canLoadMore ? (
                <button
                  type="button"
                  className="ghost small note-load-more"
                  disabled={loadingMore || listLoading}
                  onClick={() => void handleLoadMore()}
                >
                  {loadingMore ? "Загрузка…" : `Показать ещё (${notes.length} из ${listTotal})`}
                </button>
              ) : null}
            </div>
          )}
        </aside>
        {selectedNote && draft ? (
          <section
            className="note-editor"
            aria-label="Редактор заметки"
            onKeyDown={handleEditorKeyDown}
          >
            <header className="note-editor-head">
              <div className="note-title-row">
                <input
                  type="text"
                  className="note-title-input"
                  aria-label="Название заметки"
                  placeholder="Название заметки"
                  value={draft.title}
                  maxLength={NOTE_TITLE_MAX_LENGTH}
                  disabled={!canEditSelected || editorLocked}
                  onChange={(event) => {
                    draftVersionRef.current += 1;
                    setDraftVersion(draftVersionRef.current);
                    setDraft({ ...draft, title: event.target.value });
                    setSaveError(null);
                  }}
                />
              </div>
              <div className="note-editor-actions">
                <button
                  type="button"
                  className="ghost small"
                  aria-pressed={selectedNote.pinned}
                  disabled={!canEditSelected || editorLocked || pinSavingSelected}
                  onClick={() => void handleTogglePin()}
                >
                  {selectedNote.pinned ? "Открепить" : "Закрепить"}
                </button>
                <button
                  type="button"
                  className="danger small"
                  disabled={
                    !canEditSelected || isNoteMutationBlocked("delete", selectedMutationLock)
                  }
                  onClick={() => void handleDelete(selectedNote)}
                >
                  {deleting ? "Удаление…" : "Удалить"}
                </button>
              </div>
            </header>
            {!canEditSelected ? (
              <p className="banner muted-banner">
                Только просмотр: нет прав на редактирование этой заметки.
              </p>
            ) : null}
            {dirty ? (
              <p className="note-dirty" role="status">
                Есть несохранённые изменения
              </p>
            ) : null}
            {saveError ? (
              <p className="banner error" role="alert">
                {saveError}
              </p>
            ) : null}
            <div className="tabs note-editor-tabs" role="tablist" aria-label="Режим заметки">
              <button
                type="button"
                role="tab"
                aria-selected={editorTab === "edit"}
                className={`tab ${editorTab === "edit" ? "active" : ""}`}
                onClick={() => setEditorTab("edit")}
              >
                Редактор
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={editorTab === "preview"}
                className={`tab ${editorTab === "preview" ? "active" : ""}`}
                onClick={() => setEditorTab("preview")}
              >
                Предпросмотр
              </button>
            </div>
            {editorTab === "edit" ? (
              <>
                <div className="note-toolbar" role="toolbar" aria-label="Форматирование markdown">
                  {NOTE_TOOLBAR_ACTIONS.map((definition) => (
                    <button
                      key={definition.action}
                      type="button"
                      className="ghost small"
                      title={definition.title}
                      disabled={!canEditSelected || editorLocked}
                      onClick={() => applyToolbar(definition.action)}
                    >
                      {definition.label}
                    </button>
                  ))}
                </div>
                <textarea
                  ref={textareaRef}
                  className="note-body-input"
                  aria-label="Текст заметки в формате markdown"
                  value={draft.body}
                  rows={16}
                  disabled={!canEditSelected || editorLocked}
                  placeholder="Пишите заметку в markdown. Wiki-ссылки: [[Название]], [[task:ID]], [[project:ID]]."
                  onChange={(event) => {
                    draftVersionRef.current += 1;
                    setDraftVersion(draftVersionRef.current);
                    setDraft({ ...draft, body: event.target.value });
                    setSaveError(null);
                  }}
                />
                <p className="muted small">
                  Поддерживается markdown и wiki-ссылки [[Название]], [[task:ID]], [[project:ID]].
                  Сохранить: Ctrl/Cmd+S.
                </p>
                {draft.title.trim().length === 0 ? (
                  <p className="form-error" role="alert">
                    Укажите название заметки.
                  </p>
                ) : null}
              </>
            ) : (
              <div
                className="note-preview markdown-preview"
                role="region"
                aria-label="Предпросмотр заметки"
                onClick={handlePreviewClick}
              >
                {draft.body.trim().length > 0 ? (
                  <div dangerouslySetInnerHTML={{ __html: previewHtml }} />
                ) : (
                  <p className="muted small">Текст заметки пуст.</p>
                )}
              </div>
            )}
            <footer className="note-editor-footer">
              <span className="muted small">{formatNoteMeta(selectedNote)}</span>
              <button
                type="button"
                className="primary small"
                disabled={
                  !canEditSelected ||
                  editorLocked ||
                  pinSavingSelected ||
                  !dirty ||
                  !isNoteDraftValid(draft)
                }
                onClick={() => void handleSave()}
              >
                {savingSelected ? "Сохранение…" : "Сохранить"}
              </button>
            </footer>
            <section className="note-relations" aria-label="Связи заметки">
              {relationsError ? <p className="banner warning">{relationsError}</p> : null}
              {noteLinks.length > 0 ? (
                <div className="panel-section note-links-section">
                  <h3>Ссылки из заметки</h3>
                  <ul className="note-link-list">
                    {noteLinks.map((link) => (
                      <li key={`${link.targetKind}:${link.targetId}:${link.position}`}>
                        <button
                          type="button"
                          className="link-button"
                          onClick={() => navigateLink(link)}
                        >
                          {formatBacklinkTarget(link, noteLinkEntities)}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <div className="panel-section note-backlinks-section">
                <h3>Обратные ссылки</h3>
                {relationsLoading ? (
                  <p className="muted small">Загрузка ссылок…</p>
                ) : backlinkGroups.length === 0 ? (
                  <p className="muted small">Входящих ссылок пока нет.</p>
                ) : (
                  <ul className="note-backlink-list">
                    {backlinkGroups.map((group) => (
                      <li key={group.sourceNoteId} className="note-backlink-group">
                        <button
                          type="button"
                          className="link-button"
                          onClick={() => void openNoteById(group.sourceNoteId)}
                        >
                          {sourceTitle(group.sourceNoteId)}
                        </button>
                        <span className="muted small">
                          {group.links
                            .map((link) => formatBacklinkTarget(link, noteLinkEntities))
                            .join(", ")}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          </section>
        ) : (
          <div className="note-editor note-editor-empty">
            <p className="muted">
              {listLoading ? "Загрузка заметок…" : "Выберите заметку слева или создайте новую."}
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
