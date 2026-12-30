import type { TaskDto } from "@kanset/shared";
import { api } from "../api";
import { errorMessage } from "./errors";
import { runBulkTaskBatch, type SelectedTaskEntry } from "./board-selection";
import type { SubtaskTemplate } from "./subtask-templates";

export const createSubtaskFromTemplateApi = async (
  parentTask: TaskDto,
  template: SubtaskTemplate,
): Promise<TaskDto> => {
  const created = await api.createTask(parentTask.projectId, {
    title: template.title,
    description: template.description || undefined,
    parentId: parentTask.id,
    columnId: parentTask.columnId || undefined,
  });
  if (template.checklistTitle || template.checklistItems.length > 0) {
    const checklist = await api.createChecklist(created.id, {
      title: template.checklistTitle || "Чек-лист",
    });
    for (const itemTitle of template.checklistItems) {
      await api.createChecklistItem(created.id, checklist.id, { title: itemTitle });
    }
    return api.getTask(created.id);
  }
  return created;
};

export const patchBoardTask = <T extends { columns: readonly { tasks: TaskDto[] }[] }>(
  board: T | null,
  updated: TaskDto,
): T | null =>
  board
    ? {
        ...board,
        columns: board.columns.map((column) => ({
          ...column,
          tasks: column.tasks.map((item) => (item.id === updated.id ? updated : item)),
        })),
      }
    : board;

export const runWorkspaceBulkBatch = async (
  entries: readonly SelectedTaskEntry[],
  operation: (entry: SelectedTaskEntry) => Promise<unknown>,
  failurePrefix: string,
): Promise<string | void> => {
  if (entries.length === 0) {
    return;
  }
  const result = await runBulkTaskBatch(entries, operation);
  if (result.failed.length > 0) {
    const firstError = errorMessage(result.failed[0]!.error);
    return `${failurePrefix} (${result.failed.length} из ${entries.length}): ${firstError}`;
  }
};
