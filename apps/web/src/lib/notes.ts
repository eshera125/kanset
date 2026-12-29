import {
  NOTE_LIST_MAX_LIMIT,
  noteTitleMatchKey,
  parseNoteWikiLinks,
  type NoteDto,
  type NoteLinkDto,
  type NoteLinkTargetKind,
  type ParsedNoteWikiLink,
  type ProjectDto,
  type ProjectPermissionsDto,
  type TaskDto,
  type WikiLinkParsedKind,
  type WorkspaceRole,
} from "@kanset/shared";
import { formatDueDate } from "./format";

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character);

const URL_SCHEME_PATTERN = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const SAFE_URL_SCHEMES = new Set(["http", "https", "mailto"]);

export const sanitizeMarkdownUrl = (url: string): string | null => {
  const trimmed = url.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const normalized = trimmed.replace(/[\u0000-\u001f\u007f\s]+/g, "");
  const schemeMatch = URL_SCHEME_PATTERN.exec(normalized);
  if (schemeMatch) {
    const scheme = (schemeMatch[1] ?? "").toLowerCase();
    return SAFE_URL_SCHEMES.has(scheme) ? trimmed : null;
  }
  if (normalized.startsWith("//")) {
    return null;
  }
  return trimmed;
};

export const wikiLinkLabel = (link: ParsedNoteWikiLink): string => link.label ?? link.target;

export interface NoteNavigationTarget {
  readonly kind: WikiLinkParsedKind;
  readonly target: string;
  readonly label: string;
  readonly raw: string;
}

export const noteNavigationFromLink = (link: ParsedNoteWikiLink): NoteNavigationTarget => ({
  kind: link.kind,
  target: link.target,
  label: wikiLinkLabel(link),
  raw: link.raw,
});

export const wikiLinkHref = (
  kind: WikiLinkParsedKind | NoteLinkTargetKind,
  target: string,
): string => `#kanset-wiki:${encodeURIComponent(kind)}:${encodeURIComponent(target)}`;

export interface NoteLinkEntities {
  readonly projects?: readonly Pick<ProjectDto, "id" | "name">[];
  readonly tasks?: readonly Pick<TaskDto, "id" | "humanId" | "title">[];
  readonly notes?: readonly Pick<NoteDto, "id" | "title">[];
}

const findProjectName = (target: string, entities: NoteLinkEntities): string | null =>
  entities.projects?.find((project) => project.id === target)?.name ?? null;

const findTaskById = (
  target: string,
  entities: NoteLinkEntities,
): Pick<TaskDto, "id" | "humanId" | "title"> | null =>
  entities.tasks?.find((task) => task.id === target) ?? null;

const findTaskByHumanId = (
  target: string,
  entities: NoteLinkEntities,
): Pick<TaskDto, "id" | "humanId" | "title"> | null => {
  const needle = target.trim().toUpperCase();
  return entities.tasks?.find((task) => task.humanId.trim().toUpperCase() === needle) ?? null;
};

const formatTaskLinkLabel = (task: Pick<TaskDto, "humanId" | "title">): string =>
  `${task.humanId} — ${task.title}`;

export const resolveWikiLinkLabel = (
  link: ParsedNoteWikiLink,
  entities: NoteLinkEntities = {},
): string => {
  const hasExplicitLabel = link.label !== null && link.raw.includes("|");
  if (hasExplicitLabel && link.label !== null) {
    return link.label;
  }
  if (link.kind === "project") {
    const name = findProjectName(link.target, entities);
    if (name) {
      return `Проект: ${name}`;
    }
  }
  if (link.kind === "task") {
    const task = findTaskById(link.target, entities);
    if (task) {
      return formatTaskLinkLabel(task);
    }
  }
  if (link.kind === "task_ref") {
    const task = findTaskByHumanId(link.target, entities);
    if (task) {
      return formatTaskLinkLabel(task);
    }
  }
  if (link.kind === "note") {
    const note = entities.notes?.find((item) => item.id === link.target);
    if (note) {
      return `Заметка: ${note.title}`;
    }
  }
  return wikiLinkLabel(link);
};

const renderWikiLinkHtml = (link: ParsedNoteWikiLink, entities: NoteLinkEntities): string => {
  const label = escapeHtml(resolveWikiLinkLabel(link, entities));
  return (
    `<a class="note-wiki-link" href="${escapeHtml(wikiLinkHref(link.kind, link.target))}"` +
    ` data-wiki-kind="${escapeHtml(link.kind)}"` +
    ` data-wiki-target="${escapeHtml(link.target)}"` +
    ` data-wiki-raw="${escapeHtml(link.raw)}">${label}</a>`
  );
};

type WikiLinkLookup = ReadonlyMap<number, ParsedNoteWikiLink>;

const renderInline = (
  text: string,
  absoluteStart: number,
  wikiLinks: WikiLinkLookup,
  entities: NoteLinkEntities,
): string => {
  let html = "";
  let index = 0;
  while (index < text.length) {
    const character = text[index] ?? "";
    if (character === "\\") {
      const next = text[index + 1];
      if (next !== undefined) {
        html += escapeHtml(next);
        index += 2;
        continue;
      }
      html += "\\";
      index += 1;
      continue;
    }
    if (character === "`") {
      const end = text.indexOf("`", index + 1);
      if (end !== -1) {
        html += `<code>${escapeHtml(text.slice(index + 1, end))}</code>`;
        index = end + 1;
        continue;
      }
      html += "`";
      index += 1;
      continue;
    }
    if (character === "[" && text[index + 1] === "[") {
      const end = text.indexOf("]]", index + 2);
      if (end !== -1) {
        const raw = text.slice(index, end + 2);
        const link = wikiLinks.get(absoluteStart + index) ?? parseNoteWikiLinks(raw)[0] ?? null;
        if (link) {
          html += renderWikiLinkHtml(link, entities);
          index = end + 2;
          continue;
        }
      }
      html += "[[";
      index += 2;
      continue;
    }
    if (character === "[") {
      const labelEnd = text.indexOf("]", index + 1);
      if (labelEnd !== -1 && text[labelEnd + 1] === "(") {
        const urlEnd = text.indexOf(")", labelEnd + 2);
        if (urlEnd !== -1) {
          const label = text.slice(index + 1, labelEnd);
          const rawUrl = text.slice(labelEnd + 2, urlEnd);
          const safeUrl = sanitizeMarkdownUrl(rawUrl);
          if (safeUrl !== null) {
            html +=
              `<a class="note-md-link" href="${escapeHtml(safeUrl)}"` +
              ` target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
          } else {
            html += escapeHtml(label);
          }
          index = urlEnd + 1;
          continue;
        }
      }
      html += "[";
      index += 1;
      continue;
    }
    if (character === "*") {
      const double = text[index + 1] === "*";
      const token = double ? "**" : "*";
      const contentStart = index + token.length;
      const end = text.indexOf(token, contentStart);
      if (end !== -1 && end > contentStart) {
        const inner = text.slice(contentStart, end);
        const rendered = renderInline(inner, absoluteStart + contentStart, wikiLinks, entities);
        html += double ? `<strong>${rendered}</strong>` : `<em>${rendered}</em>`;
        index = end + token.length;
        continue;
      }
      html += token;
      index += token.length;
      continue;
    }
    if (character === "_" && text[index + 1] !== "_") {
      const end = text.indexOf("_", index + 1);
      const beforeIsWord = /[A-Za-z0-9]/.test(text[index - 1] ?? "");
      const afterIsWord = end === -1 ? false : /[A-Za-z0-9]/.test(text[end + 1] ?? "");
      if (end > index + 1 && !beforeIsWord && !afterIsWord) {
        const inner = text.slice(index + 1, end);
        html += `<em>${renderInline(inner, absoluteStart + index + 1, wikiLinks, entities)}</em>`;
        index = end + 1;
        continue;
      }
    }
    html += escapeHtml(character);
    index += 1;
  }
  return html;
};

interface MarkdownLine {
  readonly text: string;
  readonly start: number;
}

const splitMarkdownLines = (markdown: string): MarkdownLine[] => {
  const lines: MarkdownLine[] = [];
  let start = 0;
  for (let index = 0; index <= markdown.length; index += 1) {
    if (index === markdown.length || markdown[index] === "\n") {
      const end = index > start && markdown[index - 1] === "\r" ? index - 1 : index;
      lines.push({ text: markdown.slice(start, end), start });
      start = index + 1;
    }
  }
  return lines;
};

const FENCE_PATTERN = /^ {0,3}```([A-Za-z0-9_+-]*)\s*$/;
const FENCE_CLOSE_PATTERN = /^ {0,3}```\s*$/;
const HEADING_PATTERN = /^(#{1,6})[ \t]+(.*)$/;
const UNORDERED_LIST_PATTERN = /^\s*[-*+]\s+(.*)$/;
const ORDERED_LIST_PATTERN = /^\s*\d+[.)]\s+(.*)$/;

const isBlockStart = (line: string): boolean =>
  FENCE_PATTERN.test(line) ||
  HEADING_PATTERN.test(line) ||
  UNORDERED_LIST_PATTERN.test(line) ||
  ORDERED_LIST_PATTERN.test(line);

export const renderNoteMarkdown = (markdown: string, entities: NoteLinkEntities = {}): string => {
  if (typeof markdown !== "string" || markdown.length === 0) {
    return "";
  }
  const wikiLinks = new Map<number, ParsedNoteWikiLink>();
  for (const link of parseNoteWikiLinks(markdown)) {
    wikiLinks.set(link.position, link);
  }
  const lines = splitMarkdownLines(markdown);
  const html: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line) {
      break;
    }
    const text = line.text;
    if (text.trim().length === 0) {
      index += 1;
      continue;
    }

    const fence = FENCE_PATTERN.exec(text);
    if (fence) {
      const language = fence[1] ?? "";
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length) {
        const current = lines[index];
        if (!current) {
          break;
        }
        if (FENCE_CLOSE_PATTERN.test(current.text)) {
          index += 1;
          break;
        }
        codeLines.push(current.text);
        index += 1;
      }
      const className = language.length > 0 ? ` class="language-${escapeHtml(language)}"` : "";
      html.push(`<pre><code${className}>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    const heading = HEADING_PATTERN.exec(text);
    if (heading) {
      const hashes = heading[1] ?? "#";
      const content = heading[2] ?? "";
      const level = hashes.length;
      const contentStart = line.start + (text.length - content.length);
      html.push(
        `<h${level}>${renderInline(content, contentStart, wikiLinks, entities)}</h${level}>`,
      );
      index += 1;
      continue;
    }

    if (UNORDERED_LIST_PATTERN.test(text) || ORDERED_LIST_PATTERN.test(text)) {
      const ordered = ORDERED_LIST_PATTERN.test(text);
      const items: string[] = [];
      while (index < lines.length) {
        const current = lines[index];
        if (!current) {
          break;
        }
        const pattern = ordered ? ORDERED_LIST_PATTERN : UNORDERED_LIST_PATTERN;
        const match = pattern.exec(current.text);
        if (!match) {
          break;
        }
        const content = match[1] ?? "";
        const contentStart = current.start + (current.text.length - content.length);
        items.push(`<li>${renderInline(content, contentStart, wikiLinks, entities)}</li>`);
        index += 1;
      }
      const tag = ordered ? "ol" : "ul";
      html.push(`<${tag}>${items.join("")}</${tag}>`);
      continue;
    }

    const paragraphLines: string[] = [];
    while (index < lines.length) {
      const current = lines[index];
      if (!current) {
        break;
      }
      if (current.text.trim().length === 0 || isBlockStart(current.text)) {
        break;
      }
      paragraphLines.push(renderInline(current.text, current.start, wikiLinks, entities));
      index += 1;
    }
    if (paragraphLines.length > 0) {
      html.push(`<p>${paragraphLines.join("<br />")}</p>`);
    } else {
      html.push(`<p>${renderInline(text, line.start, wikiLinks, entities)}</p>`);
      index += 1;
    }
  }
  return html.join("\n");
};

export type NoteToolbarAction = "bold" | "italic" | "heading" | "list" | "link" | "code";

export interface NoteToolbarActionDefinition {
  readonly action: NoteToolbarAction;
  readonly label: string;
  readonly title: string;
}

export const NOTE_TOOLBAR_ACTIONS: readonly NoteToolbarActionDefinition[] = [
  { action: "bold", label: "Жирный", title: "Обернуть выделение жирным" },
  { action: "italic", label: "Курсив", title: "Обернуть выделение курсивом" },
  { action: "heading", label: "Заголовок", title: "Сделать строку заголовком" },
  { action: "list", label: "Список", title: "Преобразовать строки в список" },
  { action: "link", label: "Ссылка", title: "Вставить markdown-ссылку" },
  { action: "code", label: "Код", title: "Обернуть выделение в код" },
];

export interface NoteSelectionEdit {
  readonly value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

const clampOffset = (value: string, offset: number): number => {
  if (!Number.isFinite(offset)) {
    return 0;
  }
  return Math.min(Math.max(Math.trunc(offset), 0), value.length);
};

const wrapSelection = (
  value: string,
  start: number,
  end: number,
  before: string,
  after: string,
): NoteSelectionEdit => {
  const selected = value.slice(start, end);
  const nextValue = value.slice(0, start) + before + selected + after + value.slice(end);
  return {
    value: nextValue,
    selectionStart: start + before.length,
    selectionEnd: start + before.length + selected.length,
  };
};

const lineStartAt = (value: string, offset: number): number => {
  if (offset <= 0) {
    return 0;
  }
  const newline = value.lastIndexOf("\n", offset - 1);
  return newline === -1 ? 0 : newline + 1;
};

const lineEndAt = (value: string, offset: number): number => {
  const newline = value.indexOf("\n", offset);
  return newline === -1 ? value.length : newline;
};

const transformHeading = (value: string, start: number, end: number): NoteSelectionEdit => {
  const lineStart = lineStartAt(value, start);
  const lineEnd = lineEndAt(value, lineStart);
  const line = value.slice(lineStart, lineEnd);
  const headingMatch = /^(#{1,6})[ \t]+/.exec(line);
  if (headingMatch) {
    const removed = headingMatch[0].length;
    const nextValue = value.slice(0, lineStart) + line.slice(removed) + value.slice(lineEnd);
    const nextStart = Math.max(lineStart, start - Math.min(removed, start - lineStart));
    const nextEnd = Math.max(nextStart, end - Math.min(removed, end - lineStart));
    return { value: nextValue, selectionStart: nextStart, selectionEnd: nextEnd };
  }
  const prefix = "## ";
  const nextValue = value.slice(0, lineStart) + prefix + value.slice(lineStart);
  return {
    value: nextValue,
    selectionStart: start + prefix.length,
    selectionEnd: end + prefix.length,
  };
};

const LIST_PREFIX_PATTERN = /^(\s*)-\s+/;

const transformList = (value: string, start: number, end: number): NoteSelectionEdit => {
  const blockStart = lineStartAt(value, start);
  const blockEnd = end > start ? lineEndAt(value, end - 1) : lineEndAt(value, blockStart);
  const block = value.slice(blockStart, blockEnd);
  const lines = block.split("\n");
  const nonEmpty = lines.filter((line) => line.trim().length > 0);
  const allListed = nonEmpty.length > 0 && nonEmpty.every((line) => LIST_PREFIX_PATTERN.test(line));
  const nextLines = lines.map((line) => {
    if (line.trim().length === 0) {
      return line;
    }
    if (allListed) {
      return line.replace(LIST_PREFIX_PATTERN, "$1");
    }
    if (LIST_PREFIX_PATTERN.test(line)) {
      return line;
    }
    return `- ${line}`;
  });
  const nextBlock = nextLines.join("\n");
  const nextValue = value.slice(0, blockStart) + nextBlock + value.slice(blockEnd);
  return {
    value: nextValue,
    selectionStart: blockStart,
    selectionEnd: blockStart + nextBlock.length,
  };
};

const transformLink = (value: string, start: number, end: number): NoteSelectionEdit => {
  const selected = value.slice(start, end);
  const label = selected.length > 0 ? selected : "текст";
  const url = "https://";
  const inserted = `[${label}](${url})`;
  const nextValue = value.slice(0, start) + inserted + value.slice(end);
  const urlStart = start + label.length + 3;
  return {
    value: nextValue,
    selectionStart: urlStart,
    selectionEnd: urlStart + url.length,
  };
};

export const applyNoteToolbarAction = (
  value: string,
  selectionStart: number,
  selectionEnd: number,
  action: NoteToolbarAction,
): NoteSelectionEdit => {
  const rawStart = clampOffset(value, selectionStart);
  const rawEnd = clampOffset(value, selectionEnd);
  const start = Math.min(rawStart, rawEnd);
  const end = Math.max(rawStart, rawEnd);
  switch (action) {
    case "bold":
      return wrapSelection(value, start, end, "**", "**");
    case "italic":
      return wrapSelection(value, start, end, "*", "*");
    case "code":
      return wrapSelection(value, start, end, "`", "`");
    case "heading":
      return transformHeading(value, start, end);
    case "list":
      return transformList(value, start, end);
    case "link":
      return transformLink(value, start, end);
    default:
      return { value, selectionStart: start, selectionEnd: end };
  }
};

export interface NoteDraft {
  readonly title: string;
  readonly body: string;
  readonly pinned: boolean;
}

export const noteDraftFromNote = (note: Pick<NoteDto, "title" | "body" | "pinned">): NoteDraft => ({
  title: note.title,
  body: note.body,
  pinned: note.pinned,
});

export const isNoteDraftDirty = (
  note: Pick<NoteDto, "title" | "body" | "pinned"> | null,
  draft: NoteDraft | null,
): boolean => {
  if (!note || !draft) {
    return false;
  }
  return note.title !== draft.title || note.body !== draft.body || note.pinned !== draft.pinned;
};

export const isNoteDraftValid = (draft: NoteDraft | null): boolean =>
  draft !== null && draft.title.trim().length > 0;

export interface NoteMutationTarget {
  readonly requestNoteId: string;
  readonly requestScope: string;
  readonly activeNoteId: string | null;
  readonly activeScope: string;
}

export const isActiveNoteMutation = (target: NoteMutationTarget): boolean =>
  target.activeScope === target.requestScope && target.activeNoteId === target.requestNoteId;

export const resolveDraftAfterSave = (
  currentDraft: NoteDraft | null,
  updated: NoteDto,
  target: NoteMutationTarget,
): NoteDraft | null => {
  if (!isActiveNoteMutation(target) || target.activeNoteId !== updated.id) {
    return currentDraft;
  }
  return noteDraftFromNote(updated);
};

export const resolveDraftAfterPin = (
  currentDraft: NoteDraft | null,
  updated: NoteDto,
  target: NoteMutationTarget,
): NoteDraft | null => {
  if (!isActiveNoteMutation(target) || target.activeNoteId !== updated.id || !currentDraft) {
    return currentDraft;
  }
  return { ...currentDraft, pinned: updated.pinned };
};

export type NoteMutationKind = "save" | "pin" | "delete";

export interface NoteMutationLockInput {
  readonly savingSelected: boolean;
  readonly pinSavingSelected: boolean;
  readonly deleting: boolean;
  readonly inFlight?: NoteMutationKind | null;
}

export const isNoteEditorLocked = (input: NoteMutationLockInput): boolean =>
  input.savingSelected || input.deleting;

export const isNoteMutationBlocked = (
  action: NoteMutationKind,
  input: NoteMutationLockInput,
): boolean => {
  if ((input.inFlight ?? null) !== null || input.deleting) {
    return true;
  }
  if (action === "delete") {
    return input.savingSelected || input.pinSavingSelected;
  }
  if (action === "save") {
    return input.savingSelected;
  }
  return input.savingSelected || input.pinSavingSelected;
};

export interface NoteFocusRequest {
  readonly id: string;
  readonly nonce: number;
  readonly discardConfirmed?: boolean;
}

export const createNoteFocusRequest = (
  noteId: string,
  lastNonce: number,
  discardConfirmed = false,
): NoteFocusRequest => ({
  id: noteId,
  nonce: lastNonce + 1,
  ...(discardConfirmed ? { discardConfirmed: true } : {}),
});

export const noteFocusKey = (focus: NoteFocusRequest | null | undefined): string | null =>
  focus ? `${focus.id}:${focus.nonce}` : null;

export const shouldHandleNoteFocus = (
  focus: NoteFocusRequest | null | undefined,
  handledKey: string | null,
): boolean => {
  const key = noteFocusKey(focus);
  return key !== null && key !== handledKey;
};

export interface InitialNoteNavigationInput {
  readonly targetNoteId: string;
  readonly activeNoteId: string | null;
  readonly isDirty: boolean;
  readonly confirmedDiscard?: boolean;
}

export type InitialNoteNavigationDecision =
  "already_active" | "activate" | "confirm_required" | "blocked_dirty";

export const decideInitialNoteNavigation = ({
  targetNoteId,
  activeNoteId,
  isDirty,
  confirmedDiscard,
}: InitialNoteNavigationInput): InitialNoteNavigationDecision => {
  if (activeNoteId !== null && activeNoteId === targetNoteId) {
    return "already_active";
  }
  if (!isDirty) {
    return "activate";
  }
  if (confirmedDiscard === undefined) {
    return "confirm_required";
  }
  return confirmedDiscard ? "activate" : "blocked_dirty";
};

export type NoteNavigationGuardDecision = "proceed" | "stay" | "confirm_required" | "blocked_dirty";

export interface NoteNavigationGuardInput {
  readonly isDirty: boolean;
  readonly switchesEditorHost: boolean;
  readonly activeNoteId?: string | null;
  readonly targetNoteId?: string | null;
  readonly confirmedDiscard?: boolean;
}

export const decideNoteNavigationGuard = ({
  isDirty,
  switchesEditorHost,
  activeNoteId = null,
  targetNoteId = null,
  confirmedDiscard,
}: NoteNavigationGuardInput): NoteNavigationGuardDecision => {
  if (
    !switchesEditorHost &&
    targetNoteId !== null &&
    activeNoteId !== null &&
    targetNoteId === activeNoteId
  ) {
    return "stay";
  }
  if (!isDirty) {
    return "proceed";
  }
  if (!switchesEditorHost && targetNoteId === null) {
    return "stay";
  }
  if (confirmedDiscard === true) {
    return "proceed";
  }
  if (confirmedDiscard === false) {
    return "blocked_dirty";
  }
  return "confirm_required";
};

export type OpenNoteFromTaskAction =
  | { readonly kind: "ignore" }
  | { readonly kind: "stay_close_task" }
  | { readonly kind: "navigate"; readonly focus: NoteFocusRequest }
  | { readonly kind: "blocked" };

export interface OpenNoteFromTaskInput {
  readonly workspaceKind: "team" | "personal" | null;
  readonly navMode: "project" | "my-tasks" | "notes" | "places" | "calendar";
  readonly noteId: string;
  readonly lastNonce: number;
  readonly isDirty: boolean;
  readonly activeNoteId: string | null;
  readonly confirmDiscard: (message: string) => boolean;
}

export const resolveOpenNoteFromTaskTransition = ({
  workspaceKind,
  navMode,
  noteId,
  lastNonce,
  isDirty,
  activeNoteId,
  confirmDiscard,
}: OpenNoteFromTaskInput): OpenNoteFromTaskAction => {
  if (workspaceKind === null) {
    return { kind: "ignore" };
  }
  const switchesEditorHost = navMode !== "notes";
  const initialDecision = decideNoteNavigationGuard({
    isDirty,
    switchesEditorHost,
    activeNoteId,
    targetNoteId: noteId,
  });
  if (initialDecision === "stay") {
    return { kind: "stay_close_task" };
  }
  let discardConfirmed = false;
  if (initialDecision === "confirm_required") {
    const confirmed = confirmDiscard("Есть несохранённые изменения. Перейти к заметке?");
    const afterConfirm = decideNoteNavigationGuard({
      isDirty,
      switchesEditorHost,
      activeNoteId,
      targetNoteId: noteId,
      confirmedDiscard: confirmed,
    });
    if (afterConfirm === "blocked_dirty") {
      return { kind: "blocked" };
    }
    discardConfirmed = true;
  }
  return {
    kind: "navigate",
    focus: createNoteFocusRequest(noteId, lastNonce, discardConfirmed),
  };
};

export type ProjectWikiNavigationDecision =
  "same_project" | "navigate" | "confirm_required" | "blocked_dirty";

export const decideProjectWikiNavigation = ({
  scopeProjectId,
  targetProjectId,
  isDirty,
  confirmedDiscard,
}: {
  readonly scopeProjectId: string | null;
  readonly targetProjectId: string;
  readonly isDirty: boolean;
  readonly confirmedDiscard?: boolean;
}): ProjectWikiNavigationDecision => {
  if (scopeProjectId !== null && scopeProjectId === targetProjectId) {
    return "same_project";
  }
  const decision = decideNoteNavigationGuard({
    isDirty,
    switchesEditorHost: true,
    confirmedDiscard,
  });
  if (decision === "proceed") {
    return "navigate";
  }
  return decision === "stay" ? "same_project" : decision;
};

export type CreateWorkspaceTransition = "create" | "blocked";

export interface CreateWorkspaceTransitionInput {
  readonly isDirty: boolean;
  readonly confirmDiscard: (message: string) => boolean;
}

export const resolveCreateWorkspaceTransition = ({
  isDirty,
  confirmDiscard,
}: CreateWorkspaceTransitionInput): CreateWorkspaceTransition => {
  const decision = decideNoteNavigationGuard({
    isDirty,
    switchesEditorHost: true,
  });
  if (decision === "proceed") {
    return "create";
  }
  if (decision === "confirm_required") {
    return confirmDiscard("Есть несохранённые изменения. Создать пространство?")
      ? "create"
      : "blocked";
  }
  return "blocked";
};

export interface NoteActivationGuard {
  readonly requestScope: string;
  readonly activeScope: string;
  readonly requestNoteId: string | null;
  readonly activeNoteId: string | null;
  readonly requestDraftVersion: number;
  readonly activeDraftVersion: number;
  readonly requestSequence: number;
  readonly activeSequence: number;
  readonly requestOpenSeq?: number;
  readonly activeOpenSeq?: number;
}

export const canActivateNoteFromAsyncResult = (guard: NoteActivationGuard): boolean =>
  guard.activeScope === guard.requestScope &&
  guard.activeNoteId === guard.requestNoteId &&
  guard.activeDraftVersion === guard.requestDraftVersion &&
  guard.activeSequence === guard.requestSequence &&
  (guard.requestOpenSeq === undefined || guard.activeOpenSeq === guard.requestOpenSeq);

export interface InitialNoteAsyncGuard extends NoteActivationGuard {
  readonly draftDirtyAtRequest: boolean;
  readonly draftDirtyNow: boolean;
  readonly discardConfirmed: boolean;
}

export const canActivateInitialNoteFromAsyncResult = (guard: InitialNoteAsyncGuard): boolean => {
  if (!canActivateNoteFromAsyncResult(guard)) {
    return false;
  }
  if ((guard.draftDirtyAtRequest || guard.draftDirtyNow) && !guard.discardConfirmed) {
    return false;
  }
  return true;
};

export interface NoteTitleResolutionStrategy {
  readonly targetProjectId: string | null;
  readonly useLocalList: boolean;
}

export const resolveNoteTitleSearchScope = ({
  scopeProjectId,
  sourceNote,
  hasMore,
  activeSearch,
}: {
  readonly scopeProjectId: string | null;
  readonly sourceNote: Pick<NoteDto, "projectId"> | null;
  readonly hasMore: boolean;
  readonly activeSearch: string;
}): NoteTitleResolutionStrategy => {
  const targetProjectId = sourceNote ? sourceNote.projectId : scopeProjectId;
  return {
    targetProjectId,
    useLocalList:
      targetProjectId === scopeProjectId && !hasMore && activeSearch.trim().length === 0,
  };
};

export const replaceNoteIfPresent = (notes: readonly NoteDto[], updated: NoteDto): NoteDto[] => {
  if (!notes.some((note) => note.id === updated.id)) {
    return [...notes];
  }
  return filterAndSortNotes(
    notes.map((note) => (note.id === updated.id ? updated : note)),
    "",
  );
};

export const shouldReloadNotesAfterSave = (activeSearch: string): boolean =>
  activeSearch.trim().length > 0;

export const reconcileNotesAfterSave = (
  notes: readonly NoteDto[],
  updated: NoteDto,
  activeSearch: string,
): NoteDto[] => {
  if (shouldReloadNotesAfterSave(activeSearch) && !noteMatchesSearch(updated, activeSearch)) {
    return notes.filter((note) => note.id !== updated.id);
  }
  return replaceNoteIfPresent(notes, updated);
};

export const NOTE_SEARCH_DEBOUNCE_MS = 250;

export interface NoteListQueryOptions {
  readonly search?: string;
  readonly pinned?: boolean;
  readonly limit?: number;
  readonly offset?: number;
}

export const buildNoteListQuery = ({
  search,
  pinned,
  limit = NOTE_LIST_MAX_LIMIT,
  offset = 0,
}: NoteListQueryOptions = {}): URLSearchParams => {
  const query = new URLSearchParams();
  const trimmedSearch = search?.trim() ?? "";
  if (trimmedSearch.length > 0) {
    query.set("q", trimmedSearch);
  }
  if (pinned !== undefined) {
    query.set("pinned", pinned ? "true" : "false");
  }
  query.set("limit", String(limit));
  if (offset > 0) {
    query.set("offset", String(offset));
  }
  return query;
};

export const mergeNotePages = (
  existing: readonly NoteDto[],
  incoming: readonly NoteDto[],
): NoteDto[] => {
  const byId = new Map<string, NoteDto>();
  for (const note of existing) {
    byId.set(note.id, note);
  }
  for (const note of incoming) {
    byId.set(note.id, note);
  }
  return filterAndSortNotes([...byId.values()], "");
};

export const hasMoreNotes = (nextOffset: number, total: number): boolean => nextOffset < total;

export const noteMatchesSearch = (
  note: Pick<NoteDto, "title" | "body">,
  search: string,
): boolean => {
  const needle = search.trim().toLowerCase();
  if (needle.length === 0) {
    return true;
  }
  return note.title.toLowerCase().includes(needle) || note.body.toLowerCase().includes(needle);
};

const noteTimestamp = (value: string): number => {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
};

export const filterAndSortNotes = (
  notes: readonly NoteDto[],
  query: string,
  pinnedOnly = false,
): NoteDto[] => {
  const needle = query.trim().toLowerCase();
  const filtered = notes.filter((note) => {
    if (pinnedOnly && !note.pinned) {
      return false;
    }
    if (needle.length === 0) {
      return true;
    }
    return note.title.toLowerCase().includes(needle) || note.body.toLowerCase().includes(needle);
  });
  return [...filtered].sort((left, right) => {
    if (left.pinned !== right.pinned) {
      return left.pinned ? -1 : 1;
    }
    const updatedDifference = noteTimestamp(right.updatedAt) - noteTimestamp(left.updatedAt);
    if (updatedDifference !== 0) {
      return updatedDifference;
    }
    const updatedCompare = right.updatedAt.localeCompare(left.updatedAt);
    if (updatedCompare !== 0) {
      return updatedCompare;
    }
    return left.id.localeCompare(right.id);
  });
};

export const noteExcerpt = (
  body: string,
  maxLength = 140,
  entities: NoteLinkEntities = {},
): string => {
  const plain = body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[\[[^\[\]\n]+\]\]/g, (raw) => {
      const link = parseNoteWikiLinks(raw)[0];
      return link ? resolveWikiLinkLabel(link, entities) : "";
    })
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_#>~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= maxLength) {
    return plain;
  }
  return `${plain.slice(0, maxLength - 1).trimEnd()}…`;
};

const padDatePart = (value: number): string => String(value).padStart(2, "0");

export const formatNoteMeta = (
  note: Pick<NoteDto, "updatedAt">,
  now: Date = new Date(),
): string => {
  const updatedAt = new Date(note.updatedAt);
  if (Number.isNaN(updatedAt.getTime())) {
    return `Обновлена ${note.updatedAt}`;
  }
  const year = updatedAt.getFullYear();
  const month = padDatePart(updatedAt.getMonth() + 1);
  const day = padDatePart(updatedAt.getDate());
  const dueDate = `${year}-${month}-${day}`;
  const dueTime = `${padDatePart(updatedAt.getHours())}:${padDatePart(updatedAt.getMinutes())}`;
  return `Обновлена ${formatDueDate(dueDate, dueTime, now)}`;
};

export const projectNotesWritable = (permissions: ProjectPermissionsDto | null): boolean => {
  if (!permissions || permissions.ownOnly || permissions.workspaceRole === "guest") {
    return false;
  }
  return permissions.projectFlags.edit_tasks || permissions.projectFlags.manage_board;
};

export const resolveEffectiveProjectPermissions = (
  selectedProjectId: string | null,
  projectPermissions: ProjectPermissionsDto | null,
  selectedProjectPermissions: ProjectPermissionsDto | null,
): ProjectPermissionsDto | null => {
  if (!selectedProjectId) {
    return null;
  }
  if (projectPermissions && projectPermissions.projectId === selectedProjectId) {
    return projectPermissions;
  }
  if (selectedProjectPermissions && selectedProjectPermissions.projectId === selectedProjectId) {
    return selectedProjectPermissions;
  }
  return null;
};

export const canEditNote = (
  note: Pick<NoteDto, "projectId" | "createdBy">,
  userId: string,
  workspaceRole: WorkspaceRole | null,
  projectPermissions?: ProjectPermissionsDto | null,
): boolean => {
  if (workspaceRole === "guest") {
    return false;
  }
  if (note.projectId === null) {
    return note.createdBy === userId || workspaceRole === "owner" || workspaceRole === "admin";
  }
  return (
    projectPermissions != null &&
    projectPermissions.projectId === note.projectId &&
    projectNotesWritable(projectPermissions)
  );
};

export const findNoteIdByTitle = (
  notes: readonly Pick<NoteDto, "id" | "title">[],
  title: string,
): string | null => {
  const key = noteTitleMatchKey(title);
  const match = notes.find((note) => noteTitleMatchKey(note.title) === key);
  return match?.id ?? null;
};

export type NoteTitleMatchResult =
  | { readonly status: "found"; readonly noteId: string }
  | { readonly status: "ambiguous" }
  | { readonly status: "not_found" };

export const matchScopedNoteByTitle = (
  notes: readonly Pick<NoteDto, "id" | "title" | "projectId">[],
  title: string,
  sourceNote: Pick<NoteDto, "id" | "projectId"> | null,
): NoteTitleMatchResult => {
  const key = noteTitleMatchKey(title);
  const seen = new Set<string>();
  const matches: string[] = [];
  for (const note of notes) {
    if (seen.has(note.id)) {
      continue;
    }
    if (sourceNote && (note.id === sourceNote.id || note.projectId !== sourceNote.projectId)) {
      continue;
    }
    if (noteTitleMatchKey(note.title) === key) {
      seen.add(note.id);
      matches.push(note.id);
    }
  }
  if (matches.length === 1 && matches[0]) {
    return { status: "found", noteId: matches[0] };
  }
  if (matches.length > 1) {
    return { status: "ambiguous" };
  }
  return { status: "not_found" };
};

export const findScopedNoteIdByTitle = (
  notes: readonly Pick<NoteDto, "id" | "title" | "projectId">[],
  title: string,
  sourceNote: Pick<NoteDto, "id" | "projectId"> | null,
): string | null => {
  const result = matchScopedNoteByTitle(notes, title, sourceNote);
  return result.status === "found" ? result.noteId : null;
};

export const findResolvedNoteLink = (
  noteLinks: readonly NoteLinkDto[],
  kind: WikiLinkParsedKind,
  target: string,
  raw?: string,
): NoteLinkDto | null => {
  const expectedTargetKind: NoteLinkTargetKind | null =
    kind === "task" || kind === "task_ref"
      ? "task"
      : kind === "note" || kind === "note_title"
        ? "note"
        : kind === "project"
          ? "project"
          : null;
  if (!expectedTargetKind) {
    return null;
  }
  if (raw) {
    const exact = noteLinks.find(
      (link) => link.targetKind === expectedTargetKind && link.raw === raw,
    );
    if (exact) {
      return exact;
    }
  }
  if (kind === "note" || kind === "task" || kind === "project") {
    const byId = noteLinks.find(
      (link) => link.targetKind === expectedTargetKind && link.targetId === target,
    );
    if (byId) {
      return byId;
    }
  }
  for (const link of noteLinks) {
    if (link.targetKind !== expectedTargetKind) {
      continue;
    }
    const parsed = parseNoteWikiLinks(link.raw)[0];
    if (!parsed || parsed.kind !== kind) {
      continue;
    }
    if (kind === "note_title") {
      if (noteTitleMatchKey(parsed.target) === noteTitleMatchKey(target)) {
        return link;
      }
    } else if (kind === "task_ref") {
      if (parsed.target.toUpperCase() === target.trim().toUpperCase()) {
        return link;
      }
    } else if (parsed.target === target) {
      return link;
    }
  }
  return null;
};

export const findTaskIdByHumanId = (
  tasks: readonly Pick<TaskDto, "id" | "humanId">[],
  reference: string,
): string | null => {
  const needle = reference.trim().toUpperCase();
  const match = tasks.find((task) => task.humanId.trim().toUpperCase() === needle);
  return match?.id ?? null;
};

export const NOTE_LINK_TARGET_LABELS: Record<NoteLinkTargetKind, string> = {
  note: "заметка",
  task: "задача",
  project: "проект",
};

export const backlinkLabel = (link: NoteLinkDto): string => link.label ?? link.raw;

export const mergeNoteLinkTasks = <T extends Pick<TaskDto, "id" | "humanId" | "title">>(
  projectTasks: readonly T[] | undefined,
  workspaceTasks: readonly T[],
): T[] => {
  const merged = new Map<string, T>();
  for (const task of workspaceTasks) {
    merged.set(task.id, task);
  }
  for (const task of projectTasks ?? []) {
    merged.set(task.id, task);
  }
  return [...merged.values()];
};

export const notesHaveTaskLinks = (notes: readonly Pick<NoteDto, "body">[]): boolean =>
  notes.some((note) =>
    parseNoteWikiLinks(note.body).some((link) => link.kind === "task" || link.kind === "task_ref"),
  );

export interface NoteLinkTasksCacheKey {
  readonly scopeKey: string;
  readonly tasks: readonly Pick<TaskDto, "id" | "humanId" | "title">[] | undefined;
  readonly refreshToken: number;
}

export const isNoteLinkTasksCacheValid = (
  cached: NoteLinkTasksCacheKey | null,
  current: NoteLinkTasksCacheKey,
): boolean =>
  cached !== null &&
  cached.scopeKey === current.scopeKey &&
  cached.tasks === current.tasks &&
  cached.refreshToken === current.refreshToken;

export const formatBacklinkTarget = (
  link: NoteLinkDto,
  entities: NoteLinkEntities = {},
): string => {
  if (link.targetKind === "project") {
    const name = findProjectName(link.targetId, entities);
    return name ? `Проект: ${name}` : link.targetId;
  }
  if (link.targetKind === "task") {
    const task = findTaskById(link.targetId, entities);
    return task ? formatTaskLinkLabel(task) : link.targetId;
  }
  const note = entities.notes?.find((item) => item.id === link.targetId);
  return note ? `Заметка: ${note.title}` : link.targetId;
};

export interface NoteBacklinkGroup {
  readonly sourceNoteId: string;
  readonly links: NoteLinkDto[];
}

export const groupBacklinks = (links: readonly NoteLinkDto[]): NoteBacklinkGroup[] => {
  const groups = new Map<string, NoteLinkDto[]>();
  for (const link of links) {
    const existing = groups.get(link.sourceNoteId);
    if (existing) {
      existing.push(link);
    } else {
      groups.set(link.sourceNoteId, [link]);
    }
  }
  return [...groups.entries()].map(([sourceNoteId, groupedLinks]) => ({
    sourceNoteId,
    links: groupedLinks,
  }));
};
