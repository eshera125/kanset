import type { ValidationResult } from "./auth";

export const NOTE_TITLE_MAX_LENGTH = 200;
export const NOTE_BODY_MAX_LENGTH = 100_000;
export const NOTE_SEARCH_MAX_LENGTH = 200;
export const NOTE_ID_MAX_LENGTH = 100;
export const NOTE_LIST_DEFAULT_LIMIT = 50;
export const NOTE_LIST_MAX_LIMIT = 100;
export const NOTE_WIKI_LINK_MAX_LENGTH = 200;

export const NOTE_LINK_TARGET_KINDS = ["note", "task", "project"] as const;
export type NoteLinkTargetKind = (typeof NOTE_LINK_TARGET_KINDS)[number];

export interface NoteDto {
  id: string;
  workspaceId: string;
  projectId: string | null;
  title: string;
  body: string;
  pinned: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

export interface NoteListResponse {
  notes: NoteDto[];
  total: number;
  limit: number;
  offset: number;
}

export interface NoteResponse {
  note: NoteDto;
}

export interface CreateNoteRequest {
  title: string;
  body?: string;
  pinned?: boolean;
  projectId?: string | null;
}

export interface UpdateNoteRequest {
  title?: string;
  body?: string;
  pinned?: boolean;
  projectId?: string | null;
}

export interface NoteLinkDto {
  sourceNoteId: string;
  workspaceId: string;
  targetKind: NoteLinkTargetKind;
  targetId: string;
  raw: string;
  label: string | null;
  position: number;
  createdAt: string;
}

export interface NoteLinksResponse {
  links: NoteLinkDto[];
}

export const WIKI_LINK_PARSED_KINDS = [
  "note",
  "task",
  "project",
  "task_ref",
  "note_title",
  "unresolved",
] as const;
export type WikiLinkParsedKind = (typeof WIKI_LINK_PARSED_KINDS)[number];

export interface ParsedNoteWikiLink {
  raw: string;
  label: string | null;
  position: number;
  kind: WikiLinkParsedKind;
  target: string;
}

export function validateNoteTitle(title: unknown): ValidationResult<string> {
  if (typeof title !== "string") {
    return { ok: false, error: "note_title_required" };
  }
  const value = title.trim();
  if (value.length === 0) {
    return { ok: false, error: "note_title_required" };
  }
  if (value.length > NOTE_TITLE_MAX_LENGTH) {
    return { ok: false, error: "note_title_too_long" };
  }
  return { ok: true, value };
}

export function validateNoteBody(body: unknown): ValidationResult<string> {
  if (body === undefined || body === null) {
    return { ok: true, value: "" };
  }
  if (typeof body !== "string") {
    return { ok: false, error: "note_body_invalid" };
  }
  if (body.length > NOTE_BODY_MAX_LENGTH) {
    return { ok: false, error: "note_body_too_long" };
  }
  return { ok: true, value: body };
}

export function validateNotePinned(pinned: unknown): ValidationResult<boolean> {
  if (typeof pinned !== "boolean") {
    return { ok: false, error: "note_pinned_invalid" };
  }
  return { ok: true, value: pinned };
}

export function validateNoteSearch(search: unknown): ValidationResult<string | undefined> {
  if (search === undefined || search === null) {
    return { ok: true, value: undefined };
  }
  if (typeof search !== "string") {
    return { ok: false, error: "note_search_invalid" };
  }
  const value = search.trim();
  if (value.length === 0) {
    return { ok: true, value: undefined };
  }
  if (value.length > NOTE_SEARCH_MAX_LENGTH) {
    return { ok: false, error: "note_search_too_long" };
  }
  return { ok: true, value };
}

export function validateNoteId(value: unknown): ValidationResult<string> {
  if (typeof value !== "string") {
    return { ok: false, error: "note_id_required" };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "note_id_required" };
  }
  if (trimmed.length > NOTE_ID_MAX_LENGTH) {
    return { ok: false, error: "note_id_too_long" };
  }
  return { ok: true, value: trimmed };
}

export function validateNoteLinkTargetKind(kind: unknown): ValidationResult<NoteLinkTargetKind> {
  if (typeof kind === "string" && (NOTE_LINK_TARGET_KINDS as readonly string[]).includes(kind)) {
    return { ok: true, value: kind as NoteLinkTargetKind };
  }
  return { ok: false, error: "note_link_target_kind_invalid" };
}

const WIKI_LINK_PATTERN = /\[\[([^\[\]\n]*)\]\]/g;
const EXPLICIT_TARGET_PATTERN = /^(note|task|project):(.*)$/i;
const TASK_REF_PATTERN = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

const countTrailingBackslashes = (text: string, index: number): number => {
  let count = 0;
  for (let cursor = index - 1; cursor >= 0 && text[cursor] === "\\"; cursor -= 1) {
    count += 1;
  }
  return count;
};

const normalizeNoteTitleKey = (title: string): string =>
  title.trim().replace(/\s+/g, " ").toLowerCase();

export function parseNoteWikiLinks(body: string): ParsedNoteWikiLink[] {
  if (typeof body !== "string" || body.length === 0) {
    return [];
  }
  const parsed: ParsedNoteWikiLink[] = [];
  const seen = new Set<string>();
  WIKI_LINK_PATTERN.lastIndex = 0;
  for (;;) {
    const match = WIKI_LINK_PATTERN.exec(body);
    if (match === null) {
      break;
    }
    const position = match.index;
    if (countTrailingBackslashes(body, position) % 2 === 1) {
      continue;
    }
    const raw = match[0];
    const inner = match[1] ?? "";
    if (inner.trim().length === 0) {
      continue;
    }
    const separator = inner.indexOf("|");
    const targetPart = (separator === -1 ? inner : inner.slice(0, separator)).trim();
    const labelPart = separator === -1 ? "" : inner.slice(separator + 1).trim();
    if (targetPart.length === 0) {
      continue;
    }
    const label = labelPart.length > 0 ? labelPart : null;
    if (targetPart.length > NOTE_WIKI_LINK_MAX_LENGTH) {
      continue;
    }

    let kind: WikiLinkParsedKind;
    let target: string;
    let dedupeKey: string;
    const explicit = EXPLICIT_TARGET_PATTERN.exec(targetPart);
    if (explicit) {
      const prefix = (explicit[1] ?? "").toLowerCase();
      const id = (explicit[2] ?? "").trim();
      if (id.length === 0) {
        kind = "unresolved";
        target = targetPart;
        dedupeKey = `unresolved:${target}`;
      } else if (prefix === "note" || prefix === "task" || prefix === "project") {
        kind = prefix;
        target = id;
        dedupeKey = `${prefix}:${id}`;
      } else {
        kind = "unresolved";
        target = targetPart;
        dedupeKey = `unresolved:${target}`;
      }
    } else if (TASK_REF_PATTERN.test(targetPart)) {
      kind = "task_ref";
      target = targetPart.toUpperCase();
      dedupeKey = `task_ref:${target}`;
    } else {
      kind = "note_title";
      target = targetPart.replace(/\s+/g, " ");
      dedupeKey = `note_title:${normalizeNoteTitleKey(target)}`;
    }
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    parsed.push({ raw, label, position, kind, target });
  }
  return parsed;
}

export const noteTitleMatchKey = normalizeNoteTitleKey;
