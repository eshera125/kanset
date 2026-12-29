import {
  customFieldIdFromGroupField,
  isCustomFieldGroupField,
  type BoardGroupingField,
  type CreateTaskRequest,
  type TaskDto,
} from "@kanset/shared";

export interface ComposerDraftSnapshot {
  readonly userId: string;
  readonly key: string;
  readonly grouping: BoardGroupingField;
  readonly title: string;
  readonly projectId: string | null;
}

export interface ComposerFocusTarget {
  readonly element: HTMLInputElement | null;
  readonly selectionStart: number | null;
  readonly selectionEnd: number | null;
  readonly selectionDirection: "forward" | "backward" | "none" | null;
  readonly isCurrent?: () => boolean;
}

export interface ExpandedComposerTarget {
  readonly projectId: string;
  readonly key: string;
  readonly grouping: BoardGroupingField;
  readonly title: string;
  readonly columnId?: string;
  readonly initialPayload?: CreateTaskRequest;
  readonly isCurrent?: () => boolean;
  readonly restoreFocus?: ComposerFocusTarget;
}

const matchesCreatedFieldValue = (expected: unknown, actual: unknown): boolean => {
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      expected.length > 0 &&
      expected.every((item) => actual.includes(item))
    );
  }
  return Object.is(actual, expected);
};

export const matchesExpandedComposerGroup = (
  task: Pick<
    TaskDto,
    "projectId" | "columnId" | "priority" | "assignees" | "responsible" | "tagIds"
  >,
  submittedPayload: CreateTaskRequest | undefined,
  expanded: Pick<
    ExpandedComposerTarget,
    "projectId" | "key" | "grouping" | "columnId" | "initialPayload"
  >,
): boolean => {
  if (task.projectId !== expanded.projectId) {
    return false;
  }
  if (expanded.grouping === "status") {
    return expanded.columnId !== undefined && task.columnId === expanded.columnId;
  }
  if (expanded.grouping === "priority") {
    const expected = expanded.initialPayload?.priority;
    return expected === undefined || task.priority === expected;
  }
  if (expanded.grouping === "assignee") {
    return expanded.key === "none"
      ? task.assignees.length === 0
      : task.assignees.includes(expanded.key);
  }
  if (expanded.grouping === "responsible") {
    return expanded.key === "none" ? task.responsible === null : task.responsible === expanded.key;
  }
  if (expanded.grouping === "tag") {
    return expanded.key === "none" ? task.tagIds.length === 0 : task.tagIds.includes(expanded.key);
  }
  if (isCustomFieldGroupField(expanded.grouping)) {
    const fieldId = customFieldIdFromGroupField(expanded.grouping);
    if (!fieldId) {
      return false;
    }
    const actual = submittedPayload?.fieldValues?.[fieldId];
    if (expanded.key === "none") {
      return actual === undefined || actual === null;
    }
    const expected = expanded.initialPayload?.fieldValues?.[fieldId];
    return expected !== undefined && matchesCreatedFieldValue(expected, actual);
  }
  return false;
};

export const confirmDiscardComposer = (dirty: boolean): boolean =>
  !dirty || window.confirm("Отменить несохранённый черновик задачи?");

export const resolveRestorableComposerDraft = (input: {
  readonly draft: ComposerDraftSnapshot | null;
  readonly userId: string;
  readonly groupBy: BoardGroupingField;
  readonly canCreateTasks: boolean;
  readonly availableGroupKeys: readonly string[];
  readonly availableProjectIds?: readonly string[];
}): ComposerDraftSnapshot | null => {
  const { draft, userId, groupBy, canCreateTasks, availableGroupKeys, availableProjectIds } = input;
  if (!draft || !userId || draft.userId !== userId || !canCreateTasks) {
    return null;
  }
  if (draft.grouping !== groupBy || !availableGroupKeys.includes(draft.key)) {
    return null;
  }
  if (draft.projectId && availableProjectIds && !availableProjectIds.includes(draft.projectId)) {
    return null;
  }
  return draft;
};
