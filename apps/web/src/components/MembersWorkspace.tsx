import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  inviteRoleAllowsProjectBinding,
  type AccessMatrixEntryDto,
  type AccessMatrixMemberDto,
  type AccessMatrixProjectDto,
  type InviteRole,
  type WorkspaceAccessMatrixResponse,
  type WorkspaceDto,
  type WorkspaceInviteDto,
  type WorkspaceRole,
} from "@kanset/shared";
import { api } from "../api";
import {
  accessRoleLabel,
  accessSourceLabel,
  canChangeWorkspaceRole,
  canManageProjectAccessCell,
  canRemoveWorkspaceMember,
  defaultProjectRoleId,
  directAccessForProject,
  enabledPermissionLabels,
  filterAccessMatrixMembers,
  filterInvitesByStatus,
  INVITE_STATUS_FILTERS,
  inviteLifecycleLabels,
  inviteLifecycleStatus,
  inviteProjectSummary,
  memberInitials,
  projectAccessEntries,
  visibleAccessMatrixProjects,
  workspaceMemberStatusLabels,
  type InviteStatusFilter,
} from "../lib/access-matrix";
import { errorMessage } from "../lib/errors";
import { formatDateTime } from "../lib/format";
import { canManageInvites, inviteUrls, workspaceRoleLabels } from "../lib/invites";
import { projectRoleDisplayNameByPreset } from "../lib/settings";

interface MembersWorkspaceProps {
  readonly workspace: WorkspaceDto;
  readonly currentUserId: string;
  readonly focusInvitesNonce?: number;
  readonly onInviteFocusHandled?: () => void;
  readonly onMembershipChange: () => void;
}

const WORKSPACE_ROLE_OPTIONS: readonly WorkspaceRole[] = ["owner", "admin", "member", "guest"];

export function MembersWorkspace({
  workspace,
  currentUserId,
  focusInvitesNonce = 0,
  onInviteFocusHandled,
  onMembershipChange,
}: MembersWorkspaceProps) {
  const [matrix, setMatrix] = useState<WorkspaceAccessMatrixResponse | null>(null);
  const [invites, setInvites] = useState<WorkspaceInviteDto[]>([]);
  const [invitesLoaded, setInvitesLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [projectFilter, setProjectFilter] = useState("");
  const [pendingRoles, setPendingRoles] = useState<Record<string, string>>({});
  const [inviteRole, setInviteRole] = useState<InviteRole>("member");
  const [inviteHours, setInviteHours] = useState(168);
  const [inviteProjectId, setInviteProjectId] = useState("");
  const [inviteProjectRoleId, setInviteProjectRoleId] = useState("");
  const [inviteStatusFilter, setInviteStatusFilter] = useState<InviteStatusFilter>("all");
  const [copied, setCopied] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const invitesSectionRef = useRef<HTMLElement | null>(null);
  const inviteRoleSelectRef = useRef<HTMLSelectElement | null>(null);
  const handledInviteFocusRef = useRef(0);
  const onInviteFocusHandledRef = useRef(onInviteFocusHandled);
  onInviteFocusHandledRef.current = onInviteFocusHandled;

  const isTeam = workspace.kind === "team";
  const manager = canManageInvites(workspace.role);

  useEffect(() => {
    if (
      !focusInvitesNonce ||
      handledInviteFocusRef.current === focusInvitesNonce ||
      loading ||
      !matrix ||
      !isTeam ||
      !manager
    ) {
      return;
    }
    handledInviteFocusRef.current = focusInvitesNonce;
    onInviteFocusHandledRef.current?.();
    const section = invitesSectionRef.current;
    if (section && typeof section.scrollIntoView === "function") {
      section.scrollIntoView({ block: "start" });
    }
    inviteRoleSelectRef.current?.focus();
  }, [focusInvitesNonce, loading, matrix, isTeam, manager]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setMatrix(null);
    setInvites([]);
    setInvitesLoaded(false);
    const load = async () => {
      try {
        const [nextMatrix, nextInvites] = await Promise.all([
          api.getAccessMatrix(workspace.id),
          isTeam && manager ? api.listWorkspaceInvites(workspace.id) : Promise.resolve(null),
        ]);
        if (!active) {
          return;
        }
        setMatrix(nextMatrix);
        if (nextInvites) {
          setInvites(nextInvites);
        }
        setInvitesLoaded(true);
      } catch (caught) {
        if (active) {
          setError(errorMessage(caught));
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [isTeam, manager, reloadToken, workspace.id]);

  const refreshMatrix = useCallback(async (): Promise<void> => {
    const next = await api.getAccessMatrix(workspace.id);
    setMatrix(next);
  }, [workspace.id]);

  const refreshInvites = useCallback(async (): Promise<void> => {
    const next = await api.listWorkspaceInvites(workspace.id);
    setInvites(next);
    setInvitesLoaded(true);
  }, [workspace.id]);

  const runAction = async (
    key: string,
    action: () => Promise<void>,
    options?: {
      readonly reloadMatrix?: boolean;
      readonly reloadInvites?: boolean;
      readonly membership?: boolean;
      readonly successNotice?: string;
    },
  ) => {
    setBusyKey(key);
    setActionError(null);
    setNotice(null);
    setCopied(null);
    try {
      await action();
      if (options?.reloadMatrix) {
        await refreshMatrix();
      }
      if (options?.reloadInvites) {
        await refreshInvites();
      }
      if (options?.membership) {
        onMembershipChange();
      }
      if (options?.successNotice) {
        setNotice(options.successNotice);
      }
    } catch (caught) {
      setActionError(errorMessage(caught));
    } finally {
      setBusyKey(null);
    }
  };

  const ownerCount = useMemo(
    () => matrix?.members.filter((member) => member.role === "owner").length ?? 0,
    [matrix],
  );
  const filteredMembers = useMemo(
    () =>
      matrix ? filterAccessMatrixMembers(matrix.members, { search, projectId: projectFilter }) : [],
    [matrix, projectFilter, search],
  );
  const displayedProjects = useMemo(
    () => (matrix ? visibleAccessMatrixProjects(matrix.projects, projectFilter) : []),
    [matrix, projectFilter],
  );
  const busy = busyKey !== null;
  const projectBindingAllowed = inviteRoleAllowsProjectBinding(inviteRole);
  const selectedInviteProject = useMemo(
    () =>
      projectBindingAllowed
        ? (matrix?.projects.find((project) => project.id === inviteProjectId) ?? null)
        : null,
    [inviteProjectId, matrix, projectBindingAllowed],
  );
  const filteredInvites = useMemo(
    () => filterInvitesByStatus(invites, inviteStatusFilter),
    [inviteStatusFilter, invites],
  );

  const handleCreateInvite = (event: FormEvent) => {
    event.preventDefault();
    void runAction(
      "create-invite",
      async () => {
        const created = await api.createWorkspaceInvite(workspace.id, {
          role: inviteRole,
          expiresInHours: inviteHours,
          ...(projectBindingAllowed && selectedInviteProject
            ? {
                projectId: selectedInviteProject.id,
                projectRoleId: inviteProjectRoleId || undefined,
              }
            : {}),
        });
        inviteUrls.set(created.id, new URL(created.inviteUrl, window.location.origin).href);
        setInvites((items) => [
          {
            id: created.id,
            workspaceId: created.workspaceId,
            role: created.role,
            projectId: created.projectId,
            projectName: created.projectName,
            projectRoleId: created.projectRoleId,
            projectRoleName: created.projectRoleName,
            projectRolePreset: created.projectRolePreset,
            createdBy: currentUserId,
            createdAt: new Date().toISOString(),
            expiresAt: created.expiresAt,
            usedAt: null,
            usedBy: null,
            revokedAt: null,
          },
          ...items,
        ]);
        setInvitesLoaded(true);
      },
      { successNotice: "Приглашение создано. Ссылку можно скопировать до перезагрузки." },
    );
  };

  const renderProjectAccess = (member: AccessMatrixMemberDto, project: AccessMatrixProjectDto) => {
    const entries = projectAccessEntries(member, project.id);
    const direct = directAccessForProject(member, project.id);
    const groupEntries = entries.filter((entry) => entry.source === "group");
    const adminEntries = entries.filter((entry) => entry.source === "workspace_admin");
    const canManageCell = matrix
      ? canManageProjectAccessCell(matrix.canManage, member, direct)
      : false;
    const pendingKey = `${member.userId}:${project.id}`;
    const pendingRoleId = pendingRoles[pendingKey] ?? defaultProjectRoleId(project);

    return (
      <div className="member-project-row" key={`${member.userId}:${project.id}`}>
        <div className="member-project-name">
          <span
            className="project-dot"
            style={{ background: project.color ?? undefined }}
            aria-hidden="true"
          />
          <strong>{project.name}</strong>
          {project.archivedAt ? <span className="badge">архив</span> : null}
        </div>
        <div className="member-project-access">
          {adminEntries.map((entry) => (
            <div className="member-access-chip" key={`${entry.projectId}:${entry.source}`}>
              <span className="badge">
                {entry.roleName === "owner" ? "Владелец" : "Администратор"}
              </span>
              <span className="muted small">
                {accessSourceLabel(entry)} · все проекты, {enabledPermissionLabels(entry.flags)}
              </span>
            </div>
          ))}
          {adminEntries.length === 0 && direct ? (
            <div className="member-access-control">
              <label className="field compact-field">
                <span>Роль в проекте</span>
                <select
                  value={direct.roleId}
                  disabled={!canManageCell || busy}
                  onChange={(event) => {
                    const roleId = event.target.value;
                    if (!direct.projectMemberId || roleId === direct.roleId) {
                      return;
                    }
                    void runAction(
                      `update-${pendingKey}`,
                      async () => {
                        await api.updateProjectMember(project.id, direct.projectMemberId!, {
                          roleId,
                        });
                      },
                      {
                        reloadMatrix: true,
                        successNotice: "Роль в проекте обновлена.",
                      },
                    );
                  }}
                >
                  {project.roles.map((role) => (
                    <option key={role.id} value={role.id}>
                      {projectRoleDisplayNameByPreset(role.name, role.preset)}
                    </option>
                  ))}
                </select>
              </label>
              <p className="muted small">
                {accessRoleLabel(direct)} · {enabledPermissionLabels(direct.flags)}
              </p>
              {canManageCell ? (
                <button
                  type="button"
                  className="ghost small danger"
                  disabled={busy}
                  onClick={() => {
                    if (
                      !window.confirm(
                        `Снять доступ ${member.displayName} к проекту «${project.name}»?`,
                      )
                    ) {
                      return;
                    }
                    void runAction(
                      `remove-${pendingKey}`,
                      async () => {
                        await api.removeProjectMember(project.id, direct.projectMemberId!);
                      },
                      {
                        reloadMatrix: true,
                        successNotice: "Доступ к проекту снят.",
                      },
                    );
                  }}
                >
                  Снять доступ
                </button>
              ) : null}
            </div>
          ) : null}
          {groupEntries.map((entry) => (
            <div
              className="member-access-chip"
              key={`${entry.projectId}:${entry.groupId}:${entry.roleId}`}
            >
              <span className="badge">{accessRoleLabel(entry)}</span>
              <span className="muted small">
                {accessSourceLabel(entry)} · {enabledPermissionLabels(entry.flags)}
              </span>
            </div>
          ))}
          {adminEntries.length === 0 && !direct ? (
            canManageCell ? (
              <div className="member-access-control">
                <label className="field compact-field">
                  <span>Роль в проекте</span>
                  <select
                    value={pendingRoleId}
                    disabled={busy || project.roles.length === 0}
                    onChange={(event) =>
                      setPendingRoles((current) => ({
                        ...current,
                        [pendingKey]: event.target.value,
                      }))
                    }
                  >
                    {project.roles.map((role) => (
                      <option key={role.id} value={role.id}>
                        {projectRoleDisplayNameByPreset(role.name, role.preset)}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="primary small"
                  disabled={busy || !pendingRoleId}
                  onClick={() => {
                    void runAction(
                      `grant-${pendingKey}`,
                      async () => {
                        await api.addProjectMember(project.id, {
                          userId: member.userId,
                          roleId: pendingRoleId,
                        });
                      },
                      {
                        reloadMatrix: true,
                        successNotice: "Доступ к проекту выдан.",
                      },
                    );
                  }}
                >
                  Выдать доступ
                </button>
              </div>
            ) : entries.length === 0 ? (
              <span className="muted small">Нет доступа</span>
            ) : null
          ) : null}
        </div>
      </div>
    );
  };

  if (loading) {
    return (
      <section className="members-workspace" aria-label="Участники">
        <div className="members-panel members-state" role="status">
          Загрузка участников…
        </div>
      </section>
    );
  }

  if (error || !matrix) {
    return (
      <section className="members-workspace" aria-label="Участники">
        <div className="members-panel members-state">
          <p className="banner error" role="alert">
            {error ?? "Не удалось загрузить участников."}
          </p>
          <button
            type="button"
            className="primary"
            onClick={() => setReloadToken((value) => value + 1)}
          >
            Повторить
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="members-workspace" aria-label="Участники">
      {actionError ? (
        <p className="banner error" role="alert">
          {actionError}
        </p>
      ) : null}
      {notice ? (
        <p className="banner" role="status">
          {notice}
        </p>
      ) : null}

      <div className="members-panel members-toolbar">
        <label className="field members-search-field">
          <span>Поиск по имени или email</span>
          <input
            type="search"
            value={search}
            placeholder="Например, Анна"
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <label className="field members-project-filter">
          <span>Фильтр по проекту</span>
          <select value={projectFilter} onChange={(event) => setProjectFilter(event.target.value)}>
            <option value="">Все проекты</option>
            {matrix.projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="ghost small members-refresh"
          disabled={busy}
          onClick={() => setReloadToken((value) => value + 1)}
        >
          Обновить
        </button>
      </div>

      <section className="members-panel" aria-labelledby="members-matrix-title">
        <div className="members-section-head">
          <div>
            <h2 id="members-matrix-title">Матрица доступа</h2>
            <p className="muted small">
              Участники пространства и их доступ к проектам. Доступ можно выдавать, менять и
              отзывать по проектам.
            </p>
          </div>
          {!matrix.canManage ? <span className="badge">Только просмотр</span> : null}
        </div>
        {!matrix.canManage ? (
          <p className="muted small">
            Управлять доступом и ролями могут только владелец и администраторы пространства.
          </p>
        ) : null}
        {matrix.projects.length === 0 ? (
          <p className="muted">В пространстве пока нет проектов — доступ выдавать не к чему.</p>
        ) : null}
        {matrix.members.length === 0 ? (
          <p className="muted">Участников нет.</p>
        ) : filteredMembers.length === 0 ? (
          <p className="muted">Участники по заданным фильтрам не найдены.</p>
        ) : (
          <div className="members-list">
            {filteredMembers.map((member) => {
              const lastOwner = member.role === "owner" && ownerCount <= 1;
              return (
                <article className="member-card" key={member.userId}>
                  <div className="member-card-head">
                    <span className="member-avatar" aria-hidden="true">
                      {memberInitials(member.displayName, member.email)}
                    </span>
                    <div className="member-identity">
                      <strong>{member.displayName}</strong>
                      <span className="muted small">{member.email}</span>
                      <div className="member-badges">
                        <span className="badge">{workspaceRoleLabels[member.role]}</span>
                        <span className={`badge member-status-${member.status}`}>
                          {workspaceMemberStatusLabels[member.status]}
                        </span>
                        {lastOwner ? <span className="badge">Последний владелец</span> : null}
                      </div>
                    </div>
                    <div className="member-card-actions">
                      {isTeam &&
                      (workspace.role === "owner" || workspace.role === "admin") &&
                      (workspace.role === "owner" ||
                        member.role === "member" ||
                        member.role === "guest") ? (
                        <label className="field compact-field">
                          <span>Роль в пространстве</span>
                          <select
                            value={member.role}
                            disabled={busy}
                            onChange={(event) => {
                              const nextRole = event.target.value as WorkspaceRole;
                              if (
                                !canChangeWorkspaceRole(
                                  workspace.role,
                                  member.role,
                                  nextRole,
                                  ownerCount,
                                )
                              ) {
                                return;
                              }
                              void runAction(
                                `workspace-role-${member.userId}`,
                                async () => {
                                  await api.updateWorkspaceMember(workspace.id, member.userId, {
                                    role: nextRole,
                                  });
                                },
                                {
                                  reloadMatrix: true,
                                  membership: true,
                                  successNotice: "Роль участника обновлена.",
                                },
                              );
                            }}
                          >
                            {WORKSPACE_ROLE_OPTIONS.map((role) => (
                              <option
                                key={role}
                                value={role}
                                disabled={
                                  !canChangeWorkspaceRole(
                                    workspace.role,
                                    member.role,
                                    role,
                                    ownerCount,
                                  ) && role !== member.role
                                }
                              >
                                {workspaceRoleLabels[role]}
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : (
                        <span className="badge">{workspaceRoleLabels[member.role]}</span>
                      )}
                      {isTeam &&
                      canRemoveWorkspaceMember(workspace.role, member.role, ownerCount) ? (
                        <button
                          type="button"
                          className="ghost small danger"
                          disabled={busy}
                          onClick={() => {
                            if (
                              !window.confirm(
                                `Удалить участника ${member.displayName} из пространства?`,
                              )
                            ) {
                              return;
                            }
                            void runAction(
                              `remove-member-${member.userId}`,
                              async () => {
                                await api.removeWorkspaceMember(workspace.id, member.userId);
                              },
                              {
                                reloadMatrix: member.userId !== currentUserId,
                                membership: true,
                                successNotice: "Участник удалён из пространства.",
                              },
                            );
                          }}
                        >
                          Удалить
                        </button>
                      ) : null}
                    </div>
                  </div>
                  <div className="member-projects">
                    {displayedProjects.length === 0 ? (
                      <p className="muted small">Проектов для отображения нет.</p>
                    ) : (
                      displayedProjects.map((project) => renderProjectAccess(member, project))
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {isTeam && manager ? (
        <section
          ref={invitesSectionRef}
          className="members-panel"
          aria-labelledby="members-invites-title"
        >
          <div className="members-section-head">
            <div>
              <h2 id="members-invites-title">Приглашения</h2>
              <p className="muted small">
                Ссылка видна только до перезагрузки страницы. Старое приглашение можно отозвать и
                создать заново.
              </p>
            </div>
          </div>
          <form className="members-invite-form" onSubmit={handleCreateInvite}>
            <label className="field">
              <span>Роль в пространстве</span>
              <select
                ref={inviteRoleSelectRef}
                value={inviteRole}
                onChange={(event) => {
                  const nextRole = event.target.value as InviteRole;
                  setInviteRole(nextRole);
                  if (!inviteRoleAllowsProjectBinding(nextRole)) {
                    setInviteProjectId("");
                    setInviteProjectRoleId("");
                  }
                }}
              >
                <option value="member">Участник</option>
                <option value="guest">Гость</option>
                {workspace.role === "owner" ? <option value="admin">Администратор</option> : null}
              </select>
            </label>
            {projectBindingAllowed ? (
              <>
                <label className="field">
                  <span>Проект</span>
                  <select
                    value={inviteProjectId}
                    onChange={(event) => {
                      const nextProjectId = event.target.value;
                      setInviteProjectId(nextProjectId);
                      const nextProject =
                        matrix?.projects.find((project) => project.id === nextProjectId) ?? null;
                      setInviteProjectRoleId(nextProject ? defaultProjectRoleId(nextProject) : "");
                    }}
                  >
                    <option value="">Только пространство</option>
                    {(matrix?.projects ?? []).map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </select>
                </label>
                {selectedInviteProject ? (
                  <label className="field">
                    <span>Роль в проекте</span>
                    <select
                      value={inviteProjectRoleId}
                      onChange={(event) => setInviteProjectRoleId(event.target.value)}
                    >
                      {selectedInviteProject.roles.map((role) => (
                        <option key={role.id} value={role.id}>
                          {projectRoleDisplayNameByPreset(role.name, role.preset)}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </>
            ) : null}
            <label className="field">
              <span>Срок действия, часов</span>
              <input
                type="number"
                min="1"
                max="720"
                required
                value={inviteHours}
                onChange={(event) => setInviteHours(Number(event.target.value))}
              />
            </label>
            <button className="primary" type="submit" disabled={busy}>
              Создать ссылку
            </button>
          </form>
          <p className="muted small">
            Срок действия — от 1 до 720 часов. Ссылка с токеном показывается только сразу после
            создания и не сохраняется на сервере в открытом виде.
          </p>
          <div className="members-invite-filters">
            <label className="field compact-field">
              <span>Статус приглашений</span>
              <select
                value={inviteStatusFilter}
                onChange={(event) =>
                  setInviteStatusFilter(event.target.value as InviteStatusFilter)
                }
              >
                {INVITE_STATUS_FILTERS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {invitesLoaded && invites.length === 0 ? (
            <p className="muted">Приглашений пока нет.</p>
          ) : null}
          {invites.length > 0 && filteredInvites.length === 0 ? (
            <p className="muted">Приглашений с выбранным статусом нет.</p>
          ) : null}
          {filteredInvites.length > 0 ? (
            <div className="members-invites-list">
              {invitesLoaded && filteredInvites.length < invites.length ? (
                <p className="muted small">
                  Показано {filteredInvites.length} из {invites.length}.
                </p>
              ) : null}
              {filteredInvites.map((invite) => {
                const status = inviteLifecycleStatus(invite);
                const url = inviteUrls.get(invite.id);
                const active = status === "active";
                return (
                  <div className="members-invite-row" key={invite.id}>
                    <div className="members-invite-info">
                      <strong>{workspaceRoleLabels[invite.role]}</strong>
                      <span className="badge">{inviteLifecycleLabels[status]}</span>
                      <span className="muted small">{inviteProjectSummary(invite)}</span>
                      <span className="muted small">до {formatDateTime(invite.expiresAt)}</span>
                    </div>
                    {active ? (
                      url ? (
                        <button
                          type="button"
                          className="ghost small"
                          disabled={busy}
                          onClick={() =>
                            void runAction(`copy-${invite.id}`, async () => {
                              try {
                                await navigator.clipboard.writeText(url);
                              } catch {
                                throw new Error("Не удалось скопировать ссылку.");
                              }
                              setCopied(invite.id);
                            })
                          }
                        >
                          {copied === invite.id ? "Скопировано" : "Копировать ссылку"}
                        </button>
                      ) : (
                        <span className="muted small">Ссылка больше не видна</span>
                      )
                    ) : null}
                    {active ? (
                      <button
                        type="button"
                        className="ghost small danger"
                        disabled={busy}
                        onClick={() => {
                          void runAction(`revoke-${invite.id}`, async () => {
                            const revoked = await api.revokeWorkspaceInvite(
                              workspace.id,
                              invite.id,
                            );
                            inviteUrls.delete(invite.id);
                            setInvites((items) =>
                              items.map((item) => (item.id === invite.id ? revoked : item)),
                            );
                          });
                        }}
                      >
                        Отозвать
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}
        </section>
      ) : null}

      {isTeam && !manager ? (
        <section className="members-panel">
          <p className="muted small">
            Управление приглашениями доступно владельцу и администратору пространства.
          </p>
        </section>
      ) : null}

      {!isTeam ? (
        <section className="members-panel">
          <p className="muted">В личном пространстве приглашения недоступны.</p>
        </section>
      ) : null}
    </section>
  );
}
