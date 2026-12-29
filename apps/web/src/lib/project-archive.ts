import type { ProjectDto } from "@kanset/shared";
import { ApiError, errorMessage } from "./errors";

export interface ProjectsByArchive {
  readonly active: ProjectDto[];
  readonly archived: ProjectDto[];
}

export const splitProjectsByArchive = (projects: readonly ProjectDto[]): ProjectsByArchive => {
  const active: ProjectDto[] = [];
  const archived: ProjectDto[] = [];
  for (const project of projects) {
    if (project.archivedAt === null) {
      active.push(project);
    } else {
      archived.push(project);
    }
  }
  return { active, archived };
};

export const projectDeleteErrorMessage = (error: unknown): string => {
  if (error instanceof ApiError) {
    if (error.status === 403) {
      return "Недостаточно прав для удаления проекта.";
    }
    if (error.status === 404) {
      return "Проект не найден или уже удалён.";
    }
  }
  return errorMessage(error);
};
