import { createElement, Fragment, type ButtonHTMLAttributes, type ReactNode } from "react";
import type { TaskDto } from "@kanset/shared";

export interface TaskCollectionSectionProps {
  readonly hasItems: boolean;
  readonly canEdit: boolean;
  readonly emptyText: string;
  readonly form: ReactNode;
  readonly children?: ReactNode;
}

export function TaskCollectionSection({
  hasItems,
  canEdit,
  emptyText,
  form,
  children,
}: TaskCollectionSectionProps) {
  return createElement(
    Fragment,
    null,
    hasItems
      ? children
      : !canEdit
        ? createElement("p", { className: "muted small" }, emptyText)
        : null,
    canEdit ? form : null,
  );
}

export interface TaskSubtasksSectionProps {
  readonly subtasks: readonly Pick<TaskDto, "id" | "humanId" | "title">[];
  readonly canEdit: boolean;
  readonly busy: boolean;
  readonly subtaskTitle: string;
  readonly onSubtaskTitleChange: (value: string) => void;
  readonly onAddSubtask: () => void;
  readonly onOpenTask: (taskId: string) => void;
}

export function TaskSubtasksSection({
  subtasks,
  canEdit,
  busy,
  subtaskTitle,
  onSubtaskTitleChange,
  onAddSubtask,
  onOpenTask,
}: TaskSubtasksSectionProps) {
  const list = createElement(
    "ul",
    { className: "subtask-list" },
    subtasks.map((subtask) =>
      createElement(
        "li",
        { key: subtask.id },
        createElement<ButtonHTMLAttributes<HTMLButtonElement>, HTMLButtonElement>(
          "button",
          {
            type: "button",
            className: "link-button",
            onClick: () => onOpenTask(subtask.id),
          },
          `${subtask.humanId} — ${subtask.title}`,
        ),
      ),
    ),
  );
  const form = createElement(
    "div",
    { className: "inline-form" },
    createElement("input", {
      type: "text",
      value: subtaskTitle,
      onChange: (event) => onSubtaskTitleChange(event.target.value),
      placeholder: "Новая подзадача",
      "aria-label": "Название подзадачи",
      onKeyDown: (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          onAddSubtask();
        }
      },
    }),
    createElement<ButtonHTMLAttributes<HTMLButtonElement>, HTMLButtonElement>(
      "button",
      {
        type: "button",
        className: "ghost small",
        disabled: busy || !subtaskTitle.trim(),
        onClick: onAddSubtask,
      },
      "Добавить",
    ),
  );

  return createElement(
    TaskCollectionSection,
    {
      hasItems: subtasks.length > 0,
      canEdit,
      emptyText: "Подзадач пока нет.",
      form,
    },
    list,
  );
}

export interface TaskChecklistsSectionProps {
  readonly hasChecklists: boolean;
  readonly canEdit: boolean;
  readonly busy: boolean;
  readonly checklistTitle: string;
  readonly onChecklistTitleChange: (value: string) => void;
  readonly onCreateChecklist: () => void;
  readonly children?: ReactNode;
}

export function TaskChecklistsSection({
  hasChecklists,
  canEdit,
  busy,
  checklistTitle,
  onChecklistTitleChange,
  onCreateChecklist,
  children,
}: TaskChecklistsSectionProps) {
  const form = createElement(
    "div",
    { className: "inline-form" },
    createElement("input", {
      type: "text",
      value: checklistTitle,
      onChange: (event) => onChecklistTitleChange(event.target.value),
      placeholder: "Новый чек-лист",
      "aria-label": "Название чек-листа",
      onKeyDown: (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          onCreateChecklist();
        }
      },
    }),
    createElement<ButtonHTMLAttributes<HTMLButtonElement>, HTMLButtonElement>(
      "button",
      {
        type: "button",
        className: "ghost small",
        disabled: busy || !checklistTitle.trim(),
        onClick: onCreateChecklist,
      },
      "Создать",
    ),
  );

  return createElement(
    TaskCollectionSection,
    {
      hasItems: hasChecklists,
      canEdit,
      emptyText: "Чек-листов пока нет.",
      form,
    },
    children,
  );
}
