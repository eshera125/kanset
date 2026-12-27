import { describe, expect, it } from "vitest";
import {
  AUTOMATION_DELAY_MAX_DAYS,
  AUTOMATION_FIELD_VALUES_MAX,
  AUTOMATION_ID_LIST_MAX,
  AUTOMATION_RULE_KINDS,
  AUTOMATION_RUN_STATUSES,
  DEFAULT_BOARD_AUTOMATION_SETTINGS,
  ON_CREATE_ASSIGNEE_MODES,
  validateAutomationId,
  validateBoardAutomationSettingsInput,
  validateOnCreateAssigneeMode,
  validateOnDropRuleInput,
  validateOnDropRulePatch,
  validateTransferRuleInput,
  validateTransferRulePatch,
} from "./automations";

describe("automation shared validators", () => {
  it("exposes defaults and enum constants", () => {
    expect(DEFAULT_BOARD_AUTOMATION_SETTINGS).toEqual({
      autoMoveOnComplete: true,
      autoCompleteOnDropToDone: false,
      autoArchiveCompleted: false,
      autoArchiveDelayDays: 0,
      onCreateDefaultFieldIds: [],
      onCreateRequiredFieldIds: [],
      onCreateAssigneeMode: "none",
      onCreateAssigneeUserId: null,
    });
    expect(ON_CREATE_ASSIGNEE_MODES).toEqual(["none", "author", "specific"]);
    expect(AUTOMATION_RULE_KINDS).toEqual(["board_settings", "transfer_rule", "on_drop_rule"]);
    expect(AUTOMATION_RUN_STATUSES).toEqual(["applied", "skipped", "failed"]);
    expect(validateAutomationId("  rule-1  ")).toEqual({ ok: true, value: "rule-1" });
    expect(validateAutomationId("").ok).toBe(false);
    expect(validateAutomationId("x".repeat(101)).ok).toBe(false);
    expect(validateOnCreateAssigneeMode("author").ok).toBe(true);
    expect(validateOnCreateAssigneeMode("someone").ok).toBe(false);
  });

  it("validates board automation settings input and limits", () => {
    expect(
      validateBoardAutomationSettingsInput({
        autoMoveOnComplete: false,
        autoCompleteOnDropToDone: true,
        autoArchiveCompleted: true,
        autoArchiveDelayDays: 7,
        onCreateDefaultFieldIds: [" f1 "],
        onCreateRequiredFieldIds: ["f2"],
        onCreateAssigneeMode: "specific",
        onCreateAssigneeUserId: " u1 ",
      }),
    ).toEqual({
      ok: true,
      value: {
        autoMoveOnComplete: false,
        autoCompleteOnDropToDone: true,
        autoArchiveCompleted: true,
        autoArchiveDelayDays: 7,
        onCreateDefaultFieldIds: ["f1"],
        onCreateRequiredFieldIds: ["f2"],
        onCreateAssigneeMode: "specific",
        onCreateAssigneeUserId: "u1",
      },
    });
    expect(validateBoardAutomationSettingsInput({})).toEqual({ ok: true, value: {} });
    expect(validateBoardAutomationSettingsInput({ onCreateAssigneeUserId: null })).toEqual({
      ok: true,
      value: { onCreateAssigneeUserId: null },
    });

    expect(validateBoardAutomationSettingsInput([]).ok).toBe(false);
    expect(validateBoardAutomationSettingsInput({ autoMoveOnComplete: 1 }).ok).toBe(false);
    expect(validateBoardAutomationSettingsInput({ autoArchiveDelayDays: -1 }).ok).toBe(false);
    expect(validateBoardAutomationSettingsInput({ autoArchiveDelayDays: 1.5 }).ok).toBe(false);
    expect(
      validateBoardAutomationSettingsInput({
        autoArchiveDelayDays: AUTOMATION_DELAY_MAX_DAYS + 1,
      }).ok,
    ).toBe(false);
    expect(validateBoardAutomationSettingsInput({ onCreateAssigneeMode: "bad" }).ok).toBe(false);
    expect(validateBoardAutomationSettingsInput({ onCreateAssigneeUserId: "" }).ok).toBe(false);
    expect(validateBoardAutomationSettingsInput({ onCreateDefaultFieldIds: ["f1", "f1"] }).ok).toBe(
      false,
    );
    expect(
      validateBoardAutomationSettingsInput({
        onCreateRequiredFieldIds: Array.from(
          { length: AUTOMATION_ID_LIST_MAX + 1 },
          (_, index) => `f${index}`,
        ),
      }).ok,
    ).toBe(false);
    expect(validateBoardAutomationSettingsInput({ watchers: [] }).ok).toBe(false);
    expect(validateBoardAutomationSettingsInput({ extra: true }).ok).toBe(false);
  });

  it("validates transfer rules and patches", () => {
    expect(
      validateTransferRuleInput({
        sourceColumnIds: [" c1 ", "c2"],
        targetProjectId: " p2 ",
        targetColumnId: "c3",
        addAssigneeIds: ["u1"],
        removeAssigneeIds: ["u2"],
        fieldValues: { f1: "todo", f2: null },
      }),
    ).toEqual({
      ok: true,
      value: {
        sourceColumnIds: ["c1", "c2"],
        targetProjectId: "p2",
        targetColumnId: "c3",
        addAssigneeIds: ["u1"],
        removeAssigneeIds: ["u2"],
        fieldValues: { f1: "todo", f2: null },
      },
    });
    expect(
      validateTransferRuleInput({
        sourceColumnIds: ["c1"],
        targetProjectId: "p2",
        targetColumnId: "c3",
      }),
    ).toEqual({
      ok: true,
      value: {
        sourceColumnIds: ["c1"],
        targetProjectId: "p2",
        targetColumnId: "c3",
        addAssigneeIds: [],
        removeAssigneeIds: [],
        fieldValues: {},
      },
    });

    expect(
      validateTransferRuleInput({
        sourceColumnIds: [],
        targetProjectId: "p2",
        targetColumnId: "c3",
      }).ok,
    ).toBe(false);
    expect(
      validateTransferRuleInput({
        sourceColumnIds: ["c1", "c1"],
        targetProjectId: "p2",
        targetColumnId: "c3",
      }).ok,
    ).toBe(false);
    expect(
      validateTransferRuleInput({
        sourceColumnIds: ["c1"],
        targetProjectId: "p2",
        targetColumnId: "c3",
        addAssigneeIds: ["u1"],
        removeAssigneeIds: ["u1"],
      }).ok,
    ).toBe(false);
    expect(
      validateTransferRuleInput({
        sourceColumnIds: Array.from(
          { length: AUTOMATION_ID_LIST_MAX + 1 },
          (_, index) => `c${index}`,
        ),
        targetProjectId: "p2",
        targetColumnId: "c3",
      }).ok,
    ).toBe(false);
    expect(
      validateTransferRuleInput({
        sourceColumnIds: ["c1"],
        targetProjectId: "p2",
        targetColumnId: "c3",
        fieldValues: { " ": "bad" },
      }).ok,
    ).toBe(false);
    expect(
      validateTransferRuleInput({
        sourceColumnIds: ["c1"],
        targetProjectId: "p2",
        targetColumnId: "c3",
        fieldValues: Object.fromEntries(
          Array.from({ length: AUTOMATION_FIELD_VALUES_MAX + 1 }, (_, index) => [
            `f${index}`,
            null,
          ]),
        ),
      }).ok,
    ).toBe(false);
    expect(
      validateTransferRuleInput({
        sourceColumnIds: ["c1"],
        targetProjectId: "p2",
        targetColumnId: "c3",
        watchers: ["u1"],
      }).ok,
    ).toBe(false);

    expect(validateTransferRulePatch({ targetColumnId: " c4 " })).toEqual({
      ok: true,
      value: { targetColumnId: "c4" },
    });
    expect(
      validateTransferRulePatch({ addAssigneeIds: ["u1"], removeAssigneeIds: ["u1"] }).ok,
    ).toBe(false);
    expect(validateTransferRulePatch({ sourceColumnIds: [] }).ok).toBe(false);
    expect(validateTransferRulePatch({ unknown: true }).ok).toBe(false);
  });

  it("validates on-drop rules and patches", () => {
    expect(
      validateOnDropRuleInput({
        columnId: " c1 ",
        setColumnId: "c2",
        dueDate: "2026-05-01",
        dueTime: "10:30",
        assigneeUserId: "u1",
        fieldValues: { f1: ["a"] },
      }),
    ).toEqual({
      ok: true,
      value: {
        columnId: "c1",
        setColumnId: "c2",
        dueDate: "2026-05-01",
        dueTime: "10:30",
        assigneeUserId: "u1",
        fieldValues: { f1: ["a"] },
      },
    });
    expect(validateOnDropRuleInput({ columnId: "c1", fieldValues: { f1: null } })).toEqual({
      ok: true,
      value: {
        columnId: "c1",
        setColumnId: null,
        dueDate: null,
        dueTime: null,
        assigneeUserId: null,
        fieldValues: { f1: null },
      },
    });

    expect(validateOnDropRuleInput({ columnId: "c1" }).ok).toBe(false);
    expect(validateOnDropRuleInput({ columnId: "c1", setColumnId: null }).ok).toBe(false);
    expect(validateOnDropRuleInput({ columnId: "c1", dueDate: "2026-02-30" }).ok).toBe(false);
    expect(
      validateOnDropRuleInput({ columnId: "c1", dueDate: "2026-05-01", dueTime: "25:00" }).ok,
    ).toBe(false);
    expect(validateOnDropRuleInput({ columnId: "c1", dueTime: "10:00" }).ok).toBe(false);
    expect(validateOnDropRuleInput({ columnId: "c1", assigneeUserId: "" }).ok).toBe(false);
    expect(validateOnDropRuleInput({ columnId: "c1", fieldValues: [] }).ok).toBe(false);
    expect(validateOnDropRuleInput({ columnId: "c1", setColumnId: "c2", extra: 1 }).ok).toBe(false);

    expect(validateOnDropRulePatch({})).toEqual({ ok: true, value: {} });
    expect(validateOnDropRulePatch({ setColumnId: null, dueDate: null, dueTime: null })).toEqual({
      ok: true,
      value: { setColumnId: null, dueDate: null, dueTime: null },
    });
    expect(validateOnDropRulePatch({ assigneeUserId: null })).toEqual({
      ok: true,
      value: { assigneeUserId: null },
    });
    expect(validateOnDropRulePatch({ columnId: "c9" })).toEqual({
      ok: true,
      value: { columnId: "c9" },
    });
    expect(validateOnDropRulePatch({ dueDate: "bad" }).ok).toBe(false);
    expect(validateOnDropRulePatch({ fieldValues: null }).ok).toBe(false);
    expect(validateOnDropRulePatch({ unknown: true }).ok).toBe(false);
  });
});
