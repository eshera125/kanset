import { useCallback, useEffect, useRef, useState } from "react";
import type { ProjectDto, UserDto, WorkspaceDto } from "@kanset/shared";
import { api } from "./api";
import { AuthScreen } from "./components/AuthScreen";
import { MyTasksView } from "./components/MyTasksView";
import { PersonalNotice } from "./components/PersonalNotice";
import { ProjectWorkspace } from "./components/ProjectWorkspace";
import { Sidebar } from "./components/Sidebar";
import { TaskPanel } from "./components/TaskPanel";
import { ApiError, errorMessage } from "./lib/errors";
import { SyncClient, type SyncStatus } from "./sync/client";
import { projectDocumentName } from "./sync/documents";

const SELECTED_WORKSPACE_KEY = "kanset.selectedWorkspace";
const SELECTED_PROJECT_KEY = "kanset.selectedProject";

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

type NavMode = "project" | "my-tasks";

export function App() {
  const [booting, setBooting] = useState(true);
  const [bootAttempt, setBootAttempt] = useState(0);
  const [bootError, setBootError] = useState<string | null>(null);
  const [user, setUser] = useState<UserDto | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceDto[]>([]);
  const [workspacesLoading, setWorkspacesLoading] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [navMode, setNavMode] = useState<NavMode>("project");
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("offline");
  const authTokenRef = useRef<string | null>(null);
  const syncClientRef = useRef<SyncClient | null>(null);

  const loadWorkspaces = useCallback(async (preferredId?: string) => {
    setWorkspacesLoading(true);
    setWorkspaceError(null);
    try {
      const list = await api.listWorkspaces();
      setWorkspaces(list);
      setSelectedWorkspaceId((current) => {
        const candidate = preferredId ?? current ?? readStored(SELECTED_WORKSPACE_KEY);
        if (candidate && list.some((workspace) => workspace.id === candidate)) {
          return candidate;
        }
        const team = list.find((workspace) => workspace.kind === "team");
        const first = list[0];
        return team?.id ?? first?.id ?? null;
      });
    } catch (caught) {
      setWorkspaceError(errorMessage(caught));
    } finally {
      setWorkspacesLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setBooting(true);
    const boot = async () => {
      try {
        const me = await api.authMe();
        if (cancelled) {
          return;
        }
        setUser(me);
        setBootError(null);
        await loadWorkspaces();
      } catch (error) {
        if (cancelled) {
          return;
        }
        if (error instanceof ApiError && error.status === 401) {
          setUser(null);
          setBootError(null);
        } else {
          setUser(null);
          setBootError(errorMessage(error));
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
    if (!user || !selectedWorkspaceId) {
      setProjects([]);
      setSelectedProjectId(null);
      return;
    }
    const isTeam = selectedWorkspaceKind === "team";
    let cancelled = false;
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
        if (!isTeam) {
          setSelectedProjectId(null);
          return;
        }
        const stored = readStored(`${SELECTED_PROJECT_KEY}.${selectedWorkspaceId}`);
        if (stored && list.some((project) => project.id === stored)) {
          setSelectedProjectId(stored);
          return;
        }
        const first = list[0];
        setSelectedProjectId(first?.id ?? null);
      })
      .catch((caught) => {
        if (cancelled) {
          return;
        }
        setProjects([]);
        setProjectsError(errorMessage(caught));
      })
      .finally(() => {
        if (!cancelled) {
          setProjectsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [user, selectedWorkspaceId, selectedWorkspaceKind]);

  useEffect(() => {
    if (selectedWorkspaceId && selectedProjectId) {
      writeStored(`${SELECTED_PROJECT_KEY}.${selectedWorkspaceId}`, selectedProjectId);
    }
  }, [selectedWorkspaceId, selectedProjectId]);

  const selectedWorkspace = workspaces.find((item) => item.id === selectedWorkspaceId) ?? null;
  const selectedProject = projects.find((item) => item.id === selectedProjectId) ?? null;
  const teamWorkspaces = workspaces.filter((item) => item.kind === "team");

  useEffect(() => {
    const client = syncClientRef.current;
    if (!client || !user || navMode !== "project" || !selectedWorkspace || !selectedProject) {
      return;
    }
    if (selectedWorkspace.kind !== "team") {
      return;
    }
    const documentName = projectDocumentName(selectedProject.id);
    void client.openDocument(documentName).catch(() => undefined);
    return () => {
      void client.closeDocument(documentName);
    };
  }, [user?.id, navMode, selectedWorkspace?.id, selectedWorkspace?.kind, selectedProject?.id]);

  const handleAuthenticated = async (nextUser: UserDto, token?: string) => {
    authTokenRef.current = token ?? null;
    setUser(nextUser);
    setBootError(null);
    setBooting(false);
    await loadWorkspaces();
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // local session cleanup still happens
    }
    authTokenRef.current = null;
    const client = syncClientRef.current;
    if (client) {
      try {
        await client.signOut();
      } catch {
        // local sync cleanup should not block logout
      }
    }
    setUser(null);
    setWorkspaces([]);
    setWorkspaceError(null);
    setSelectedWorkspaceId(null);
    setProjects([]);
    setProjectsError(null);
    setSelectedProjectId(null);
    setSelectedTaskId(null);
    setNavMode("project");
    removeStored(SELECTED_WORKSPACE_KEY);
  };

  const handleSelectWorkspace = (workspaceId: string) => {
    setSelectedWorkspaceId(workspaceId);
    setSelectedTaskId(null);
    setNavMode("project");
  };

  const handleCreateWorkspace = async (name: string) => {
    const workspace = await api.createWorkspace({ name });
    await loadWorkspaces(workspace.id);
    setNavMode("project");
    setSelectedTaskId(null);
  };

  const handleSelectProject = (projectId: string) => {
    setSelectedProjectId(projectId);
    setNavMode("project");
    setSelectedTaskId(null);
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
    setNavMode("my-tasks");
    setSelectedTaskId(null);
  };

  const handleOpenTask = (taskId: string) => {
    setSelectedTaskId(taskId);
  };

  const handleTaskChanged = () => {
    setRefreshToken((value) => value + 1);
  };

  const handleRetryBoot = () => {
    setBootError(null);
    setBooting(true);
    setBootAttempt((value) => value + 1);
  };

  if (booting) {
    return (
      <div className="screen-center">
        <div className="state-card">Загрузка…</div>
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
    return <AuthScreen onAuthenticated={handleAuthenticated} />;
  }

  const renderMain = () => {
    if (navMode === "my-tasks") {
      if (!selectedWorkspace) {
        return (
          <div className="state-wrap">
            <div className="state-card">Выберите пространство.</div>
          </div>
        );
      }
      if (selectedWorkspace.kind === "personal") {
        return (
          <PersonalNotice
            workspace={selectedWorkspace}
            teamWorkspaces={teamWorkspaces}
            onSelectWorkspace={handleSelectWorkspace}
            heading="Мои задачи"
          />
        );
      }
      return (
        <MyTasksView
          workspace={selectedWorkspace}
          projects={projects}
          refreshToken={refreshToken}
          onOpenTask={handleOpenTask}
        />
      );
    }
    if (!selectedWorkspace) {
      return (
        <div className="state-wrap">
          <div className="state-card">
            <h1>KanSet</h1>
            <p>Создайте или выберите пространство в боковой панели.</p>
          </div>
        </div>
      );
    }
    if (selectedWorkspace.kind === "personal") {
      return (
        <PersonalNotice
          workspace={selectedWorkspace}
          teamWorkspaces={teamWorkspaces}
          onSelectWorkspace={handleSelectWorkspace}
          heading="Командные доски"
        />
      );
    }
    if (projectsLoading) {
      return (
        <div className="state-wrap">
          <div className="state-card">Загрузка проектов…</div>
        </div>
      );
    }
    if (!selectedProject) {
      return (
        <div className="state-wrap">
          <div className="state-card">
            <h1>Проект не выбран</h1>
            <p>Создайте проект в боковой панели или выберите существующий.</p>
          </div>
        </div>
      );
    }
    return (
      <ProjectWorkspace
        key={`${selectedWorkspace.id}:${selectedProject.id}`}
        project={selectedProject}
        projects={projects}
        workspace={selectedWorkspace}
        refreshToken={refreshToken}
        onOpenTask={handleOpenTask}
      />
    );
  };

  return (
    <div className="app-shell">
      <Sidebar
        user={user}
        workspaces={workspaces}
        workspacesLoading={workspacesLoading}
        workspaceError={workspaceError}
        selectedWorkspaceId={selectedWorkspaceId}
        onSelectWorkspace={handleSelectWorkspace}
        onCreateWorkspace={handleCreateWorkspace}
        projects={projects}
        projectsLoading={projectsLoading}
        projectsError={projectsError}
        selectedProjectId={selectedProjectId}
        onSelectProject={handleSelectProject}
        onCreateProject={handleCreateProject}
        navMode={navMode}
        syncStatus={syncStatus}
        onSelectMyTasks={handleSelectMyTasks}
        onLogout={() => {
          void handleLogout();
        }}
      />
      <main className="app-main">{renderMain()}</main>
      {selectedTaskId ? (
        <TaskPanel
          key={selectedTaskId}
          taskId={selectedTaskId}
          userId={user.id}
          onClose={() => setSelectedTaskId(null)}
          onChanged={handleTaskChanged}
          onOpenTask={handleOpenTask}
        />
      ) : null}
    </div>
  );
}
