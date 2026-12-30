import { describe, expect, it } from "vitest";
import {
  archiveBatchKey,
  collectTaskSubtreeIds,
  filterActiveRootTasks,
  groupArchivedTasksByBatch,
} from "./archive";

describe("archive helpers", () => {
  it("filters active root tasks optionally by column", () => {
    const tasks = [
      { id: "root", archivedAt: null, parentId: null, columnId: "done" },
      { id: "child", archivedAt: null, parentId: "root", columnId: "done" },
      { id: "archived", archivedAt: "2026-12-01T10:00:00.000Z", parentId: null, columnId: "done" },
      { id: "other", archivedAt: null, parentId: null, columnId: "todo" },
    ];
    expect(filterActiveRootTasks(tasks, "done").map((task) => task.id)).toEqual(["root"]);
    expect(filterActiveRootTasks(tasks).map((task) => task.id)).toEqual(["root", "other"]);
  });

  it("collects nested subtree ids and tolerates cycles and missing roots", () => {
    const tasks = [
      { id: "root", parentId: null },
      { id: "child", parentId: "root" },
      { id: "grandchild", parentId: "child" },
      { id: "other", parentId: null },
      { id: "cycle-a", parentId: "cycle-b" },
      { id: "cycle-b", parentId: "cycle-a" },
    ];
    expect(collectTaskSubtreeIds(tasks, ["root", "missing"])).toEqual([
      "root",
      "child",
      "grandchild",
    ]);
    expect(collectTaskSubtreeIds(tasks, ["cycle-a"])).toEqual(["cycle-a", "cycle-b"]);
    expect(collectTaskSubtreeIds(tasks, ["root", "child"])).toEqual([
      "root",
      "child",
      "grandchild",
    ]);
  });

  it("groups archived tasks by batch timestamp newest first", () => {
    const older = { id: "older", archivedAt: "2026-12-01T10:00:00.000Z" };
    const sameOld = { id: "same-old", archivedAt: "2026-12-01T10:00:00.000Z" };
    const newer = { id: "newer", archivedAt: "2026-12-02T10:00:00.000Z" };
    const unbatched = { id: "none", archivedAt: null };
    const batches = groupArchivedTasksByBatch([older, unbatched, newer, sameOld]);
    expect(batches.map((batch) => batch.key)).toEqual([
      "2026-12-02T10:00:00.000Z",
      "2026-12-01T10:00:00.000Z",
      "unbatched",
    ]);
    expect(batches[1]?.tasks.map((task) => task.id)).toEqual(["older", "same-old"]);
    expect(batches[2]?.archivedAt).toBeNull();
    expect(archiveBatchKey(undefined)).toBe("unbatched");
  });
});
