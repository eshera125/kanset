import type { Context } from "hono";
import type { TaskListFilterInput } from "../tasks/service";

const queryValue = (c: Context, keys: readonly string[]): string | undefined => {
  for (const key of keys) {
    const value = c.req.query(key);
    if (value !== undefined && value.trim().length > 0) {
      return value;
    }
  }
  return undefined;
};

const parseJsonQueryValue = (value: string | undefined): unknown => {
  if (value === undefined || value.trim().length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
};

export const taskListFilterInputFromQuery = (c: Context): TaskListFilterInput => ({
  statusIds: queryValue(c, ["statusIds", "statusId", "status", "columnIds", "columnId"]),
  priority: queryValue(c, ["priority", "priorities"]),
  assigneeIds: queryValue(c, ["assigneeIds", "assigneeId", "assignee", "assignees"]),
  responsibleIds: queryValue(c, ["responsibleIds", "responsibleId", "responsible"]),
  tagIds: queryValue(c, ["tagIds", "tagId", "tag", "tags"]),
  parentId: queryValue(c, ["parentId", "parent"]),
  placeId: queryValue(c, ["placeId", "place"]),
  archived: queryValue(c, ["archived"]),
  includeArchived: queryValue(c, ["includeArchived"]),
  dueFrom: queryValue(c, ["dueFrom", "dueDateFrom", "dueFromDate", "dueAfter"]),
  dueTo: queryValue(c, ["dueTo", "dueDateTo", "dueToDate", "dueBefore"]),
  search: queryValue(c, ["search", "q"]),
  projectIds: queryValue(c, ["projectIds", "projectId", "projects"]),
  fieldFilters: parseJsonQueryValue(c.req.query("fieldFilters")),
  limit: queryValue(c, ["limit"]),
  offset: queryValue(c, ["offset"]),
  sort: queryValue(c, ["sort", "sortBy", "sortField"]),
  sortDir: queryValue(c, ["sortDir", "order", "dir", "direction"]),
});
