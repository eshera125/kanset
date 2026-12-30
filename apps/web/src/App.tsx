import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type {
  ArchivedFilter,
  InvitePreviewResponse,
  ProjectDto,
  UserDto,
  WorkspaceDto,
} from "@kanset/shared";
import { api } from "./api";
import { confirmDiscardComposer } from "./lib/composer";
import { AuthScreen } from "./components/AuthScreen";
import { CalendarSettingsDialog } from "./components/CalendarSettingsDialog";
import { SettingsDialog, type SettingsSection } from "./components/SettingsDialog";
import { GlobalSearchDialog } from "./components/GlobalSearchDialog";
import { InviteAcceptScreen } from "./components/InviteAcceptScreen";
import { WorkspaceSettingsDialog } from "./components/WorkspaceSettingsDialog";
import {
  inviteTokenFromLocation,
  inviteUrls,
  isTerminalInviteError,
  locationWithoutInvite,
} from "./lib/invites";
import { MyTasksView } from "./components/MyTasksView";
import { MembersWorkspace } from "./components/MembersWorkspace";
import { NotesPanel } from "./components/NotesPanel";
import { NotificationBell, NotificationCenter } from "./components/NotificationCenter";
import { EmptyProjectNotice } from "./components/PersonalNotice";
import { PlacesPanel } from "./components/PlacesPanel";
import { ProjectWorkspace } from "./components/ProjectWorkspace";
import { DeleteProjectDialog } from "./components/DeleteProjectDialog";
import { lockScroll } from "./components/BottomSheet";
import {
  SummaryBoardWorkspace,
  useSummaryScope,
  SummarySettings,
} from "./components/SummaryBoardWorkspace";
import { Sidebar } from "./components/Sidebar";
import {
  actionForProject,
  type PendingProjectAction,
  type ProjectMenuAction,
} from "./lib/project-menu";
import { TaskPanel, type TaskPanelGuardHandle } from "./components/TaskPanel";
import { ThemeSwitcher } from "./components/ThemeSwitcher";
import { WorkspaceCalendar } from "./components/WorkspaceCalendar";
import { errorMessage } from "./lib/errors";
import { splitProjectsByArchive } from "./lib/project-archive";
import { taskIdFromSearch, urlWithTask } from "./lib/task-link";
import {
  ESCAPE_LAYER_PRIORITY,
  isOverlayHistoryBusy,
  isOverlayPopState,
  onBackOverlayIdle,
  registerBackLayer,
} from "./lib/escape-stack";
import { APP_DOCUMENT_TITLE, projectDocumentTitle, sectionDocumentTitle } from "./lib/format";
import { attachFocusTrap } from "./lib/focus-trap";
import { resolveGlobalSearchNavigationAction, type GlobalSearchResult } from "./lib/global-search";
import {
  createNoteFocusRequest,
  decideNoteNavigationGuard,
  resolveCreateWorkspaceTransition,
  resolveOpenNoteFromTaskTransition,
  type NoteFocusRequest,
} from "./lib/notes";
import {
  resolveNotificationNavigationAction,
  resolveProjectSelectionAfterLoad,
  type NotificationNavigation,
} from "./lib/notifications";
import { isBrowserOffline, resolveBootFailure } from "./lib/offline";
import {
  decideAppUpdateAction,
  parseStartupView,
  resolveWorkspaceSelectNav,
  shouldShowUpdateBanner,
  type StartupView,
} from "./lib/pwa";
import {
  activateAppUpdate,
  allowDirtyUpdateReloadOnce,
  clearDirtyUpdateReloadConfirmation,
  flushPendingUpdateReload,
  getPwaSnapshot,
  notifyNotesDirtyChange,
  requestAppInstall,
  setAppUpdateDirtyCheck,
  setAppUpdateDraftVersionCheck,
  subscribePwa,
} from "./lib/pwa-runtime";
import {
  applyAppearance,
  CARD_CODE_STORAGE_KEY,
  CARD_PROJECT_STORAGE_KEY,
  readCardVisibility,
  readColumnColorsEnabled,
  readDefaultCardColor,
  readDefaultColumnColor,
  readPanelAppearance,
  writeColumnColorsEnabled,
  writeCardVisibility,
  writeDefaultCardColor,
  writeDefaultColumnColor,
  writePanelAppearance,
  type PanelAppearance,
} from "./lib/appearance";
import {
  createUserRequestSequence,
  mergeUpdatedUserField,
  type UserRequestToken,
} from "./lib/user-request";
import {
  applyTheme,
  readThemePreference,
  resolveTheme,
  subscribeSystemTheme,
  systemPrefersDark,
  writeThemePreference,
  type ThemePreference,
} from "./lib/theme";
import {
  resolveActiveUploadWallpaperUrl,
  resolveWallpaperScreenState,
  wallpaperBackground,
  wallpaperUploadBackground,
} from "./lib/wallpapers";
import { SyncClient, type SyncStatus } from "./sync/client";
import { projectDocumentName } from "./sync/documents";
import {
  chooseInitialWorkspaceId,
  navStateKey,
  parseNavState,
  parseStartPage,
  resolveEntryNavigation,
  serializeNavState,
  serializeStartPage,
  startPageKey,
  type NavMode,
  type PersistedNavState,
  type StartPagePreference,
} from "./lib/navigation";
import { NavIcon } from "./components/NavIcons";

const SELECTED_WORKSPACE_KEY = "kanset.selectedWorkspace";
const SELECTED_PROJECT_KEY = "kanset.selectedProject";
const MOBILE_DRAWER_QUERY = "(max-width: 900px)";

const readStored = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeStored = (key: string, value: string): void => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // storage may be unavailable
  }
};

const removeStored = (key: string): void => {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // storage may be unavailable
  }
};

const readSession = (key: string): string | null => {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeSession = (key: string, value: string): void => {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // storage may be unavailable
  }
};

const removeSession = (key: string): void => {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // storage may be unavailable
  }
};

export function App() {
  const [inviteToken, setInviteToken] = useState<string | null>(() =>
    typeof window === "undefined"
      ? null
      : inviteTokenFromLocation(window.location.pathname, window.location.search),
  );
  const [invitePreview, setInvitePreview] = useState<InvitePreviewResponse | null>(null);
  const [invitePreviewLoading, setInvitePreviewLoading] = useState(false);
  const [invitePreviewError, setInvitePreviewError] = useState<string | null>(null);
  const [invitePreviewAttempt, setInvitePreviewAttempt] = useState(0);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [workspaceSettingsOpen, setWorkspaceSettingsOpen] = useState(false);
  const [workspaceSettingsFocusDelete, setWorkspaceSettingsFocusDelete] = useState(false);
  const [projectAction, setProjectAction] = useState<PendingProjectAction | null>(null);
  const [accountSettingsOpen, setAccountSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("profile");
  const [searchOpen, setSearchOpen] = useState(false);
  const [booting, setBooting] = useState(true);
  const [bootAttempt, setBootAttempt] = useState(0);
  const [bootError, setBootError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator === "undefined" ? true : navigator.onLine !== false,
  );
  const [dismissedUpdateId, setDismissedUpdateId] = useState<string | null>(null);
  const [pendingUpdate, setPendingUpdate] = useState(false);
  const pwa = useSyncExternalStore(subscribePwa, getPwaSnapshot, getPwaSnapshot);
  const [user, setUser] = useState<UserDto | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceDto[]>([]);
  const [workspacesLoading, setWorkspacesLoading] = useState(false);
  const [workspacesUserId, setWorkspacesUserId] = useState<string | null>(null);
  const workspacesUserIdRef = useRef<string | null>(null);
  const workspacesRequestRef = useRef(0);
  const sessionEpochRef = useRef(0);
  const userRequestSequenceRef = useRef(createUserRequestSequence());
  const wallpaperQueueRef = useRef<Promise<void>>(Promise.resolve());
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [initialStartupView] = useState<StartupView | null>(() => {
    if (typeof window === "undefined") {
      return null;
    }
    return parseStartupView(window.location.search);
  });
  const [navMode, setNavMode] = useState<NavMode>(() => initialStartupView ?? "summary");
  const [startPagePreference, setStartPagePreference] = useState<StartPagePreference | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(() =>
    typeof window === "undefined" ? null : taskIdFromSearch(window.location.search),
  );
  const selectedTaskIdRef = useRef<string | null>(selectedTaskId);
  selectedTaskIdRef.current = selectedTaskId;
  const userRef = useRef<UserDto | null>(user);
  userRef.current = user;
  const inviteTokenRef = useRef<string | null>(inviteToken);
  inviteTokenRef.current = inviteToken;
  const pendingLogoutUrlClearRef = useRef(false);
  const [notesFocus, setNotesFocus] = useState<NoteFocusRequest | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [projectsReloadToken, setProjectsReloadToken] = useState(0);
  const [columnsVersion, setColumnsVersion] = useState(0);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("offline");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem("kanset.sidebarCollapsed") === "true";
    } catch {
      return false;
    }
  });
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notificationUnreadCount, setNotificationUnreadCount] = useState(0);
  const [notificationNotice, setNotificationNotice] = useState<string | null>(null);
  const [deleteProjectTarget, setDeleteProjectTarget] = useState<ProjectDto | null>(null);
  const [themePreference, setThemePreference] = useState<ThemePreference>(() =>
    readThemePreference(),
  );
  const [systemDark, setSystemDark] = useState<boolean>(() => systemPrefersDark());
  const [panelAppearance, setPanelAppearance] = useState<PanelAppearance>(() =>
    readPanelAppearance(),
  );
  const [columnColorsEnabled, setColumnColorsEnabled] = useState<boolean>(() =>
    readColumnColorsEnabled(),
  );
  const [defaultColumnColor, setDefaultColumnColor] = useState<string | null>(() =>
    readDefaultColumnColor(),
  );
  const [defaultCardColor, setDefaultCardColor] = useState<string | null>(() =>
    readDefaultCardColor(),
  );
  const [cardCodeVisible, setCardCodeVisible] = useState(() =>
    readCardVisibility(CARD_CODE_STORAGE_KEY),
  );
  const [cardProjectVisible, setCardProjectVisible] = useState(() =>
    readCardVisibility(CARD_PROJECT_STORAGE_KEY),
  );
  const [failedWallpaperUrl, setFailedWallpaperUrl] = useState<string | null>(null);
  const [userWallpaperChecksum, setUserWallpaperChecksum] = useState<string | null>(null);
  const resolvedTheme = resolveTheme(themePreference, systemDark);
  const authTokenRef = useRef<string | null>(null);
  const syncClientRef = useRef<SyncClient | null>(null);
  const sidebarToggleRef = useRef<HTMLButtonElement | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const pendingProjectRef = useRef<string | null>(null);
  const pendingStartupViewRef = useRef<StartupView | null>(initialStartupView);
  const persistedNavRef = useRef<PersistedNavState | null>(null);
  const startPagePreferenceRef = useRef<StartPagePreference | null>(null);
  const entryNavigationAppliedRef = useRef(false);
  const projectsLoadInFlightRef = useRef(false);
  const pendingUpdateActivationRef = useRef(false);
  const pwaUpdateStatusRef = useRef(pwa.updateStatus);
  pwaUpdateStatusRef.current = pwa.updateStatus;
  const notesFocusNonceRef = useRef(0);
  const taskPanelGuardRef = useRef<TaskPanelGuardHandle | null>(null);
  const composerDirtyRef = useRef(false);
  const handleComposerDirtyChange = useCallback((dirty: boolean) => {
    composerDirtyRef.current = dirty;
  }, []);
  const notesDirtyRef = useRef<{ dirty: boolean; noteId: string | null; draftVersion: number }>({
    dirty: false,
    noteId: null,
    draftVersion: 0,
  });

  const handleNotesDirtyChange = useCallback(
    (dirty: boolean, noteId: string | null = null, draftVersion: number = 0) => {
      notesDirtyRef.current = { dirty, noteId, draftVersion };
      if (dirty) {
        return;
      }
      if (notifyNotesDirtyChange(false) === "reloaded") {
        pendingUpdateActivationRef.current = false;
        setPendingUpdate(false);
        return;
      }
      if (pendingUpdateActivationRef.current) {
        pendingUpdateActivationRef.current = false;
        setPendingUpdate(false);
        if (pwaUpdateStatusRef.current === "available") {
          void activateAppUpdate();
        }
      }
    },
    [],
  );

  const confirmLeaveEditor = useCallback(
    (
      switchesEditorHost: boolean,
      message: string,
      options?: { readonly discardConfirmed?: boolean; readonly targetNoteId?: string | null },
    ): boolean => {
      if (switchesEditorHost && !confirmDiscardComposer(composerDirtyRef.current)) {
        return false;
      }
      const decision = decideNoteNavigationGuard({
        isDirty: notesDirtyRef.current.dirty,
        switchesEditorHost,
        activeNoteId: notesDirtyRef.current.noteId,
        targetNoteId: options?.targetNoteId ?? null,
        confirmedDiscard: options?.discardConfirmed,
      });
      if (decision === "confirm_required") {
        const confirmed = window.confirm(message);
        return (
          decideNoteNavigationGuard({
            isDirty: notesDirtyRef.current.dirty,
            switchesEditorHost,
            activeNoteId: notesDirtyRef.current.noteId,
            targetNoteId: options?.targetNoteId ?? null,
            confirmedDiscard: confirmed,
          }) !== "blocked_dirty"
        );
      }
      return decision !== "blocked_dirty";
    },
    [],
  );

  useEffect(() => {
    applyTheme(resolvedTheme);
  }, [resolvedTheme]);

  useEffect(() => {
    applyAppearance({
      panelAppearance,
      columnColorsEnabled,
      cardCodeVisible,
      cardProjectVisible,
      defaultCardColor,
      defaultColumnColor,
    });
  }, [
    panelAppearance,
    columnColorsEnabled,
    cardCodeVisible,
    cardProjectVisible,
    defaultCardColor,
    defaultColumnColor,
  ]);

  useEffect(() => subscribeSystemTheme((prefersDark) => setSystemDark(prefersDark)), []);

  useEffect(() => {
    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    setOnline(navigator.onLine !== false);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  useEffect(() => {
    if (pwa.updateStatus === "idle") {
      setDismissedUpdateId(null);
      pendingUpdateActivationRef.current = false;
      setPendingUpdate(false);
    }
  }, [pwa.updateStatus]);

  useEffect(() => {
    setAppUpdateDirtyCheck(() => notesDirtyRef.current.dirty);
    setAppUpdateDraftVersionCheck(() => notesDirtyRef.current.draftVersion);
    return () => {
      setAppUpdateDirtyCheck(null);
      setAppUpdateDraftVersionCheck(null);
    };
  }, []);

  const handleInstallApp = useCallback(() => {
    void requestAppInstall();
  }, []);

  const handleApplyUpdate = useCallback(() => {
    if (pwa.pendingReload) {
      if (!confirmLeaveEditor(true, "Есть несохранённые изменения. Перезагрузить приложение?")) {
        return;
      }
      allowDirtyUpdateReloadOnce();
      if (flushPendingUpdateReload() === "deferred") {
        clearDirtyUpdateReloadConfirmation();
      }
      return;
    }
    const action = decideAppUpdateAction({ isDirty: notesDirtyRef.current.dirty });
    if (action === "defer") {
      const confirmed = confirmLeaveEditor(
        true,
        "Есть несохранённые изменения. Обновить приложение?",
      );
      if (!confirmed) {
        pendingUpdateActivationRef.current = true;
        setPendingUpdate(true);
        return;
      }
      allowDirtyUpdateReloadOnce();
    }
    pendingUpdateActivationRef.current = false;
    setPendingUpdate(false);
    void activateAppUpdate().then((outcome) => {
      if (outcome === "no-update") {
        clearDirtyUpdateReloadConfirmation();
      }
    });
  }, [confirmLeaveEditor, pwa.pendingReload]);

  const handleDismissUpdate = useCallback(() => {
    pendingUpdateActivationRef.current = false;
    setPendingUpdate(false);
    setDismissedUpdateId(pwa.updateId);
  }, [pwa.updateId]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const query = window.matchMedia(MOBILE_DRAWER_QUERY);
    const handleChange = (event: MediaQueryListEvent) => {
      if (!event.matches) {
        setSidebarOpen(false);
      }
    };
    if (!query.matches) {
      setSidebarOpen(false);
    }
    query.addEventListener("change", handleChange);
    return () => {
      query.removeEventListener("change", handleChange);
    };
  }, []);

  useEffect(() => {
    const sidebar = sidebarRef.current;
    if (!sidebarOpen || !sidebar) {
      return;
    }

    const unregisterEscape = registerBackLayer(
      () => setSidebarOpen(false),
      ESCAPE_LAYER_PRIORITY.drawer,
    );
    const unlockScroll = lockScroll();
    const detachTrap = attachFocusTrap({
      container: sidebar,
      priority: ESCAPE_LAYER_PRIORITY.drawer,
      initialFocusSelector: ".sidebar-close",
      restoreFocusElement: sidebarToggleRef.current,
      shouldIgnoreFocusIn: (target) =>
        target instanceof HTMLElement && target.classList.contains("sidebar-backdrop"),
    });

    return () => {
      unlockScroll();
      unregisterEscape();
      detachTrap();
    };
  }, [sidebarOpen]);

  useEffect(() => {
    if (!user || inviteToken) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
      if (!(event.metaKey || event.ctrlKey)) {
        return;
      }
      if (event.code !== "KeyK" && event.key.toLowerCase() !== "k") {
        return;
      }
      event.preventDefault();
      setSidebarOpen(false);
      setSearchOpen((current) => !current);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [user, inviteToken]);

  const syncTaskUrlToHistory = useCallback(() => {
    if (typeof window === "undefined") {
      return;
    }
    if (pendingLogoutUrlClearRef.current) {
      if (!isOverlayHistoryBusy()) {
        pendingLogoutUrlClearRef.current = false;
        window.history.replaceState(
          window.history.state,
          "",
          urlWithTask(window.location.href, null),
        );
      }
      return;
    }
    if (!userRef.current || inviteTokenRef.current) {
      return;
    }
    const targetTaskId = selectedTaskIdRef.current;
    if (targetTaskId === null) {
      if (!isOverlayHistoryBusy()) {
        window.history.replaceState(
          window.history.state,
          "",
          urlWithTask(window.location.href, null),
        );
      }
      return;
    }
    const applyTaskUrl = () => {
      if (
        !userRef.current ||
        inviteTokenRef.current ||
        selectedTaskIdRef.current !== targetTaskId
      ) {
        return;
      }
      const nextUrl = urlWithTask(window.location.href, targetTaskId);
      window.history.replaceState(window.history.state, "", nextUrl);
    };
    if (isOverlayHistoryBusy()) {
      queueMicrotask(applyTaskUrl);
    } else {
      applyTaskUrl();
    }
  }, []);

  useEffect(() => onBackOverlayIdle(syncTaskUrlToHistory), [syncTaskUrlToHistory]);

  useEffect(() => {
    syncTaskUrlToHistory();
  }, [user, inviteToken, selectedTaskId, syncTaskUrlToHistory]);

  const handleThemeChange = (preference: ThemePreference) => {
    setThemePreference(preference);
    writeThemePreference(preference);
  };

  const handlePanelAppearanceChange = (mode: PanelAppearance) => {
    setPanelAppearance(mode);
    writePanelAppearance(mode);
  };

  const handleColumnColorsChange = (enabled: boolean) => {
    setColumnColorsEnabled(enabled);
    writeColumnColorsEnabled(enabled);
  };

  const handleDefaultColumnColorChange = (color: string | null) => {
    setDefaultColumnColor(color);
    writeDefaultColumnColor(color);
  };

  const handleDefaultCardColorChange = (color: string | null) => {
    setDefaultCardColor(color);
    writeDefaultCardColor(color);
  };

  useEffect(() => {
    if (!inviteToken) {
      setInvitePreview(null);
      setInvitePreviewLoading(false);
      setInvitePreviewError(null);
      return;
    }
    let cancelled = false;
    setInvitePreview(null);
    setInvitePreviewLoading(true);
    setInvitePreviewError(null);
    setInviteError(null);
    api
      .previewInvite(inviteToken)
      .then((preview) => {
        if (!cancelled) {
          setInvitePreview(preview);
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setInvitePreviewError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setInvitePreviewLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [inviteToken, invitePreviewAttempt]);

  const loadWorkspaces = useCallback(async (preferredId?: string) => {
    const request = ++workspacesRequestRef.current;
    const requestUserId = workspacesUserIdRef.current;
    setWorkspacesLoading(true);
    setWorkspacesUserId(null);
    setWorkspaceError(null);
    try {
      const list = await api.listWorkspaces();
      if (
        request !== workspacesRequestRef.current ||
        requestUserId !== workspacesUserIdRef.current
      ) {
        return;
      }
      setWorkspaces(list);
      setWorkspacesUserId(requestUserId);
      setSelectedWorkspaceId((current) => {
        const candidate = preferredId ?? current;
        if (candidate && list.some((workspace) => workspace.id === candidate)) {
          return candidate;
        }
        const chosen = chooseInitialWorkspaceId({
          persistedNav: persistedNavRef.current,
          startPage: startPagePreferenceRef.current,
          storedWorkspaceId: readStored(SELECTED_WORKSPACE_KEY),
          workspaces: list,
        });
        if (chosen && list.some((workspace) => workspace.id === chosen)) {
          return chosen;
        }
        const team = list.find((workspace) => workspace.kind === "team");
        const first = list[0];
        return team?.id ?? first?.id ?? null;
      });
    } catch (caught) {
      if (
        request !== workspacesRequestRef.current ||
        requestUserId !== workspacesUserIdRef.current
      ) {
        return;
      }
      setWorkspaceError(errorMessage(caught));
    } finally {
      if (request === workspacesRequestRef.current) setWorkspacesLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setBooting(true);
    setOffline(false);
    const boot = async () => {
      if (isBrowserOffline()) {
        if (!cancelled) {
          sessionEpochRef.current += 1;
          setUser(null);
          setBootError(null);
          setOffline(true);
          setBooting(false);
        }
        return;
      }
      try {
        const me = await api.authMe();
        if (cancelled) {
          return;
        }
        sessionEpochRef.current += 1;
        workspacesUserIdRef.current = me.id;
        setUser(me);
        const storedNav = parseNavState(readSession(navStateKey(me.id)), me.id);
        persistedNavRef.current = storedNav;
        const startPreference = parseStartPage(readStored(startPageKey(me.id)));
        startPagePreferenceRef.current = startPreference;
        setStartPagePreference(startPreference);
        entryNavigationAppliedRef.current = false;
        setBootError(null);
        setOffline(false);
        await loadWorkspaces();
      } catch (error) {
        if (cancelled) {
          return;
        }
        const failure = resolveBootFailure(error);
        sessionEpochRef.current += 1;
        setUser(null);
        if (failure.kind === "unauthorized") {
          setBootError(null);
          setOffline(false);
        } else if (failure.kind === "offline") {
          setBootError(null);
          setOffline(true);
        } else {
          setOffline(false);
          setBootError(failure.message);
        }
      } finally {
        if (!cancelled) {
          setBooting(false);
        }
      }
    };
    void boot();
    return () => {
      cancelled = true;
    };
  }, [bootAttempt, loadWorkspaces]);

  useEffect(() => {
    if (!user) {
      const existing = syncClientRef.current;
      syncClientRef.current = null;
      if (existing) {
        void existing.shutdown();
      }
      setSyncStatus("offline");
      return;
    }
    const client = new SyncClient({ token: authTokenRef.current });
    syncClientRef.current = client;
    setSyncStatus(client.status);
    const unsubscribe = client.onStatusChange(setSyncStatus);
    client.start();
    return () => {
      unsubscribe();
      if (syncClientRef.current === client) {
        syncClientRef.current = null;
      }
      void client.shutdown();
    };
  }, [user?.id]);

  useEffect(() => {
    if (selectedWorkspaceId) {
      writeStored(SELECTED_WORKSPACE_KEY, selectedWorkspaceId);
    }
  }, [selectedWorkspaceId]);

  const selectedWorkspaceKind =
    workspaces.find((item) => item.id === selectedWorkspaceId)?.kind ?? null;

  useEffect(() => {
    if (selectedWorkspaceKind !== null && pendingStartupViewRef.current !== null) {
      pendingStartupViewRef.current = null;
    }
  }, [selectedWorkspaceKind]);

  useEffect(() => {
    if (!user || !selectedWorkspaceId) {
      pendingProjectRef.current = null;
      projectsLoadInFlightRef.current = false;
      setProjects([]);
      setSelectedProjectId(null);
      return;
    }
    let cancelled = false;
    projectsLoadInFlightRef.current = true;
    setProjectsLoading(true);
    setProjectsError(null);
    setSelectedProjectId(null);
    api
      .listProjects(selectedWorkspaceId)
      .then((list) => {
        if (cancelled) {
          return;
        }
        setProjects(list);
        const pendingProject = pendingProjectRef.current;
        pendingProjectRef.current = null;
        const activeList = splitProjectsByArchive(list).active;
        const stored =
          pendingProject === null
            ? readStored(`${SELECTED_PROJECT_KEY}.${selectedWorkspaceId}`)
            : null;
        if (pendingProject === null && !entryNavigationAppliedRef.current) {
          const persistedNav =
            persistedNavRef.current && persistedNavRef.current.workspaceId === selectedWorkspaceId
              ? persistedNavRef.current
              : null;
          const resolved = resolveEntryNavigation({
            workspaceKind: selectedWorkspaceKind,
            activeProjects: activeList,
            persistedNav,
            startPage: startPagePreferenceRef.current,
            startupView: initialStartupView,
            storedProjectId: stored,
          });
          entryNavigationAppliedRef.current = true;
          setSelectedProjectId(resolved.projectId);
          setNavMode(resolved.navMode);
          if (resolved.unavailableMessage) {
            setNotificationNotice(resolved.unavailableMessage);
          }
        } else {
          if (pendingProject !== null) {
            entryNavigationAppliedRef.current = true;
          }
          const selection = resolveProjectSelectionAfterLoad({
            projects: activeList,
            pendingProjectId: pendingProject,
            storedProjectId: stored,
          });
          setSelectedProjectId(selection.projectId);
          if (selection.unavailableMessage) {
            setNotificationNotice(selection.unavailableMessage);
          }
        }
      })
      .catch((caught) => {
        if (cancelled) {
          return;
        }
        pendingProjectRef.current = null;
        setProjects([]);
        setProjectsError(errorMessage(caught));
      })
      .finally(() => {
        if (!cancelled) {
          projectsLoadInFlightRef.current = false;
          setProjectsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [user, selectedWorkspaceId, selectedWorkspaceKind, projectsReloadToken]);

  useEffect(() => {
    if (selectedWorkspaceId && selectedProjectId) {
      writeStored(`${SELECTED_PROJECT_KEY}.${selectedWorkspaceId}`, selectedProjectId);
    }
  }, [selectedWorkspaceId, selectedProjectId]);

  useEffect(() => {
    if (!user || !selectedWorkspaceId || projectsLoading || projectsLoadInFlightRef.current) {
      return;
    }
    if (!entryNavigationAppliedRef.current) {
      return;
    }
    writeSession(
      navStateKey(user.id),
      serializeNavState(user.id, {
        workspaceId: selectedWorkspaceId,
        navMode,
        projectId: selectedProjectId,
      }),
    );
  }, [user?.id, selectedWorkspaceId, navMode, selectedProjectId, projectsLoading]);

  const [summarySettingsOpen, setSummarySettingsOpen] = useState(false);
  const [calendarSettingsOpen, setCalendarSettingsOpen] = useState(false);
  const [myTasksArchivedFilter, setMyTasksArchivedFilter] = useState<ArchivedFilter>("active");
  const [myTasksResetNonce, setMyTasksResetNonce] = useState(0);
  const [notesCreateNonce, setNotesCreateNonce] = useState(0);
  const [placesAction, setPlacesAction] = useState<{
    readonly nonce: number;
    readonly kind: "create" | "search";
  } | null>(null);
  const [membersInviteFocusNonce, setMembersInviteFocusNonce] = useState(0);
  const toolActionNonceRef = useRef(0);
  const [columnsSlot, setColumnsSlot] = useState<HTMLDivElement | null>(null);
  const scope = useSummaryScope(
    user?.id ?? "",
    selectedWorkspaceId,
    workspaces,
    refreshToken,
    Boolean(user && (navMode === "summary" || summarySettingsOpen)),
    Boolean(user && workspacesUserId === user.id && !workspacesLoading),
    () => navMode !== "summary" || confirmDiscardComposer(composerDirtyRef.current),
  );
  const selectedWorkspace = workspaces.find((item) => item.id === selectedWorkspaceId) ?? null;
  const selectedProject = projects.find((item) => item.id === selectedProjectId) ?? null;
  const { active: activeProjects, archived: archivedProjects } = useMemo(
    () => splitProjectsByArchive(projects),
    [projects],
  );
  const handleStartPageChange = (preference: StartPagePreference | null) => {
    setStartPagePreference(preference);
    startPagePreferenceRef.current = preference;
    if (user) {
      if (preference) {
        writeStored(startPageKey(user.id), serializeStartPage(preference));
      } else {
        removeStored(startPageKey(user.id));
      }
    }
    if (!preference) {
      setNavMode("summary");
      return;
    }
    if (preference.view === "project") {
      const target = activeProjects.find((project) => project.id === preference.projectId);
      if (target) {
        setSelectedProjectId(target.id);
        setNavMode("project");
      } else {
        setNavMode("summary");
      }
      return;
    }
    setNavMode(preference.view);
  };
  useEffect(() => {
    let title = APP_DOCUMENT_TITLE;
    if (user && !inviteToken) {
      if (navMode === "summary") {
        title = sectionDocumentTitle("Сводная");
      } else if (navMode === "calendar") {
        title = sectionDocumentTitle("Календарь");
      } else if (navMode === "notes") {
        title = sectionDocumentTitle("Заметки");
      } else if (navMode === "my-tasks") {
        title = sectionDocumentTitle("Мои задачи");
      } else if (navMode === "places") {
        title = sectionDocumentTitle("Места");
      } else if (navMode === "members") {
        title = sectionDocumentTitle("Участники");
      } else if (selectedProject) {
        title = projectDocumentTitle(selectedProject.name);
      }
    }
    document.title = title;
  }, [user, inviteToken, navMode, selectedProject?.name]);
  const wallpaperScreen = resolveWallpaperScreenState({
    isProjectView: navMode === "project",
    userBackground: user?.background ?? null,
    project: selectedProject,
    workspace: selectedWorkspace,
  });
  const effectiveWallpaper = wallpaperScreen.effective;
  const uploadWallpaperUrl = resolveActiveUploadWallpaperUrl({
    userId: user?.id ?? null,
    userBackground: user?.background ?? null,
    userChecksum: userWallpaperChecksum,
    projectId: wallpaperScreen.projectId,
    workspaceId: wallpaperScreen.workspaceId,
    projectBackground: wallpaperScreen.projectBackground,
    workspaceBackground: wallpaperScreen.workspaceBackground,
  });

  useEffect(() => {
    if (!uploadWallpaperUrl) {
      return;
    }
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      if (!cancelled) {
        setFailedWallpaperUrl((current) => (current === uploadWallpaperUrl ? null : current));
      }
    };
    image.onerror = () => {
      if (!cancelled) {
        setFailedWallpaperUrl(uploadWallpaperUrl);
      }
    };
    image.src = uploadWallpaperUrl;
    return () => {
      cancelled = true;
      image.onload = null;
      image.onerror = null;
    };
  }, [uploadWallpaperUrl]);

  const wallpaperContext = wallpaperScreen.enabled;
  const presetWallpaperImage = wallpaperContext
    ? wallpaperBackground(effectiveWallpaper.background, resolvedTheme)
    : undefined;
  const uploadBackground =
    uploadWallpaperUrl && failedWallpaperUrl !== uploadWallpaperUrl
      ? wallpaperUploadBackground(uploadWallpaperUrl)
      : undefined;
  const wallpaperFallback = presetWallpaperImage ?? uploadBackground;
  const wallpaperImage = wallpaperContext ? wallpaperFallback : undefined;

  useEffect(() => {
    const client = syncClientRef.current;
    if (!client || !user || navMode !== "project" || !selectedWorkspace || !selectedProject) {
      return;
    }
    const documentName = projectDocumentName(selectedProject.id);
    void client.openDocument(documentName).catch(() => undefined);
    return () => {
      void client.closeDocument(documentName);
    };
  }, [user?.id, navMode, selectedWorkspace?.id, selectedProject?.id]);

  const handleAuthenticated = async (nextUser: UserDto, token?: string) => {
    sessionEpochRef.current += 1;
    authTokenRef.current = token ?? null;
    workspacesUserIdRef.current = nextUser.id;
    setUser(nextUser);
    persistedNavRef.current = parseNavState(readSession(navStateKey(nextUser.id)), nextUser.id);
    const startPreference = parseStartPage(readStored(startPageKey(nextUser.id)));
    startPagePreferenceRef.current = startPreference;
    setStartPagePreference(startPreference);
    entryNavigationAppliedRef.current = false;
    setBootError(null);
    setOffline(false);
    setBooting(false);
    if (inviteToken) {
      await acceptPendingInvite();
    } else {
      await loadWorkspaces();
    }
  };

  const acceptPendingInvite = async () => {
    if (!inviteToken) {
      return;
    }
    setInviteBusy(true);
    setInviteError(null);
    try {
      const result = await api.acceptInvite(inviteToken);
      window.history.replaceState(
        window.history.state,
        "",
        locationWithoutInvite(window.location.href),
      );
      setInviteToken(null);
      setProjectAction(null);
      const sameWorkspace = selectedWorkspaceId === result.workspaceId;
      pendingProjectRef.current = result.projectId ?? null;
      setNavMode("project");
      await loadWorkspaces(result.workspaceId);
      if (sameWorkspace) {
        setProjectsReloadToken((value) => value + 1);
      }
    } catch (caught) {
      if (isTerminalInviteError(caught)) {
        setInvitePreview(null);
        setInvitePreviewError(errorMessage(caught));
        setInviteError(null);
      } else {
        setInviteError(errorMessage(caught));
      }
    } finally {
      setInviteBusy(false);
    }
  };

  const dismissInvite = () => {
    window.history.replaceState(
      window.history.state,
      "",
      locationWithoutInvite(window.location.href),
    );
    setInviteToken(null);
    setInviteError(null);
    setInvitePreview(null);
    setInvitePreviewError(null);
    setInvitePreviewLoading(false);
    if (user) {
      void loadWorkspaces();
    }
  };

  const runWithTaskGuard = useCallback((action: () => void, onCancel?: () => void): void => {
    const guard = taskPanelGuardRef.current;
    if (!guard) {
      action();
      return;
    }
    guard.requestLeave(action, onCancel);
  }, []);

  useEffect(() => {
    if (!user || inviteToken) {
      return;
    }
    const handlePopState = (event: PopStateEvent) => {
      if (isOverlayPopState(event)) {
        return;
      }
      const taskId = taskIdFromSearch(window.location.search);
      const currentTaskId = selectedTaskIdRef.current;
      if (taskId === currentTaskId) {
        return;
      }
      runWithTaskGuard(
        () => setSelectedTaskId(taskId),
        () => {
          window.history.replaceState(
            window.history.state,
            "",
            urlWithTask(window.location.href, currentTaskId),
          );
        },
      );
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [user, inviteToken, runWithTaskGuard]);

  const performLogout = async () => {
    sessionEpochRef.current += 1;
    workspacesUserIdRef.current = null;
    workspacesRequestRef.current += 1;
    setWorkspacesUserId(null);
    try {
      await api.logout();
    } catch {
      // local session cleanup still happens
    }
    authTokenRef.current = null;
    inviteUrls.clear();
    const client = syncClientRef.current;
    if (client) {
      try {
        await client.signOut();
      } catch {
        // local sync cleanup should not block logout
      }
    }
    if (user) {
      removeSession(navStateKey(user.id));
    }
    persistedNavRef.current = null;
    startPagePreferenceRef.current = null;
    setStartPagePreference(null);
    entryNavigationAppliedRef.current = false;
    pendingLogoutUrlClearRef.current = !inviteToken;
    setUser(null);
    setWorkspaces([]);
    setWorkspaceError(null);
    setSelectedWorkspaceId(null);
    setProjects([]);
    setProjectsError(null);
    setSelectedProjectId(null);
    setFailedWallpaperUrl(null);
    setUserWallpaperChecksum(null);
    setSelectedTaskId(inviteToken ? taskIdFromSearch(window.location.search) : null);
    setNotesFocus(null);
    notesDirtyRef.current = { dirty: false, noteId: null, draftVersion: 0 };
    pendingProjectRef.current = null;
    pendingStartupViewRef.current = null;
    setNavMode("summary");
    setSidebarOpen(false);
    setWorkspaceSettingsOpen(false);
    setWorkspaceSettingsFocusDelete(false);
    setProjectAction(null);
    setDeleteProjectTarget(null);
    setAccountSettingsOpen(false);
    setSummarySettingsOpen(false);
    setCalendarSettingsOpen(false);
    setMyTasksArchivedFilter("active");
    setNotesCreateNonce(0);
    setPlacesAction(null);
    setMembersInviteFocusNonce(0);
    setSearchOpen(false);
    setNotificationsOpen(false);
    setNotificationUnreadCount(0);
    setNotificationNotice(null);
    removeStored(SELECTED_WORKSPACE_KEY);
  };

  const handleLogout = () => {
    if (!confirmLeaveEditor(true, "Есть несохранённые изменения. Выйти из аккаунта?")) {
      return;
    }
    runWithTaskGuard(() => {
      void performLogout();
    });
  };

  const handleSelectWorkspace = (workspaceId: string) => {
    const targetWorkspace = workspaces.find((item) => item.id === workspaceId) ?? null;
    const navTransition = resolveWorkspaceSelectNav({
      currentNavMode: navMode === "summary" || navMode === "members" ? "project" : navMode,
      pendingStartupView: pendingStartupViewRef.current,
      targetWorkspaceKind: targetWorkspace?.kind ?? null,
    });
    const switchesHost =
      workspaceId !== selectedWorkspaceId || navTransition.nextNavMode !== navMode;
    if (
      switchesHost &&
      !confirmLeaveEditor(true, "Есть несохранённые изменения. Сменить пространство?")
    ) {
      return;
    }
    const applySelect = () => {
      pendingProjectRef.current = null;
      pendingStartupViewRef.current = navTransition.nextPendingStartupView;
      setProjectAction(null);
      setCalendarSettingsOpen(false);
      setMyTasksArchivedFilter("active");
      setNotesCreateNonce(0);
      setPlacesAction(null);
      setMembersInviteFocusNonce(0);
      setSelectedWorkspaceId(workspaceId);
      setSelectedTaskId(null);
      setNotesFocus(null);
      setNavMode(navTransition.nextNavMode);
      setSidebarOpen(false);
    };
    if (selectedTaskId !== null) {
      runWithTaskGuard(applySelect);
      return;
    }
    applySelect();
  };

  const handleCreateWorkspace = async (name: string) => {
    if (!confirmDiscardComposer(composerDirtyRef.current)) return;
    const transition = resolveCreateWorkspaceTransition({
      isDirty: notesDirtyRef.current.dirty,
      confirmDiscard: (message) => window.confirm(message),
    });
    if (transition === "blocked") {
      return;
    }
    if (selectedTaskId !== null) {
      const allowed = await new Promise<boolean>((resolve) => {
        runWithTaskGuard(
          () => resolve(true),
          () => resolve(false),
        );
      });
      if (!allowed) {
        return;
      }
    }
    const workspace = await api.createWorkspace({ name });
    const navTransition = resolveWorkspaceSelectNav({
      currentNavMode: navMode === "summary" || navMode === "members" ? "project" : navMode,
      pendingStartupView: pendingStartupViewRef.current,
      targetWorkspaceKind: workspace.kind,
    });
    pendingStartupViewRef.current = navTransition.nextPendingStartupView;
    setProjectAction(null);
    await loadWorkspaces(workspace.id);
    setNavMode(navTransition.nextNavMode);
    setSelectedTaskId(null);
    setNotesFocus(null);
    setSidebarOpen(false);
  };

  const handleSelectProject = (
    projectId: string,
    options?: { readonly discardConfirmed?: boolean; readonly action?: ProjectMenuAction },
  ) => {
    const switchesHost = navMode !== "project" || selectedProjectId !== projectId;
    if (
      switchesHost &&
      !confirmLeaveEditor(true, "Есть несохранённые изменения. Перейти к проекту?", {
        discardConfirmed: options?.discardConfirmed,
      })
    ) {
      return;
    }
    const applySelect = () => {
      pendingStartupViewRef.current = null;
      setSelectedProjectId(projectId);
      setProjectAction(
        options?.action && selectedWorkspaceId
          ? { projectId, workspaceId: selectedWorkspaceId, action: options.action }
          : null,
      );
      setNavMode("project");
      setSelectedTaskId(null);
      setNotesFocus(null);
      setSidebarOpen(false);
    };
    if (selectedTaskId !== null) {
      runWithTaskGuard(applySelect);
      return;
    }
    applySelect();
  };

  const navigateToTool = (
    target: "summary" | "my-tasks" | "notes" | "places" | "calendar" | "members",
    confirmMessage: string,
    after?: () => void,
  ) => {
    const switchesHost = navMode !== target;
    if (switchesHost && !confirmLeaveEditor(true, confirmMessage)) {
      return;
    }
    const applySelect = () => {
      pendingStartupViewRef.current = null;
      setProjectAction(null);
      setNotesCreateNonce(0);
      setPlacesAction(null);
      setMembersInviteFocusNonce(0);
      setNavMode(target);
      setSelectedTaskId(null);
      setNotesFocus(null);
      setSidebarOpen(false);
      after?.();
    };
    if (selectedTaskId !== null) {
      runWithTaskGuard(applySelect);
      return;
    }
    applySelect();
  };

  const handleSelectSummary = () => {
    navigateToTool("summary", "Есть несохранённые изменения. Перейти к сводной доске?");
  };

  const handleWorkspaceUpdated = (updated: WorkspaceDto) => {
    setWorkspaces((current) =>
      current.map((workspace) => (workspace.id === updated.id ? updated : workspace)),
    );
  };

  const handleBeforeDeleteWorkspace = async (): Promise<boolean> => {
    if (!confirmLeaveEditor(true, "Есть несохранённые изменения. Удалить пространство?")) {
      return false;
    }
    if (selectedTaskId !== null) {
      return new Promise<boolean>((resolve) => {
        runWithTaskGuard(
          () => resolve(true),
          () => resolve(false),
        );
      });
    }
    return true;
  };

  const handleWorkspaceDeleted = (workspaceId: string) => {
    setWorkspaceSettingsOpen(false);
    setWorkspaceSettingsFocusDelete(false);
    setProjectAction(null);
    setSelectedTaskId(null);
    setNotesFocus(null);
    notesDirtyRef.current = { dirty: false, noteId: null, draftVersion: 0 };
    pendingProjectRef.current = null;
    pendingStartupViewRef.current = null;
    removeStored(`${SELECTED_PROJECT_KEY}.${workspaceId}`);
    if (selectedWorkspaceId === workspaceId) {
      setSelectedProjectId(null);
      setNavMode("summary");
    }
    void loadWorkspaces();
  };

  const handleProjectUpdated = (updated: ProjectDto) => {
    const previous = projects.find((project) => project.id === updated.id);
    setProjects((current) =>
      current.map((project) => (project.id === updated.id ? updated : project)),
    );
    if (previous && previous.archivedAt !== updated.archivedAt) {
      setRefreshToken((value) => value + 1);
    }
    if (previous && previous.archivedAt === null && updated.archivedAt !== null) {
      if (selectedProjectId === updated.id) {
        setSelectedProjectId(null);
        setProjectAction(null);
        setSelectedTaskId(null);
        setNotesFocus(null);
        setNavMode("summary");
        setSidebarOpen(false);
        if (selectedWorkspaceId) {
          removeStored(`${SELECTED_PROJECT_KEY}.${selectedWorkspaceId}`);
        }
      }
      setNotificationNotice(`Проект «${updated.name}» перемещён в архив.`);
    }
  };

  const handleRestoreProject = async (projectId: string) => {
    try {
      const updated = await api.restoreProject(projectId);
      handleProjectUpdated(updated);
      setNotificationNotice(`Проект «${updated.name}» восстановлен из архива.`);
    } catch (caught) {
      setNotificationNotice(errorMessage(caught));
    }
  };

  const handleProjectDeleted = (project: ProjectDto) => {
    const wasSelected = selectedProjectId === project.id;
    setDeleteProjectTarget(null);
    setProjects((current) => current.filter((item) => item.id !== project.id));
    if (wasSelected && selectedWorkspaceId) {
      removeStored(`${SELECTED_PROJECT_KEY}.${selectedWorkspaceId}`);
    }
    if (wasSelected) {
      setSelectedProjectId(null);
      setProjectAction(null);
      if (navMode === "project") {
        setSelectedTaskId(null);
        setNotesFocus(null);
        setNavMode("summary");
        setSidebarOpen(false);
      }
    }
    setRefreshToken((value) => value + 1);
    setNotificationNotice(`Проект «${project.name}» удалён.`);
  };

  const handleSidebarProjectAction = (projectId: string, action: ProjectMenuAction) => {
    if (action === "delete") {
      const target = projects.find((project) => project.id === projectId) ?? null;
      if (target) {
        setSidebarOpen(false);
        setDeleteProjectTarget(target);
      }
      return;
    }
    handleSelectProject(projectId, { action });
  };

  const handleCreateProject = async (name: string, prefix: string | undefined) => {
    if (!selectedWorkspaceId) {
      throw new Error("Пространство не выбрано.");
    }
    const project = await api.createProject(selectedWorkspaceId, {
      name,
      ...(prefix ? { prefix } : {}),
    });
    setProjects((current) => [...current, project]);
    handleSelectProject(project.id);
  };

  const handleSelectMyTasks = () => {
    navigateToTool("my-tasks", "Есть несохранённые изменения. Перейти к задачам?");
  };

  const handleToggleMyTasksArchived = () => {
    if (!selectedWorkspace) {
      return;
    }
    navigateToTool("my-tasks", "Есть несохранённые изменения. Перейти к задачам?", () => {
      setMyTasksArchivedFilter((current) => (current === "active" ? "all" : "active"));
    });
  };

  const handleResetMyTasksFilters = () => {
    if (!selectedWorkspace) {
      return;
    }
    navigateToTool("my-tasks", "Есть несохранённые изменения. Перейти к задачам?", () => {
      setMyTasksArchivedFilter("active");
      setMyTasksResetNonce((value) => value + 1);
    });
  };

  const handleSelectNotes = () => {
    navigateToTool("notes", "Есть несохранённые изменения. Перейти к заметкам пространства?");
  };

  const handleCreateWorkspaceNote = () => {
    if (!selectedWorkspace) {
      return;
    }
    navigateToTool(
      "notes",
      "Есть несохранённые изменения. Перейти к заметкам пространства?",
      () => {
        toolActionNonceRef.current += 1;
        setNotesCreateNonce(toolActionNonceRef.current);
      },
    );
  };

  const handleSelectPlaces = () => {
    navigateToTool("places", "Есть несохранённые изменения. Перейти к местам?");
  };

  const handlePlacesSidebarAction = (kind: "create" | "search") => {
    if (!selectedWorkspace) {
      return;
    }
    navigateToTool("places", "Есть несохранённые изменения. Перейти к местам?", () => {
      toolActionNonceRef.current += 1;
      setPlacesAction({ nonce: toolActionNonceRef.current, kind });
    });
  };

  const handleSelectCalendar = () => {
    navigateToTool("calendar", "Есть несохранённые изменения. Перейти к календарю?");
  };

  const handleSelectMembers = () => {
    navigateToTool("members", "Есть несохранённые изменения. Перейти к участникам?");
  };

  const handleInviteWorkspaceMember = () => {
    if (selectedWorkspace?.kind !== "team") {
      return;
    }
    navigateToTool("members", "Есть несохранённые изменения. Перейти к участникам?", () => {
      toolActionNonceRef.current += 1;
      setMembersInviteFocusNonce(toolActionNonceRef.current);
    });
  };

  const handleOpenTask = (taskId: string) => {
    if (taskId === selectedTaskId) {
      return;
    }
    if (selectedTaskId !== null) {
      runWithTaskGuard(() => setSelectedTaskId(taskId));
      return;
    }
    setSelectedTaskId(taskId);
  };

  const handleOpenNotificationNavigation = (navigation: NotificationNavigation) => {
    const action = resolveNotificationNavigationAction({
      navigation,
      workspaces,
      selectedWorkspaceId,
      projects,
      selectedProjectId,
      navMode: navMode === "summary" || navMode === "members" ? "my-tasks" : navMode,
    });
    if (action.kind === "ignore") {
      return;
    }
    if (action.kind === "unavailable") {
      setNotificationNotice(action.message);
      setSidebarOpen(false);
      return;
    }
    if (action.switchesMode && !confirmLeaveEditor(true, action.confirmMessage)) {
      return;
    }
    const applyNav = () => {
      setProjectAction(null);
      setNotificationNotice(null);
      pendingStartupViewRef.current = null;
      if (action.nextWorkspaceId !== null) {
        pendingProjectRef.current = action.pendingProjectId;
        setSelectedWorkspaceId(action.nextWorkspaceId);
      } else if (action.nextProjectId !== null) {
        pendingProjectRef.current = null;
        setSelectedProjectId(action.nextProjectId);
      }
      if (action.nextNavMode !== null) {
        setNavMode(action.nextNavMode);
        setNotesFocus(null);
      }
      setSelectedTaskId(action.taskId);
      setSidebarOpen(false);
    };
    if (selectedTaskId !== null && action.taskId !== selectedTaskId) {
      runWithTaskGuard(applyNav);
      return;
    }
    applyNav();
  };

  const handleSelectGlobalSearchResult = (result: GlobalSearchResult) => {
    const action = resolveGlobalSearchNavigationAction({
      result,
      workspaces,
      selectedWorkspaceId,
      projects,
      selectedProjectId,
      navMode: navMode === "summary" || navMode === "members" ? "my-tasks" : navMode,
    });
    if (action.kind === "ignore") {
      setSearchOpen(false);
      return;
    }
    if (action.kind === "unavailable") {
      setSearchOpen(false);
      setNotificationNotice(action.message);
      setSidebarOpen(false);
      return;
    }
    if (action.switchesHost && !confirmLeaveEditor(true, action.confirmMessage)) {
      return;
    }
    setSearchOpen(false);
    const applyNav = () => {
      setProjectAction(null);
      setNotificationNotice(null);
      pendingStartupViewRef.current = null;
      if (action.nextWorkspaceId !== null) {
        pendingProjectRef.current = action.pendingProjectId;
        setSelectedWorkspaceId(action.nextWorkspaceId);
      } else if (action.nextProjectId !== null) {
        pendingProjectRef.current = null;
        setSelectedProjectId(action.nextProjectId);
      }
      if (action.nextNavMode !== null) {
        setNavMode(action.nextNavMode);
      }
      if (action.noteId !== null) {
        const focus = createNoteFocusRequest(
          action.noteId,
          notesFocusNonceRef.current,
          action.switchesHost,
        );
        notesFocusNonceRef.current = focus.nonce;
        setNotesFocus(focus);
        setSelectedTaskId(null);
      } else {
        if (action.nextNavMode !== null) {
          setNotesFocus(null);
        }
        setSelectedTaskId(action.taskId);
      }
      setSidebarOpen(false);
    };
    if (selectedTaskId !== null && action.taskId !== selectedTaskId) {
      runWithTaskGuard(applyNav);
      return;
    }
    applyNav();
  };

  const handleOpenNoteFromTask = (noteId: string) => {
    const applyOpen = () => {
      const action = resolveOpenNoteFromTaskTransition({
        workspaceKind: selectedWorkspace?.kind ?? null,
        navMode: navMode === "summary" || navMode === "members" ? "my-tasks" : navMode,
        noteId,
        lastNonce: notesFocusNonceRef.current,
        isDirty: notesDirtyRef.current.dirty,
        activeNoteId: notesDirtyRef.current.noteId,
        confirmDiscard: (message) => window.confirm(message),
      });
      if (action.kind === "ignore" || action.kind === "blocked") {
        return;
      }
      if (action.kind === "stay_close_task") {
        setSelectedTaskId(null);
        setSidebarOpen(false);
        return;
      }
      if (!confirmDiscardComposer(composerDirtyRef.current)) return;
      notesFocusNonceRef.current = action.focus.nonce;
      pendingStartupViewRef.current = null;
      setProjectAction(null);
      setNavMode("notes");
      setSelectedTaskId(null);
      setNotesFocus(action.focus);
      setSidebarOpen(false);
    };
    if (selectedTaskId !== null) {
      runWithTaskGuard(applyOpen);
      return;
    }
    applyOpen();
  };

  const handleTaskChanged = () => {
    setRefreshToken((value) => value + 1);
  };

  const handleColumnsChanged = useCallback(() => {
    setColumnsVersion((value) => value + 1);
  }, []);

  const handleRetryBoot = useCallback(() => {
    setBootError(null);
    setOffline(false);
    setBooting(true);
    setBootAttempt((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!offline || user) {
      return;
    }
    const onOnline = () => {
      handleRetryBoot();
    };
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("online", onOnline);
    };
  }, [offline, user, handleRetryBoot]);

  if (booting) {
    return (
      <div className="screen-center">
        <div className="state-card">Загрузка…</div>
      </div>
    );
  }

  if (offline && !user) {
    return (
      <div className="screen-center">
        <section className="state-card offline-shell" aria-label="Офлайн-режим">
          <div className="brand">
            <img className="brand-mark" src="/icons/cat-white-192.png" alt="" aria-hidden="true" />
            <div className="brand-text">
              <strong>KanSet</strong>
              <span className="brand-note">офлайн-оболочка</span>
            </div>
          </div>
          <div className="sync-pill sync-offline" role="status" aria-live="polite">
            <span className="sync-dot" aria-hidden="true" />
            Нет подключения к сети
          </div>
          <p className="muted">
            Оболочка приложения загружена локально. Данные аккаунта и задачи не кэшируются и станут
            доступны после восстановления связи с сервером.
          </p>
          <ThemeSwitcher value={themePreference} onChange={handleThemeChange} />
          <div className="button-row">
            <button type="button" className="primary" onClick={handleRetryBoot}>
              Повторить подключение
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (bootError && !user) {
    return (
      <div className="screen-center">
        <div className="state-card error">
          <p>{bootError}</p>
          <button type="button" className="primary" onClick={handleRetryBoot}>
            Повторить
          </button>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        onAuthenticated={handleAuthenticated}
        invitePending={Boolean(inviteToken)}
        invitePreview={invitePreview}
        invitePreviewLoading={invitePreviewLoading}
        invitePreviewError={invitePreviewError}
        onRetryInvite={() => setInvitePreviewAttempt((value) => value + 1)}
        onDismissInvite={dismissInvite}
      />
    );
  }

  if (inviteToken) {
    return (
      <InviteAcceptScreen
        user={user}
        preview={invitePreview}
        previewLoading={invitePreviewLoading}
        previewError={invitePreviewError}
        busy={inviteBusy}
        error={inviteError}
        onRetryPreview={() => setInvitePreviewAttempt((value) => value + 1)}
        onAccept={() => void acceptPendingInvite()}
        onSwitchAccount={() => void performLogout()}
        onCancel={dismissInvite}
      />
    );
  }

  const renderMain = () => {
    if (navMode === "summary") {
      if (!selectedWorkspace) {
        return (
          <>
            {appBanners}
            <div className="state-wrap">
              <div className="state-card">Выберите пространство.</div>
            </div>
          </>
        );
      }
      return (
        <SummaryBoardWorkspace
          scope={scope}
          onComposerDirtyChange={handleComposerDirtyChange}
          columnsSlot={columnsSlot}
          banners={appBanners}
          onSettings={() => setSummarySettingsOpen(true)}
          key={selectedWorkspace.id}
          workspace={selectedWorkspace}
          workspaces={workspaces}
          userId={user.id}
          refreshToken={refreshToken}
          columnsVersion={columnsVersion}
          onOpenTask={handleOpenTask}
          onCreateProject={handleCreateProject}
          cardCodeVisible={cardCodeVisible}
          cardProjectVisible={cardProjectVisible}
          defaultCardColor={defaultCardColor}
          defaultColumnColor={defaultColumnColor}
        />
      );
    }
    if (navMode === "calendar") {
      if (!selectedWorkspace) {
        return (
          <>
            {appBanners}
            <div className="state-wrap">
              <div className="state-card">Выберите пространство.</div>
            </div>
          </>
        );
      }
      return (
        <section className="project-workspace notes-workspace calendar-workspace">
          <header className="topbar">
            <div>
              <h1 className="project-title">Календарь</h1>
            </div>
          </header>
          {appBanners}
          <WorkspaceCalendar
            key={selectedWorkspace.id}
            workspace={selectedWorkspace}
            refreshToken={refreshToken}
            onOpenTask={handleOpenTask}
            onOpenSettings={() => setCalendarSettingsOpen(true)}
          />
        </section>
      );
    }
    if (navMode === "notes") {
      if (!selectedWorkspace) {
        return (
          <>
            {appBanners}
            <div className="state-wrap">
              <div className="state-card">Выберите пространство.</div>
            </div>
          </>
        );
      }
      return (
        <section className="project-workspace notes-workspace">
          <header className="topbar">
            <div>
              <h1 className="project-title">Заметки</h1>
            </div>
          </header>
          {appBanners}
          <NotesPanel
            workspace={selectedWorkspace}
            projects={activeProjects}
            refreshToken={refreshToken}
            currentUserId={user.id}
            initialNoteFocus={notesFocus}
            createNoteNonce={notesCreateNonce}
            onCreateNoteHandled={() => setNotesCreateNonce(0)}
            onManualNoteSelect={() => setNotesFocus(null)}
            onOpenTask={handleOpenTask}
            onOpenProject={handleSelectProject}
            onDirtyChange={handleNotesDirtyChange}
          />
        </section>
      );
    }
    if (navMode === "my-tasks") {
      if (!selectedWorkspace) {
        return (
          <>
            {appBanners}
            <div className="state-wrap">
              <div className="state-card">Выберите пространство.</div>
            </div>
          </>
        );
      }
      return (
        <MyTasksView
          key={selectedWorkspace.id}
          workspace={selectedWorkspace}
          projects={activeProjects}
          refreshToken={refreshToken}
          banners={appBanners}
          archivedFilter={myTasksArchivedFilter}
          onArchivedFilterChange={setMyTasksArchivedFilter}
          resetFiltersNonce={myTasksResetNonce}
          onOpenTask={handleOpenTask}
        />
      );
    }
    if (navMode === "places") {
      if (!selectedWorkspace) {
        return (
          <>
            {appBanners}
            <div className="state-wrap">
              <div className="state-card">Выберите пространство.</div>
            </div>
          </>
        );
      }
      return (
        <section className="project-workspace notes-workspace places-workspace">
          <header className="topbar">
            <div>
              <h1 className="project-title">Места</h1>
            </div>
          </header>
          {appBanners}
          <PlacesPanel
            key={selectedWorkspace.id}
            workspace={selectedWorkspace}
            currentUserId={user.id}
            refreshToken={refreshToken}
            action={placesAction}
            onActionHandled={() => setPlacesAction(null)}
            onOpenTask={handleOpenTask}
          />
        </section>
      );
    }
    if (navMode === "members") {
      if (!selectedWorkspace) {
        return (
          <>
            {appBanners}
            <div className="state-wrap">
              <div className="state-card">Выберите пространство.</div>
            </div>
          </>
        );
      }
      return (
        <section className="project-workspace notes-workspace members-workspace-page">
          <header className="topbar">
            <div>
              <h1 className="project-title">Участники</h1>
            </div>
          </header>
          {appBanners}
          <MembersWorkspace
            key={selectedWorkspace.id}
            workspace={selectedWorkspace}
            currentUserId={user.id}
            focusInvitesNonce={membersInviteFocusNonce}
            onInviteFocusHandled={() => setMembersInviteFocusNonce(0)}
            onMembershipChange={() => {
              void loadWorkspaces();
              setProjectsReloadToken((value) => value + 1);
            }}
          />
        </section>
      );
    }
    if (!selectedWorkspace) {
      return (
        <>
          {appBanners}
          <div className="state-wrap">
            <div className="state-card">
              <h1>KanSet</h1>
              <p>Создайте или выберите пространство в боковой панели.</p>
            </div>
          </div>
        </>
      );
    }
    if (projectsLoading) {
      return (
        <>
          {appBanners}
          <div className="state-wrap">
            <div className="state-card">Загрузка проектов…</div>
          </div>
        </>
      );
    }
    if (!selectedProject) {
      return (
        <>
          {appBanners}
          <EmptyProjectNotice
            workspace={selectedWorkspace}
            projects={activeProjects}
            projectsError={projectsError}
            onSelectProject={handleSelectProject}
            onCreateProject={handleCreateProject}
          />
        </>
      );
    }
    return (
      <ProjectWorkspace
        columnsSlot={columnsSlot}
        key={`${selectedWorkspace.id}:${selectedProject.id}`}
        project={selectedProject}
        projects={activeProjects}
        workspace={selectedWorkspace}
        refreshToken={refreshToken}
        banners={appBanners}
        onOpenTask={handleOpenTask}
        action={actionForProject(projectAction, selectedWorkspace.id, selectedProject.id)}
        onActionHandled={() => setProjectAction(null)}
        onOpenProject={handleSelectProject}
        onNotesDirtyChange={handleNotesDirtyChange}
        onComposerDirtyChange={handleComposerDirtyChange}
        onColumnsChanged={handleColumnsChanged}
        onProjectUpdated={handleProjectUpdated}
        onRequestDeleteProject={setDeleteProjectTarget}
        cardCodeVisible={cardCodeVisible}
        cardProjectVisible={cardProjectVisible}
        defaultCardColor={defaultCardColor}
        defaultColumnColor={defaultColumnColor}
      />
    );
  };

  const showUpdateBanner =
    shouldShowUpdateBanner(pwa.updateStatus, pwa.updateId, dismissedUpdateId) || pwa.pendingReload;
  const appBanners = (
    <>
      {!online ? (
        <div className="banner pwa-banner pwa-offline-banner" role="status" aria-live="polite">
          <span>Нет соединения. Часть действий может быть недоступна до восстановления сети.</span>
        </div>
      ) : null}
      {showUpdateBanner ? (
        <div className="banner pwa-banner pwa-update-banner" role="status" aria-live="polite">
          <span>
            {pwa.pendingReload
              ? "Обновление готово и применится после сохранения или закрытия заметки."
              : pendingUpdate
                ? "Обновление отложено до сохранения или закрытия заметки."
                : "Доступно обновление KanSet."}
          </span>
          <div className="banner-actions">
            <button
              type="button"
              className="primary small"
              disabled={!pwa.pendingReload && pwa.updateStatus === "activating"}
              onClick={handleApplyUpdate}
            >
              {pwa.pendingReload
                ? "Перезагрузить"
                : pwa.updateStatus === "activating"
                  ? "Обновление…"
                  : "Обновить"}
            </button>
            {!pwa.pendingReload ? (
              <button
                type="button"
                className="ghost small"
                disabled={pwa.updateStatus === "activating"}
                onClick={handleDismissUpdate}
              >
                Позже
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {notificationNotice ? (
        <div className="banner warning" role="status" aria-live="polite">
          <span>{notificationNotice}</span>
          <button type="button" className="ghost small" onClick={() => setNotificationNotice(null)}>
            Закрыть
          </button>
        </div>
      ) : null}
    </>
  );
  const renderSessionEpoch = sessionEpochRef.current;
  const renderUserId = user.id;
  const enqueueWallpaper = <T,>(
    operation: (request: UserRequestToken) => Promise<T>,
  ): Promise<T> => {
    const result = wallpaperQueueRef.current.then(() => {
      if (
        sessionEpochRef.current !== renderSessionEpoch ||
        workspacesUserIdRef.current !== renderUserId
      ) {
        throw new Error("Session changed");
      }
      const request = userRequestSequenceRef.current.begin("background");
      return operation(request);
    });
    wallpaperQueueRef.current = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  const handleSessionUserUpdated = (
    updated: UserDto,
    request: UserRequestToken,
    checksum?: string | null,
  ) => {
    if (
      sessionEpochRef.current !== renderSessionEpoch ||
      workspacesUserIdRef.current !== renderUserId ||
      updated.id !== renderUserId ||
      !userRequestSequenceRef.current.isCurrent(request)
    ) {
      return;
    }
    setUser((current) =>
      current ? mergeUpdatedUserField(current, updated, request.field) : current,
    );
    if (request.field === "background" && checksum !== undefined) {
      setUserWallpaperChecksum(checksum);
    }
  };
  const shellClassName = [
    "app-shell",
    wallpaperImage ? "has-wallpaper" : "",
    sidebarCollapsed ? "sidebar-is-collapsed" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={shellClassName}>
      {wallpaperImage ? (
        <div
          className="app-wallpaper"
          style={{ backgroundImage: wallpaperImage }}
          aria-hidden="true"
        />
      ) : null}
      <header className="mobile-topbar">
        <button
          ref={sidebarToggleRef}
          type="button"
          className="icon-button"
          aria-label="Открыть боковую панель"
          title="Открыть боковую панель"
          aria-expanded={sidebarOpen}
          aria-controls="app-sidebar"
          onClick={() => setSidebarOpen(true)}
        >
          <NavIcon name="menu" size={20} />
        </button>
        <strong>
          {navMode === "summary"
            ? "Сводная"
            : navMode === "project"
              ? (selectedProject?.name ?? "KanSet")
              : "KanSet"}
        </strong>
        <div className="mobile-topbar-actions">
          {(navMode === "summary" || navMode === "project") && (
            <div ref={setColumnsSlot} className="mobile-columns-slot" />
          )}
          <button
            type="button"
            className="icon-button mobile-topbar-search"
            aria-label="Поиск"
            title="Поиск"
            aria-haspopup="dialog"
            aria-expanded={searchOpen}
            aria-controls={searchOpen ? "global-search-dialog" : undefined}
            onClick={() => setSearchOpen(true)}
          >
            <NavIcon className="search-trigger-icon" name="search" size={18} />
          </button>
          <NotificationBell
            className="mobile-topbar-bell"
            unreadCount={notificationUnreadCount}
            open={notificationsOpen}
            onClick={() => setNotificationsOpen((current) => !current)}
          />
        </div>
      </header>
      {sidebarOpen ? (
        <button
          type="button"
          className="sidebar-backdrop"
          aria-label="Закрыть боковую панель"
          onClick={() => setSidebarOpen(false)}
        />
      ) : null}
      {summarySettingsOpen && (
        <SummarySettings scope={scope} onClose={() => setSummarySettingsOpen(false)} />
      )}
      {calendarSettingsOpen && selectedWorkspace ? (
        <CalendarSettingsDialog
          workspace={selectedWorkspace}
          onChanged={() => setRefreshToken((value) => value + 1)}
          onClose={() => setCalendarSettingsOpen(false)}
        />
      ) : null}
      <Sidebar
        onSummarySettings={() => {
          setSidebarOpen(false);
          setSummarySettingsOpen(true);
        }}
        user={user}
        workspaces={workspaces}
        workspacesLoading={workspacesLoading}
        workspaceError={workspaceError}
        selectedWorkspaceId={selectedWorkspaceId}
        onSelectWorkspace={handleSelectWorkspace}
        onCreateWorkspace={handleCreateWorkspace}
        onManageMembers={handleSelectMembers}
        onOpenWorkspaceSettings={() => {
          setSidebarOpen(false);
          setWorkspaceSettingsFocusDelete(false);
          setWorkspaceSettingsOpen(true);
        }}
        onOpenWorkspaceDelete={() => {
          setSidebarOpen(false);
          setWorkspaceSettingsFocusDelete(true);
          setWorkspaceSettingsOpen(true);
        }}
        projects={activeProjects}
        archivedProjects={archivedProjects}
        projectsLoading={projectsLoading}
        projectsError={projectsError}
        selectedProjectId={selectedProjectId}
        onSelectProject={handleSelectProject}
        onCreateProject={handleCreateProject}
        onProjectAction={handleSidebarProjectAction}
        onRestoreProject={handleRestoreProject}
        navMode={navMode}
        syncStatus={syncStatus}
        onSelectSummary={handleSelectSummary}
        onSelectMyTasks={handleSelectMyTasks}
        onSelectNotes={handleSelectNotes}
        onSelectPlaces={handleSelectPlaces}
        onSelectCalendar={handleSelectCalendar}
        myTasksShowArchived={myTasksArchivedFilter !== "active"}
        onToggleMyTasksArchived={handleToggleMyTasksArchived}
        onResetMyTasksFilters={handleResetMyTasksFilters}
        onCreateNote={handleCreateWorkspaceNote}
        onCreatePlace={() => handlePlacesSidebarAction("create")}
        onSearchPlaces={() => handlePlacesSidebarAction("search")}
        onOpenCalendarSettings={() => {
          setSidebarOpen(false);
          setCalendarSettingsOpen(true);
        }}
        onInviteMember={handleInviteWorkspaceMember}
        notificationUnreadCount={notificationUnreadCount}
        notificationsOpen={notificationsOpen}
        onToggleNotifications={() => setNotificationsOpen((current) => !current)}
        searchOpen={searchOpen}
        onOpenSearch={() => {
          setSidebarOpen(false);
          setSearchOpen(true);
        }}
        onOpenAccountSettings={() => {
          setSidebarOpen(false);
          setSettingsSection("profile");
          setAccountSettingsOpen(true);
        }}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        drawerRef={sidebarRef}
        collapsed={sidebarCollapsed}
        onToggleCollapsed={() => {
          const next = !sidebarCollapsed;
          setSidebarCollapsed(next);
          try {
            localStorage.setItem("kanset.sidebarCollapsed", String(next));
          } catch {
            // The sidebar still works when storage is unavailable.
          }
        }}
        installAffordance={pwa.installAffordance}
        onInstall={handleInstallApp}
      />
      {deleteProjectTarget ? (
        <DeleteProjectDialog
          key={deleteProjectTarget.id}
          project={deleteProjectTarget}
          onCancel={() => setDeleteProjectTarget(null)}
          onDeleted={handleProjectDeleted}
        />
      ) : null}
      {workspaceSettingsOpen && selectedWorkspace ? (
        <WorkspaceSettingsDialog
          key={selectedWorkspace.id}
          workspace={selectedWorkspace}
          initialFocusDelete={workspaceSettingsFocusDelete}
          onClose={() => {
            setWorkspaceSettingsOpen(false);
            setWorkspaceSettingsFocusDelete(false);
          }}
          onUpdated={handleWorkspaceUpdated}
          onOpenMembers={handleSelectMembers}
          onBeforeDelete={handleBeforeDeleteWorkspace}
          onDeleted={handleWorkspaceDeleted}
        />
      ) : null}
      {accountSettingsOpen ? (
        <SettingsDialog
          user={user}
          initialSection={settingsSection}
          onUserUpdated={handleSessionUserUpdated}
          beginUserRequest={userRequestSequenceRef.current.begin}
          enqueueWallpaper={enqueueWallpaper}
          themePreference={themePreference}
          resolvedTheme={resolvedTheme}
          onThemeChange={handleThemeChange}
          panelAppearance={panelAppearance}
          onPanelAppearanceChange={handlePanelAppearanceChange}
          columnColorsEnabled={columnColorsEnabled}
          onColumnColorsChange={handleColumnColorsChange}
          defaultColumnColor={defaultColumnColor}
          onDefaultColumnColorChange={handleDefaultColumnColorChange}
          defaultCardColor={defaultCardColor}
          onDefaultCardColorChange={handleDefaultCardColorChange}
          cardCodeVisible={cardCodeVisible}
          cardProjectVisible={cardProjectVisible}
          onCardCodeChange={(visible) => {
            setCardCodeVisible(visible);
            writeCardVisibility(CARD_CODE_STORAGE_KEY, visible);
          }}
          onCardProjectChange={(visible) => {
            setCardProjectVisible(visible);
            writeCardVisibility(CARD_PROJECT_STORAGE_KEY, visible);
          }}
          userWallpaperChecksum={userWallpaperChecksum}
          installAffordance={pwa.installAffordance}
          onInstall={handleInstallApp}
          selectedWorkspace={selectedWorkspace}
          activeProjects={activeProjects}
          startPagePreference={startPagePreference}
          onStartPageChange={handleStartPageChange}
          onOpenCalendar={handleSelectCalendar}
          onLogout={() => {
            void handleLogout();
          }}
          onClose={() => setAccountSettingsOpen(false)}
        />
      ) : null}
      <main className="app-main">{renderMain()}</main>
      {searchOpen ? (
        <GlobalSearchDialog
          workspaces={workspaces}
          selectedWorkspaceId={selectedWorkspaceId}
          onClose={() => setSearchOpen(false)}
          onSelect={handleSelectGlobalSearchResult}
        />
      ) : null}
      <NotificationCenter
        showBell={false}
        open={notificationsOpen}
        onOpenChange={setNotificationsOpen}
        onUnreadCountChange={setNotificationUnreadCount}
        onOpenNavigation={handleOpenNotificationNavigation}
        onPanelOpen={() => setSidebarOpen(false)}
        onOpenSettings={() => {
          setSettingsSection("notifications");
          setAccountSettingsOpen(true);
        }}
      />
      {selectedTaskId ? (
        <TaskPanel
          key={selectedTaskId}
          taskId={selectedTaskId}
          userId={user.id}
          columnsVersion={columnsVersion}
          guardRef={taskPanelGuardRef}
          onClose={() => setSelectedTaskId(null)}
          onChanged={handleTaskChanged}
          onOpenTask={handleOpenTask}
          onOpenNote={handleOpenNoteFromTask}
        />
      ) : null}
    </div>
  );
}
