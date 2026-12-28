import { useState } from "react";
import type { ProjectDto, WorkspaceDto } from "@kanset/shared";
import { errorMessage } from "../lib/errors";
import { displayWorkspaceName } from "../lib/format";

interface PersonalNoticeProps {
  workspace: WorkspaceDto;
  teamWorkspaces: WorkspaceDto[];
  onSelectWorkspace: (workspaceId: string) => void;
  onCreateWorkspace: (name: string) => Promise<void>;
  heading: string;
}

export function PersonalNotice({
  workspace,
  teamWorkspaces,
  onSelectWorkspace,
  onCreateWorkspace,
  heading,
}: PersonalNoticeProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setFormError("Укажите название командного пространства.");
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      await onCreateWorkspace(trimmed);
      setName("");
      setFormOpen(false);
    } catch (caught) {
      setFormError(errorMessage(caught));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="state-wrap">
      <div className="state-card onboarding-card">
        <p className="eyebrow">{displayWorkspaceName(workspace)}</p>
        <h1>{heading}</h1>
        <p>
          Личное пространство зарезервировано для приватных данных и шифрования E2EE. Для командных
          досок, задач, заметок, мест и календаря нужно командное пространство.
        </p>
        {teamWorkspaces.length > 0 ? (
          <div className="button-row">
            {teamWorkspaces.map((team) => (
              <button
                key={team.id}
                type="button"
                className="primary"
                onClick={() => onSelectWorkspace(team.id)}
              >
                Перейти в «{team.name}»
              </button>
            ))}
          </div>
        ) : formOpen ? (
          <form
            className="form-stack onboarding-form"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSubmit();
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                setFormOpen(false);
                setFormError(null);
              }
            }}
          >
            <label className="field">
              <span>Название команды</span>
              <input
                type="text"
                autoFocus
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setFormError(null);
                }}
                placeholder="Например, Команда продукта"
                aria-label="Название команды"
                disabled={submitting}
              />
            </label>
            <div className="button-row">
              <button type="submit" className="primary" disabled={submitting}>
                {submitting ? "Создание…" : "Создать"}
              </button>
              <button
                type="button"
                className="ghost"
                disabled={submitting}
                onClick={() => {
                  setFormOpen(false);
                  setFormError(null);
                }}
              >
                Отмена
              </button>
            </div>
            {formError ? (
              <p className="form-error" role="alert">
                {formError}
              </p>
            ) : null}
          </form>
        ) : (
          <div className="button-row">
            <button
              type="button"
              className="primary"
              onClick={() => {
                setFormOpen(true);
                setFormError(null);
              }}
            >
              Создать командное пространство
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

interface EmptyProjectNoticeProps {
  workspace: WorkspaceDto;
  projects: ProjectDto[];
  projectsError: string | null;
  onSelectProject: (projectId: string) => void;
  onCreateProject: (name: string, prefix: string | undefined) => Promise<void>;
}

export function EmptyProjectNotice({
  workspace,
  projects,
  projectsError,
  onSelectProject,
  onCreateProject,
}: EmptyProjectNoticeProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState("");
  const [prefix, setPrefix] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setFormError("Укажите название проекта.");
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      await onCreateProject(trimmed, prefix.trim() || undefined);
      setName("");
      setPrefix("");
      setFormOpen(false);
    } catch (caught) {
      setFormError(errorMessage(caught));
    } finally {
      setSubmitting(false);
    }
  };

  const hasProjects = projects.length > 0;

  return (
    <section className="state-wrap">
      <div className="state-card onboarding-card">
        <p className="eyebrow">{displayWorkspaceName(workspace)}</p>
        <h1>{hasProjects ? "Проект не выбран" : "Создайте первый проект"}</h1>
        <p>
          {hasProjects
            ? "Выберите существующий проект или создайте новый для задач и досок."
            : "Проект объединяет доску с колонками, задачи, поля и автоматизации команды."}
        </p>
        {projectsError ? (
          <p className="banner error" role="alert">
            {projectsError}
          </p>
        ) : null}
        {hasProjects && !formOpen ? (
          <div className="button-row">
            {projects.map((project) => (
              <button
                key={project.id}
                type="button"
                className="ghost"
                onClick={() => onSelectProject(project.id)}
              >
                {project.name} ({project.prefix})
              </button>
            ))}
          </div>
        ) : null}
        {formOpen ? (
          <form
            className="form-stack onboarding-form"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSubmit();
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                setFormOpen(false);
                setFormError(null);
              }
            }}
          >
            <label className="field">
              <span>Название проекта</span>
              <input
                type="text"
                autoFocus
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setFormError(null);
                }}
                placeholder="Например, Запуск продукта"
                aria-label="Название проекта"
                disabled={submitting}
              />
            </label>
            <label className="field">
              <span>Префикс (необязательно)</span>
              <input
                type="text"
                value={prefix}
                onChange={(event) => {
                  setPrefix(event.target.value);
                  setFormError(null);
                }}
                placeholder="Например, PRD"
                aria-label="Префикс проекта"
                disabled={submitting}
              />
            </label>
            <div className="button-row">
              <button type="submit" className="primary" disabled={submitting}>
                {submitting ? "Создание…" : "Создать"}
              </button>
              <button
                type="button"
                className="ghost"
                disabled={submitting}
                onClick={() => {
                  setFormOpen(false);
                  setFormError(null);
                }}
              >
                Отмена
              </button>
            </div>
            {formError ? (
              <p className="form-error" role="alert">
                {formError}
              </p>
            ) : null}
          </form>
        ) : (
          <div className="button-row">
            <button
              type="button"
              className="primary"
              onClick={() => {
                setFormOpen(true);
                setFormError(null);
              }}
            >
              Создать проект
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
