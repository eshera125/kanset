import { TASK_FIELDS_BATCH_MAX_IDS } from "@kanset/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { ApiError } from "./lib/errors";
import {
  collectBoardTaskIds,
  loadTaskFieldValuesBatch,
  type BoardLikeForFieldValues,
} from "./lib/fields";

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const makeFieldValuesMap = (taskIds: readonly string[]): Record<string, Record<string, unknown>> =>
  Object.fromEntries(
    taskIds.map((id, index) => [id, { field1: `val-${index}`, field2: index % 2 === 0 }]),
  );

const extractPostedBody = (call: unknown[] | undefined): { taskIds: string[] } => {
  const init = call?.[1] as RequestInit | undefined;
  return JSON.parse(String(init?.body)) as { taskIds: string[] };
};

describe("batch task fields", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("loads ten tasks with two fields on a normal board in one POST and no GETs", async () => {
    const taskIds = Array.from({ length: 10 }, (_, index) => `task-${index}`);
    const board: BoardLikeForFieldValues = {
      columns: [
        { tasks: taskIds.slice(0, 5).map((id) => ({ id })) },
        { tasks: taskIds.slice(5).map((id) => ({ id })) },
      ],
    };
    const fieldValuesByTask = makeFieldValuesMap(taskIds);
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ fieldValuesByTask }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await loadTaskFieldValuesBatch(
      collectBoardTaskIds(board),
      api.getTaskFieldValuesBatch,
    );

    expect(result).toEqual(fieldValuesByTask);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/task-fields/batch");
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.method).toBe("POST");
    expect(extractPostedBody(fetchMock.mock.calls[0])).toEqual({
      taskIds: [...taskIds].sort(),
    });
    expect(
      fetchMock.mock.calls.some(
        (call) =>
          typeof call[0] === "string" &&
          call[0].includes("/api/tasks/") &&
          call[0].endsWith("/fields"),
      ),
    ).toBe(false);
  });

  it("loads deduplicated multi-board tasks in one POST and no GETs", async () => {
    const projectATasks = Array.from({ length: 5 }, (_, index) => `proj-a-task-${index}`);
    const projectBTasks = Array.from({ length: 5 }, (_, index) => `proj-b-task-${index}`);
    const uniqueIds = [...projectATasks, ...projectBTasks];
    const multiBoard: BoardLikeForFieldValues = {
      columns: [
        { tasks: [...projectATasks, "proj-b-task-0"].map((id) => ({ id })) },
        { tasks: [...projectBTasks, "proj-a-task-2"].map((id) => ({ id })) },
      ],
    };
    const fieldValuesByTask = makeFieldValuesMap(uniqueIds);
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ fieldValuesByTask }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await loadTaskFieldValuesBatch(
      collectBoardTaskIds(multiBoard),
      api.getTaskFieldValuesBatch,
    );

    expect(result).toEqual(fieldValuesByTask);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/task-fields/batch");
    expect(extractPostedBody(fetchMock.mock.calls[0])).toEqual({
      taskIds: [...uniqueIds].sort(),
    });
    expect(
      fetchMock.mock.calls.some((call) => (call[1] as RequestInit | undefined)?.method === "GET"),
    ).toBe(false);
  });

  it("keeps 100 IDs in one POST and splits 101 IDs into two POSTs", async () => {
    const ids100 = Array.from({ length: TASK_FIELDS_BATCH_MAX_IDS }, (_, i) => `t-${i}`);
    const values100 = makeFieldValuesMap(ids100);
    const singleFetch = vi.fn().mockResolvedValue(jsonResponse({ fieldValuesByTask: values100 }));
    vi.stubGlobal("fetch", singleFetch);

    expect(await loadTaskFieldValuesBatch(ids100, api.getTaskFieldValuesBatch)).toEqual(values100);
    expect(singleFetch).toHaveBeenCalledTimes(1);
    expect(extractPostedBody(singleFetch.mock.calls[0]).taskIds).toHaveLength(100);

    const ids101 = [...ids100, "t-100"];
    const overflowValues = { "t-100": { field1: "overflow", field2: true } };
    const chunkedFetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ fieldValuesByTask: values100 }))
      .mockResolvedValueOnce(jsonResponse({ fieldValuesByTask: overflowValues }));
    vi.stubGlobal("fetch", chunkedFetch);

    const merged = await loadTaskFieldValuesBatch(ids101, api.getTaskFieldValuesBatch);
    expect(chunkedFetch).toHaveBeenCalledTimes(2);
    expect(extractPostedBody(chunkedFetch.mock.calls[0]).taskIds).toHaveLength(100);
    expect(extractPostedBody(chunkedFetch.mock.calls[1]).taskIds).toEqual(["t-100"]);
    expect(merged).toEqual({ ...values100, ...overflowValues });
  });

  it("merges successful batch results when another batch fails", async () => {
    const ids101 = Array.from({ length: TASK_FIELDS_BATCH_MAX_IDS + 1 }, (_, i) => `t-${i}`);
    const firstChunkIds = ids101.slice(0, TASK_FIELDS_BATCH_MAX_IDS);
    const firstChunkValues = makeFieldValuesMap(firstChunkIds);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ fieldValuesByTask: firstChunkValues }))
      .mockResolvedValueOnce(jsonResponse({ error: "internal_error" }, 500));
    vi.stubGlobal("fetch", fetchMock);

    const result = await loadTaskFieldValuesBatch(ids101, api.getTaskFieldValuesBatch);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result).toEqual(firstChunkValues);
    expect(result["t-100"]).toBeUndefined();
  });

  it("skips requests for an empty or null board and deduplicates raw IDs", async () => {
    const values = { "task-a": { field1: "ok" } };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ fieldValuesByTask: values }));
    vi.stubGlobal("fetch", fetchMock);

    expect(
      await loadTaskFieldValuesBatch(collectBoardTaskIds(null), api.getTaskFieldValuesBatch),
    ).toEqual({});
    expect(fetchMock).not.toHaveBeenCalled();

    expect(
      await loadTaskFieldValuesBatch(["task-a", "task-a", "  "], api.getTaskFieldValuesBatch),
    ).toEqual(values);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(extractPostedBody(fetchMock.mock.calls[0])).toEqual({ taskIds: ["task-a"] });
  });
});

describe("project deletion API", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends DELETE to the existing project endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(api.deleteProject("p 1")).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/projects/p%201");
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
    expect(init?.method).toBe("DELETE");
    expect(init?.credentials).toBe("include");
  });

  it("surfaces backend permission and not-found errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ error: "forbidden" }, 403)));
    await expect(api.deleteProject("p1")).rejects.toMatchObject({
      status: 403,
      code: "forbidden",
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ error: "project_not_found" }, 404)),
    );
    const error = await api.deleteProject("missing").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 404, code: "project_not_found" });
  });
});

describe("global user wallpaper API", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uploads, updates via profile, and deletes global user wallpaper", async () => {
    const user = {
      id: "u1",
      email: "u@example.com",
      displayName: "User",
      background: "upload:user:u1",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const wallpaper = {
      url: "/api/auth/wallpaper?v=chk",
      mime: "image/png" as const,
      size: 8,
      checksum: "chk",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ user, wallpaper }))
      .mockResolvedValueOnce(jsonResponse({ user: { ...user, background: "aurora" } }))
      .mockResolvedValueOnce(jsonResponse({ user: { ...user, background: "none" } }));
    vi.stubGlobal("fetch", fetchMock);

    const blob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });
    await expect(api.uploadUserWallpaper(blob, "image/png")).resolves.toEqual({ user, wallpaper });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/auth/wallpaper");
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.method).toBe("PUT");

    await expect(api.updateProfile({ background: "aurora" })).resolves.toMatchObject({
      background: "aurora",
    });
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/auth/profile");
    expect((fetchMock.mock.calls[1]?.[1] as RequestInit | undefined)?.method).toBe("PATCH");

    await expect(api.deleteUserWallpaper()).resolves.toMatchObject({ background: "none" });
    expect(fetchMock.mock.calls[2]?.[0]).toBe("/api/auth/wallpaper");
    expect((fetchMock.mock.calls[2]?.[1] as RequestInit | undefined)?.method).toBe("DELETE");
    expect(api.userWallpaperUrl("chk")).toBe("/api/auth/wallpaper?v=chk");
  });

  it("uploads, builds URL for, and deletes task covers", async () => {
    const task = { id: "t1", coverVersion: "chk-1", coverUrl: "/api/tasks/t1/cover?v=chk-1" };
    const cover = {
      url: "/api/tasks/t1/cover?v=chk-1",
      mime: "image/png" as const,
      size: 8,
      checksum: "chk-1",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ task, cover }))
      .mockResolvedValueOnce(
        jsonResponse({ task: { ...task, coverVersion: null, coverUrl: null } }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const blob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });
    await expect(api.uploadTaskCover("t1", blob, "image/png")).resolves.toEqual({ task, cover });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/tasks/t1/cover");
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.method).toBe("PUT");

    await expect(api.deleteTaskCover("t1")).resolves.toMatchObject({ coverUrl: null });
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/tasks/t1/cover");
    expect((fetchMock.mock.calls[1]?.[1] as RequestInit | undefined)?.method).toBe("DELETE");
    expect(api.taskCoverUrl("t1", "chk-1")).toBe("/api/tasks/t1/cover?v=chk-1");
  });
});
