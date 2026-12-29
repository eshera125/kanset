import { useEffect, useRef, useState } from "react";
import type {
  InviteRole,
  WorkspaceDto,
  WorkspaceInviteDto,
  WorkspaceMemberDto,
  WorkspaceRole,
} from "@kanset/shared";
import { api } from "../api";
import { errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";
import { canChangeWorkspaceRole } from "../lib/access-matrix";
import {
  canManageInvites,
  canRemoveMember,
  inviteUrls,
  isActiveInvite,
  workspaceRoleLabels,
} from "../lib/invites";
import { NavIcon } from "./NavIcons";

interface Props {
  workspace: WorkspaceDto;
  userId: string;
  onClose: () => void;
  onMembershipChange: () => void;
}

export function WorkspaceMembersDialog({ workspace, userId, onClose, onMembershipChange }: Props) {
  const [members, setMembers] = useState<WorkspaceMemberDto[]>([]);
  const [invites, setInvites] = useState<WorkspaceInviteDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [membersLoaded, setMembersLoaded] = useState(false);
  const [invitesLoaded, setInvitesLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [role, setRole] = useState<InviteRole>("member");
  const [hours, setHours] = useState(168);
  const [copied, setCopied] = useState<string | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const manager = canManageInvites(workspace.role);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    const unregister = registerEscapeLayer(() => closeRef.current(), ESCAPE_LAYER_PRIORITY.modal);
    const detach = attachFocusTrap({ container: dialog, priority: ESCAPE_LAYER_PRIORITY.modal });
    return () => {
      detach();
      unregister();
    };
  }, []);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const nextMembers = await api.listWorkspaceMembers(workspace.id);
        if (active) {
          setMembers(nextMembers);
          setMembersLoaded(true);
        }
        if (manager && workspace.kind === "team") {
          const nextInvites = await api.listWorkspaceInvites(workspace.id);
          if (active) {
            setInvites(nextInvites);
            setInvitesLoaded(true);
          }
        }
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
  }, [manager, workspace.id, workspace.kind]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };
  const activeInvites = invites.filter((invite) => isActiveInvite(invite, Date.now()));
  const ownerCount = members.filter((member) => member.role === "owner").length;
  const canManageRoles =
    workspace.kind === "team" && (workspace.role === "owner" || workspace.role === "admin");

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        className="modal members-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="members-title"
        tabIndex={-1}
      >
        <div className="modal-header">
          <h2 id="members-title">Участники</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Закрыть"
            title="Закрыть"
            onClick={onClose}
          >
            <NavIcon name="close" size={18} />
          </button>
        </div>
        {error ? (
          <p className="banner error" role="alert">
            {error}
          </p>
        ) : null}
        {loading ? <p>Загрузка…</p> : null}
        {membersLoaded && members.length === 0 ? <p>Участников нет.</p> : null}
        {members.map((member) => (
          <div className="members-row" key={member.userId}>
            <div>
              <strong>{member.displayName}</strong>
              <br />
              <span>{member.email}</span>
            </div>
            {canManageRoles &&
            (workspace.role === "owner" || member.role === "member" || member.role === "guest") ? (
              <label>
                Роль
                <select
                  value={member.role}
                  disabled={busy}
                  onChange={(event) => {
                    const nextRole = event.target.value as WorkspaceRole;
                    if (
                      !canChangeWorkspaceRole(workspace.role, member.role, nextRole, ownerCount)
                    ) {
                      return;
                    }
                    void run(async () => {
                      const updated = await api.updateWorkspaceMember(workspace.id, member.userId, {
                        role: nextRole,
                      });
                      setMembers((items) =>
                        items.map((item) => (item.userId === updated.userId ? updated : item)),
                      );
                      onMembershipChange();
                    });
                  }}
                >
                  <option value="owner" disabled={workspace.role !== "owner"}>
                    Владелец
                  </option>
                  <option value="admin" disabled={workspace.role !== "owner"}>
                    Администратор
                  </option>
                  <option value="member">Участник</option>
                  <option value="guest">Гость</option>
                </select>
              </label>
            ) : (
              <span>{workspaceRoleLabels[member.role]}</span>
            )}
            {workspace.kind === "team" && canRemoveMember(workspace.role, member.role) ? (
              <button
                type="button"
                className="ghost"
                disabled={busy}
                onClick={() => {
                  if (!window.confirm(`Удалить участника ${member.displayName}?`)) return;
                  void run(async () => {
                    await api.removeWorkspaceMember(workspace.id, member.userId);
                    setMembers((items) => items.filter((item) => item.userId !== member.userId));
                    onMembershipChange();
                  });
                }}
              >
                Удалить
              </button>
            ) : null}
          </div>
        ))}
        {workspace.kind === "personal" ? (
          <p>В личное пространство нельзя приглашать участников.</p>
        ) : null}
        {workspace.kind === "team" && manager ? (
          <section>
            <h3>Приглашения</h3>
            <p className="muted">
              Ссылка видна только до перезагрузки страницы. Старое приглашение можно отозвать и
              создать заново.
            </p>
            <form
              className="form-stack"
              onSubmit={(event) => {
                event.preventDefault();
                void run(async () => {
                  const created = await api.createWorkspaceInvite(workspace.id, {
                    role,
                    expiresInHours: hours,
                  });
                  inviteUrls.set(
                    created.id,
                    new URL(created.inviteUrl, window.location.origin).href,
                  );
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
                      createdBy: userId,
                      createdAt: new Date().toISOString(),
                      expiresAt: created.expiresAt,
                      usedAt: null,
                      usedBy: null,
                      revokedAt: null,
                    },
                    ...items,
                  ]);
                });
              }}
            >
              <label className="field">
                Роль
                <select
                  value={role}
                  onChange={(event) => setRole(event.target.value as InviteRole)}
                >
                  <option value="member">Участник</option>
                  <option value="guest">Гость</option>
                  {workspace.role === "owner" ? <option value="admin">Администратор</option> : null}
                </select>
              </label>
              <label className="field">
                Срок действия, часов
                <input
                  type="number"
                  min="1"
                  max="720"
                  required
                  value={hours}
                  onChange={(event) => setHours(Number(event.target.value))}
                />
              </label>
              <button className="primary" type="submit" disabled={busy || loading}>
                Создать ссылку
              </button>
            </form>
            {invitesLoaded && activeInvites.length === 0 ? <p>Активных приглашений нет.</p> : null}
            {activeInvites.map((invite) => {
              const url = inviteUrls.get(invite.id);
              return (
                <div className="members-row" key={invite.id}>
                  <span>
                    {workspaceRoleLabels[invite.role]} · до{" "}
                    {new Date(invite.expiresAt).toLocaleString("ru-RU")}
                  </span>
                  {url ? (
                    <button
                      className="ghost"
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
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
                    <span>Ссылка больше не видна</span>
                  )}
                  <button
                    className="ghost"
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await api.revokeWorkspaceInvite(workspace.id, invite.id);
                        inviteUrls.delete(invite.id);
                        setInvites((items) => items.filter((item) => item.id !== invite.id));
                      })
                    }
                  >
                    Отозвать
                  </button>
                </div>
              );
            })}
          </section>
        ) : null}
      </section>
    </div>
  );
}
