import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  type ColumnDto,
  type CommentDto,
  type NotificationListResponse,
  type NotificationPreferencesResponse,
  type ProjectDto,
  type TaskDto,
  type WorkspaceDto,
  type WorkspaceRole,
} from "@kanset/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createApp } from "../app";
import { openDatabase, runMigrations } from "../db";
import {
  createMailerFromEnv,
  loadSmtpConfig,
  NotificationService,
  resolveTaskDueInstant,
  sanitizeMailError,
  type Mailer,
  type NotificationEmailMessage,
} from "./index";
import { sanitizeSubject } from "./mailer";
import { SyncMaterializer } from "../sync/materializer";
import { SqliteSyncPersistence } from "../sync/persistence";

type App = ReturnType<typeof createApp>;

const openDatabases: { db: DatabaseSync; dir: string }[] = [];

class FakeMailer implements Mailer {
  enabled: boolean;
  failWith: string | null = null;
  readonly sent: NotificationEmailMessage[] = [];

  constructor(enabled = false) {
    this.enabled = enabled;
  }

  async send(message: NotificationEmailMessage): Promise<void> {
    if (this.failWith !== null) {
      throw new Error(this.failWith);
    }
    this.sent.push(message);
  }
}

const setup = (mailer: Mailer = new FakeMailer(false)) => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-notifications-"));
  const db = openDatabase(join(dir, "kanset.db"));
  openDatabases.push({ db, dir });
  runMigrations(db);
  const clock = { current: new Date("2026-05-01T00:00:00.000Z") };
  const app = createApp({ db, now: () => clock.current, mailer });
  return { app, db, clock, mailer };
};

afterEach(() => {
  while (openDatabases.length > 0) {
    const entry = openDatabases.pop();
    if (entry) {
      entry.db.close();
      rmSync(entry.dir, { recursive: true, force: true });
    }
  }
});

const authHeaders = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
});

const jsonRequest = (body: unknown, token?: string, method = "POST"): RequestInit => ({
  method,
  headers: {
    "content-type": "application/json",
    ...(token ? authHeaders(token) : {}),
  },
  body: JSON.stringify(body),
});

const methodRequest = (
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  token?: string,
  body?: unknown,
): RequestInit => ({
  method,
  headers: {
    ...(body === undefined ? {} : { "content-type": "application/json" }),
    ...(token ? authHeaders(token) : {}),
  },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

interface RegisteredUser {
  id: string;
  token: string;
  email: string;
}

const register = async (app: App, email: string, displayName = "User"): Promise<RegisteredUser> => {
  const response = await app.request(
    "/api/auth/register",
    jsonRequest({ email, password: "correct-horse-battery", displayName }),
  );
  expect(response.status).toBe(201);
  const body = (await response.json()) as { user: { id: string }; token: string };
  return { id: body.user.id, token: body.token, email };
};

const createTeam = async (app: App, token: string, name = "Team"): Promise<WorkspaceDto> => {
  const response = await app.request("/api/workspaces", jsonRequest({ name }, token));
  expect(response.status).toBe(201);
  return ((await response.json()) as { workspace: WorkspaceDto }).workspace;
};

const ensureWorkspaceMember = async (
  app: App,
  token: string,
  workspaceId: string,
  userId: string,
  role: WorkspaceRole = "member",
): Promise<void> => {
  const response = await app.request(
    `/api/workspaces/${workspaceId}/members`,
    jsonRequest({ userId, role }, token),
  );
  expect(response.status).toBe(201);
};

const createProject = async (
  app: App,
  token: string,
  workspaceId: string,
  body: Record<string, unknown>,
): Promise<ProjectDto> => {
  const response = await app.request(
    `/api/workspaces/${workspaceId}/projects`,
    jsonRequest(body, token),
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { project: ProjectDto }).project;
};

const getJson = async <T>(
  app: App,
  path: string,
  token: string,
  expectedStatus = 200,
): Promise<T> => {
  const response = await app.request(path, { headers: authHeaders(token) });
  expect(response.status).toBe(expectedStatus);
  return (await response.json()) as T;
};

const addProjectMember = async (
  app: App,
  token: string,
  projectId: string,
  userId: string,
): Promise<void> => {
  const rolesResponse = await app.request(`/api/projects/${projectId}/roles`, {
    headers: authHeaders(token),
  });
  expect(rolesResponse.status).toBe(200);
  const rolesBody = (await rolesResponse.json()) as {
    roles: { id: string; preset: string | null }[];
  };
  const memberRole = rolesBody.roles.find((role) => role.preset === "member");
  if (!memberRole) {
    throw new Error("missing member role");
  }
  const response = await app.request(
    `/api/projects/${projectId}/members`,
    jsonRequest({ userId, roleId: memberRole.id }, token),
  );
  expect(response.status).toBe(201);
};

const createTask = async (
  app: App,
  token: string,
  projectId: string,
  body: Record<string, unknown>,
): Promise<TaskDto> => {
  const response = await app.request(`/api/projects/${projectId}/tasks`, jsonRequest(body, token));
  expect(response.status).toBe(201);
  return ((await response.json()) as { task: TaskDto }).task;
};

const updateTask = async (
  app: App,
  token: string,
  taskId: string,
  body: Record<string, unknown>,
): Promise<TaskDto> => {
  const response = await app.request(`/api/tasks/${taskId}`, methodRequest("PATCH", token, body));
  expect(response.status).toBe(200);
  return ((await response.json()) as { task: TaskDto }).task;
};

const createComment = async (
  app: App,
  token: string,
  taskId: string,
  body: Record<string, unknown>,
): Promise<CommentDto> => {
  const response = await app.request(`/api/tasks/${taskId}/comments`, jsonRequest(body, token));
  expect(response.status).toBe(201);
  return ((await response.json()) as { comment: CommentDto }).comment;
};

const updatePreferences = async (
  app: App,
  token: string,
  body: Record<string, unknown>,
  method: "PATCH" | "PUT" = "PATCH",
): Promise<NotificationPreferencesResponse["preferences"]> => {
  const response = await app.request(
    "/api/me/notifications/preferences",
    methodRequest(method, token, body),
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as NotificationPreferencesResponse).preferences;
};

const listNotifications = async (
  app: App,
  token: string,
  query = "",
): Promise<NotificationListResponse> =>
  getJson<NotificationListResponse>(
    app,
    `/api/me/notifications${query.length > 0 ? `?${query}` : ""}`,
    token,
  );

const setupTeamWithMember = async (app: App) => {
  const owner = await register(app, "owner@example.com", "Owner");
  const member = await register(app, "member@example.com", "Member");
  const team = await createTeam(app, owner.token);
  await ensureWorkspaceMember(app, owner.token, team.id, member.id);
  const project = await createProject(app, owner.token, team.id, { name: "Board", prefix: "KAN" });
  await addProjectMember(app, owner.token, project.id, member.id);
  return { owner, member, team, project };
};

interface PersonalFixtureRow {
  workspace_kind: string;
  project_id: string;
  task_id: string;
  comment_id: string;
  assignee_id: string;
  in_app_assignment: number;
  email_assignment: number;
  in_app_mention: number;
  email_mention: number;
  in_app_comment: number;
}

const parseData = (raw: string): Record<string, unknown> => {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
};

describe("notification preferences API", () => {
  it("returns defaults off, validates strictly and supports partial updates", async () => {
    const { app } = setup();
    const user = await register(app, "user@example.com", "User");
    const authed = await app.request("/api/me/notifications/preferences", {
      headers: authHeaders(user.token),
    });
    expect(authed.status).toBe(200);
    expect(await authed.json()).toEqual({
      preferences: {
        userId: user.id,
        inAppAssignment: false,
        emailAssignment: false,
        inAppMention: false,
        emailMention: false,
        inAppComment: false,
        emailComment: false,
        inAppDueReminder: false,
        emailDueReminder: false,
        dueReminderBeforeMinutes: 60,
        updatedAt: null,
      },
    });
    const unauthorized = await app.request("/api/me/notifications/preferences");
    expect(unauthorized.status).toBe(401);
    expect(
      (
        await app.request(
          "/api/me/notifications/preferences",
          methodRequest("PUT", undefined, { inAppAssignment: true }),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await app.request(
          "/api/me/notifications/preferences",
          methodRequest("PATCH", undefined, { inAppAssignment: true }),
        )
      ).status,
    ).toBe(401);
    expect((await app.request("/api/me/notifications")).status).toBe(401);
    expect(
      (
        await app.request(
          "/api/me/notifications/n1",
          methodRequest("PATCH", undefined, { read: true }),
        )
      ).status,
    ).toBe(401);
    expect(
      (await app.request("/api/me/notifications/read-all", methodRequest("POST"))).status,
    ).toBe(401);

    const invalidBoolean = await app.request(
      "/api/me/notifications/preferences",
      methodRequest("PATCH", user.token, { inAppAssignment: "yes" }),
    );
    expect(invalidBoolean.status).toBe(400);
    const invalidMinutes = await app.request(
      "/api/me/notifications/preferences",
      methodRequest("PATCH", user.token, { dueReminderBeforeMinutes: 43201 }),
    );
    expect(invalidMinutes.status).toBe(400);
    const negativeMinutes = await app.request(
      "/api/me/notifications/preferences",
      methodRequest("PATCH", user.token, { dueReminderBeforeMinutes: -1 }),
    );
    expect(negativeMinutes.status).toBe(400);

    const patched = await updatePreferences(app, user.token, { inAppAssignment: true });
    expect(patched.inAppAssignment).toBe(true);
    expect(patched.emailAssignment).toBe(false);
    expect(patched.updatedAt).not.toBeNull();
    const patchedAgain = await updatePreferences(app, user.token, {
      emailComment: true,
      dueReminderBeforeMinutes: 30,
    });
    expect(patchedAgain.inAppAssignment).toBe(true);
    expect(patchedAgain.emailComment).toBe(true);
    expect(patchedAgain.dueReminderBeforeMinutes).toBe(30);

    const replaced = await updatePreferences(app, user.token, { inAppMention: true }, "PUT");
    expect(replaced.inAppMention).toBe(true);
    expect(replaced.inAppAssignment).toBe(false);
    expect(replaced.emailComment).toBe(false);
    expect(replaced.dueReminderBeforeMinutes).toBe(60);

    const unknownPut = await app.request(
      "/api/me/notifications/preferences",
      methodRequest("PUT", user.token, { inAppAssigment: true }),
    );
    expect(unknownPut.status).toBe(400);
    const unknownPatch = await app.request(
      "/api/me/notifications/preferences",
      methodRequest("PATCH", user.token, { in_app_mention: false }),
    );
    expect(unknownPatch.status).toBe(400);
    const unknownWrappedPut = await app.request(
      "/api/me/notifications/preferences",
      methodRequest("PUT", user.token, { preferences: { extra: true } }),
    );
    expect(unknownWrappedPut.status).toBe(400);
    const preserved = await getJson<NotificationPreferencesResponse>(
      app,
      "/api/me/notifications/preferences",
      user.token,
    );
    expect(preserved.preferences.inAppMention).toBe(true);
    expect(preserved.preferences.dueReminderBeforeMinutes).toBe(60);
  });
});

describe("notification event generation", () => {
  it("creates nothing while disabled and notifies added assignees after opt-in", async () => {
    const { app } = setup();
    const { owner, member, team, project } = await setupTeamWithMember(app);

    const first = await createTask(app, owner.token, project.id, {
      title: "Disabled task",
      assignees: [member.id],
    });
    expect(first.id).toBeTruthy();
    expect((await listNotifications(app, member.token)).total).toBe(0);

    await updatePreferences(app, member.token, { inAppAssignment: true });
    const second = await createTask(app, owner.token, project.id, {
      title: "Assigned task",
      assignees: [member.id],
      responsible: member.id,
    });
    const listing = await listNotifications(app, member.token);
    expect(listing.total).toBe(1);
    expect(listing.unreadCount).toBe(1);
    expect(listing.notifications[0]?.kind).toBe("assignment");
    expect(listing.notifications[0]?.title).toContain("Assigned task");
    expect(listing.notifications[0]?.data.taskId).toBe(second.id);
    expect(listing.notifications[0]?.readAt).toBeNull();
    expect((await listNotifications(app, owner.token)).total).toBe(0);

    const third = await createTask(app, owner.token, project.id, {
      title: "Unassigned then updated",
      assignees: [],
    });
    await updateTask(app, owner.token, third.id, { assignees: [member.id] });
    const afterUpdate = await listNotifications(app, member.token);
    expect(afterUpdate.total).toBe(2);
    expect(afterUpdate.notifications.some((item) => item.data.taskId === third.id)).toBe(true);

    const thirdUser = await register(app, "third@example.com", "Third");
    await ensureWorkspaceMember(app, owner.token, team.id, thirdUser.id);
    await addProjectMember(app, owner.token, project.id, thirdUser.id);
    await updatePreferences(app, thirdUser.token, { inAppAssignment: true });
    await createTask(app, owner.token, project.id, {
      title: "Responsible only",
      assignees: [],
      responsible: thirdUser.id,
    });
    const thirdListing = await listNotifications(app, thirdUser.token);
    expect(thirdListing.total).toBe(1);
    expect(thirdListing.notifications[0]?.kind).toBe("assignment");
  });

  it("notifies mentioned workspace members and task participants once per comment", async () => {
    const { app } = setup();
    const { owner, member, team, project } = await setupTeamWithMember(app);
    const mentioned = await register(app, "mentioned@example.com", "Mentioned");
    const outsider = await register(app, "outsider@example.com", "Outsider");
    await ensureWorkspaceMember(app, owner.token, team.id, mentioned.id);
    await addProjectMember(app, owner.token, project.id, mentioned.id);

    await updatePreferences(app, member.token, { inAppMention: true, inAppComment: true });
    await updatePreferences(app, mentioned.token, { inAppMention: true, inAppComment: true });
    await updatePreferences(app, outsider.token, { inAppMention: true, inAppComment: true });

    const task = await createTask(app, owner.token, project.id, {
      title: "Discuss",
      assignees: [member.id],
    });
    const comment = await createComment(app, owner.token, task.id, {
      body: "Hey @mentioned and @outsider",
      mentions: [mentioned.id, outsider.id, "missing-user"],
    });

    const memberList = await listNotifications(app, member.token);
    expect(memberList.total).toBe(1);
    expect(memberList.notifications[0]?.kind).toBe("comment");
    expect(memberList.notifications[0]?.data.commentId).toBe(comment.id);

    const mentionedList = await listNotifications(app, mentioned.token);
    expect(mentionedList.total).toBe(1);
    expect(mentionedList.notifications[0]?.kind).toBe("mention");
    expect(mentionedList.notifications[0]?.data.commentId).toBe(comment.id);

    expect((await listNotifications(app, outsider.token)).total).toBe(0);
    expect((await listNotifications(app, owner.token)).total).toBe(0);

    await createComment(app, owner.token, task.id, {
      body: "Second comment without mentions",
    });
    expect((await listNotifications(app, member.token)).total).toBe(2);
    expect((await listNotifications(app, mentioned.token)).total).toBe(1);
  });

  it("materializes Yjs assignment/mention/comment once and skips rebuilds", async () => {
    const mailer = new FakeMailer(false);
    const { app, db, clock } = setup(mailer);
    const { owner, member, team, project } = await setupTeamWithMember(app);
    const mentioned = await register(app, "mentioned@example.com", "Mentioned");
    await ensureWorkspaceMember(app, owner.token, team.id, mentioned.id);
    await addProjectMember(app, owner.token, project.id, mentioned.id);
    await updatePreferences(app, member.token, {
      inAppAssignment: true,
      inAppComment: true,
    });
    await updatePreferences(app, mentioned.token, { inAppMention: true });

    const task = await createTask(app, owner.token, project.id, {
      title: "Yjs base",
      assignees: [],
    });
    const columns = await getJson<{ columns: ColumnDto[] }>(
      app,
      `/api/projects/${project.id}/columns`,
      owner.token,
    );
    const todoColumn = columns.columns[0];
    if (!todoColumn) {
      throw new Error("missing default column");
    }

    const materializer = new SyncMaterializer({
      db,
      now: () => clock.current,
      notifications: new NotificationService({ db, now: () => clock.current, mailer }),
    });
    const buildDoc = (): Y.Doc => {
      const doc = new Y.Doc();
      const fields = doc.getMap("fields");
      fields.set("projectId", project.id);
      fields.set("humanId", task.humanId);
      fields.set("createdBy", owner.id);
      fields.set("title", "Yjs updated");
      fields.set("columnId", todoColumn.id);
      fields.set("responsible", member.id);
      doc.getArray("assignees").push([member.id, mentioned.id]);
      const comment = new Y.Map<unknown>();
      comment.set("id", "yjs-comment-1");
      comment.set("authorId", owner.id);
      comment.set("body", "Yjs comment mentioning @mentioned");
      comment.set("mentions", [mentioned.id, "missing-user"]);
      comment.set("createdAt", "2026-05-01T00:00:00.000Z");
      comment.set("editedAt", null);
      doc.getArray("comments").push([comment]);
      return doc;
    };

    const doc = buildDoc();
    const first = materializer.materializeDocument(
      `task:${task.id}`,
      doc,
      clock.current.toISOString(),
      { automationActorId: owner.id },
    );
    expect(first.applied).toBe(true);

    const memberList = await listNotifications(app, member.token);
    expect(memberList.total).toBe(2);
    expect(memberList.notifications.map((item) => item.kind).sort()).toEqual([
      "assignment",
      "comment",
    ]);
    const mentionedList = await listNotifications(app, mentioned.token);
    expect(mentionedList.total).toBe(1);
    expect(mentionedList.notifications[0]?.kind).toBe("mention");
    expect((await listNotifications(app, owner.token)).total).toBe(0);

    const repeat = materializer.materializeDocument(
      `task:${task.id}`,
      Y.encodeStateAsUpdate(doc),
      clock.current.toISOString(),
      { automationActorId: owner.id },
    );
    expect(repeat.applied).toBe(true);
    expect((await listNotifications(app, member.token)).total).toBe(2);
    expect((await listNotifications(app, mentioned.token)).total).toBe(1);

    const persistence = new SqliteSyncPersistence({ db, now: () => clock.current });
    persistence.save(`task:${task.id}`, Y.encodeStateAsUpdate(doc));
    db.prepare("DELETE FROM notifications").run();
    db.prepare("DELETE FROM tasks WHERE id = ?").run(task.id);
    const rebuilt = materializer.rebuildDocument(`task:${task.id}`);
    expect(rebuilt.applied).toBe(true);
    const row = db.prepare("SELECT COUNT(*) AS count FROM notifications").get() as unknown as {
      count: number;
    };
    expect(Number(row.count)).toBe(0);
    const restored = db
      .prepare("SELECT COUNT(*) AS count FROM comments WHERE id = 'yjs-comment-1'")
      .get() as unknown as { count: number };
    expect(Number(restored.count)).toBe(1);
    doc.destroy();
  });
  it("notifies on board move, automations and keeps personal workspace notifications owner-only", async () => {
    const { app, db } = setup();
    const { owner, member, project } = await setupTeamWithMember(app);
    await updatePreferences(app, member.token, {
      inAppAssignment: true,
      inAppComment: true,
      inAppMention: true,
    });

    const columns = await getJson<{ columns: ColumnDto[] }>(
      app,
      `/api/projects/${project.id}/columns`,
      owner.token,
    );
    const doneColumn = columns.columns[columns.columns.length - 1];
    if (!doneColumn) {
      throw new Error("missing done column");
    }

    const moved = await createTask(app, owner.token, project.id, {
      title: "Board move task",
      assignees: [],
    });
    const moveResponse = await app.request(
      `/api/projects/${project.id}/board/move`,
      jsonRequest({ taskId: moved.id, groupBy: "assignee", to: member.id }, owner.token),
    );
    expect(moveResponse.status).toBe(200);
    expect((await listNotifications(app, member.token)).total).toBe(1);

    const onDropResponse = await app.request(
      `/api/projects/${project.id}/automations/on-drop-rules`,
      jsonRequest(
        {
          columnId: doneColumn.id,
          setColumnId: null,
          dueDate: null,
          dueTime: null,
          assigneeUserId: member.id,
          fieldValues: {},
        },
        owner.token,
      ),
    );
    expect(onDropResponse.status).toBe(201);
    const completedTask = await createTask(app, owner.token, project.id, {
      title: "Auto assigned on complete",
      assignees: [],
    });
    const completeResponse = await app.request(
      `/api/tasks/${completedTask.id}/complete`,
      methodRequest("POST", owner.token),
    );
    expect(completeResponse.status).toBe(200);
    expect((await listNotifications(app, member.token)).total).toBe(2);

    const settingsResponse = await app.request(
      `/api/projects/${project.id}/automations/settings`,
      methodRequest("PATCH", owner.token, {
        onCreateAssigneeMode: "specific",
        onCreateAssigneeUserId: member.id,
      }),
    );
    expect(settingsResponse.status).toBe(200);
    await createTask(app, owner.token, project.id, {
      title: "Auto assigned on create",
    });
    expect((await listNotifications(app, member.token)).total).toBe(3);

    const personalWorkspaceId = "personal-ws-ignored";
    const personalProjectId = "personal-project-ignored";
    const personalTaskId = "personal-task-ignored";
    const personalCommentId = "personal-comment-ignored";
    const createdAt = "2026-05-01T00:00:00.000Z";
    db.prepare(
      "INSERT INTO workspaces (id, name, color, icon, kind, owner_id, created_at) " +
        "VALUES (?, 'Personal', NULL, NULL, 'personal', ?, ?)",
    ).run(personalWorkspaceId, member.id, createdAt);
    db.prepare(
      "INSERT INTO workspace_members (workspace_id, user_id, role, created_at) " +
        "VALUES (?, ?, 'owner', ?)",
    ).run(personalWorkspaceId, member.id, createdAt);
    db.prepare(
      "INSERT INTO projects (id, workspace_id, name, prefix, created_at, updated_at) " +
        "VALUES (?, ?, 'Personal', 'PER', ?, ?)",
    ).run(personalProjectId, personalWorkspaceId, createdAt, createdAt);
    db.prepare(
      "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, description, " +
        "column_id, priority, created_by, created_at, updated_at) " +
        "VALUES (?, ?, ?, 'PER-1', 'Personal task', '', NULL, 'none', ?, ?, ?)",
    ).run(personalTaskId, personalWorkspaceId, personalProjectId, member.id, createdAt, createdAt);
    db.prepare("INSERT INTO task_assignees (task_id, user_id, created_at) VALUES (?, ?, ?)").run(
      personalTaskId,
      member.id,
      createdAt,
    );
    db.prepare(
      "INSERT INTO comments (id, task_id, author_id, body, mentions, created_at, edited_at) " +
        "VALUES (?, ?, ?, 'Personal note', '[]', ?, NULL)",
    ).run(personalCommentId, personalTaskId, owner.id, createdAt);
    db.prepare(
      "INSERT INTO notification_preferences (user_id, in_app_assignment, email_assignment, " +
        "in_app_mention, email_mention, in_app_comment, email_comment, in_app_due_reminder, " +
        "email_due_reminder, due_reminder_before_minutes, updated_at) " +
        "VALUES (?, 1, 1, 1, 1, 1, 1, 1, 1, 60, ?) " +
        "ON CONFLICT(user_id) DO UPDATE SET " +
        "in_app_assignment = excluded.in_app_assignment, " +
        "email_assignment = excluded.email_assignment, " +
        "in_app_mention = excluded.in_app_mention, " +
        "email_mention = excluded.email_mention, " +
        "in_app_comment = excluded.in_app_comment, " +
        "email_comment = excluded.email_comment, " +
        "in_app_due_reminder = excluded.in_app_due_reminder, " +
        "email_due_reminder = excluded.email_due_reminder, " +
        "due_reminder_before_minutes = excluded.due_reminder_before_minutes, " +
        "updated_at = excluded.updated_at",
    ).run(member.id, createdAt);

    const personalFixture = db
      .prepare(
        "SELECT w.kind AS workspace_kind, p.id AS project_id, t.id AS task_id, " +
          "c.id AS comment_id, ta.user_id AS assignee_id, np.in_app_assignment, " +
          "np.email_assignment, np.in_app_mention, np.email_mention, np.in_app_comment " +
          "FROM workspaces w " +
          "JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = ? " +
          "JOIN projects p ON p.workspace_id = w.id " +
          "JOIN tasks t ON t.project_id = p.id " +
          "JOIN task_assignees ta ON ta.task_id = t.id AND ta.user_id = ? " +
          "JOIN comments c ON c.task_id = t.id " +
          "JOIN notification_preferences np ON np.user_id = ? " +
          "WHERE w.id = ? AND w.kind = 'personal'",
      )
      .get(member.id, member.id, member.id, personalWorkspaceId) as unknown as PersonalFixtureRow;
    expect(personalFixture).toEqual({
      workspace_kind: "personal",
      project_id: personalProjectId,
      task_id: personalTaskId,
      comment_id: personalCommentId,
      assignee_id: member.id,
      in_app_assignment: 1,
      email_assignment: 1,
      in_app_mention: 1,
      email_mention: 1,
      in_app_comment: 1,
    });

    const notificationCount = (): number =>
      Number(
        (
          db.prepare("SELECT COUNT(*) AS count FROM notifications").get() as unknown as {
            count: number;
          }
        ).count,
      );
    expect(notificationCount()).toBe(3);

    const service = new NotificationService({ db });
    expect(
      service.notifyTaskAssignment({
        taskId: personalTaskId,
        actorId: member.id,
        recipientUserIds: [owner.id],
        occurrence: "personal-outsider-test",
      }),
    ).toBe(0);
    expect(
      service.notifyCommentCreated({
        taskId: personalTaskId,
        commentId: personalCommentId,
        authorId: member.id,
        mentions: [owner.id],
        body: "Personal note",
      }),
    ).toBe(0);
    expect(notificationCount()).toBe(3);

    db.prepare("UPDATE tasks SET due_date = '2026-05-01', due_time = '02:00' WHERE id = ?").run(
      personalTaskId,
    );
    const sweep = service.runScheduledNotifications(new Date("2026-05-01T01:30:00.000Z"));
    expect(sweep.created).toBeGreaterThanOrEqual(1);
    const memberNotifications = await listNotifications(app, member.token);
    expect(memberNotifications.total).toBe(4);
    expect(memberNotifications.notifications[0]?.data.workspaceId).toBe(personalWorkspaceId);
    expect(
      (await listNotifications(app, owner.token)).notifications.some(
        (item) => item.data.workspaceId === personalWorkspaceId,
      ),
    ).toBe(false);
  });
});

describe("notification read state API", () => {
  it("supports read/unread/read-all, unreadCount and hides foreign rows", async () => {
    const { app } = setup();
    const { owner, member, project } = await setupTeamWithMember(app);
    await updatePreferences(app, member.token, { inAppAssignment: true });
    await createTask(app, owner.token, project.id, {
      title: "One",
      assignees: [member.id],
    });
    await createTask(app, owner.token, project.id, {
      title: "Two",
      assignees: [member.id],
    });
    const initial = await listNotifications(app, member.token);
    expect(initial.total).toBe(2);
    expect(initial.unreadCount).toBe(2);
    const firstNotification = initial.notifications[0];
    if (!firstNotification) {
      throw new Error("missing notification");
    }
    const unreadOnly = await listNotifications(app, member.token, "unreadOnly=true&limit=1");
    expect(unreadOnly.total).toBe(2);
    expect(unreadOnly.notifications).toHaveLength(1);
    const invalidQuery = await app.request("/api/me/notifications?limit=500", {
      headers: authHeaders(member.token),
    });
    expect(invalidQuery.status).toBe(400);

    const readResponse = await app.request(
      `/api/me/notifications/${firstNotification.id}`,
      methodRequest("PATCH", member.token, { read: true }),
    );
    expect(readResponse.status).toBe(200);
    const readBody = (await readResponse.json()) as {
      notification: { readAt: string | null };
    };
    expect(readBody.notification.readAt).not.toBeNull();
    const afterRead = await listNotifications(app, member.token);
    expect(afterRead.unreadCount).toBe(1);
    const unreadFiltered = await listNotifications(app, member.token, "unreadOnly=1");
    expect(unreadFiltered.total).toBe(1);

    const foreign = await app.request(
      `/api/me/notifications/${firstNotification.id}`,
      methodRequest("PATCH", owner.token, { read: true }),
    );
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual({ error: "notification_not_found" });
    const missing = await app.request(
      "/api/me/notifications/does-not-exist",
      methodRequest("PATCH", member.token, { read: true }),
    );
    expect(missing.status).toBe(404);

    const unreadResponse = await app.request(
      `/api/me/notifications/${firstNotification.id}`,
      methodRequest("PATCH", member.token, { read: false }),
    );
    expect(unreadResponse.status).toBe(200);
    expect((await listNotifications(app, member.token)).unreadCount).toBe(2);

    const invalidEdit = await app.request(
      `/api/me/notifications/${firstNotification.id}`,
      methodRequest("PATCH", member.token, { read: "yes" }),
    );
    expect(invalidEdit.status).toBe(400);

    const readAll = await app.request(
      "/api/me/notifications/read-all",
      methodRequest("POST", member.token),
    );
    expect(readAll.status).toBe(200);
    expect(await readAll.json()).toEqual({ ok: true, unreadCount: 0 });
    const finalList = await listNotifications(app, member.token);
    expect(finalList.unreadCount).toBe(0);
    expect((await listNotifications(app, member.token, "unreadOnly=1")).total).toBe(0);
  });
});

describe("due reminder scheduler", () => {
  interface DueNotificationEntry {
    userId: string;
    inApp: boolean;
    taskId?: string;
    reminderKind?: string;
    dueAt?: string;
    projectId?: string;
    workspaceId?: string;
    humanId?: string;
  }

  const listDue = (db: DatabaseSync): DueNotificationEntry[] =>
    (
      db
        .prepare(
          "SELECT user_id, data, in_app, email_status FROM notifications " +
            "WHERE kind = 'due_reminder' ORDER BY rowid ASC",
        )
        .all() as unknown as { user_id: string; data: string; in_app: number }[]
    ).map((row) => {
      const data = parseData(row.data);
      return {
        userId: row.user_id,
        inApp: Number(row.in_app) === 1,
        ...(typeof data.taskId === "string" ? { taskId: data.taskId } : {}),
        ...(typeof data.reminderKind === "string" ? { reminderKind: data.reminderKind } : {}),
        ...(typeof data.dueAt === "string" ? { dueAt: data.dueAt } : {}),
        ...(typeof data.projectId === "string" ? { projectId: data.projectId } : {}),
        ...(typeof data.workspaceId === "string" ? { workspaceId: data.workspaceId } : {}),
        ...(typeof data.humanId === "string" ? { humanId: data.humanId } : {}),
      };
    });

  it("fires before/at reminders on exact boundaries and due changes", async () => {
    const mailer = new FakeMailer(false);
    const { app, db, clock } = setup(mailer);
    const { owner, member, team, project } = await setupTeamWithMember(app);
    await updatePreferences(app, member.token, {
      inAppDueReminder: true,
      dueReminderBeforeMinutes: 60,
    });
    const secondProject = await createProject(app, owner.token, team.id, {
      name: "Archived project",
      prefix: "ARC",
    });
    await addProjectMember(app, owner.token, secondProject.id, member.id);

    const dueTask = await createTask(app, owner.token, project.id, {
      title: "Due soon",
      assignees: [member.id],
      dueDate: "2026-05-02",
      dueTime: "10:00",
    });
    const completedTask = await createTask(app, owner.token, project.id, {
      title: "Completed",
      assignees: [member.id],
      dueDate: "2026-05-02",
      dueTime: "10:00",
    });
    await app.request(
      `/api/tasks/${completedTask.id}/complete`,
      methodRequest("POST", owner.token),
    );
    const archivedTask = await createTask(app, owner.token, project.id, {
      title: "Archived",
      assignees: [member.id],
      dueDate: "2026-05-02",
      dueTime: "10:00",
    });
    await app.request(`/api/tasks/${archivedTask.id}/archive`, methodRequest("POST", owner.token));
    const archivedProjectTask = await createTask(app, owner.token, secondProject.id, {
      title: "Archived project task",
      assignees: [member.id],
      dueDate: "2026-05-02",
      dueTime: "10:00",
    });
    await app.request(
      `/api/projects/${secondProject.id}/archive`,
      methodRequest("POST", owner.token),
    );
    const changedTask = await createTask(app, owner.token, project.id, {
      title: "Changed due",
      assignees: [member.id],
      dueDate: "2026-05-02",
      dueTime: "12:00",
    });
    const allDayTask = await createTask(app, owner.token, project.id, {
      title: "All day",
      assignees: [member.id],
      dueDate: "2026-05-03",
    });

    const service = new NotificationService({ db, now: () => clock.current, mailer });

    clock.current = new Date("2026-05-02T08:59:59.000Z");
    expect(service.runScheduledNotifications().created).toBe(0);

    clock.current = new Date("2026-05-02T09:00:00.000Z");
    expect(service.runScheduledNotifications().created).toBe(1);
    expect(listDue(db).filter((item) => item.taskId === dueTask.id)).toHaveLength(1);
    expect(listDue(db).find((item) => item.taskId === dueTask.id)?.reminderKind).toBe("before");
    expect(service.runScheduledNotifications().created).toBe(0);

    clock.current = new Date("2026-05-02T10:00:00.000Z");
    expect(service.runScheduledNotifications().created).toBe(1);
    expect(
      listDue(db).filter((item) => item.taskId === dueTask.id && item.reminderKind === "at"),
    ).toHaveLength(1);
    expect(service.runScheduledNotifications().created).toBe(0);

    clock.current = new Date("2026-05-02T11:00:00.000Z");
    expect(service.runScheduledNotifications().created).toBe(1);
    clock.current = new Date("2026-05-02T12:00:00.000Z");
    expect(service.runScheduledNotifications().created).toBe(1);
    expect(listDue(db).filter((item) => item.taskId === changedTask.id)).toHaveLength(2);

    await updateTask(app, owner.token, changedTask.id, { dueTime: "13:00" });
    expect(service.runScheduledNotifications().created).toBe(1);
    const changedSeries = listDue(db).filter((item) => item.taskId === changedTask.id);
    expect(changedSeries).toHaveLength(3);
    expect(changedSeries.filter((item) => item.dueAt === "2026-05-02T13:00:00.000Z")).toHaveLength(
      1,
    );
    expect(service.runScheduledNotifications().created).toBe(0);

    clock.current = new Date("2026-05-02T13:00:00.000Z");
    expect(service.runScheduledNotifications().created).toBe(1);
    expect(service.runScheduledNotifications().created).toBe(0);

    clock.current = new Date("2026-05-02T23:00:00.000Z");
    expect(service.runScheduledNotifications().created).toBe(1);
    expect(listDue(db).find((item) => item.taskId === allDayTask.id)?.dueAt).toBe(
      "2026-05-03T00:00:00.000Z",
    );
    clock.current = new Date("2026-05-03T00:00:00.000Z");
    expect(service.runScheduledNotifications().created).toBe(1);
    expect(service.runScheduledNotifications().created).toBe(0);

    const taskIds = new Set(listDue(db).map((item) => String(item.taskId)));
    expect(taskIds.has(completedTask.id)).toBe(false);
    expect(taskIds.has(archivedTask.id)).toBe(false);
    expect(taskIds.has(archivedProjectTask.id)).toBe(false);
    const reminderRows = db
      .prepare("SELECT COUNT(*) AS count FROM task_due_reminders")
      .get() as unknown as { count: number };
    expect(Number(reminderRows.count)).toBe(listDue(db).length);

    db.prepare("DELETE FROM notifications WHERE kind = 'due_reminder'").run();
    expect(service.runScheduledNotifications().created).toBe(0);
  });

  it("supports zero lead time and catches up overdue tasks without duplicates", async () => {
    const mailer = new FakeMailer(false);
    const { app, db, clock } = setup(mailer);
    const { owner, member, project } = await setupTeamWithMember(app);
    await updatePreferences(app, member.token, {
      inAppDueReminder: true,
      dueReminderBeforeMinutes: 0,
    });
    const zeroTask = await createTask(app, owner.token, project.id, {
      title: "Zero lead",
      assignees: [member.id],
      dueDate: "2026-05-02",
      dueTime: "10:00",
    });
    const overdueTask = await createTask(app, owner.token, project.id, {
      title: "Overdue",
      assignees: [member.id],
      dueDate: "2026-05-02",
      dueTime: "10:00",
    });
    const service = new NotificationService({ db, now: () => clock.current, mailer });
    clock.current = new Date("2026-05-02T09:59:59.000Z");
    expect(service.runScheduledNotifications().created).toBe(0);
    clock.current = new Date("2026-05-02T10:00:00.000Z");
    expect(service.runScheduledNotifications().created).toBe(2);
    expect(
      listDue(db).filter((item) => item.taskId === zeroTask.id && item.reminderKind === "before"),
    ).toHaveLength(0);
    expect(
      listDue(db).filter((item) => item.taskId === zeroTask.id && item.reminderKind === "at"),
    ).toHaveLength(1);
    expect(
      listDue(db).filter((item) => item.taskId === overdueTask.id && item.reminderKind === "at"),
    ).toHaveLength(1);
    expect(service.runScheduledNotifications().created).toBe(0);

    clock.current = new Date("2026-05-02T11:30:00.000Z");
    expect(service.runScheduledNotifications().created).toBe(0);
  });

  it("catches up both before and at reminders for a task already overdue", async () => {
    const mailer = new FakeMailer(false);
    const { app, db, clock } = setup(mailer);
    const { owner, member, project } = await setupTeamWithMember(app);
    await updatePreferences(app, member.token, {
      inAppDueReminder: true,
      dueReminderBeforeMinutes: 60,
    });
    const task = await createTask(app, owner.token, project.id, {
      title: "Overdue sweep",
      assignees: [member.id],
      dueDate: "2026-05-02",
      dueTime: "10:00",
    });
    const service = new NotificationService({ db, now: () => clock.current, mailer });
    clock.current = new Date("2026-05-02T10:30:00.000Z");
    expect(service.runScheduledNotifications().created).toBe(2);
    const kinds = listDue(db)
      .filter((item) => item.taskId === task.id)
      .map((item) => item.reminderKind)
      .sort();
    expect(kinds).toEqual(["at", "before"]);
    expect(service.runScheduledNotifications().created).toBe(0);
  });

  it("rejects nonexistent calendar due dates across REST, Yjs, and scheduler", async () => {
    const mailer = new FakeMailer(false);
    const { app, db, clock } = setup(mailer);
    const { owner, member, project } = await setupTeamWithMember(app);
    await updatePreferences(app, member.token, {
      inAppDueReminder: true,
      dueReminderBeforeMinutes: 60,
    });

    for (const invalidDueDate of ["2026-02-30", "2026-02-30T10:00:00Z", "2025-02-29T10:00:00Z"]) {
      const createRes = await app.request(
        `/api/projects/${project.id}/tasks`,
        jsonRequest({ title: "Bad due", dueDate: invalidDueDate }, owner.token),
      );
      expect(createRes.status).toBe(400);
      expect(await createRes.json()).toEqual({ error: "invalid_input" });
    }

    const task = await createTask(app, owner.token, project.id, {
      title: "Valid due base",
      assignees: [member.id],
      dueDate: "2026-05-02",
      dueTime: "10:00",
    });
    const updateRes = await app.request(
      `/api/tasks/${task.id}`,
      methodRequest("PATCH", owner.token, { dueDate: "2026-02-30T10:00:00Z" }),
    );
    expect(updateRes.status).toBe(400);
    expect(await updateRes.json()).toEqual({ error: "invalid_input" });

    const columns = await getJson<{ columns: ColumnDto[] }>(
      app,
      `/api/projects/${project.id}/columns`,
      owner.token,
    );
    const todoColumn = columns.columns[0];
    if (!todoColumn) {
      throw new Error("missing default column");
    }

    const materializer = new SyncMaterializer({
      db,
      now: () => clock.current,
      notifications: new NotificationService({ db, now: () => clock.current, mailer }),
    });

    const updateDoc = new Y.Doc();
    const updateFields = updateDoc.getMap("fields");
    updateFields.set("projectId", project.id);
    updateFields.set("humanId", task.humanId);
    updateFields.set("createdBy", owner.id);
    updateFields.set("title", task.title);
    updateFields.set("columnId", todoColumn.id);
    updateFields.set("dueDate", "2026-02-30T10:00:00Z");
    const updateApplied = materializer.materializeDocument(
      `task:${task.id}`,
      updateDoc,
      clock.current.toISOString(),
    );
    expect(updateApplied.applied).toBe(true);
    updateDoc.destroy();
    const afterUpdate = db
      .prepare("SELECT due_date FROM tasks WHERE id = ?")
      .get(task.id) as unknown as { due_date: string | null };
    expect(afterUpdate.due_date).toBe("2026-05-02");

    const createTaskId = "invalid-due-yjs-task-1";
    const createDoc = new Y.Doc();
    const createFields = createDoc.getMap("fields");
    createFields.set("projectId", project.id);
    createFields.set("humanId", `${project.prefix}-999`);
    createFields.set("createdBy", owner.id);
    createFields.set("title", "Yjs invalid due create");
    createFields.set("columnId", todoColumn.id);
    createFields.set("dueDate", "2026-02-30T10:00:00Z");
    createDoc.getArray("assignees").push([member.id]);
    const createApplied = materializer.materializeDocument(
      `task:${createTaskId}`,
      createDoc,
      clock.current.toISOString(),
    );
    expect(createApplied.applied).toBe(true);
    createDoc.destroy();
    const afterCreate = db
      .prepare("SELECT due_date FROM tasks WHERE id = ?")
      .get(createTaskId) as unknown as { due_date: string | null };
    expect(afterCreate.due_date).toBeNull();

    // Even if a legacy/corrupt row already holds an invalid calendar date, scheduler skips it.
    db.prepare("UPDATE tasks SET due_date = ? WHERE id = ?").run(
      "2026-02-30T10:00:00Z",
      createTaskId,
    );
    clock.current = new Date("2026-03-05T00:00:00.000Z");
    const service = new NotificationService({ db, now: () => clock.current, mailer });
    expect(service.runScheduledNotifications().created).toBe(0);
    expect(listDue(db).filter((item) => item.taskId === createTaskId)).toHaveLength(0);
  });
});

describe("notification email channel", () => {
  it("sends email only when opted in and SMTP configured, incl. email-only", async () => {
    const mailer = new FakeMailer(true);
    const { app, db, clock } = setup(mailer);
    const { owner, member, project } = await setupTeamWithMember(app);
    await updatePreferences(app, member.token, {
      inAppAssignment: true,
      emailAssignment: true,
    });
    const task = await createTask(app, owner.token, project.id, {
      title: "Email task",
      assignees: [member.id],
    });
    await vi.waitFor(() => expect(mailer.sent).toHaveLength(1));
    expect(mailer.sent[0]?.to).toBe(member.email);
    expect(mailer.sent[0]?.subject).toContain("Email task");
    expect(mailer.sent[0]?.text).toContain("Email task");
    await vi.waitFor(() => {
      const row = db
        .prepare("SELECT email_status FROM notifications WHERE task_id = ?")
        .get(task.id) as unknown as { email_status: string | null };
      expect(row.email_status).toBe("sent");
    });
    const inApp = await listNotifications(app, member.token);
    expect(inApp.total).toBe(1);
    expect(inApp.notifications[0]?.emailStatus).toBe("sent");

    await updatePreferences(app, member.token, {
      inAppAssignment: false,
      emailAssignment: true,
    });
    const emailOnlyTask = await createTask(app, owner.token, project.id, {
      title: "Email only task",
      assignees: [member.id],
    });
    await vi.waitFor(() => expect(mailer.sent).toHaveLength(2));
    await vi.waitFor(() => {
      const row = db
        .prepare("SELECT email_status, in_app FROM notifications WHERE task_id = ?")
        .get(emailOnlyTask.id) as unknown as { email_status: string | null; in_app: number };
      expect(row.email_status).toBe("sent");
      expect(Number(row.in_app)).toBe(0);
    });
    const afterEmailOnly = await listNotifications(app, member.token);
    expect(afterEmailOnly.total).toBe(1);
    expect(clock.current).toBeInstanceOf(Date);
  });

  it("skips email when SMTP is not configured and keeps the in-app flag behavior", async () => {
    const mailer = new FakeMailer(false);
    const { app, db } = setup(mailer);
    const { owner, member, project } = await setupTeamWithMember(app);
    await updatePreferences(app, member.token, {
      inAppAssignment: true,
      emailAssignment: true,
    });
    const task = await createTask(app, owner.token, project.id, {
      title: "No SMTP",
      assignees: [member.id],
    });
    expect(mailer.sent).toHaveLength(0);
    await new Promise((resolve) => setImmediate(resolve));
    const row = db
      .prepare("SELECT email_status FROM notifications WHERE task_id = ?")
      .get(task.id) as unknown as { email_status: string | null };
    expect(row.email_status).toBe("skipped");
    const list = await listNotifications(app, member.token);
    expect(list.notifications[0]?.emailStatus).toBe("skipped");

    await updatePreferences(app, member.token, {
      inAppAssignment: false,
      emailAssignment: true,
    });
    await createTask(app, owner.token, project.id, {
      title: "Email only without SMTP",
      assignees: [member.id],
    });
    expect((await listNotifications(app, member.token)).total).toBe(1);
    const countRow = db.prepare("SELECT COUNT(*) AS count FROM notifications").get() as unknown as {
      count: number;
    };
    expect(Number(countRow.count)).toBe(1);
  });

  it("records mailer failures without breaking task creation or leaking secrets", async () => {
    const mailer = new FakeMailer(true);
    mailer.failWith = "smtp auth failed pass=supersecret";
    const { app, db } = setup(mailer);
    const { owner, member, project } = await setupTeamWithMember(app);
    await updatePreferences(app, member.token, {
      inAppAssignment: true,
      emailAssignment: true,
    });
    const response = await app.request(
      `/api/projects/${project.id}/tasks`,
      jsonRequest({ title: "Mailer failure", assignees: [member.id] }, owner.token),
    );
    expect(response.status).toBe(201);
    const rawResponse = await response.text();
    expect(rawResponse).not.toContain("supersecret");
    const body = JSON.parse(rawResponse) as { task: TaskDto };
    expect(body.task.title).toBe("Mailer failure");
    await vi.waitFor(() => {
      const row = db
        .prepare("SELECT email_status, email_error FROM notifications WHERE task_id = ?")
        .get(body.task.id) as unknown as {
        email_status: string | null;
        email_error: string | null;
      };
      expect(row.email_status).toBe("failed");
      expect(row.email_error).not.toBeNull();
      expect(row.email_error).not.toContain("supersecret");
    });
    const taskResponse = await app.request(`/api/tasks/${body.task.id}`, {
      headers: authHeaders(owner.token),
    });
    expect(taskResponse.status).toBe(200);
    const list = await listNotifications(app, member.token);
    expect(list.total).toBe(1);
    expect(list.notifications[0]?.emailStatus).toBe("failed");
    expect(JSON.stringify(list)).not.toContain("supersecret");
  });

  it("parses and validates SMTP environment configuration", () => {
    expect(loadSmtpConfig({})).toBeNull();
    expect(loadSmtpConfig({ SMTP_HOST: "smtp.example.com" })).toBeNull();
    expect(loadSmtpConfig({ SMTP_FROM: "kanset@example.com" })).toBeNull();
    expect(
      loadSmtpConfig({
        SMTP_HOST: "smtp.example.com",
        SMTP_PORT: "465",
        SMTP_SECURE: "true",
        SMTP_USER: "user",
        SMTP_PASS: "pass",
        SMTP_FROM: "kanset@example.com",
      }),
    ).toEqual({
      host: "smtp.example.com",
      port: 465,
      secure: true,
      user: "user",
      pass: "pass",
      from: "kanset@example.com",
    });
    expect(() =>
      loadSmtpConfig({ SMTP_HOST: "smtp.example.com", SMTP_FROM: "a@b.c", SMTP_PORT: "0" }),
    ).toThrow(/SMTP_PORT/);
    expect(() =>
      loadSmtpConfig({ SMTP_HOST: "smtp.example.com", SMTP_FROM: "a@b.c", SMTP_PORT: "abc" }),
    ).toThrow(/SMTP_PORT/);
    expect(() =>
      loadSmtpConfig({ SMTP_HOST: "smtp.example.com", SMTP_FROM: "a@b.c", SMTP_SECURE: "maybe" }),
    ).toThrow(/SMTP_SECURE/);
    expect(() =>
      loadSmtpConfig({ SMTP_HOST: "smtp.example.com", SMTP_FROM: "a@b.c", SMTP_USER: "only-user" }),
    ).toThrow();
    const disabled = createMailerFromEnv({});
    expect(disabled.enabled).toBe(false);
    const enabled = createMailerFromEnv({
      SMTP_HOST: "smtp.example.com",
      SMTP_FROM: "kanset@example.com",
    });
    expect(enabled.enabled).toBe(true);
  });
});

describe("notification email delivery flush", () => {
  it("ignores unrelated comment rows and preserves sanitized errors", async () => {
    const mailer = new FakeMailer(true);
    const { db, clock } = setup(mailer);
    const service = new NotificationService({ db, now: () => clock.current, mailer });
    expect(await service.flushPendingEmails()).toBe(0);
    expect(clock.current).toBeInstanceOf(Date);
  });

  it("recovers pending and stuck sending emails after restart without resending sent", async () => {
    const mailer = new FakeMailer(false);
    const { app, db, clock } = setup(mailer);
    const { owner, member, team, project } = await setupTeamWithMember(app);
    await updatePreferences(app, member.token, { emailAssignment: true });
    const task = await createTask(app, owner.token, project.id, {
      title: "Restart recovery",
      assignees: [],
    });
    const createdAt = clock.current.toISOString();
    const insertRow = db.prepare(
      "INSERT INTO notifications (id, user_id, workspace_id, project_id, task_id, comment_id, " +
        "actor_id, kind, title, body, data, in_app, dedupe_key, read_at, email_status, " +
        "email_sent_at, email_error, created_at) " +
        "VALUES (?, ?, ?, ?, ?, NULL, NULL, 'assignment', ?, '', '{}', 1, ?, NULL, ?, ?, NULL, ?)",
    );
    insertRow.run(
      "restart-pending-1",
      member.id,
      team.id,
      project.id,
      task.id,
      "Pending email",
      "restart:pending",
      "pending",
      null,
      createdAt,
    );
    insertRow.run(
      "restart-sending-1",
      member.id,
      team.id,
      project.id,
      task.id,
      "Stuck sending",
      "restart:sending",
      "sending",
      null,
      createdAt,
    );
    insertRow.run(
      "restart-sent-1",
      member.id,
      team.id,
      project.id,
      task.id,
      "Already sent",
      "restart:sent",
      "sent",
      createdAt,
      createdAt,
    );

    const restartedMailer = new FakeMailer(true);
    createApp({ db, now: () => clock.current, mailer: restartedMailer });

    await vi.waitFor(() => expect(restartedMailer.sent).toHaveLength(2));
    expect(restartedMailer.sent.map((message) => message.subject).sort()).toEqual([
      "[KanSet] Pending email",
      "[KanSet] Stuck sending",
    ]);
    await vi.waitFor(() => {
      const rows = db
        .prepare(
          "SELECT dedupe_key, email_status FROM notifications " +
            "WHERE dedupe_key LIKE 'restart:%' ORDER BY dedupe_key ASC",
        )
        .all() as unknown as { dedupe_key: string; email_status: string | null }[];
      expect(rows).toEqual([
        { dedupe_key: "restart:pending", email_status: "sent" },
        { dedupe_key: "restart:sending", email_status: "sent" },
        { dedupe_key: "restart:sent", email_status: "sent" },
      ]);
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(restartedMailer.sent).toHaveLength(2);
  });

  it("does not send or persist notifications when the transaction rolls back", async () => {
    const mailer = new FakeMailer(true);
    const { app, db, clock } = setup(mailer);
    const { owner, member, project } = await setupTeamWithMember(app);
    await updatePreferences(app, member.token, {
      inAppAssignment: true,
      emailAssignment: true,
    });
    const task = await createTask(app, owner.token, project.id, {
      title: "Rollback task",
      assignees: [],
    });
    const notificationCount = (): number =>
      Number(
        (
          db.prepare("SELECT COUNT(*) AS count FROM notifications").get() as unknown as {
            count: number;
          }
        ).count,
      );
    expect(notificationCount()).toBe(0);

    const service = new NotificationService({ db, now: () => clock.current, mailer });
    let created = 0;
    db.exec("BEGIN IMMEDIATE");
    try {
      created = service.notifyTaskAssignment({
        taskId: task.id,
        actorId: owner.id,
        recipientUserIds: [member.id],
        occurrence: "rollback-test",
      });
      const flushInsideTransaction = await service.flushPendingEmails();
      expect(flushInsideTransaction).toBe(0);
      throw new Error("force rollback");
    } catch (error) {
      db.exec("ROLLBACK");
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe("force rollback");
    }
    expect(created).toBe(1);

    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    expect(mailer.sent).toHaveLength(0);
    expect(notificationCount()).toBe(0);
    expect((await listNotifications(app, member.token)).total).toBe(0);
  });

  it("normalizes ISO offsets and sanitizes email headers and secrets", () => {
    expect(resolveTaskDueInstant("2026-05-02T12:00:00+02:00", null)?.toISOString()).toBe(
      "2026-05-02T10:00:00.000Z",
    );
    expect(resolveTaskDueInstant("2026-05-02T10:00:00.123Z", null)?.toISOString()).toBe(
      "2026-05-02T10:00:00.123Z",
    );
    expect(resolveTaskDueInstant("2026-05-02T10:00", null)).toBeNull();
    expect(resolveTaskDueInstant("2026-05-02T10:00:00", null)).toBeNull();
    expect(resolveTaskDueInstant("2026-05-02T10:00:00.000", null)).toBeNull();
    expect(resolveTaskDueInstant("2026-05-02T10:00:00+25:00", null)).toBeNull();
    expect(resolveTaskDueInstant("2026-02-30T10:00:00Z", null)).toBeNull();
    expect(resolveTaskDueInstant("2026-02-30", null)).toBeNull();
    expect(resolveTaskDueInstant("2026-05-02", "25:00")).toBeNull();
    expect(sanitizeSubject("Hello\r\nBcc: evil@example.com")).toBe("Hello Bcc: evil@example.com");
    expect(sanitizeMailError(new Error("failed raw-secret-value"), ["raw-secret-value"])).toBe(
      "failed ***",
    );
    expect(() =>
      loadSmtpConfig({ SMTP_HOST: "smtp.example.com\r\nX:1", SMTP_FROM: "a@b.c" }),
    ).toThrow(/header injection/);
    expect(() =>
      loadSmtpConfig({ SMTP_HOST: "smtp.example.com", SMTP_FROM: "a@b.c\nX:1" }),
    ).toThrow(/header injection/);
  });

  it("rejects timezone-less ISO due dates in Yjs materializer and scheduler", async () => {
    const { app, db, clock } = setup();
    const { owner, member, project } = await setupTeamWithMember(app);
    await updatePreferences(app, member.token, {
      inAppDueReminder: true,
      dueReminderBeforeMinutes: 60,
    });
    const columns = await getJson<{ columns: ColumnDto[] }>(
      app,
      `/api/projects/${project.id}/columns`,
      owner.token,
    );
    const todoColumn = columns.columns[0];
    if (!todoColumn) {
      throw new Error("missing column");
    }

    const materializer = new SyncMaterializer({
      db,
      now: () => clock.current,
      notifications: new NotificationService({ db, now: () => clock.current }),
    });

    const insertDoc = new Y.Doc();
    const insertFields = insertDoc.getMap("fields");
    insertFields.set("projectId", project.id);
    insertFields.set("humanId", "TZ-1");
    insertFields.set("createdBy", owner.id);
    insertFields.set("title", "Naive ISO insert");
    insertFields.set("columnId", todoColumn.id);
    insertFields.set("dueDate", "2026-05-02T10:00");
    insertDoc.getArray("assignees").push([member.id]);
    const insertResult = materializer.materializeDocument(
      "task:naive-iso-insert-1",
      insertDoc,
      clock.current.toISOString(),
    );
    expect(insertResult.applied).toBe(true);
    insertDoc.destroy();
    const inserted = db
      .prepare("SELECT due_date FROM tasks WHERE id = ?")
      .get("naive-iso-insert-1") as unknown as { due_date: string | null };
    expect(inserted.due_date).toBeNull();

    const task = await createTask(app, owner.token, project.id, {
      title: "Valid ISO update target",
      assignees: [member.id],
      dueDate: "2026-05-02T10:00:00Z",
    });

    const updateDoc = new Y.Doc();
    const updateFields = updateDoc.getMap("fields");
    updateFields.set("projectId", project.id);
    updateFields.set("humanId", task.humanId);
    updateFields.set("createdBy", owner.id);
    updateFields.set("title", task.title);
    updateFields.set("columnId", todoColumn.id);
    updateFields.set("dueDate", "2026-05-03T10:00");
    updateDoc.getArray("assignees").push([member.id]);
    const updateResult = materializer.materializeDocument(
      `task:${task.id}`,
      updateDoc,
      clock.current.toISOString(),
    );
    expect(updateResult.applied).toBe(true);
    updateDoc.destroy();
    const afterInvalidUpdate = db
      .prepare("SELECT due_date FROM tasks WHERE id = ?")
      .get(task.id) as unknown as { due_date: string | null };
    expect(afterInvalidUpdate.due_date).toBe("2026-05-02T10:00:00Z");

    const validOffsetDoc = new Y.Doc();
    const validOffsetFields = validOffsetDoc.getMap("fields");
    validOffsetFields.set("projectId", project.id);
    validOffsetFields.set("humanId", task.humanId);
    validOffsetFields.set("createdBy", owner.id);
    validOffsetFields.set("title", task.title);
    validOffsetFields.set("columnId", todoColumn.id);
    validOffsetFields.set("dueDate", "2026-05-02T12:00:00+02:00");
    validOffsetDoc.getArray("assignees").push([member.id]);
    const validOffsetResult = materializer.materializeDocument(
      `task:${task.id}`,
      validOffsetDoc,
      clock.current.toISOString(),
    );
    expect(validOffsetResult.applied).toBe(true);
    validOffsetDoc.destroy();
    const afterValidOffset = db
      .prepare("SELECT due_date FROM tasks WHERE id = ?")
      .get(task.id) as unknown as { due_date: string | null };
    expect(afterValidOffset.due_date).toBe("2026-05-02T12:00:00+02:00");

    db.prepare("UPDATE tasks SET due_date = ? WHERE id = ?").run(
      "2026-05-02T10:00:00",
      "naive-iso-insert-1",
    );
    const service = new NotificationService({ db, now: () => clock.current });
    clock.current = new Date("2026-05-02T10:00:00.000Z");
    const sweep = service.runScheduledNotifications();
    expect(sweep.checked).toBe(1);
    expect(sweep.created).toBe(2);
    const dueRows = db
      .prepare("SELECT task_id FROM notifications WHERE kind = 'due_reminder'")
      .all() as unknown as { task_id: string }[];
    expect(dueRows.every((row) => row.task_id === task.id)).toBe(true);
  });
});

describe("mention and comment deduplication", () => {
  it("notifies an assigned user only as mention when both flags are enabled", async () => {
    const { app } = setup();
    const { owner, member, project } = await setupTeamWithMember(app);
    await updatePreferences(app, member.token, { inAppMention: true, inAppComment: true });
    const task = await createTask(app, owner.token, project.id, {
      title: "Mention precedence",
      assignees: [member.id],
    });
    const comment = await createComment(app, owner.token, task.id, {
      body: "Ping @member",
      mentions: [member.id],
    });
    const list = await listNotifications(app, member.token);
    expect(list.total).toBe(1);
    expect(list.notifications[0]?.kind).toBe("mention");
    expect(list.notifications[0]?.data.commentId).toBe(comment.id);
  });

  it("does not add a comment notification when replaying an existing mention", async () => {
    const { app, db } = setup();
    const { owner, member, project } = await setupTeamWithMember(app);
    await updatePreferences(app, member.token, { inAppMention: true, inAppComment: true });
    const task = await createTask(app, owner.token, project.id, {
      title: "Replay mention",
      assignees: [member.id],
    });
    const comment = await createComment(app, owner.token, task.id, {
      body: "Ping @member",
      mentions: [member.id],
    });
    expect((await listNotifications(app, member.token)).total).toBe(1);

    const service = new NotificationService({ db });
    expect(
      service.notifyCommentCreated({
        taskId: task.id,
        commentId: comment.id,
        authorId: owner.id,
        mentions: [member.id],
        body: "Ping @member",
      }),
    ).toBe(0);

    await updatePreferences(app, member.token, { inAppMention: false, inAppComment: true });
    expect(
      service.notifyCommentCreated({
        taskId: task.id,
        commentId: comment.id,
        authorId: owner.id,
        mentions: [member.id],
        body: "Ping @member",
      }),
    ).toBe(0);
    expect(
      service.notifyCommentCreated({
        taskId: task.id,
        commentId: comment.id,
        authorId: owner.id,
        mentions: [],
        body: "Ping @member",
      }),
    ).toBe(0);

    const list = await listNotifications(app, member.token);
    expect(list.total).toBe(1);
    expect(list.notifications[0]?.kind).toBe("mention");
  });

  it("enforces view_project and own_only for mentions and comments", async () => {
    const { app } = setup();
    const { owner, member, team, project } = await setupTeamWithMember(app);
    const workspaceOnly = await register(app, "wsonly@example.com", "WsOnly");
    const blindMember = await register(app, "blind@example.com", "Blind");
    const ownOnlyUser = await register(app, "ownonly@example.com", "OwnOnly");
    await ensureWorkspaceMember(app, owner.token, team.id, workspaceOnly.id);
    await ensureWorkspaceMember(app, owner.token, team.id, blindMember.id);
    await ensureWorkspaceMember(app, owner.token, team.id, ownOnlyUser.id);

    const blindRoleRes = await app.request(
      `/api/projects/${project.id}/roles`,
      jsonRequest({ name: "No view", flags: { view_project: false, comment: true } }, owner.token),
    );
    expect(blindRoleRes.status).toBe(201);
    const blindRole = ((await blindRoleRes.json()) as { role: { id: string } }).role;
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ userId: blindMember.id, roleId: blindRole.id }, owner.token),
        )
      ).status,
    ).toBe(201);

    const ownOnlyRoleRes = await app.request(
      `/api/projects/${project.id}/roles`,
      jsonRequest(
        {
          name: "Own only",
          flags: { view_project: true, comment: true },
          ownOnly: true,
        },
        owner.token,
      ),
    );
    expect(ownOnlyRoleRes.status).toBe(201);
    const ownOnlyRole = ((await ownOnlyRoleRes.json()) as { role: { id: string } }).role;
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ userId: ownOnlyUser.id, roleId: ownOnlyRole.id }, owner.token),
        )
      ).status,
    ).toBe(201);

    await updatePreferences(app, workspaceOnly.token, { inAppMention: true, inAppComment: true });
    await updatePreferences(app, blindMember.token, { inAppMention: true, inAppComment: true });
    await updatePreferences(app, ownOnlyUser.token, { inAppMention: true, inAppComment: true });
    await updatePreferences(app, member.token, { inAppMention: true });

    const privateTask = await createTask(app, owner.token, project.id, {
      title: "Secret task",
      assignees: [member.id],
    });
    await createComment(app, owner.token, privateTask.id, {
      body: "Secret comment",
      mentions: [workspaceOnly.id, blindMember.id, ownOnlyUser.id, member.id],
    });
    expect((await listNotifications(app, workspaceOnly.token)).total).toBe(0);
    expect((await listNotifications(app, blindMember.token)).total).toBe(0);
    expect((await listNotifications(app, ownOnlyUser.token)).total).toBe(0);
    expect((await listNotifications(app, member.token)).total).toBe(1);

    const assignedTask = await createTask(app, owner.token, project.id, {
      title: "Own visible task",
      assignees: [ownOnlyUser.id],
    });
    await createComment(app, owner.token, assignedTask.id, {
      body: "Visible comment",
      mentions: [ownOnlyUser.id],
    });
    const ownList = await listNotifications(app, ownOnlyUser.token);
    expect(ownList.total).toBe(1);
    expect(ownList.notifications[0]?.kind).toBe("mention");
    expect(ownList.notifications[0]?.data.taskId).toBe(assignedTask.id);
  });
});

describe("transfer, rebuildAll and SMTP event regressions", () => {
  it("notifies assignees added by transfer rules only when they can view target", async () => {
    const { app } = setup();
    const { owner, member, team, project: source } = await setupTeamWithMember(app);
    const hidden = await register(app, "hidden@example.com", "Hidden");
    await ensureWorkspaceMember(app, owner.token, team.id, hidden.id);
    await addProjectMember(app, owner.token, source.id, hidden.id);
    const target = await createProject(app, owner.token, team.id, {
      name: "Target",
      prefix: "TGT",
    });
    await addProjectMember(app, owner.token, target.id, member.id);

    await updatePreferences(app, member.token, { inAppAssignment: true });
    await updatePreferences(app, hidden.token, { inAppAssignment: true });

    const sourceColumns = await getJson<{ columns: ColumnDto[] }>(
      app,
      `/api/projects/${source.id}/columns`,
      owner.token,
    );
    const targetColumns = await getJson<{ columns: ColumnDto[] }>(
      app,
      `/api/projects/${target.id}/columns`,
      owner.token,
    );
    const dropColumn = sourceColumns.columns[sourceColumns.columns.length - 1];
    const targetColumn = targetColumns.columns[0];
    if (!dropColumn || !targetColumn) {
      throw new Error("missing columns");
    }

    const ruleResponse = await app.request(
      `/api/projects/${source.id}/automations/transfer-rules`,
      jsonRequest(
        {
          sourceColumnIds: [dropColumn.id],
          targetProjectId: target.id,
          targetColumnId: targetColumn.id,
          addAssigneeIds: [member.id, hidden.id],
        },
        owner.token,
      ),
    );
    expect(ruleResponse.status).toBe(201);

    const task = await createTask(app, owner.token, source.id, {
      title: "Transfer task",
      assignees: [],
    });
    const moved = await updateTask(app, owner.token, task.id, { status: dropColumn.id });
    expect(moved.projectId).toBe(target.id);

    const memberList = await listNotifications(app, member.token);
    expect(memberList.total).toBe(1);
    expect(memberList.notifications[0]?.kind).toBe("assignment");
    expect(memberList.notifications[0]?.data.projectId).toBe(target.id);
    expect((await listNotifications(app, hidden.token)).total).toBe(0);
  });

  it("skips notifications during rebuildAll", async () => {
    const mailer = new FakeMailer(false);
    const { app, db, clock } = setup(mailer);
    const { owner, member, project } = await setupTeamWithMember(app);
    await updatePreferences(app, member.token, {
      inAppAssignment: true,
      inAppComment: true,
      inAppMention: true,
    });
    const task = await createTask(app, owner.token, project.id, {
      title: "Rebuild all base",
      assignees: [],
    });
    const columns = await getJson<{ columns: ColumnDto[] }>(
      app,
      `/api/projects/${project.id}/columns`,
      owner.token,
    );
    const todoColumn = columns.columns[0];
    if (!todoColumn) {
      throw new Error("missing default column");
    }

    const doc = new Y.Doc();
    const fields = doc.getMap("fields");
    fields.set("projectId", project.id);
    fields.set("humanId", task.humanId);
    fields.set("createdBy", owner.id);
    fields.set("title", "Rebuild all updated");
    fields.set("columnId", todoColumn.id);
    doc.getArray("assignees").push([member.id]);
    const comment = new Y.Map<unknown>();
    comment.set("id", "rebuild-all-comment-1");
    comment.set("authorId", owner.id);
    comment.set("body", "Mention @member");
    comment.set("mentions", [member.id]);
    comment.set("createdAt", "2026-05-01T00:00:00.000Z");
    comment.set("editedAt", null);
    doc.getArray("comments").push([comment]);

    const persistence = new SqliteSyncPersistence({ db, now: () => clock.current });
    persistence.save(`task:${task.id}`, Y.encodeStateAsUpdate(doc));
    db.prepare("DELETE FROM notifications").run();
    db.prepare("DELETE FROM tasks WHERE id = ?").run(task.id);

    const materializer = new SyncMaterializer({
      db,
      now: () => clock.current,
      notifications: new NotificationService({ db, now: () => clock.current, mailer }),
    });
    const result = materializer.rebuildAll();
    expect(result.applied).toBeGreaterThanOrEqual(1);
    const countRow = db.prepare("SELECT COUNT(*) AS count FROM notifications").get() as unknown as {
      count: number;
    };
    expect(Number(countRow.count)).toBe(0);
    doc.destroy();
  });

  it("sends SMTP email for mention, comment and due_reminder events", async () => {
    const mailer = new FakeMailer(true);
    const { app, db, clock } = setup(mailer);
    const { owner, member, team, project } = await setupTeamWithMember(app);
    const mentioned = await register(app, "mail-mentioned@example.com", "MailMentioned");
    await ensureWorkspaceMember(app, owner.token, team.id, mentioned.id);
    await addProjectMember(app, owner.token, project.id, mentioned.id);

    await updatePreferences(app, mentioned.token, { emailMention: true });
    await updatePreferences(app, member.token, {
      emailComment: true,
      emailDueReminder: true,
      dueReminderBeforeMinutes: 60,
    });

    const task = await createTask(app, owner.token, project.id, {
      title: "SMTP all events",
      assignees: [member.id],
      dueDate: "2026-05-02",
      dueTime: "10:00",
    });
    await createComment(app, owner.token, task.id, {
      body: "Hello @mail-mentioned",
      mentions: [mentioned.id],
    });
    await vi.waitFor(() => expect(mailer.sent).toHaveLength(2));
    expect(
      mailer.sent.some((msg) => msg.to === mentioned.email && msg.subject.includes("mentioned")),
    ).toBe(true);
    expect(
      mailer.sent.some((msg) => msg.to === member.email && msg.subject.includes("New comment")),
    ).toBe(true);

    const service = new NotificationService({ db, now: () => clock.current, mailer });
    clock.current = new Date("2026-05-02T09:00:00.000Z");
    expect(service.runScheduledNotifications().created).toBe(1);
    await vi.waitFor(() => expect(mailer.sent).toHaveLength(3));
    expect(
      mailer.sent.some((msg) => msg.to === member.email && msg.subject.includes("due soon")),
    ).toBe(true);

    clock.current = new Date("2026-05-02T10:00:00.000Z");
    expect(service.runScheduledNotifications().created).toBe(1);
    await vi.waitFor(() => expect(mailer.sent).toHaveLength(4));
    expect(
      mailer.sent.some((msg) => msg.to === member.email && msg.subject.includes("is due:")),
    ).toBe(true);

    await vi.waitFor(() => {
      const statuses = db.prepare("SELECT email_status FROM notifications").all() as unknown as {
        email_status: string | null;
      }[];
      expect(statuses).toHaveLength(4);
      expect(statuses.every((row) => row.email_status === "sent")).toBe(true);
    });
  });

  it("defers Yjs comment notifications until after transfer automations", async () => {
    const { app, db, clock } = setup();
    const { owner, member, team, project: source } = await setupTeamWithMember(app);
    const hidden = await register(app, "yjs-hidden@example.com", "YjsHidden");
    await ensureWorkspaceMember(app, owner.token, team.id, hidden.id);
    await addProjectMember(app, owner.token, source.id, hidden.id);
    const target = await createProject(app, owner.token, team.id, {
      name: "Yjs Target",
      prefix: "YTG",
    });
    await addProjectMember(app, owner.token, target.id, member.id);

    await updatePreferences(app, member.token, { inAppComment: true, inAppMention: true });
    await updatePreferences(app, hidden.token, { inAppComment: true, inAppMention: true });

    const sourceColumns = await getJson<{ columns: ColumnDto[] }>(
      app,
      `/api/projects/${source.id}/columns`,
      owner.token,
    );
    const targetColumns = await getJson<{ columns: ColumnDto[] }>(
      app,
      `/api/projects/${target.id}/columns`,
      owner.token,
    );
    const dropColumn = sourceColumns.columns[sourceColumns.columns.length - 1];
    const targetColumn = targetColumns.columns[0];
    if (!dropColumn || !targetColumn) {
      throw new Error("missing columns");
    }

    const ruleResponse = await app.request(
      `/api/projects/${source.id}/automations/transfer-rules`,
      jsonRequest(
        {
          sourceColumnIds: [dropColumn.id],
          targetProjectId: target.id,
          targetColumnId: targetColumn.id,
        },
        owner.token,
      ),
    );
    expect(ruleResponse.status).toBe(201);

    const task = await createTask(app, owner.token, source.id, {
      title: "Yjs comment with transfer",
      assignees: [member.id, hidden.id],
    });

    const doc = new Y.Doc();
    const fields = doc.getMap("fields");
    fields.set("projectId", source.id);
    fields.set("humanId", task.humanId);
    fields.set("createdBy", owner.id);
    fields.set("title", task.title);
    fields.set("columnId", dropColumn.id);
    doc.getArray("assignees").push([member.id, hidden.id]);
    const comment = new Y.Map<unknown>();
    comment.set("id", "yjs-transfer-comment-1");
    comment.set("authorId", owner.id);
    comment.set("body", "Moved with comment @yjs-hidden");
    comment.set("mentions", [hidden.id]);
    comment.set("createdAt", "2026-05-01T00:00:00.000Z");
    comment.set("editedAt", null);
    doc.getArray("comments").push([comment]);

    const materializer = new SyncMaterializer({
      db,
      now: () => clock.current,
      notifications: new NotificationService({ db, now: () => clock.current }),
    });
    const result = materializer.materializeDocument(
      `task:${task.id}`,
      doc,
      clock.current.toISOString(),
      { automationActorId: owner.id, automationTransitionId: "yjs-move-and-comment-1" },
    );
    expect(result.applied).toBe(true);
    doc.destroy();

    const moved = db
      .prepare("SELECT project_id FROM tasks WHERE id = ?")
      .get(task.id) as unknown as { project_id: string };
    expect(moved.project_id).toBe(target.id);

    expect((await listNotifications(app, hidden.token)).total).toBe(0);
    const memberList = await listNotifications(app, member.token);
    expect(memberList.total).toBe(1);
    expect(memberList.notifications[0]?.kind).toBe("comment");
    expect(memberList.notifications[0]?.data.projectId).toBe(target.id);
  });

  it("skips pending SMTP email if access or email preference is revoked before send", async () => {
    const mailer = new FakeMailer(true);
    const { app, db, clock } = setup(mailer);
    const { owner, member, team, project: source } = await setupTeamWithMember(app);
    const target = await createProject(app, owner.token, team.id, {
      name: "Restricted Target",
      prefix: "RST",
    });
    const targetColumns = await getJson<{ columns: ColumnDto[] }>(
      app,
      `/api/projects/${target.id}/columns`,
      owner.token,
    );
    const targetColumn = targetColumns.columns[0];
    if (!targetColumn) {
      throw new Error("missing target column");
    }

    await updatePreferences(app, member.token, {
      inAppAssignment: true,
      emailAssignment: true,
      inAppComment: true,
      emailComment: true,
    });

    const transferredTask = await createTask(app, owner.token, source.id, {
      title: "Moved before SMTP",
      assignees: [member.id],
    });
    const prefTask = await createTask(app, owner.token, source.id, {
      title: "Flag turned off before SMTP",
      assignees: [member.id],
    });
    const membershipTask = await createTask(app, owner.token, source.id, {
      title: "Membership revoked before SMTP",
      assignees: [member.id],
    });
    await vi.waitFor(() => expect(mailer.sent).toHaveLength(3));
    mailer.sent.length = 0;

    const service = new NotificationService({ db, now: () => clock.current, mailer });

    // Case 1: task transferred to a project the recipient cannot view before SMTP flush
    expect(
      service.notifyTaskAssignment({
        taskId: transferredTask.id,
        actorId: owner.id,
        recipientUserIds: [member.id],
        occurrence: "revoke-transfer",
      }),
    ).toBe(1);
    db.prepare("UPDATE tasks SET project_id = ?, column_id = ? WHERE id = ?").run(
      target.id,
      targetColumn.id,
      transferredTask.id,
    );
    await service.flushPendingEmails();
    await new Promise((resolve) => setImmediate(resolve));

    const transferRow = db
      .prepare("SELECT email_status, email_error FROM notifications WHERE dedupe_key = ?")
      .get(`assignment:${transferredTask.id}:${member.id}:revoke-transfer`) as unknown as {
      email_status: string | null;
      email_error: string | null;
    };
    expect(transferRow.email_status).toBe("skipped");
    expect(transferRow.email_error).toBeNull();
    expect(mailer.sent).toHaveLength(0);

    // Case 2: email flag disabled before SMTP flush
    db.prepare(
      "INSERT INTO comments (id, task_id, author_id, body, mentions, created_at, edited_at) " +
        "VALUES (?, ?, ?, ?, '[]', ?, NULL)",
    ).run(
      "revoke-pref-comment-1",
      prefTask.id,
      owner.id,
      "Before opt-out",
      clock.current.toISOString(),
    );
    expect(
      service.notifyCommentCreated({
        taskId: prefTask.id,
        commentId: "revoke-pref-comment-1",
        authorId: owner.id,
        mentions: [],
        body: "Before opt-out",
      }),
    ).toBe(1);
    db.prepare("UPDATE notification_preferences SET email_comment = 0 WHERE user_id = ?").run(
      member.id,
    );
    await service.flushPendingEmails();
    await new Promise((resolve) => setImmediate(resolve));

    const prefRow = db
      .prepare("SELECT email_status, email_error FROM notifications WHERE dedupe_key = ?")
      .get(`comment:revoke-pref-comment-1:${member.id}`) as unknown as {
      email_status: string | null;
      email_error: string | null;
    };
    expect(prefRow.email_status).toBe("skipped");
    expect(prefRow.email_error).toBeNull();
    expect(mailer.sent).toHaveLength(0);

    // Case 3: workspace membership revoked before SMTP flush
    expect(
      service.notifyTaskAssignment({
        taskId: membershipTask.id,
        actorId: owner.id,
        recipientUserIds: [member.id],
        occurrence: "revoke-membership",
      }),
    ).toBe(1);
    db.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?").run(
      team.id,
      member.id,
    );
    await service.flushPendingEmails();
    await new Promise((resolve) => setImmediate(resolve));

    const memberRow = db
      .prepare("SELECT email_status, email_error FROM notifications WHERE dedupe_key = ?")
      .get(`assignment:${membershipTask.id}:${member.id}:revoke-membership`) as unknown as {
      email_status: string | null;
      email_error: string | null;
    };
    expect(memberRow.email_status).toBe("skipped");
    expect(memberRow.email_error).toBeNull();
    expect(mailer.sent).toHaveLength(0);
  });
});
