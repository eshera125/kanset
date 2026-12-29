import type { ProjectDto } from "@kanset/shared";
import { describe, expect, it } from "vitest";
import { ApiError } from "./errors";
import { projectDeleteErrorMessage, splitProjectsByArchive } from "./project-archive";

const project = (id: string, archivedAt: string | null): ProjectDto => ({
  id,
  workspaceId: "ws-1",
  name: id,
  color: null,
  icon: null,
  prefix: id.toUpperCase(),
  description: null,
  background: null,
  archivedAt,
  boardSettings: { defaultGroupField: "status", doneColumnId: null },
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
});

describe("project archive lists", () => {
  it("keeps archived projects out of the active list while preserving order", () => {
    const active = project("active", null);
    const archived = project("archived", "2026-12-02T00:00:00.000Z");
    const second = project("second", null);
    expect(splitProjectsByArchive([active, archived, second])).toEqual({
      active: [active, second],
      archived: [archived],
    });
    expect(splitProjectsByArchive([])).toEqual({ active: [], archived: [] });
  });
});

describe("project delete error messages", () => {
  it("explains permission and missing-project failures in Russian", () => {
    expect(projectDeleteErrorMessage(new ApiError(403, "forbidden"))).toBe(
      "Недостаточно прав для удаления проекта.",
    );
    expect(projectDeleteErrorMessage(new ApiError(404, "project_not_found"))).toBe(
      "Проект не найден или уже удалён.",
    );
    expect(projectDeleteErrorMessage(new ApiError(0, "network_error"))).toBe(
      "Сервер недоступен. Проверьте подключение.",
    );
    expect(projectDeleteErrorMessage(new Error("Упало"))).toBe("Упало");
    expect(projectDeleteErrorMessage(null)).toBe("Неизвестная ошибка.");
  });
});
