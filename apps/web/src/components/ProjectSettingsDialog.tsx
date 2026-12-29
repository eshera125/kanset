import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import {
  PROJECT_DESCRIPTION_MAX_LENGTH,
  PROJECT_ICON_MAX_LENGTH,
  PROJECT_NAME_MAX_LENGTH,
  PROJECT_PERMISSION_FLAGS,
  PROJECT_PREFIX_MAX_LENGTH,
  PROJECT_ROLE_NAME_MAX_LENGTH,
  makeProjectPermissionFlags,
  type GroupDto,
  type ProjectDto,
  type ProjectMemberDto,
  type ProjectPermissionFlag,
  type ProjectPermissionFlags,
  type ProjectPermissionsDto,
  type ProjectRoleDto,
  type WorkspaceDto,
  type WorkspaceMemberDto,
} from "@kanset/shared";
import { api } from "../api";
import { describeApiError, errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";
import {
  PROJECT_COLOR_SWATCHES,
  PROJECT_PERMISSION_LABELS,
  hasProjectUpdateChanges,
  isProjectSettingsDirty,
  projectRoleDisplayName,
  projectRoleDisplayNameByPreset,
  projectSettingsDraftFromDto,
  shouldSyncProjectDraft,
  validateAndBuildProjectUpdate,
  type ProjectSettingsDraft,
  type ProjectSettingsSnapshot,
} from "../lib/settings";
import { NavIcon } from "./NavIcons";

type ProjectSettingsTab = "general" | "access";

interface ProjectSettingsDialogProps {
  project: ProjectDto;
  workspace: WorkspaceDto;
  permissions?: ProjectPermissionsDto | null;
  onClose: () => void;
  onProjectUpdated: (project: ProjectDto) => void;
  onRequestDeleteProject?: (project: ProjectDto) => void;
}

const enabledFlagLabels = (flags: ProjectPermissionFlags): string => {
  const active = PROJECT_PERMISSION_FLAGS.filter((flag) => flags[flag]).map(
    (flag) => PROJECT_PERMISSION_LABELS[flag],
  );
  return active.length > 0 ? active.join(", ") : "Нет разрешений";
};

export function ProjectSettingsDialog({
  project,
  workspace,
  permissions: initialPermissions = null,
  onClose,
  onProjectUpdated,
  onRequestDeleteProject,
}: ProjectSettingsDialogProps) {
  const [tab, setTab] = useState<ProjectSettingsTab>("general");
  const [permissions, setPermissions] = useState<ProjectPermissionsDto | null>(initialPermissions);
  const [permissionsLoading, setPermissionsLoading] = useState(initialPermissions === null);
  const [draft, setDraft] = useState<ProjectSettingsDraft>(() =>
    projectSettingsDraftFromDto(project),
  );
  const [saving, setSaving] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [generalNotice, setGeneralNotice] = useState<string | null>(null);

  const [accessLoaded, setAccessLoaded] = useState(false);
  const [accessLoading, setAccessLoading] = useState(false);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [accessBusy, setAccessBusy] = useState(false);
  const [accessReload, setAccessReload] = useState(0);
  const [projectMembers, setProjectMembers] = useState<ProjectMemberDto[]>([]);
  const [roles, setRoles] = useState<ProjectRoleDto[]>([]);
  const [workspaceMembers, setWorkspaceMembers] = useState<WorkspaceMemberDto[]>([]);
  const [groups, setGroups] = useState<GroupDto[]>([]);
  const [newMemberUserId, setNewMemberUserId] = useState("");
  const [newMemberRoleId, setNewMemberRoleId] = useState("");
  const [newRoleName, setNewRoleName] = useState("");
  const [newRoleOwnOnly, setNewRoleOwnOnly] = useState(false);
  const [newRoleFlags, setNewRoleFlags] = useState<ProjectPermissionFlags>(() =>
    makeProjectPermissionFlags(["view_project"]),
  );

  const dialogRef = useRef<HTMLElement | null>(null);
  const prevProjectRef = useRef<ProjectSettingsSnapshot>({
    id: project.id,
    name: project.name,
    prefix: project.prefix,
    description: project.description,
    color: project.color,
    icon: project.icon,
  });
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const dirty = isProjectSettingsDirty(project, draft);
  const busy = saving || archiving || accessBusy;

  const canManageBoard = permissions?.projectFlags.manage_board ?? false;
  const canManageMembers = permissions?.projectFlags.manage_members ?? false;
  const canDeleteProject = canManageMembers;

  const requestClose = useCallback(() => {
    if (busy) {
      return;
    }
    if (dirty && !window.confirm("Есть несохранённые изменения. Закрыть настройки проекта?")) {
      return;
    }
    onClose();
  }, [busy, dirty, onClose]);

  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    const unregisterEscape = registerEscapeLayer(
      () => requestCloseRef.current(),
      ESCAPE_LAYER_PRIORITY.modal,
    );
    const detachTrap = attachFocusTrap({
      container: dialog,
      priority: ESCAPE_LAYER_PRIORITY.modal,
      initialFocusSelector: ".project-settings-close",
    });
    return () => {
      detachTrap();
      unregisterEscape();
    };
  }, []);

  useEffect(() => {
    if (initialPermissions !== null) {
      setPermissions(initialPermissions);
      setPermissionsLoading(false);
      return;
    }
    let cancelled = false;
    setPermissionsLoading(true);
    api
      .getPermissions(project.id)
      .then((next) => {
        if (!cancelled) {
          setPermissions(next);
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setGeneralError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setPermissionsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [initialPermissions, project.id]);

  useEffect(() => {
    const prev = prevProjectRef.current;
    const next: ProjectSettingsSnapshot = {
      id: project.id,
      name: project.name,
      prefix: project.prefix,
      description: project.description,
      color: project.color,
      icon: project.icon,
    };
    prevProjectRef.current = next;
    if (
      prev.id === next.id &&
      prev.name === next.name &&
      prev.prefix === next.prefix &&
      prev.description === next.description &&
      prev.color === next.color &&
      prev.icon === next.icon
    ) {
      return;
    }
    if (shouldSyncProjectDraft(prev, next, draftRef.current)) {
      setDraft(projectSettingsDraftFromDto(next));
    }
  }, [project.id, project.name, project.prefix, project.description, project.color, project.icon]);

  useEffect(() => {
    if (tab !== "access") {
      return;
    }
    let cancelled = false;
    setAccessLoading(true);
    setAccessError(null);
    Promise.all([
      api.listProjectMembers(project.id),
      api.listProjectRoles(project.id),
      api.listWorkspaceMembers(workspace.id),
      api.listGroups(workspace.id).catch(() => [] as GroupDto[]),
    ])
      .then(([membersList, rolesList, wsMembers, groupsList]) => {
        if (cancelled) {
          return;
        }
        setProjectMembers(membersList);
        setRoles(rolesList);
        setWorkspaceMembers(wsMembers);
        setGroups(groupsList);
        setAccessLoaded(true);
        setNewMemberRoleId((current) => {
          if (current && rolesList.some((item) => item.id === current)) {
            return current;
          }
          const memberRole = rolesList.find((item) => item.preset === "member") ?? rolesList[0];
          return memberRole?.id ?? "";
        });
      })
      .catch((caught) => {
        if (!cancelled) {
          setAccessError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setAccessLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [tab, project.id, workspace.id, accessReload]);

  const handleSaveGeneral = async (event: FormEvent) => {
    event.preventDefault();
    if (!canManageBoard || saving) {
      return;
    }
    const validated = validateAndBuildProjectUpdate(project, draft);
    if (!validated.ok) {
      setGeneralError(describeApiError(400, validated.error));
      setGeneralNotice(null);
      return;
    }
    if (!hasProjectUpdateChanges(validated.value)) {
      setGeneralError(null);
      setGeneralNotice("Изменений нет.");
      return;
    }
    setSaving(true);
    setGeneralError(null);
    setGeneralNotice(null);
    try {
      const updated = await api.updateProject(project.id, validated.value);
      setDraft(projectSettingsDraftFromDto(updated));
      onProjectUpdated(updated);
      setGeneralNotice("Настройки проекта сохранены.");
    } catch (caught) {
      setGeneralError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleArchive = async () => {
    if (!canManageBoard || archiving) {
      return;
    }
    const isArchived = project.archivedAt !== null;
    if (
      !isArchived &&
      !window.confirm(`Архивировать проект «${project.name}»? Его можно будет вернуть из архива.`)
    ) {
      return;
    }
    setArchiving(true);
    setGeneralError(null);
    setGeneralNotice(null);
    try {
      const updated = isArchived
        ? await api.restoreProject(project.id)
        : await api.archiveProject(project.id);
      onProjectUpdated(updated);
      setGeneralNotice(isArchived ? "Проект возвращён из архива." : "Проект архивирован.");
    } catch (caught) {
      setGeneralError(errorMessage(caught));
    } finally {
      setArchiving(false);
    }
  };

  const runAccessAction = async (action: () => Promise<void>) => {
    setAccessBusy(true);
    setAccessError(null);
    try {
      await action();
    } catch (caught) {
      setAccessError(errorMessage(caught));
    } finally {
      setAccessBusy(false);
    }
  };

  const wsMembersById = new Map(workspaceMembers.map((member) => [member.userId, member]));
  const groupsById = new Map(groups.map((group) => [group.id, group]));
  const assignedUserIds = new Set(
    projectMembers.map((member) => member.userId).filter((id): id is string => id !== null),
  );
  const availableWorkspaceMembers = workspaceMembers.filter(
    (member) => !assignedUserIds.has(member.userId),
  );

  const toggleNewRoleFlag = (flag: ProjectPermissionFlag, checked: boolean) => {
    setNewRoleFlags((current) => ({ ...current, [flag]: checked }));
  };

  const content = (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          requestClose();
        }
      }}
    >
      <section
        ref={dialogRef}
        id="project-settings-dialog"
        className="modal settings-modal project-settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-settings-title"
        tabIndex={-1}
      >
        <header className="modal-header">
          <div>
            <h2 id="project-settings-title">
              Настройки проекта{" "}
              {project.archivedAt ? <span className="chip archived">В архиве</span> : null}
            </h2>
            <p className="muted small">
              {workspace.name} / {project.prefix}
            </p>
          </div>
          <button
            type="button"
            className="icon-button project-settings-close"
            aria-label="Закрыть настройки проекта"
            title="Закрыть настройки проекта"
            disabled={busy}
            onClick={requestClose}
          >
            <NavIcon name="close" size={18} />
          </button>
        </header>

        <div className="tabs settings-tabs" role="tablist" aria-label="Разделы настроек проекта">
          <button
            type="button"
            role="tab"
            id="project-settings-tab-general"
            aria-selected={tab === "general"}
            aria-controls="project-settings-panel"
            className={`tab ${tab === "general" ? "active" : ""}`}
            onClick={() => setTab("general")}
          >
            Основные
          </button>
          <button
            type="button"
            role="tab"
            id="project-settings-tab-access"
            aria-selected={tab === "access"}
            aria-controls="project-settings-panel"
            className={`tab ${tab === "access" ? "active" : ""}`}
            onClick={() => setTab("access")}
          >
            Участники и роли
          </button>
        </div>

        <div
          id="project-settings-panel"
          role="tabpanel"
          aria-labelledby={
            tab === "general" ? "project-settings-tab-general" : "project-settings-tab-access"
          }
          className="settings-panel"
        >
          {tab === "general" ? (
            <>
              {permissionsLoading ? (
                <p className="muted small">Проверка прав доступа…</p>
              ) : !canManageBoard ? (
                <p className="banner muted-banner">
                  У вас нет права «Управление доской и настройками» — поля доступны только для
                  чтения.
                </p>
              ) : null}
              <form
                className="form-stack"
                noValidate
                onSubmit={(event) => void handleSaveGeneral(event)}
              >
                <label className="field">
                  <span>Название</span>
                  <input
                    type="text"
                    maxLength={PROJECT_NAME_MAX_LENGTH}
                    value={draft.name}
                    disabled={!canManageBoard || saving}
                    onChange={(event) => {
                      setDraft((current) => ({ ...current, name: event.target.value }));
                      setGeneralError(null);
                      setGeneralNotice(null);
                    }}
                  />
                </label>
                <div className="field-grid">
                  <label className="field">
                    <span>Префикс</span>
                    <input
                      type="text"
                      maxLength={PROJECT_PREFIX_MAX_LENGTH}
                      value={draft.prefix}
                      disabled={!canManageBoard || saving}
                      onChange={(event) => {
                        setDraft((current) => ({
                          ...current,
                          prefix: event.target.value.toUpperCase(),
                        }));
                        setGeneralError(null);
                        setGeneralNotice(null);
                      }}
                      placeholder="PRJ"
                    />
                  </label>
                  <label className="field">
                    <span>Иконка</span>
                    <input
                      type="text"
                      maxLength={PROJECT_ICON_MAX_LENGTH}
                      value={draft.icon}
                      disabled={!canManageBoard || saving}
                      onChange={(event) => {
                        setDraft((current) => ({ ...current, icon: event.target.value }));
                        setGeneralError(null);
                        setGeneralNotice(null);
                      }}
                      placeholder="Например, 🚀"
                    />
                  </label>
                </div>
                <label className="field">
                  <span>Описание</span>
                  <textarea
                    rows={3}
                    maxLength={PROJECT_DESCRIPTION_MAX_LENGTH}
                    value={draft.description}
                    disabled={!canManageBoard || saving}
                    onChange={(event) => {
                      setDraft((current) => ({ ...current, description: event.target.value }));
                      setGeneralError(null);
                      setGeneralNotice(null);
                    }}
                    placeholder="Краткое описание проекта"
                  />
                </label>
                <div className="field">
                  <span>Цвет проекта</span>
                  <div className="settings-color-row">
                    {PROJECT_COLOR_SWATCHES.map((swatch) => {
                      const active = draft.color.trim().toLowerCase() === swatch;
                      return (
                        <button
                          key={swatch}
                          type="button"
                          className={`column-color-swatch ${active ? "active" : ""}`}
                          style={{ background: swatch }}
                          aria-label={`Выбрать цвет ${swatch}`}
                          aria-pressed={active}
                          disabled={!canManageBoard || saving}
                          onClick={() => {
                            setDraft((current) => ({ ...current, color: swatch }));
                            setGeneralError(null);
                            setGeneralNotice(null);
                          }}
                        />
                      );
                    })}
                    <input
                      type="text"
                      className="settings-color-input"
                      maxLength={32}
                      value={draft.color}
                      disabled={!canManageBoard || saving}
                      aria-label="Код цвета проекта"
                      placeholder="#60a5fa"
                      onChange={(event) => {
                        setDraft((current) => ({ ...current, color: event.target.value }));
                        setGeneralError(null);
                        setGeneralNotice(null);
                      }}
                    />
                    <button
                      type="button"
                      className="ghost small"
                      disabled={!canManageBoard || saving || !draft.color}
                      onClick={() => {
                        setDraft((current) => ({ ...current, color: "" }));
                        setGeneralError(null);
                        setGeneralNotice(null);
                      }}
                    >
                      Сбросить
                    </button>
                  </div>
                </div>
                {generalError ? (
                  <p className="banner error" role="alert">
                    {generalError}
                  </p>
                ) : null}
                {generalNotice ? (
                  <p className="muted small" role="status">
                    {generalNotice}
                  </p>
                ) : null}
                <div className="button-row end">
                  <button type="button" className="ghost" disabled={busy} onClick={requestClose}>
                    Закрыть
                  </button>
                  {canManageBoard ? (
                    <button type="submit" className="primary" disabled={saving || !dirty}>
                      {saving ? "Сохранение…" : "Сохранить"}
                    </button>
                  ) : null}
                </div>
              </form>

              <section className="settings-section-block settings-danger-zone">
                <h3>Архив проекта</h3>
                <p className="muted small">
                  {project.archivedAt
                    ? "Проект сейчас в архиве. Верните его из архива для обычной работы."
                    : "Архивный проект скрывается из активного списка и сводной. Его можно вернуть позже."}
                </p>
                <div className="button-row">
                  <button
                    type="button"
                    className={project.archivedAt ? "primary" : "danger"}
                    disabled={!canManageBoard || archiving}
                    onClick={() => void handleToggleArchive()}
                  >
                    {archiving
                      ? "Выполнение…"
                      : project.archivedAt
                        ? "Вернуть из архива"
                        : "Архивировать проект"}
                  </button>
                </div>
              </section>

              <section className="settings-section-block settings-danger-zone">
                <h3>Удаление проекта</h3>
                <p className="muted small">
                  Проект, его задачи, заметки, обои, участники и роли будут удалены безвозвратно.
                  Это действие нельзя отменить.
                </p>
                <div className="button-row">
                  <button
                    type="button"
                    className="danger"
                    disabled={!canDeleteProject || busy || !onRequestDeleteProject}
                    onClick={() => onRequestDeleteProject?.(project)}
                  >
                    Удалить проект
                  </button>
                </div>
                {!permissionsLoading && !canDeleteProject ? (
                  <p className="muted small">Недостаточно прав для удаления проекта.</p>
                ) : null}
              </section>
            </>
          ) : (
            <div className="form-stack">
              {accessError ? (
                <div className="banner error" role="alert">
                  <span>{accessError}</span>
                  <button
                    type="button"
                    className="ghost small"
                    onClick={() => setAccessReload((value) => value + 1)}
                  >
                    Повторить
                  </button>
                </div>
              ) : null}
              {!permissionsLoading && !canManageMembers ? (
                <p className="banner muted-banner">
                  Недостаточно прав для управления участниками и ролями проекта.
                </p>
              ) : null}
              {accessLoading ? <p className="muted small">Загрузка участников и ролей…</p> : null}

              <section className="settings-section-block">
                <h3>Участники проекта</h3>
                {accessLoaded && projectMembers.length === 0 ? (
                  <p className="muted small">Прямых участников проекта пока нет.</p>
                ) : null}
                {projectMembers.map((member) => {
                  const user = member.userId ? wsMembersById.get(member.userId) : undefined;
                  const group = member.groupId ? groupsById.get(member.groupId) : undefined;
                  const label = user
                    ? user.displayName
                    : group
                      ? `Группа: ${group.name}`
                      : member.groupId
                        ? "Группа пространства"
                        : "Участник";
                  const meta = user ? user.email : null;
                  return (
                    <div className="members-row" key={member.id}>
                      <div className="settings-row-main">
                        <strong>{label}</strong>
                        {meta ? <span className="muted small">{meta}</span> : null}
                      </div>
                      {canManageMembers ? (
                        <div className="settings-row-actions">
                          <select
                            aria-label={`Роль для ${label}`}
                            value={member.roleId}
                            disabled={accessBusy}
                            onChange={(event) => {
                              const nextRoleId = event.target.value;
                              void runAccessAction(async () => {
                                const updated = await api.updateProjectMember(
                                  project.id,
                                  member.id,
                                  { roleId: nextRoleId },
                                );
                                setProjectMembers((items) =>
                                  items.map((item) => (item.id === updated.id ? updated : item)),
                                );
                              });
                            }}
                          >
                            {roles.map((role) => (
                              <option key={role.id} value={role.id}>
                                {projectRoleDisplayName(role)}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="ghost small"
                            disabled={accessBusy}
                            onClick={() => {
                              if (!window.confirm(`Удалить «${label}» из проекта?`)) {
                                return;
                              }
                              void runAccessAction(async () => {
                                await api.removeProjectMember(project.id, member.id);
                                setProjectMembers((items) =>
                                  items.filter((item) => item.id !== member.id),
                                );
                              });
                            }}
                          >
                            Удалить
                          </button>
                        </div>
                      ) : (
                        <span className="badge">
                          {projectRoleDisplayNameByPreset(member.roleName, member.rolePreset)}
                        </span>
                      )}
                    </div>
                  );
                })}
                {canManageMembers && accessLoaded ? (
                  <form
                    className="compact-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (!newMemberUserId || !newMemberRoleId) {
                        setAccessError("Выберите участника и роль.");
                        return;
                      }
                      void runAccessAction(async () => {
                        const created = await api.addProjectMember(project.id, {
                          userId: newMemberUserId,
                          roleId: newMemberRoleId,
                        });
                        setProjectMembers((items) => [...items, created]);
                        setNewMemberUserId("");
                      });
                    }}
                  >
                    <div className="field-grid">
                      <label className="field">
                        <span>Добавить участника</span>
                        <select
                          value={newMemberUserId}
                          disabled={accessBusy || availableWorkspaceMembers.length === 0}
                          onChange={(event) => setNewMemberUserId(event.target.value)}
                        >
                          <option value="">
                            {availableWorkspaceMembers.length === 0
                              ? "Все участники уже добавлены"
                              : "Выберите участника…"}
                          </option>
                          {availableWorkspaceMembers.map((member) => (
                            <option key={member.userId} value={member.userId}>
                              {member.displayName} ({member.email})
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        <span>Роль</span>
                        <select
                          value={newMemberRoleId}
                          disabled={accessBusy || roles.length === 0}
                          onChange={(event) => setNewMemberRoleId(event.target.value)}
                        >
                          {roles.map((role) => (
                            <option key={role.id} value={role.id}>
                              {projectRoleDisplayName(role)}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <div className="button-row end">
                      <button
                        type="submit"
                        className="primary small"
                        disabled={accessBusy || !newMemberUserId || !newMemberRoleId}
                      >
                        Добавить в проект
                      </button>
                    </div>
                  </form>
                ) : null}
              </section>

              <section className="settings-section-block">
                <h3>Роли проекта</h3>
                {roles.map((role) => (
                  <div className="members-row" key={role.id}>
                    <div className="settings-row-main">
                      <strong>
                        {projectRoleDisplayName(role)}{" "}
                        {role.builtin ? <span className="badge">Встроенная</span> : null}
                        {role.ownOnly ? <span className="badge">Только свои задачи</span> : null}
                      </strong>
                      <span className="muted small">{enabledFlagLabels(role.flags)}</span>
                    </div>
                    {canManageMembers && !role.builtin ? (
                      <button
                        type="button"
                        className="ghost small"
                        disabled={accessBusy}
                        onClick={() => {
                          if (!window.confirm(`Удалить роль «${role.name}»?`)) {
                            return;
                          }
                          void runAccessAction(async () => {
                            await api.deleteProjectRole(project.id, role.id);
                            setRoles((items) => items.filter((item) => item.id !== role.id));
                          });
                        }}
                      >
                        Удалить
                      </button>
                    ) : null}
                  </div>
                ))}
                {canManageMembers && accessLoaded ? (
                  <form
                    className="compact-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const trimmed = newRoleName.trim();
                      if (!trimmed) {
                        setAccessError("Укажите название роли.");
                        return;
                      }
                      void runAccessAction(async () => {
                        const created = await api.createProjectRole(project.id, {
                          name: trimmed,
                          flags: newRoleFlags,
                          ownOnly: newRoleOwnOnly,
                        });
                        setRoles((items) => [...items, created]);
                        setNewRoleName("");
                        setNewRoleOwnOnly(false);
                        setNewRoleFlags(makeProjectPermissionFlags(["view_project"]));
                      });
                    }}
                  >
                    <label className="field">
                      <span>Новая роль</span>
                      <input
                        type="text"
                        maxLength={PROJECT_ROLE_NAME_MAX_LENGTH}
                        value={newRoleName}
                        disabled={accessBusy}
                        placeholder="Например, Ревьюер"
                        onChange={(event) => setNewRoleName(event.target.value)}
                      />
                    </label>
                    <div className="settings-flags-grid">
                      {PROJECT_PERMISSION_FLAGS.map((flag) => (
                        <label key={flag} className="checkbox">
                          <input
                            type="checkbox"
                            checked={newRoleFlags[flag]}
                            disabled={accessBusy}
                            onChange={(event) => toggleNewRoleFlag(flag, event.target.checked)}
                          />
                          <span>{PROJECT_PERMISSION_LABELS[flag]}</span>
                        </label>
                      ))}
                      <label className="checkbox">
                        <input
                          type="checkbox"
                          checked={newRoleOwnOnly}
                          disabled={accessBusy}
                          onChange={(event) => setNewRoleOwnOnly(event.target.checked)}
                        />
                        <span>Только свои задачи</span>
                      </label>
                    </div>
                    <div className="button-row end">
                      <button
                        type="submit"
                        className="primary small"
                        disabled={accessBusy || !newRoleName.trim()}
                      >
                        Создать роль
                      </button>
                    </div>
                  </form>
                ) : null}
              </section>
            </div>
          )}
        </div>
      </section>
    </div>
  );

  if (typeof document === "undefined") {
    return null;
  }
  return createPortal(content, document.body);
}
