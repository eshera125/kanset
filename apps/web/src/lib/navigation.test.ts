import { describe, expect, it } from "vitest";
import {
  chooseInitialWorkspaceId,
  navStateKey,
  parseNavState,
  parseStartPage,
  resolveEntryNavigation,
  serializeNavState,
  serializeStartPage,
  startPageKey,
  startPageLabel,
} from "./navigation";

const projects = [{ id: "p1" }, { id: "p2" }];

describe("navigation helpers", () => {
  it("serializes and parses persisted nav state per user", () => {
    const state = { workspaceId: "w1", navMode: "summary" as const, projectId: null };
    const raw = serializeNavState("u1", state);
    expect(navStateKey("u1")).toBe("kanset.navState.u1");
    expect(parseNavState(raw, "u1")).toEqual(state);
    expect(parseNavState(raw, "u2")).toBeNull();
    expect(parseNavState("not-json", "u1")).toBeNull();
    expect(parseNavState(JSON.stringify({ userId: "u1", workspaceId: "w1" }), "u1")).toBeNull();
    expect(
      parseNavState(
        JSON.stringify({ userId: "u1", workspaceId: "w1", navMode: "project", projectId: "p2" }),
        "u1",
      ),
    ).toEqual({ workspaceId: "w1", navMode: "project", projectId: "p2" });
  });

  it("serializes and parses start page preference", () => {
    expect(startPageKey("u1")).toBe("kanset.startPage.u1");
    const summary = { view: "summary" as const, projectId: null, workspaceId: null };
    expect(parseStartPage(serializeStartPage(summary))).toEqual(summary);
    const project = { view: "project" as const, projectId: "p1", workspaceId: "w1" };
    expect(parseStartPage(serializeStartPage(project))).toEqual(project);
    expect(parseStartPage(JSON.stringify({ view: "project", projectId: null }))).toBeNull();
    expect(parseStartPage(JSON.stringify({ view: "unknown" }))).toBeNull();
    expect(parseStartPage(null)).toBeNull();
  });

  it("chooses workspace from persisted nav, start page project, legacy storage or fallback", () => {
    const workspaces = [
      { id: "personal", kind: "personal" as const },
      { id: "team", kind: "team" as const },
      { id: "team-2", kind: "team" as const },
    ];
    expect(
      chooseInitialWorkspaceId({
        persistedNav: { workspaceId: "team-2", navMode: "summary", projectId: null },
        startPage: { view: "project", projectId: "p1", workspaceId: "team" },
        storedWorkspaceId: "team",
        workspaces,
      }),
    ).toBe("team-2");
    expect(
      chooseInitialWorkspaceId({
        persistedNav: { workspaceId: "missing", navMode: "summary", projectId: null },
        startPage: { view: "project", projectId: "p1", workspaceId: "team" },
        storedWorkspaceId: "personal",
        workspaces,
      }),
    ).toBe("team");
    expect(
      chooseInitialWorkspaceId({
        persistedNav: null,
        startPage: null,
        storedWorkspaceId: "personal",
        workspaces,
      }),
    ).toBe("personal");
    expect(
      chooseInitialWorkspaceId({
        persistedNav: null,
        startPage: null,
        storedWorkspaceId: null,
        workspaces,
      }),
    ).toBe("team");
  });

  it("restores last navigation mode and project across reloads", () => {
    expect(
      resolveEntryNavigation({
        workspaceKind: "team",
        activeProjects: projects,
        persistedNav: { workspaceId: "w1", navMode: "summary", projectId: "p1" },
        startPage: { view: "my-tasks", projectId: null, workspaceId: null },
        startupView: null,
        storedProjectId: "p2",
      }),
    ).toEqual({ navMode: "summary", projectId: "p2", unavailableMessage: null });

    expect(
      resolveEntryNavigation({
        workspaceKind: "team",
        activeProjects: projects,
        persistedNav: { workspaceId: "w1", navMode: "project", projectId: "p1" },
        startPage: null,
        startupView: null,
        storedProjectId: "p2",
      }),
    ).toEqual({ navMode: "project", projectId: "p1", unavailableMessage: null });

    expect(
      resolveEntryNavigation({
        workspaceKind: "team",
        activeProjects: projects,
        persistedNav: { workspaceId: "w1", navMode: "project", projectId: "archived" },
        startPage: null,
        startupView: null,
        storedProjectId: "p2",
      }),
    ).toEqual({ navMode: "summary", projectId: "p2", unavailableMessage: null });
  });

  it("applies start page preference on fresh navigation and falls back to summary for missing project", () => {
    expect(
      resolveEntryNavigation({
        workspaceKind: "team",
        activeProjects: projects,
        persistedNav: null,
        startPage: { view: "calendar", projectId: null, workspaceId: null },
        startupView: null,
        storedProjectId: null,
      }).navMode,
    ).toBe("calendar");

    expect(
      resolveEntryNavigation({
        workspaceKind: "team",
        activeProjects: projects,
        persistedNav: null,
        startPage: { view: "project", projectId: "p2", workspaceId: "w1" },
        startupView: null,
        storedProjectId: "p1",
      }),
    ).toEqual({ navMode: "project", projectId: "p2", unavailableMessage: null });

    expect(
      resolveEntryNavigation({
        workspaceKind: "team",
        activeProjects: projects,
        persistedNav: null,
        startPage: { view: "project", projectId: "archived", workspaceId: "w1" },
        startupView: null,
        storedProjectId: "p2",
      }),
    ).toEqual({ navMode: "summary", projectId: "p2", unavailableMessage: null });

    expect(
      resolveEntryNavigation({
        workspaceKind: "team",
        activeProjects: projects,
        persistedNav: null,
        startPage: null,
        startupView: null,
        storedProjectId: "p2",
      }),
    ).toEqual({ navMode: "summary", projectId: "p2", unavailableMessage: null });
  });

  it("keeps ?view= deep links ahead of stored navigation and labels start page values", () => {
    expect(
      resolveEntryNavigation({
        workspaceKind: "team",
        activeProjects: projects,
        persistedNav: { workspaceId: "w1", navMode: "summary", projectId: null },
        startPage: null,
        startupView: "my-tasks",
        storedProjectId: "p1",
      }),
    ).toEqual({ navMode: "my-tasks", projectId: "p1", unavailableMessage: null });

    expect(startPageLabel(null)).toBe("Сводная");
    expect(startPageLabel({ view: "notes", projectId: null, workspaceId: null })).toBe("Заметки");
    expect(
      startPageLabel({ view: "project", projectId: "p1", workspaceId: "w1" }, [
        { id: "p1", name: "Alpha" },
      ]),
    ).toBe("Проект «Alpha»");
    expect(startPageLabel({ view: "project", projectId: "missing", workspaceId: "w1" }, [])).toBe(
      "Сводная",
    );
  });
});
