import { describe, expect, it } from "vitest";
import {
  NOTE_BODY_MAX_LENGTH,
  NOTE_ID_MAX_LENGTH,
  NOTE_LINK_TARGET_KINDS,
  NOTE_TITLE_MAX_LENGTH,
  NOTE_WIKI_LINK_MAX_LENGTH,
  noteTitleMatchKey,
  parseNoteWikiLinks,
  validateNoteBody,
  validateNoteId,
  validateNoteLinkTargetKind,
  validateNotePinned,
  validateNoteSearch,
  validateNoteTitle,
} from "./notes";

describe("note validators", () => {
  it("validates titles, bodies, pinned, search and link target kinds", () => {
    expect(validateNoteTitle("  Hello  ")).toEqual({ ok: true, value: "Hello" });
    expect(validateNoteTitle("   ").ok).toBe(false);
    expect(validateNoteTitle("a".repeat(NOTE_TITLE_MAX_LENGTH + 1)).ok).toBe(false);
    expect(validateNoteBody("body")).toEqual({ ok: true, value: "body" });
    expect(validateNoteBody(undefined)).toEqual({ ok: true, value: "" });
    expect(validateNoteBody("a".repeat(NOTE_BODY_MAX_LENGTH + 1)).ok).toBe(false);
    expect(validateNoteBody(42).ok).toBe(false);
    expect(validateNotePinned(true)).toEqual({ ok: true, value: true });
    expect(validateNotePinned("yes").ok).toBe(false);
    expect(validateNoteSearch("  term  ")).toEqual({ ok: true, value: "term" });
    expect(validateNoteSearch("   ")).toEqual({ ok: true, value: undefined });
    expect(validateNoteSearch("a".repeat(201)).ok).toBe(false);
    expect(validateNoteLinkTargetKind("note")).toEqual({ ok: true, value: "note" });
    expect(validateNoteLinkTargetKind("task")).toEqual({ ok: true, value: "task" });
    expect(validateNoteLinkTargetKind("project")).toEqual({ ok: true, value: "project" });
    expect(validateNoteLinkTargetKind("bogus").ok).toBe(false);
    expect(validateNoteId("  n1  ")).toEqual({ ok: true, value: "n1" });
    expect(validateNoteId("   ").ok).toBe(false);
    expect(validateNoteId(123).ok).toBe(false);
    expect(validateNoteId("a".repeat(NOTE_ID_MAX_LENGTH + 1)).ok).toBe(false);
    expect([...NOTE_LINK_TARGET_KINDS]).toEqual(["note", "task", "project"]);
  });
});

describe("parseNoteWikiLinks", () => {
  it("extracts note, task and project links with positions and labels", () => {
    const body = "See [[note:n1]] and [[task:t1|Fix bug]] plus [[project:p1]].";
    expect(parseNoteWikiLinks(body)).toEqual([
      { raw: "[[note:n1]]", label: null, position: 4, kind: "note", target: "n1" },
      { raw: "[[task:t1|Fix bug]]", label: "Fix bug", position: 20, kind: "task", target: "t1" },
      { raw: "[[project:p1]]", label: null, position: 45, kind: "project", target: "p1" },
    ]);
  });

  it("normalizes explicit prefixes and human-readable task refs and note titles", () => {
    const body = "[[NOTE: n1 ]] [[kan-42]] [[  Note   Title  ]] [[kan-42]] [[note:n1]]";
    expect(parseNoteWikiLinks(body)).toEqual([
      { raw: "[[NOTE: n1 ]]", label: null, position: 0, kind: "note", target: "n1" },
      { raw: "[[kan-42]]", label: null, position: 14, kind: "task_ref", target: "KAN-42" },
      {
        raw: "[[  Note   Title  ]]",
        label: null,
        position: 25,
        kind: "note_title",
        target: "Note Title",
      },
    ]);
    expect(noteTitleMatchKey("  Note   Title  ")).toBe("note title");
  });

  it("skips unescaped duplicates, malformed links and escaped brackets", () => {
    const body =
      "\\[[note:escaped]] [[note:a]] \\\\[[note:a]] [[not-a-link]] [[note:]] [[   ]] [[task:]]";
    expect(parseNoteWikiLinks(body)).toEqual([
      { raw: "[[note:a]]", label: null, position: 18, kind: "note", target: "a" },
      {
        raw: "[[not-a-link]]",
        label: null,
        position: 42,
        kind: "note_title",
        target: "not-a-link",
      },
      { raw: "[[note:]]", label: null, position: 57, kind: "unresolved", target: "note:" },
      { raw: "[[task:]]", label: null, position: 75, kind: "unresolved", target: "task:" },
    ]);
    expect(parseNoteWikiLinks("")).toEqual([]);
  });

  it("ignores links across newlines and empty labels fall back to null", () => {
    const body = "[[note:a\nb]] [[task:t1|  ]] [[project:p1|Label]]";
    expect(parseNoteWikiLinks(body)).toEqual([
      { raw: "[[task:t1|  ]]", label: null, position: 13, kind: "task", target: "t1" },
      {
        raw: "[[project:p1|Label]]",
        label: "Label",
        position: 28,
        kind: "project",
        target: "p1",
      },
    ]);
  });

  it("ignores oversized targets, empty targets and case-duplicate titles", () => {
    const oversized = `[[${"a".repeat(NOTE_WIKI_LINK_MAX_LENGTH + 1)}]]`;
    const body = `${oversized} [[project:]] [[|Label]] [[Alpha  Note]] [[alpha note]]`;
    expect(parseNoteWikiLinks(body)).toEqual([
      {
        raw: "[[project:]]",
        label: null,
        position: body.indexOf("[[project:]]"),
        kind: "unresolved",
        target: "project:",
      },
      {
        raw: "[[Alpha  Note]]",
        label: null,
        position: body.indexOf("[[Alpha  Note]]"),
        kind: "note_title",
        target: "Alpha Note",
      },
    ]);
  });
});
