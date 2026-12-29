import type { StartupView } from "./pwa";

export type NavMode =
  "summary" | "project" | "my-tasks" | "notes" | "places" | "calendar" | "members";

export const NAV_MODES: readonly NavMode[] = [
  "summary",
  "project",
  "my-tasks",
  "notes",
  "places",
  "calendar",
  "members",
];

export type StartPageView = "summary" | "my-tasks" | "notes" | "places" | "calendar" | "project";

export const START_PAGE_VIEWS: readonly StartPageView[] = [
  "summary",
  "my-tasks",
  "notes",
  "places",
  "calendar",
  "project",
];

export interface PersistedNavState {
  readonly workspaceId: string;
  readonly navMode: NavMode;
  readonly projectId: string | null;
}

export interface StartPagePreference {
  readonly view: StartPageView;
  readonly projectId: string | null;
  readonly workspaceId: string | null;
}

export const NAV_STATE_KEY_PREFIX = "kanset.navState.";
export const START_PAGE_KEY_PREFIX = "kanset.startPage.";

export const navStateKey = (userId: string): string => `${NAV_STATE_KEY_PREFIX}${userId}`;
export const startPageKey = (userId: string): string => `${START_PAGE_KEY_PREFIX}${userId}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNavMode = (value: unknown): value is NavMode =>
  typeof value === "string" && (NAV_MODES as readonly string[]).includes(value);

const isStartPageView = (value: unknown): value is StartPageView =>
  typeof value === "string" && (START_PAGE_VIEWS as readonly string[]).includes(value);

export const serializeNavState = (userId: string, state: PersistedNavState): string =>
  JSON.stringify({
    userId,
    workspaceId: state.workspaceId,
    navMode: state.navMode,
    projectId: state.projectId,
  });

export const parseNavState = (raw: string | null, userId: string): PersistedNavState | null => {
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.userId !== userId) {
      return null;
    }
    if (typeof parsed.workspaceId !== "string" || parsed.workspaceId.length === 0) {
      return null;
    }
    if (!isNavMode(parsed.navMode)) {
      return null;
    }
    const projectId =
      typeof parsed.projectId === "string" && parsed.projectId.length > 0 ? parsed.projectId : null;
    return { workspaceId: parsed.workspaceId, navMode: parsed.navMode, projectId };
  } catch {
    return null;
  }
};

export const serializeStartPage = (preference: StartPagePreference): string =>
  JSON.stringify({
    view: preference.view,
    projectId: preference.projectId,
    workspaceId: preference.workspaceId,
  });

export const parseStartPage = (raw: string | null): StartPagePreference | null => {
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !isStartPageView(parsed.view)) {
      return null;
    }
    const projectId =
      typeof parsed.projectId === "string" && parsed.projectId.length > 0 ? parsed.projectId : null;
    const workspaceId =
      typeof parsed.workspaceId === "string" && parsed.workspaceId.length > 0
        ? parsed.workspaceId
        : null;
    if (parsed.view === "project" && projectId === null) {
      return null;
    }
    return {
      view: parsed.view,
      projectId: parsed.view === "project" ? projectId : null,
      workspaceId: parsed.view === "project" ? workspaceId : null,
    };
  } catch {
    return null;
  }
};

export const defaultStartPagePreference = (): StartPagePreference => ({
  view: "summary",
  projectId: null,
  workspaceId: null,
});

export const chooseInitialWorkspaceId = (input: {
  readonly persistedNav: PersistedNavState | null;
  readonly startPage: StartPagePreference | null;
  readonly storedWorkspaceId: string | null;
  readonly workspaces: readonly { readonly id: string; readonly kind: "team" | "personal" }[];
}): string | null => {
  const ids = new Set(input.workspaces.map((workspace) => workspace.id));
  if (input.persistedNav && ids.has(input.persistedNav.workspaceId)) {
    return input.persistedNav.workspaceId;
  }
  if (input.startPage?.workspaceId && ids.has(input.startPage.workspaceId)) {
    return input.startPage.workspaceId;
  }
  if (input.storedWorkspaceId && ids.has(input.storedWorkspaceId)) {
    return input.storedWorkspaceId;
  }
  return (
    input.workspaces.find((workspace) => workspace.kind === "team")?.id ??
    input.workspaces[0]?.id ??
    null
  );
};

export interface EntryNavigation {
  readonly navMode: NavMode;
  readonly projectId: string | null;
  readonly unavailableMessage: string | null;
}

export interface EntryNavigationInput {
  readonly workspaceKind: "team" | "personal" | null;
  readonly activeProjects: readonly { readonly id: string }[];
  readonly persistedNav: PersistedNavState | null;
  readonly startPage: StartPagePreference | null;
  readonly startupView: StartupView | null;
  readonly storedProjectId: string | null;
}

const activeProjectSelection = (
  activeProjects: readonly { readonly id: string }[],
  preferredProjectId: string | null,
): string | null => {
  if (preferredProjectId && activeProjects.some((project) => project.id === preferredProjectId)) {
    return preferredProjectId;
  }
  return activeProjects[0]?.id ?? null;
};

export const resolveEntryNavigation = (input: EntryNavigationInput): EntryNavigation => {
  const { activeProjects, persistedNav, startPage, startupView, storedProjectId } = input;
  if (startupView !== null) {
    return {
      navMode: startupView,
      projectId: activeProjectSelection(activeProjects, storedProjectId),
      unavailableMessage: null,
    };
  }
  if (persistedNav) {
    if (persistedNav.navMode === "project") {
      const exists =
        persistedNav.projectId !== null &&
        activeProjects.some((project) => project.id === persistedNav.projectId);
      if (exists) {
        return {
          navMode: "project",
          projectId: persistedNav.projectId,
          unavailableMessage: null,
        };
      }
      return {
        navMode: "summary",
        projectId: activeProjectSelection(activeProjects, storedProjectId),
        unavailableMessage: null,
      };
    }
    return {
      navMode: persistedNav.navMode,
      projectId: activeProjectSelection(activeProjects, storedProjectId),
      unavailableMessage: null,
    };
  }
  if (startPage) {
    if (startPage.view === "project") {
      const exists =
        startPage.projectId !== null &&
        activeProjects.some((project) => project.id === startPage.projectId);
      if (exists) {
        return {
          navMode: "project",
          projectId: startPage.projectId,
          unavailableMessage: null,
        };
      }
      return {
        navMode: "summary",
        projectId: activeProjectSelection(activeProjects, storedProjectId),
        unavailableMessage: null,
      };
    }
    return {
      navMode: startPage.view,
      projectId: activeProjectSelection(activeProjects, storedProjectId),
      unavailableMessage: null,
    };
  }
  return {
    navMode: "summary",
    projectId: activeProjectSelection(activeProjects, storedProjectId),
    unavailableMessage: null,
  };
};

export const startPageLabel = (
  preference: StartPagePreference | null,
  projects: readonly { readonly id: string; readonly name: string }[] = [],
): string => {
  if (!preference) {
    return "Сводная";
  }
  switch (preference.view) {
    case "summary":
      return "Сводная";
    case "my-tasks":
      return "Мои задачи";
    case "notes":
      return "Заметки";
    case "places":
      return "Места";
    case "calendar":
      return "Календарь";
    case "project": {
      const project = projects.find((item) => item.id === preference.projectId);
      return project ? `Проект «${project.name}»` : "Сводная";
    }
  }
};
