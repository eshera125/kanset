import { describe, expect, it } from "vitest";
import {
  parseNoteWikiLinks,
  type NoteDto,
  type NoteLinkDto,
  type ProjectPermissionsDto,
} from "@kanset/shared";
import {
  applyNoteToolbarAction,
  backlinkLabel,
  buildNoteListQuery,
  canActivateInitialNoteFromAsyncResult,
  canActivateNoteFromAsyncResult,
  canEditNote,
  createNoteFocusRequest,
  decideInitialNoteNavigation,
  decideNoteNavigationGuard,
  decideProjectWikiNavigation,
  escapeHtml,
  filterAndSortNotes,
  findNoteIdByTitle,
  findResolvedNoteLink,
  findScopedNoteIdByTitle,
  findTaskIdByHumanId,
  formatBacklinkTarget,
  formatNoteMeta,
  groupBacklinks,
  hasMoreNotes,
  isActiveNoteMutation,
  isNoteDraftDirty,
  isNoteDraftValid,
  isNoteEditorLocked,
  isNoteLinkTasksCacheValid,
  isNoteMutationBlocked,
  matchScopedNoteByTitle,
  mergeNoteLinkTasks,
  mergeNotePages,
  noteDraftFromNote,
  noteExcerpt,
  noteFocusKey,
  noteMatchesSearch,
  notesHaveTaskLinks,
  noteNavigationFromLink,
  projectNotesWritable,
  reconcileNotesAfterSave,
  renderNoteMarkdown,
  replaceNoteIfPresent,
  resolveCreateWorkspaceTransition,
  resolveDraftAfterPin,
  resolveDraftAfterSave,
  resolveEffectiveProjectPermissions,
  resolveNoteTitleSearchScope,
  resolveOpenNoteFromTaskTransition,
  shouldHandleNoteFocus,
  shouldReloadNotesAfterSave,
  sanitizeMarkdownUrl,
  wikiLinkHref,
  wikiLinkLabel,
  NOTE_LINK_TARGET_LABELS,
  type NoteMutationLockInput,
} from "./notes";

const makeNote = (overrides: Partial<NoteDto> & Pick<NoteDto, "id" | "title">): NoteDto => ({
  id: overrides.id,
  workspaceId: overrides.workspaceId ?? "ws-1",
  projectId: overrides.projectId ?? null,
  title: overrides.title,
  body: overrides.body ?? "",
  pinned: overrides.pinned ?? false,
  createdBy: overrides.createdBy ?? "user-1",
  createdAt: overrides.createdAt ?? "2026-12-01T10:00:00.000Z",
  updatedAt: overrides.updatedAt ?? "2026-12-01T10:00:00.000Z",
  archivedAt: overrides.archivedAt ?? null,
});

const makeLink = (overrides: Partial<NoteLinkDto>): NoteLinkDto => ({
  sourceNoteId: overrides.sourceNoteId ?? "note-source",
  workspaceId: overrides.workspaceId ?? "ws-1",
  targetKind: overrides.targetKind ?? "note",
  targetId: overrides.targetId ?? "target-1",
  raw: overrides.raw ?? "[[target-1]]",
  label: overrides.label ?? null,
  position: overrides.position ?? 0,
  createdAt: overrides.createdAt ?? "2026-12-01T10:00:00.000Z",
});

const makePermissions = (
  overrides: Partial<ProjectPermissionsDto> = {},
): ProjectPermissionsDto => ({
  projectId: overrides.projectId ?? "proj-1",
  workspaceId: overrides.workspaceId ?? "ws-1",
  userId: overrides.userId ?? "user-1",
  workspaceRole: overrides.workspaceRole ?? "member",
  workspaceAdmin: overrides.workspaceAdmin ?? false,
  ownOnly: overrides.ownOnly ?? false,
  projectFlags: overrides.projectFlags ?? {
    view_project: true,
    edit_tasks: true,
    manage_board: false,
    manage_fields: false,
    manage_automations: false,
    manage_members: false,
    comment: true,
  },
  taskFlags: overrides.taskFlags ?? {
    assigned: {
      view_project: true,
      edit_tasks: true,
      manage_board: false,
      manage_fields: false,
      manage_automations: false,
      manage_members: false,
      comment: true,
    },
    unassigned: {
      view_project: true,
      edit_tasks: true,
      manage_board: false,
      manage_fields: false,
      manage_automations: false,
      manage_members: false,
      comment: true,
    },
  },
  roles: overrides.roles ?? [],
});

describe("markdown rendering safety", () => {
  it("escapes raw html and script tags", () => {
    const html = renderNoteMarkdown("<script>alert(1)</script>\n<img src=x onerror=alert(1)>");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("escapes html inside inline and fenced code", () => {
    const inlineHtml = renderNoteMarkdown("text `<b>bold</b>` end");
    expect(inlineHtml).toContain("<code>&lt;b&gt;bold&lt;/b&gt;</code>");
    expect(inlineHtml).not.toContain("<b>bold</b>");

    const fencedHtml = renderNoteMarkdown("```html\n<script>alert(1)</script>\n```");
    expect(fencedHtml).toContain('<pre><code class="language-html">');
    expect(fencedHtml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(fencedHtml).not.toContain("<script>");
  });

  it("rejects unsafe markdown link protocols and escapes safe hrefs", () => {
    const unsafe = renderNoteMarkdown("[click](javascript:alert(1))");
    expect(unsafe).not.toContain("href=");
    expect(unsafe).not.toContain("javascript");
    expect(unsafe).toContain("click");

    const dataUrl = renderNoteMarkdown("[x](data:text/html,<script>alert(1)</script>)");
    expect(dataUrl).not.toContain("href=");
    expect(dataUrl).not.toContain("<script>");

    const safe = renderNoteMarkdown('[site](https://example.com/?a=1&b="2")');
    expect(safe).toContain('href="https://example.com/?a=1&amp;b=&quot;2&quot;"');
    expect(safe).toContain('target="_blank"');
    expect(safe).toContain('rel="noopener noreferrer"');
  });

  it("sanitizes markdown urls and escapes html values", () => {
    expect(sanitizeMarkdownUrl("https://example.com")).toBe("https://example.com");
    expect(sanitizeMarkdownUrl("mailto:team@example.com")).toBe("mailto:team@example.com");
    expect(sanitizeMarkdownUrl("/relative/path")).toBe("/relative/path");
    expect(sanitizeMarkdownUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeMarkdownUrl("java\nscript:alert(1)")).toBeNull();
    expect(sanitizeMarkdownUrl("data:text/html,test")).toBeNull();
    expect(sanitizeMarkdownUrl("//evil.example")).toBeNull();
    expect(escapeHtml(`<a href="x">'&</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&lt;/a&gt;",
    );
  });

  it("renders headings, emphasis, lists and paragraphs", () => {
    const html = renderNoteMarkdown(
      "# Заголовок\n\n**жирный** и *курсив*\n\n- один\n- два\n\n1. первый\n2. второй",
    );
    expect(html).toContain("<h1>Заголовок</h1>");
    expect(html).toContain("<strong>жирный</strong>");
    expect(html).toContain("<em>курсив</em>");
    expect(html).toContain("<ul><li>один</li><li>два</li></ul>");
    expect(html).toContain("<ol><li>первый</li><li>второй</li></ol>");
    expect(html).toContain("<p>");
  });
});

describe("wiki links rendering and navigation", () => {
  it("renders explicit note, task and project wiki links with data attributes", () => {
    const html = renderNoteMarkdown(
      "См. [[note:note-1|Моя заметка]], [[task:task-1]] и [[project:proj-1|Проект]].",
    );
    expect(html).toContain('class="note-wiki-link"');
    expect(html).toContain('data-wiki-kind="note"');
    expect(html).toContain('data-wiki-target="note-1"');
    expect(html).toContain(">Моя заметка</a>");
    expect(html).toContain('data-wiki-kind="task"');
    expect(html).toContain('data-wiki-target="task-1"');
    expect(html).toContain('data-wiki-kind="project"');
    expect(html).toContain('data-wiki-target="proj-1"');
    expect(html).toContain(">Проект</a>");
    expect(html).toContain(escapeHtml(wikiLinkHref("note", "note-1")));
  });

  it("resolves cross-project task links from a workspace task dictionary", () => {
    const projectTasks = [{ id: "task-a", humanId: "KAN-1", title: "Задача проекта" }];
    const workspaceTasks = [
      { id: "task-a", humanId: "KAN-1", title: "Старое название" },
      { id: "task-b", humanId: "KAN-2", title: "Задача другого проекта" },
    ];
    const tasks = mergeNoteLinkTasks(projectTasks, workspaceTasks);
    const entities = { tasks, projects: [{ id: "proj-2", name: "Другой проект" }] };
    const html = renderNoteMarkdown("См. [[task:task-b]] и [[KAN-2]].", entities);
    expect(tasks).toHaveLength(2);
    expect(tasks.find((task) => task.id === "task-a")?.title).toBe("Задача проекта");
    expect(html).toContain(">KAN-2 — Задача другого проекта</a>");
    expect(html).not.toContain(">task-b</a>");
    expect(notesHaveTaskLinks([{ body: "Без ссылок" }, { body: "[[task:task-b]]" }])).toBe(true);
    expect(notesHaveTaskLinks([{ body: "[[KAN-2]]" }])).toBe(true);
    expect(notesHaveTaskLinks([{ body: "Без ссылок" }, { body: "[[  KAN_TEST-2  ]]" }])).toBe(true);
    expect(notesHaveTaskLinks([{ body: "[[  task:task-b  ]]" }])).toBe(true);
    expect(notesHaveTaskLinks([{ body: "\\[[KAN-2]]" }])).toBe(false);
    expect(notesHaveTaskLinks([{ body: "[[project:proj-2]]" }])).toBe(false);
  });

  it("invalidates the note link tasks cache when refreshToken changes", () => {
    const scopeKey = "ws-1:workspace";
    expect(isNoteLinkTasksCacheValid(null, { scopeKey, tasks: undefined, refreshToken: 0 })).toBe(
      false,
    );
    expect(
      isNoteLinkTasksCacheValid(
        { scopeKey, tasks: undefined, refreshToken: 0 },
        { scopeKey, tasks: undefined, refreshToken: 0 },
      ),
    ).toBe(true);
    // General notes pass tasks === undefined, so refreshToken must invalidate the cache.
    expect(
      isNoteLinkTasksCacheValid(
        { scopeKey, tasks: undefined, refreshToken: 0 },
        { scopeKey, tasks: undefined, refreshToken: 1 },
      ),
    ).toBe(false);

    const projectTasks = [{ id: "task-a", humanId: "KAN-1", title: "Задача проекта" }];
    const nextProjectTasks = [{ id: "task-a", humanId: "KAN-1", title: "Новое название" }];
    expect(
      isNoteLinkTasksCacheValid(
        { scopeKey: "ws-1:proj-1", tasks: projectTasks, refreshToken: 2 },
        { scopeKey: "ws-1:proj-1", tasks: projectTasks, refreshToken: 2 },
      ),
    ).toBe(true);
    expect(
      isNoteLinkTasksCacheValid(
        { scopeKey: "ws-1:proj-1", tasks: projectTasks, refreshToken: 2 },
        { scopeKey: "ws-1:proj-1", tasks: projectTasks, refreshToken: 3 },
      ),
    ).toBe(false);
    expect(
      isNoteLinkTasksCacheValid(
        { scopeKey: "ws-1:proj-1", tasks: projectTasks, refreshToken: 2 },
        { scopeKey: "ws-1:proj-1", tasks: nextProjectTasks, refreshToken: 2 },
      ),
    ).toBe(false);
    expect(
      isNoteLinkTasksCacheValid(
        { scopeKey: "ws-1:proj-1", tasks: projectTasks, refreshToken: 2 },
        { scopeKey: "ws-1:proj-2", tasks: projectTasks, refreshToken: 2 },
      ),
    ).toBe(false);
  });

  it("renders readable project and task labels from entity dictionaries", () => {
    const entities = {
      projects: [{ id: "proj-1", name: "Офис" }],
      tasks: [{ id: "task-1", humanId: "KAN-1", title: "Сделать отчёт" }],
    };
    const html = renderNoteMarkdown(
      "См. [[project:proj-1]] и [[task:task-1]], а также [[KAN-1]].",
      entities,
    );
    expect(html).toContain(">Проект: Офис</a>");
    expect(html).toContain(">KAN-1 — Сделать отчёт</a>");
    expect(html).not.toContain(">proj-1</a>");
    expect(html).not.toContain(">task-1</a>");
    const fallback = renderNoteMarkdown("[[project:missing]] [[task:missing-task]]");
    expect(fallback).toContain(">missing</a>");
    expect(fallback).toContain(">missing-task</a>");
  });

  it("resolves task_ref and note_title wiki links", () => {
    const html = renderNoteMarkdown("Свяжи [[ABC-123]] и [[Архитектура|описание]].");
    expect(html).toContain('data-wiki-kind="task_ref"');
    expect(html).toContain('data-wiki-target="ABC-123"');
    expect(html).toContain('data-wiki-kind="note_title"');
    expect(html).toContain('data-wiki-target="Архитектура"');
    expect(html).toContain(">описание</a>");
  });

  it("renders duplicate wiki links as separate anchors", () => {
    const html = renderNoteMarkdown("[[task:t-1]] и снова [[task:t-1]]");
    expect(html.match(/class="note-wiki-link"/g)?.length).toBe(2);
  });

  it("does not turn links inside inline code or escaped brackets into wiki links", () => {
    const codeHtml = renderNoteMarkdown("`[[task:t-1]]`");
    expect(codeHtml).toContain("<code>[[task:t-1]]</code>");
    expect(codeHtml).not.toContain("note-wiki-link");

    const escapedHtml = renderNoteMarkdown("\\[[task:t-1]]");
    expect(escapedHtml).not.toContain("note-wiki-link");
    expect(escapedHtml).toContain("[[task:t-1]]");
  });

  it("escapes wiki link targets and labels", () => {
    const html = renderNoteMarkdown("[[note:<img src=x onerror=alert(1)>|<script>x</script>]]");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
  });

  it("builds navigation targets and resolves titles and task refs", () => {
    const links = parseNoteWikiLinks(
      "[[note:n-1|Заметка]] [[task:t-1]] [[project:p-1]] [[ABC-42]] [[Моя заметка]]",
    );
    expect(links.map((link) => noteNavigationFromLink(link))).toEqual([
      { kind: "note", target: "n-1", label: "Заметка", raw: "[[note:n-1|Заметка]]" },
      { kind: "task", target: "t-1", label: "t-1", raw: "[[task:t-1]]" },
      { kind: "project", target: "p-1", label: "p-1", raw: "[[project:p-1]]" },
      { kind: "task_ref", target: "ABC-42", label: "ABC-42", raw: "[[ABC-42]]" },
      { kind: "note_title", target: "Моя заметка", label: "Моя заметка", raw: "[[Моя заметка]]" },
    ]);
    expect(wikiLinkLabel(links[0]!)).toBe("Заметка");
    const titleNote = makeNote({ id: "n-1", title: "  Моя   заметка " });
    expect(findNoteIdByTitle([titleNote], "моя заметка")).toBe("n-1");
    const otherNote = makeNote({ id: "n-1", title: "Другая" });
    expect(findNoteIdByTitle([otherNote], "Моя заметка")).toBeNull();
    const wsSource = makeNote({ id: "ws-src", title: "Обзор", projectId: null });
    const wsTarget = makeNote({ id: "ws-tgt", title: "Спецификация", projectId: null });
    const projTarget = makeNote({ id: "pr-tgt", title: "Спецификация", projectId: "proj-1" });
    const projDup = makeNote({ id: "pr-dup", title: "Спецификация", projectId: "proj-1" });
    expect(
      findScopedNoteIdByTitle([wsSource, wsTarget, projTarget], "спецификация", wsSource),
    ).toBe("ws-tgt");
    expect(findScopedNoteIdByTitle([wsSource, wsTarget], "Обзор", wsSource)).toBeNull();
    expect(
      findScopedNoteIdByTitle([wsSource, projTarget, projDup], "Спецификация", projTarget),
    ).toBe("pr-dup");
    expect(findScopedNoteIdByTitle([projTarget, projDup], "Спецификация", null)).toBeNull();
    const firstTask = { id: "task-uuid", humanId: "ABC-42" };
    const secondTask = { id: "other", humanId: "XYZ-1" };
    expect(findTaskIdByHumanId([firstTask, secondTask], "abc-42")).toBe("task-uuid");
    expect(findTaskIdByHumanId([firstTask], "NOPE-1")).toBeNull();
  });
});

describe("toolbar transforms", () => {
  it("wraps selections for bold, italic and code", () => {
    const bold = applyNoteToolbarAction("hello world", 6, 11, "bold");
    expect(bold).toEqual({
      value: "hello **world**",
      selectionStart: 8,
      selectionEnd: 13,
    });

    const italic = applyNoteToolbarAction("hello world", 0, 5, "italic");
    expect(italic.value).toBe("*hello* world");
    expect(italic.selectionStart).toBe(1);
    expect(italic.selectionEnd).toBe(6);

    const code = applyNoteToolbarAction("run now", 4, 7, "code");
    expect(code.value).toBe("run `now`");
  });

  it("toggles a heading on the selected line", () => {
    const added = applyNoteToolbarAction("Текст", 2, 2, "heading");
    expect(added.value).toBe("## Текст");
    expect(added.selectionStart).toBe(5);
    expect(added.selectionEnd).toBe(5);

    const removed = applyNoteToolbarAction("## Текст", 5, 5, "heading");
    expect(removed.value).toBe("Текст");
    expect(removed.selectionStart).toBe(2);
  });

  it("turns selected lines into a list and back", () => {
    const listed = applyNoteToolbarAction("один\nдва", 0, 8, "list");
    expect(listed.value).toBe("- один\n- два");
    expect(listed.selectionStart).toBe(0);
    expect(listed.selectionEnd).toBe("- один\n- два".length);

    const unlisted = applyNoteToolbarAction("- один\n- два", 0, 12, "list");
    expect(unlisted.value).toBe("один\nдва");
  });

  it("inserts markdown links around selection or placeholder", () => {
    const withSelection = applyNoteToolbarAction("см. docs", 4, 8, "link");
    expect(withSelection.value).toBe("см. [docs](https://)");
    expect(withSelection.selectionStart).toBe(11);
    expect(withSelection.selectionEnd).toBe(19);

    const empty = applyNoteToolbarAction("", 0, 0, "link");
    expect(empty.value).toBe("[текст](https://)");
    expect(empty.selectionStart).toBe(8);
    expect(empty.selectionEnd).toBe(16);
  });

  it("clamps selection offsets to the text length", () => {
    const result = applyNoteToolbarAction("abc", 100, -5, "bold");
    expect(result).toEqual({ value: "**abc**", selectionStart: 2, selectionEnd: 5 });
  });
});

describe("list filtering, excerpts and drafts", () => {
  const notes = [
    makeNote({
      id: "b",
      title: "Заметка B",
      body: "обычная",
      updatedAt: "2026-12-03T10:00:00.000Z",
    }),
    makeNote({
      id: "a",
      title: "Закреплённая A",
      body: "содержит важное слово",
      pinned: true,
      updatedAt: "2026-12-01T10:00:00.000Z",
    }),
    makeNote({
      id: "c",
      title: "Заметка C",
      body: "слово внутри текста",
      updatedAt: "2026-12-04T10:00:00.000Z",
    }),
  ];

  it("sorts pinned notes first then by updated date", () => {
    const sorted = filterAndSortNotes(notes, "");
    expect(sorted.map((note) => note.id)).toEqual(["a", "c", "b"]);
  });

  it("filters by title and body case-insensitively and by pinned", () => {
    const byWord = filterAndSortNotes(notes, "ВАЖНОЕ");
    expect(byWord.map((note) => note.id)).toEqual(["a"]);
    const byWordBody = filterAndSortNotes(notes, "слово");
    expect(byWordBody.map((note) => note.id)).toEqual(["a", "c"]);
    expect(filterAndSortNotes(notes, "слово", true).map((note) => note.id)).toEqual(["a"]);
    expect(filterAndSortNotes(notes, "нет такого")).toEqual([]);
  });

  it("builds plain excerpts from markdown without unsafe content", () => {
    expect(noteExcerpt("# Заголовок\n\n**жирный** [[task:t-1|Задача]] и `код`")).toBe(
      "Заголовок жирный Задача и код",
    );
    expect(noteExcerpt("Связи [[task:task-1]] и [[project:proj-1]]")).toBe("Связи task-1 и proj-1");
    const entities = {
      tasks: [{ id: "task-1", humanId: "KAN-1", title: "Отчёт" }],
      projects: [{ id: "proj-1", name: "Офис" }],
    };
    expect(noteExcerpt("Связи [[task:task-1]] и [[project:proj-1]]", 140, entities)).toBe(
      "Связи KAN-1 — Отчёт и Проект: Офис",
    );
    expect(noteExcerpt("```js\nconst a = 1;\n```\nтекст")).toBe("текст");
    const long = "а".repeat(200);
    const excerpt = noteExcerpt(long, 20);
    expect(excerpt.length).toBeLessThanOrEqual(20);
    expect(excerpt.endsWith("…")).toBe(true);
  });

  it("formats note metadata and tracks dirty/valid drafts", () => {
    const updatedAt = new Date(2026, 11, 1, 10, 5).toISOString();
    const note = makeNote({
      id: "n",
      title: "Заметка",
      body: "текст",
      pinned: false,
      updatedAt,
    });
    const draft = noteDraftFromNote(note);
    expect(formatNoteMeta(note, new Date(2026, 11, 28))).toBe("Обновлена 1 дек 10:05");
    expect(
      formatNoteMeta(
        { updatedAt: new Date(2025, 11, 29, 9, 0).toISOString() },
        new Date(2026, 11, 28),
      ),
    ).toBe("Обновлена 29.12.2025 09:00");
    expect(formatNoteMeta({ updatedAt: "not-a-date" })).toBe("Обновлена not-a-date");
    expect(isNoteDraftDirty(note, draft)).toBe(false);
    expect(isNoteDraftDirty(note, { ...draft, body: "изменено" })).toBe(true);
    expect(isNoteDraftDirty(note, { ...draft, pinned: true })).toBe(true);
    expect(isNoteDraftDirty(null, draft)).toBe(false);
    expect(isNoteDraftValid(draft)).toBe(true);
    expect(isNoteDraftValid({ ...draft, title: "   " })).toBe(false);
    expect(isNoteDraftValid(null)).toBe(false);
  });
});

describe("note permissions and backlinks", () => {
  it("matches server rules for workspace and project notes", () => {
    const workspaceNote = makeNote({ id: "n", title: "Заметка", createdBy: "user-1" });
    expect(canEditNote(workspaceNote, "user-1", "member")).toBe(true);
    expect(canEditNote(workspaceNote, "user-2", "member")).toBe(false);
    expect(canEditNote(workspaceNote, "user-2", "admin")).toBe(true);
    expect(canEditNote(workspaceNote, "user-2", "owner")).toBe(true);
    expect(canEditNote(workspaceNote, "user-1", "guest")).toBe(false);

    const projectNote = makeNote({
      id: "p",
      title: "Проектная",
      projectId: "proj-1",
      createdBy: "user-1",
    });
    const editable = makePermissions();
    const viewerOnly = makePermissions({
      projectFlags: {
        view_project: true,
        edit_tasks: false,
        manage_board: false,
        manage_fields: false,
        manage_automations: false,
        manage_members: false,
        comment: true,
      },
    });
    const ownOnly = makePermissions({ ownOnly: true });
    expect(canEditNote(projectNote, "user-1", "member", editable)).toBe(true);
    expect(canEditNote(projectNote, "user-1", "member", viewerOnly)).toBe(false);
    expect(canEditNote(projectNote, "user-1", "admin", ownOnly)).toBe(false);
    expect(canEditNote(projectNote, "user-1", "guest", editable)).toBe(false);
    expect(
      projectNotesWritable({
        ...editable,
        workspaceRole: "guest",
      }),
    ).toBe(false);
    expect(projectNotesWritable(null)).toBe(false);
    expect(projectNotesWritable(editable)).toBe(true);
    expect(projectNotesWritable(ownOnly)).toBe(false);
  });

  it("groups backlinks by source note and formats labels", () => {
    const links = [
      makeLink({ sourceNoteId: "s1", raw: "[[task:t-1]]", label: null }),
      makeLink({ sourceNoteId: "s1", raw: "[[task:t-2|Задача]]", label: "Задача" }),
      makeLink({ sourceNoteId: "s2", raw: "[[task:t-3]]", targetKind: "task", targetId: "t-3" }),
    ];
    const grouped = groupBacklinks(links);
    expect(grouped.map((group) => group.sourceNoteId)).toEqual(["s1", "s2"]);
    expect(grouped[0]?.links).toHaveLength(2);
    expect(backlinkLabel(links[0]!)).toBe("[[task:t-1]]");
    expect(backlinkLabel(links[1]!)).toBe("Задача");
    expect(formatBacklinkTarget(links[2]!)).toBe("t-3");
    const entities = {
      projects: [{ id: "proj-1", name: "Офис" }],
      tasks: [{ id: "t-3", humanId: "KAN-3", title: "Проверить отчёт" }],
      notes: [{ id: "note-1", title: "Заметка" }],
    };
    expect(formatBacklinkTarget(links[2]!, entities)).toBe("KAN-3 — Проверить отчёт");
    expect(
      formatBacklinkTarget(
        { ...makeLink({ targetKind: "project", targetId: "proj-1" }) },
        entities,
      ),
    ).toBe("Проект: Офис");
    expect(
      formatBacklinkTarget(
        { ...makeLink({ targetKind: "project", targetId: "missing" }) },
        entities,
      ),
    ).toBe("missing");
    expect(
      formatBacklinkTarget(
        makeLink({ targetKind: "note", targetId: "note-1", raw: "[[note:note-1]]" }),
        entities,
      ),
    ).toBe("Заметка: Заметка");
    expect(
      formatBacklinkTarget(
        makeLink({ targetKind: "note", targetId: "missing-note", raw: "[[note:missing-note]]" }),
        entities,
      ),
    ).toBe("missing-note");
    expect(NOTE_LINK_TARGET_LABELS).toEqual({
      note: "заметка",
      task: "задача",
      project: "проект",
    });
  });
});

describe("regression fixes for mutations, resolved links and pagination", () => {
  it("guards save and pin draft updates against note and scope switches", () => {
    const noteA = makeNote({
      id: "note-a",
      title: "Заметка A",
      body: "Обновлённый текст A",
      pinned: true,
    });
    const draftB = { title: "Черновик B", body: "Не терять", pinned: false };

    expect(
      isActiveNoteMutation({
        requestNoteId: "note-a",
        requestScope: "ws-1:workspace",
        activeNoteId: "note-b",
        activeScope: "ws-1:workspace",
      }),
    ).toBe(false);
    expect(
      isActiveNoteMutation({
        requestNoteId: "note-a",
        requestScope: "ws-1:workspace",
        activeNoteId: "note-a",
        activeScope: "ws-2:workspace",
      }),
    ).toBe(false);

    expect(
      resolveDraftAfterSave(draftB, noteA, {
        requestNoteId: "note-a",
        requestScope: "ws-1:workspace",
        activeNoteId: "note-b",
        activeScope: "ws-1:workspace",
      }),
    ).toBe(draftB);
    expect(
      resolveDraftAfterPin(draftB, noteA, {
        requestNoteId: "note-a",
        requestScope: "ws-1:workspace",
        activeNoteId: "note-b",
        activeScope: "ws-1:workspace",
      }),
    ).toBe(draftB);
    expect(
      resolveDraftAfterPin(draftB, noteA, {
        requestNoteId: "note-a",
        requestScope: "ws-1:workspace",
        activeNoteId: "note-a",
        activeScope: "ws-1:proj-1",
      }),
    ).toBe(draftB);

    const draftA = { title: "Локальный заголовок A", body: "Текст A", pinned: false };
    expect(
      resolveDraftAfterSave(draftA, noteA, {
        requestNoteId: "note-a",
        requestScope: "ws-1:workspace",
        activeNoteId: "note-a",
        activeScope: "ws-1:workspace",
      }),
    ).toEqual(noteDraftFromNote(noteA));
    expect(
      resolveDraftAfterPin(draftA, noteA, {
        requestNoteId: "note-a",
        requestScope: "ws-1:workspace",
        activeNoteId: "note-a",
        activeScope: "ws-1:workspace",
      }),
    ).toEqual({
      title: "Локальный заголовок A",
      body: "Текст A",
      pinned: true,
    });
    expect(
      resolveDraftAfterPin(null, noteA, {
        requestNoteId: "note-a",
        requestScope: "ws-1:workspace",
        activeNoteId: "note-a",
        activeScope: "ws-1:workspace",
      }),
    ).toBeNull();

    const list = [
      makeNote({ id: "note-b", title: "B", updatedAt: "2026-12-02T10:00:00.000Z" }),
      makeNote({ id: "note-a", title: "A", updatedAt: "2026-12-01T10:00:00.000Z" }),
    ];
    expect(replaceNoteIfPresent(list, noteA).map((note) => note.id)).toEqual(["note-a", "note-b"]);
    const missing = makeNote({ id: "note-x", title: "X" });
    expect(replaceNoteIfPresent(list, missing).map((note) => note.id)).toEqual([
      "note-b",
      "note-a",
    ]);
  });

  it("resolves workspace task_ref and note_title links through server noteLinks", () => {
    const links: NoteLinkDto[] = [
      makeLink({
        sourceNoteId: "note-ws",
        targetKind: "task",
        targetId: "task-cross-project",
        raw: "[[ABC-123]]",
      }),
      makeLink({
        sourceNoteId: "note-ws",
        targetKind: "note",
        targetId: "note-beyond-100",
        raw: "[[Далёкая   заметка|подпись]]",
        label: "подпись",
      }),
      makeLink({
        sourceNoteId: "note-ws",
        targetKind: "project",
        targetId: "proj-2",
        raw: "[[project:proj-2|Второй проект]]",
        label: "Второй проект",
      }),
    ];

    expect(findResolvedNoteLink(links, "task_ref", "ABC-123", "[[ABC-123]]")?.targetId).toBe(
      "task-cross-project",
    );
    expect(
      findResolvedNoteLink(links, "task_ref", "abc-123", "[[abc-123|другая подпись]]")?.targetId,
    ).toBe("task-cross-project");
    expect(
      findResolvedNoteLink(links, "note_title", "далёкая заметка", "[[далёкая заметка]]")?.targetId,
    ).toBe("note-beyond-100");
    expect(findResolvedNoteLink(links, "project", "proj-2")?.targetId).toBe("proj-2");
    expect(findResolvedNoteLink(links, "task_ref", "NOPE-99", "[[NOPE-99]]")).toBeNull();
    expect(findResolvedNoteLink(links, "unresolved", "foo", "[[foo]]")).toBeNull();
  });

  it("builds server search and pagination queries and detects title ambiguity", () => {
    const initial = buildNoteListQuery({ search: "  архитектура  ", limit: 100, offset: 0 });
    expect(initial.get("q")).toBe("архитектура");
    expect(initial.get("limit")).toBe("100");
    expect(initial.get("offset")).toBeNull();

    const page2 = buildNoteListQuery({ pinned: true, limit: 100, offset: 100 });
    expect(page2.get("q")).toBeNull();
    expect(page2.get("pinned")).toBe("true");
    expect(page2.get("limit")).toBe("100");
    expect(page2.get("offset")).toBe("100");

    expect(hasMoreNotes(100, 150)).toBe(true);
    expect(hasMoreNotes(150, 150)).toBe(false);

    const firstPage = [
      makeNote({
        id: "n-1",
        title: "Первая",
        pinned: true,
        updatedAt: "2026-12-01T10:00:00.000Z",
      }),
      makeNote({ id: "n-2", title: "Вторая", updatedAt: "2026-12-03T10:00:00.000Z" }),
    ];
    const secondPage = [
      makeNote({ id: "n-2", title: "Вторая (новая)", updatedAt: "2026-12-04T10:00:00.000Z" }),
      makeNote({ id: "n-3", title: "Третья", updatedAt: "2026-12-02T10:00:00.000Z" }),
    ];
    const merged = mergeNotePages(firstPage, secondPage);
    expect(merged.map((note) => note.id)).toEqual(["n-1", "n-2", "n-3"]);
    expect(merged[1]?.title).toBe("Вторая (новая)");

    expect(noteMatchesSearch(merged[1]!, "вторая")).toBe(true);
    expect(noteMatchesSearch(merged[1]!, "отсутствует")).toBe(false);
    expect(noteMatchesSearch(merged[1]!, "   ")).toBe(true);

    const wsSource = makeNote({ id: "ws-0", title: "Источник", projectId: null });
    const wsDup1 = makeNote({ id: "ws-1", title: "Отчёт", projectId: null });
    const wsDup2 = makeNote({ id: "ws-2", title: "  отчёт ", projectId: null });
    const projNote = makeNote({ id: "pr-1", title: "Отчёт", projectId: "proj-1" });
    expect(matchScopedNoteByTitle([wsSource, wsDup1, projNote], "отчёт", wsSource)).toEqual({
      status: "found",
      noteId: "ws-1",
    });
    expect(matchScopedNoteByTitle([wsSource, wsDup1, wsDup2, wsDup1], "отчёт", wsSource)).toEqual({
      status: "ambiguous",
    });
    expect(matchScopedNoteByTitle([wsSource, projNote], "отчёт", wsSource)).toEqual({
      status: "not_found",
    });
  });

  it("uses target project permissions when navigating from project A to project B", () => {
    const projectAReadOnly = makePermissions({
      projectId: "proj-a",
      projectFlags: {
        view_project: true,
        edit_tasks: false,
        manage_board: false,
        manage_fields: false,
        manage_automations: false,
        manage_members: false,
        comment: true,
      },
    });
    const projectBWritable = makePermissions({ projectId: "proj-b" });
    const noteInProjectB = makeNote({
      id: "note-b",
      title: "Заметка B",
      projectId: "proj-b",
      createdBy: "user-2",
    });

    const effective = resolveEffectiveProjectPermissions(
      "proj-b",
      projectAReadOnly,
      projectBWritable,
    );
    expect(effective).toBe(projectBWritable);
    expect(canEditNote(noteInProjectB, "user-1", "member", effective)).toBe(true);

    // While project B permissions are not loaded yet, do not fall back to project A permissions.
    expect(resolveEffectiveProjectPermissions("proj-b", projectAReadOnly, null)).toBeNull();
    expect(
      resolveEffectiveProjectPermissions("proj-b", projectAReadOnly, projectAReadOnly),
    ).toBeNull();
    expect(resolveEffectiveProjectPermissions("proj-a", projectAReadOnly, projectBWritable)).toBe(
      projectAReadOnly,
    );
    expect(resolveEffectiveProjectPermissions(null, projectAReadOnly, projectBWritable)).toBeNull();
  });

  it("guards delayed open and create responses against draft edits and navigation", () => {
    const baseGuard = {
      requestScope: "ws-1:proj-1",
      activeScope: "ws-1:proj-1",
      requestNoteId: "note-a",
      activeNoteId: "note-a",
      requestDraftVersion: 2,
      activeDraftVersion: 2,
      requestSequence: 4,
      activeSequence: 4,
      requestOpenSeq: 7,
      activeOpenSeq: 7,
    };
    expect(canActivateNoteFromAsyncResult(baseGuard)).toBe(true);
    expect(canActivateNoteFromAsyncResult({ ...baseGuard, activeDraftVersion: 3 })).toBe(false);
    expect(canActivateNoteFromAsyncResult({ ...baseGuard, activeNoteId: "note-b" })).toBe(false);
    expect(canActivateNoteFromAsyncResult({ ...baseGuard, activeSequence: 5 })).toBe(false);
    expect(canActivateNoteFromAsyncResult({ ...baseGuard, activeOpenSeq: 8 })).toBe(false);
    expect(canActivateNoteFromAsyncResult({ ...baseGuard, activeScope: "ws-1:workspace" })).toBe(
      false,
    );
  });

  it("reconciles saved notes and requests reload when search is active", () => {
    const alpha = makeNote({
      id: "n-1",
      title: "Альфа план",
      body: "первая версия",
      updatedAt: "2026-12-01T10:00:00.000Z",
    });
    const other = makeNote({
      id: "n-2",
      title: "Альфа задачи",
      body: "остаётся",
      updatedAt: "2026-12-02T10:00:00.000Z",
    });
    const renamed = makeNote({
      id: "n-1",
      title: "Бета план",
      body: "без совпадений",
      updatedAt: "2026-12-03T10:00:00.000Z",
    });

    expect(shouldReloadNotesAfterSave("")).toBe(false);
    expect(shouldReloadNotesAfterSave("   ")).toBe(false);
    expect(shouldReloadNotesAfterSave("альфа")).toBe(true);

    expect(reconcileNotesAfterSave([alpha, other], renamed, "альфа").map((n) => n.id)).toEqual([
      "n-2",
    ]);
    expect(reconcileNotesAfterSave([alpha, other], renamed, "").map((n) => n.id)).toEqual([
      "n-1",
      "n-2",
    ]);
  });

  it("protects dirty drafts on initialNoteFocus navigation and async resolution", () => {
    expect(
      decideInitialNoteNavigation({
        targetNoteId: "note-a",
        activeNoteId: "note-a",
        isDirty: true,
      }),
    ).toBe("already_active");
    expect(
      decideInitialNoteNavigation({
        targetNoteId: "note-b",
        activeNoteId: "note-a",
        isDirty: false,
      }),
    ).toBe("activate");
    expect(
      decideInitialNoteNavigation({
        targetNoteId: "note-b",
        activeNoteId: "note-a",
        isDirty: true,
      }),
    ).toBe("confirm_required");
    expect(
      decideInitialNoteNavigation({
        targetNoteId: "note-b",
        activeNoteId: "note-a",
        isDirty: true,
        confirmedDiscard: false,
      }),
    ).toBe("blocked_dirty");
    expect(
      decideInitialNoteNavigation({
        targetNoteId: "note-b",
        activeNoteId: "note-a",
        isDirty: true,
        confirmedDiscard: true,
      }),
    ).toBe("activate");

    const baseAsync = {
      requestScope: "ws-1:workspace",
      activeScope: "ws-1:workspace",
      requestNoteId: "note-a",
      activeNoteId: "note-a",
      requestDraftVersion: 1,
      activeDraftVersion: 1,
      requestSequence: 2,
      activeSequence: 2,
      requestOpenSeq: 3,
      activeOpenSeq: 3,
      draftDirtyAtRequest: false,
      draftDirtyNow: false,
      discardConfirmed: false,
    };
    expect(canActivateInitialNoteFromAsyncResult(baseAsync)).toBe(true);
    // Draft was already dirty before the request started and user did not confirm discard.
    expect(
      canActivateInitialNoteFromAsyncResult({
        ...baseAsync,
        draftDirtyAtRequest: true,
        draftDirtyNow: true,
        discardConfirmed: false,
      }),
    ).toBe(false);
    // Draft became dirty while the request was in flight.
    expect(
      canActivateInitialNoteFromAsyncResult({
        ...baseAsync,
        draftDirtyNow: true,
        discardConfirmed: false,
      }),
    ).toBe(false);
    // User confirmed discard before the request and did not edit afterwards.
    expect(
      canActivateInitialNoteFromAsyncResult({
        ...baseAsync,
        draftDirtyAtRequest: true,
        draftDirtyNow: true,
        discardConfirmed: true,
      }),
    ).toBe(true);
    // User confirmed discard, then started editing again before the response returned.
    expect(
      canActivateInitialNoteFromAsyncResult({
        ...baseAsync,
        draftDirtyAtRequest: true,
        draftDirtyNow: true,
        discardConfirmed: true,
        activeDraftVersion: 2,
      }),
    ).toBe(false);
  });

  it("uses monotonic nonce tokens for repeated navigation to the same note", () => {
    const first = createNoteFocusRequest("note-1", 0);
    expect(first).toEqual({ id: "note-1", nonce: 1 });
    expect(shouldHandleNoteFocus(first, null)).toBe(true);
    const firstKey = noteFocusKey(first);
    expect(firstKey).toBe("note-1:1");
    expect(shouldHandleNoteFocus(first, firstKey)).toBe(false);

    // After manual selection resets focus to null, navigating to the same note uses a new nonce.
    expect(shouldHandleNoteFocus(null, firstKey)).toBe(false);
    const repeated = createNoteFocusRequest("note-1", first.nonce);
    expect(repeated).toEqual({ id: "note-1", nonce: 2 });
    expect(shouldHandleNoteFocus(repeated, firstKey)).toBe(true);
    expect(noteFocusKey(repeated)).toBe("note-1:2");
  });

  it("resolves title wiki-links in the opened note scope across projects", () => {
    const projectANote = makeNote({ id: "n-a", title: "Общая тема", projectId: "proj-a" });
    const projectBSource = makeNote({ id: "n-b1", title: "План", projectId: "proj-b" });
    const projectBTarget = makeNote({ id: "n-b2", title: "Общая тема", projectId: "proj-b" });
    const workspaceNote = makeNote({ id: "n-ws", title: "Общая тема", projectId: null });

    // Same scope with complete unfiltered list can resolve locally.
    expect(
      resolveNoteTitleSearchScope({
        scopeProjectId: "proj-a",
        sourceNote: projectANote,
        hasMore: false,
        activeSearch: "",
      }),
    ).toEqual({ targetProjectId: "proj-a", useLocalList: true });

    // Opened note from project B while browsing project A must search remotely in project B.
    expect(
      resolveNoteTitleSearchScope({
        scopeProjectId: "proj-a",
        sourceNote: projectBSource,
        hasMore: false,
        activeSearch: "",
      }),
    ).toEqual({ targetProjectId: "proj-b", useLocalList: false });

    // Opened workspace note while browsing project A must search remotely in workspace (null).
    expect(
      resolveNoteTitleSearchScope({
        scopeProjectId: "proj-a",
        sourceNote: workspaceNote,
        hasMore: false,
        activeSearch: "",
      }),
    ).toEqual({ targetProjectId: null, useLocalList: false });

    // Opened project B note while browsing workspace notes must search remotely in project B.
    expect(
      resolveNoteTitleSearchScope({
        scopeProjectId: null,
        sourceNote: projectBSource,
        hasMore: false,
        activeSearch: "",
      }),
    ).toEqual({ targetProjectId: "proj-b", useLocalList: false });

    // Paginated or filtered list in the same scope must also search remotely.
    expect(
      resolveNoteTitleSearchScope({
        scopeProjectId: "proj-a",
        sourceNote: projectANote,
        hasMore: true,
        activeSearch: "",
      }),
    ).toEqual({ targetProjectId: "proj-a", useLocalList: false });
    expect(
      resolveNoteTitleSearchScope({
        scopeProjectId: "proj-a",
        sourceNote: projectANote,
        hasMore: false,
        activeSearch: "тема",
      }),
    ).toEqual({ targetProjectId: "proj-a", useLocalList: false });

    // Matching in project B candidates resolves project B's note, not project A's.
    expect(matchScopedNoteByTitle([projectANote], "Общая тема", projectBSource)).toEqual({
      status: "not_found",
    });
    expect(
      matchScopedNoteByTitle(
        [projectANote, projectBSource, projectBTarget],
        "Общая тема",
        projectBSource,
      ),
    ).toEqual({ status: "found", noteId: "n-b2" });
  });

  it("guards leaving dirty project notes before changing navMode via task backlink", () => {
    const confirmCalls: string[] = [];

    // Dirty project note -> opening a note from TaskPanel switches editor host and must confirm.
    const blocked = resolveOpenNoteFromTaskTransition({
      workspaceKind: "team",
      navMode: "project",
      noteId: "note-target",
      lastNonce: 3,
      isDirty: true,
      activeNoteId: "note-project",
      confirmDiscard: (message) => {
        confirmCalls.push(message);
        return false;
      },
    });
    expect(blocked).toEqual({ kind: "blocked" });
    expect(confirmCalls).toHaveLength(1);

    // Even when targetNoteId matches activeNoteId, leaving navMode="project" unmounts the editor.
    const confirmedCrossHost = resolveOpenNoteFromTaskTransition({
      workspaceKind: "team",
      navMode: "project",
      noteId: "note-project",
      lastNonce: 3,
      isDirty: true,
      activeNoteId: "note-project",
      confirmDiscard: (message) => {
        confirmCalls.push(message);
        return true;
      },
    });
    expect(confirmedCrossHost).toEqual({
      kind: "navigate",
      focus: { id: "note-project", nonce: 4, discardConfirmed: true },
    });
    expect(confirmCalls).toHaveLength(2);

    // Staying in navMode="notes" and clicking the already open dirty note keeps the draft.
    const sameNote = resolveOpenNoteFromTaskTransition({
      workspaceKind: "team",
      navMode: "notes",
      noteId: "note-open",
      lastNonce: 4,
      isDirty: true,
      activeNoteId: "note-open",
      confirmDiscard: () => {
        throw new Error("should not prompt for the active note in the same editor");
      },
    });
    expect(sameNote).toEqual({ kind: "stay_close_task" });

    // Confirmed cross-note transition in navMode="notes" avoids a second prompt in NotesPanel.
    const confirmedSameHost = resolveOpenNoteFromTaskTransition({
      workspaceKind: "team",
      navMode: "notes",
      noteId: "note-other",
      lastNonce: 4,
      isDirty: true,
      activeNoteId: "note-open",
      confirmDiscard: () => true,
    });
    expect(confirmedSameHost).toEqual({
      kind: "navigate",
      focus: { id: "note-other", nonce: 5, discardConfirmed: true },
    });
    if (confirmedSameHost.kind === "navigate") {
      expect(
        decideInitialNoteNavigation({
          targetNoteId: confirmedSameHost.focus.id,
          activeNoteId: "note-open",
          isDirty: true,
          confirmedDiscard: confirmedSameHost.focus.discardConfirmed ? true : undefined,
        }),
      ).toBe("activate");
    }

    // Missing workspace ignores note navigation; personal and team navigation omit discardConfirmed when clean.
    expect(
      resolveOpenNoteFromTaskTransition({
        workspaceKind: null,
        navMode: "project",
        noteId: "note-1",
        lastNonce: 0,
        isDirty: true,
        activeNoteId: null,
        confirmDiscard: () => true,
      }),
    ).toEqual({ kind: "ignore" });
    expect(
      resolveOpenNoteFromTaskTransition({
        workspaceKind: "personal",
        navMode: "project",
        noteId: "note-1",
        lastNonce: 0,
        isDirty: false,
        activeNoteId: "note-0",
        confirmDiscard: () => {
          throw new Error("should not prompt when clean");
        },
      }),
    ).toEqual({ kind: "navigate", focus: { id: "note-1", nonce: 1 } });
    expect(
      resolveOpenNoteFromTaskTransition({
        workspaceKind: "team",
        navMode: "project",
        noteId: "note-1",
        lastNonce: 0,
        isDirty: false,
        activeNoteId: "note-0",
        confirmDiscard: () => {
          throw new Error("should not prompt when clean");
        },
      }),
    ).toEqual({ kind: "navigate", focus: { id: "note-1", nonce: 1 } });
  });

  it("guards host switches and project wiki-link navigation when draft is dirty", () => {
    expect(decideNoteNavigationGuard({ isDirty: false, switchesEditorHost: true })).toBe("proceed");
    expect(decideNoteNavigationGuard({ isDirty: true, switchesEditorHost: true })).toBe(
      "confirm_required",
    );
    expect(
      decideNoteNavigationGuard({
        isDirty: true,
        switchesEditorHost: true,
        confirmedDiscard: false,
      }),
    ).toBe("blocked_dirty");
    expect(
      decideNoteNavigationGuard({
        isDirty: true,
        switchesEditorHost: true,
        confirmedDiscard: true,
      }),
    ).toBe("proceed");
    expect(decideNoteNavigationGuard({ isDirty: true, switchesEditorHost: false })).toBe("stay");

    expect(
      decideProjectWikiNavigation({
        scopeProjectId: "proj-a",
        targetProjectId: "proj-a",
        isDirty: true,
      }),
    ).toBe("same_project");
    expect(
      decideProjectWikiNavigation({
        scopeProjectId: "proj-a",
        targetProjectId: "proj-b",
        isDirty: false,
      }),
    ).toBe("navigate");
    expect(
      decideProjectWikiNavigation({
        scopeProjectId: "proj-a",
        targetProjectId: "proj-b",
        isDirty: true,
      }),
    ).toBe("confirm_required");
    expect(
      decideProjectWikiNavigation({
        scopeProjectId: "proj-a",
        targetProjectId: "proj-b",
        isDirty: true,
        confirmedDiscard: false,
      }),
    ).toBe("blocked_dirty");
    expect(
      decideProjectWikiNavigation({
        scopeProjectId: "proj-a",
        targetProjectId: "proj-b",
        isDirty: true,
        confirmedDiscard: true,
      }),
    ).toBe("navigate");
    expect(
      decideProjectWikiNavigation({
        scopeProjectId: null,
        targetProjectId: "proj-a",
        isDirty: true,
      }),
    ).toBe("confirm_required");
  });
});

describe("phase 2.7b workspace switch and delete lock regressions", () => {
  it("blocks workspace creation when a dirty note draft is kept", () => {
    expect(
      resolveCreateWorkspaceTransition({
        isDirty: false,
        confirmDiscard: () => {
          throw new Error("should not prompt when clean");
        },
      }),
    ).toBe("create");

    const prompts: string[] = [];
    expect(
      resolveCreateWorkspaceTransition({
        isDirty: true,
        confirmDiscard: (message) => {
          prompts.push(message);
          return false;
        },
      }),
    ).toBe("blocked");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("несохранённые");

    expect(
      resolveCreateWorkspaceTransition({
        isDirty: true,
        confirmDiscard: () => true,
      }),
    ).toBe("create");
  });

  it("locks editor, save and delete while a note is being deleted and releases them", () => {
    const idle: NoteMutationLockInput = {
      savingSelected: false,
      pinSavingSelected: false,
      deleting: false,
      inFlight: null,
    };
    expect(isNoteEditorLocked(idle)).toBe(false);
    expect(isNoteMutationBlocked("save", idle)).toBe(false);
    expect(isNoteMutationBlocked("delete", idle)).toBe(false);

    const deleting: NoteMutationLockInput = {
      ...idle,
      deleting: true,
      inFlight: "delete",
    };
    expect(isNoteEditorLocked(deleting)).toBe(true);
    expect(isNoteMutationBlocked("save", deleting)).toBe(true);
    expect(isNoteMutationBlocked("pin", deleting)).toBe(true);
    expect(isNoteMutationBlocked("delete", deleting)).toBe(true);

    expect(isNoteMutationBlocked("delete", { ...idle, savingSelected: true })).toBe(true);
    expect(isNoteMutationBlocked("delete", { ...idle, pinSavingSelected: true })).toBe(true);
    expect(isNoteMutationBlocked("delete", { ...idle, inFlight: "save" })).toBe(true);
    expect(isNoteMutationBlocked("save", { ...idle, inFlight: "pin" })).toBe(true);

    // Once DELETE settles (success or error), the released lock allows editing and saving again.
    expect(isNoteEditorLocked(idle)).toBe(false);
    expect(isNoteMutationBlocked("save", idle)).toBe(false);
    expect(isNoteMutationBlocked("delete", idle)).toBe(false);
  });
});
