import {
  normalizeEmail,
  PROJECT_PREFIX_MAX_LENGTH,
  validateChecklistTitle,
  validateColumnColor,
  validateColumnName,
  validateCommentBody,
  validateDisplayName,
  validateDueDate,
  validateDueTime,
  validateEmail,
  validateNoteBody,
  validateNotePinned,
  validateNoteTitle,
  validatePosition,
  validateProjectColor,
  validateProjectDescription,
  validateProjectIcon,
  validateProjectName,
  validateProjectPrefix,
  validateTagColor,
  validateTagName,
  validateTaskDescription,
  validateTaskPriority,
  validateTaskTitle,
  validateWorkspaceColor,
  validateWorkspaceIcon,
  validateWorkspaceName,
  type TaskPriority,
} from "@kanset/shared";

export const OPENTODO_EXPORT_FORMAT = "opentodo-export" as const;
export const OPENTODO_EXPORT_VERSION = 1 as const;

export const OPENTODO_MAX_BUNDLE_BYTES = 50 * 1024 * 1024;
export const OPENTODO_MAX_EXTERNAL_ID_LENGTH = 128;
export const OPENTODO_MAX_MEMBERS = 1_000;
export const OPENTODO_MAX_TAGS = 1_000;
export const OPENTODO_MAX_PROJECTS = 500;
export const OPENTODO_MAX_COLUMNS_PER_PROJECT = 100;
export const OPENTODO_MAX_TASKS = 50_000;
export const OPENTODO_MAX_CHECKLISTS_PER_TASK = 50;
export const OPENTODO_MAX_CHECKLIST_ITEMS_PER_CHECKLIST = 200;
export const OPENTODO_MAX_COMMENTS_PER_TASK = 2_000;
export const OPENTODO_MAX_NOTES = 10_000;
export const OPENTODO_MAX_ASSIGNEES_PER_TASK = 100;
export const OPENTODO_MAX_TAGS_PER_TASK = 100;

export interface OpenTodoValidationError {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export type OpenTodoValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly OpenTodoValidationError[] };

export interface OpenTodoExportWorkspace {
  readonly name: string;
  readonly color: string | null;
  readonly icon: string | null;
}

export interface OpenTodoExportMember {
  readonly externalId: string;
  readonly email: string;
  readonly displayName: string;
}

export interface OpenTodoExportTag {
  readonly externalId: string;
  readonly name: string;
  readonly color: string | null;
}

export interface OpenTodoExportColumn {
  readonly externalId: string;
  readonly name: string;
  readonly color: string | null;
  readonly position: number;
  readonly isDone: boolean;
}

export interface OpenTodoExportProject {
  readonly externalId: string;
  readonly name: string;
  readonly prefix: string | null;
  readonly description: string | null;
  readonly color: string | null;
  readonly icon: string | null;
  readonly archivedAt: string | null;
  readonly columns: readonly OpenTodoExportColumn[];
}

export interface OpenTodoExportChecklistItem {
  readonly externalId: string;
  readonly title: string;
  readonly done: boolean;
  readonly position: number;
}

export interface OpenTodoExportChecklist {
  readonly externalId: string;
  readonly title: string;
  readonly position: number;
  readonly items: readonly OpenTodoExportChecklistItem[];
}

export interface OpenTodoExportComment {
  readonly externalId: string;
  readonly authorExternalId: string | null;
  readonly body: string;
  readonly createdAt: string | null;
  readonly editedAt: string | null;
}

export interface OpenTodoExportTask {
  readonly externalId: string;
  readonly projectExternalId: string;
  readonly parentExternalId: string | null;
  readonly columnExternalId: string | null;
  readonly title: string;
  readonly description: string;
  readonly priority: TaskPriority;
  readonly dueDate: string | null;
  readonly dueTime: string | null;
  readonly completedAt: string | null;
  readonly archivedAt: string | null;
  readonly position: number;
  readonly createdByExternalId: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly assigneeExternalIds: readonly string[];
  readonly responsibleExternalId: string | null;
  readonly tagExternalIds: readonly string[];
  readonly checklists: readonly OpenTodoExportChecklist[];
  readonly comments: readonly OpenTodoExportComment[];
}

export interface OpenTodoExportNote {
  readonly externalId: string;
  readonly projectExternalId: string | null;
  readonly title: string;
  readonly body: string;
  readonly pinned: boolean;
  readonly createdByExternalId: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly archivedAt: string | null;
}

export interface OpenTodoExportBundle {
  readonly format: typeof OPENTODO_EXPORT_FORMAT;
  readonly version: typeof OPENTODO_EXPORT_VERSION;
  readonly workspace: OpenTodoExportWorkspace;
  readonly members: readonly OpenTodoExportMember[];
  readonly tags: readonly OpenTodoExportTag[];
  readonly projects: readonly OpenTodoExportProject[];
  readonly tasks: readonly OpenTodoExportTask[];
  readonly notes: readonly OpenTodoExportNote[];
}

const MAX_REPORTED_ERRORS = 100;

const ISO_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|([+-])(\d{2}):(\d{2}))$/;

const hasControlChars = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isValidCalendarDate = (year: number, month: number, day: number): boolean => {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
};

class ErrorCollector {
  readonly errors: OpenTodoValidationError[] = [];

  add(path: string, code: string, message: string): void {
    if (this.errors.length >= MAX_REPORTED_ERRORS) {
      return;
    }
    this.errors.push({ path, code, message });
  }
}

const validateExternalId = (
  value: unknown,
  path: string,
  collector: ErrorCollector,
): string | null => {
  if (typeof value !== "string") {
    collector.add(path, "invalid_external_id", "externalId must be a non-empty string");
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    collector.add(path, "invalid_external_id", "externalId must be a non-empty string");
    return null;
  }
  if (trimmed.length > OPENTODO_MAX_EXTERNAL_ID_LENGTH) {
    collector.add(
      path,
      "external_id_too_long",
      `externalId exceeds ${OPENTODO_MAX_EXTERNAL_ID_LENGTH} characters`,
    );
    return null;
  }
  if (hasControlChars(trimmed)) {
    collector.add(path, "invalid_external_id", "externalId must not contain control characters");
    return null;
  }
  return trimmed;
};

const validateOptionalExternalId = (
  value: unknown,
  path: string,
  collector: ErrorCollector,
): string | null => {
  if (value === undefined || value === null) {
    return null;
  }
  return validateExternalId(value, path, collector);
};

const validateOptionalIsoTimestamp = (
  value: unknown,
  path: string,
  collector: ErrorCollector,
): string | null => {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    collector.add(path, "invalid_timestamp", "Timestamp must be an ISO-8601 string or null");
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    collector.add(path, "invalid_timestamp", "Timestamp must be a non-empty ISO-8601 string");
    return null;
  }
  const match = ISO_TIMESTAMP_PATTERN.exec(trimmed);
  if (!match) {
    collector.add(
      path,
      "invalid_timestamp",
      "Timestamp must match YYYY-MM-DDTHH:mm:ss(.sss)?(Z|±HH:MM)",
    );
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (!isValidCalendarDate(year, month, day)) {
    collector.add(path, "invalid_timestamp", "Timestamp calendar date is invalid");
    return null;
  }
  if (hour > 23 || minute > 59 || second > 59) {
    collector.add(path, "invalid_timestamp", "Timestamp time component is invalid");
    return null;
  }
  if (match[7] !== "Z") {
    const offsetHour = Number(match[9]);
    const offsetMinute = Number(match[10]);
    if (offsetHour > 23 || offsetMinute > 59) {
      collector.add(path, "invalid_timestamp", "Timestamp timezone offset is invalid");
      return null;
    }
  }
  if (Number.isNaN(Date.parse(trimmed))) {
    collector.add(path, "invalid_timestamp", "Timestamp could not be parsed");
    return null;
  }
  return trimmed;
};

const validateOptionalBoolean = (
  value: unknown,
  defaultValue: boolean,
  path: string,
  collector: ErrorCollector,
): boolean => {
  if (value === undefined) {
    return defaultValue;
  }
  if (typeof value !== "boolean") {
    collector.add(path, "invalid_boolean", "Value must be a boolean");
    return defaultValue;
  }
  return value;
};

const validateOptionalPosition = (
  value: unknown,
  defaultValue: number,
  path: string,
  collector: ErrorCollector,
): number => {
  if (value === undefined || value === null) {
    return defaultValue;
  }
  const result = validatePosition(value);
  if (!result.ok) {
    collector.add(path, "invalid_position", "Position must be a non-negative integer");
    return defaultValue;
  }
  return result.value;
};

const validateExternalIdArray = (
  value: unknown,
  path: string,
  maxItems: number,
  collector: ErrorCollector,
): string[] => {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    collector.add(path, "invalid_array", "Expected an array of externalId strings");
    return [];
  }
  if (value.length > maxItems) {
    collector.add(path, "limit_exceeded", `Array exceeds maximum length of ${maxItems}`);
    return [];
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    const id = validateExternalId(value[index], `${path}[${index}]`, collector);
    if (id !== null && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
};

const validateOptionalArray = (
  value: unknown,
  path: string,
  maxItems: number,
  collector: ErrorCollector,
): unknown[] => {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    collector.add(path, "invalid_array", "Expected an array");
    return [];
  }
  if (value.length > maxItems) {
    collector.add(path, "limit_exceeded", `Collection exceeds maximum length of ${maxItems}`);
    return [];
  }
  return value;
};

const detectParentCycles = (
  tasks: readonly OpenTodoExportTask[],
  collector: ErrorCollector,
): void => {
  const byId = new Map<string, OpenTodoExportTask>();
  for (const task of tasks) {
    byId.set(task.externalId, task);
  }
  const state = new Map<string, 1 | 2>();
  const reportedCycles = new Set<string>();

  for (const task of tasks) {
    if (state.has(task.externalId)) {
      continue;
    }
    const stack: string[] = [];
    const stackIndex = new Map<string, number>();
    let current: OpenTodoExportTask | undefined = task;

    while (current !== undefined) {
      const currentState = state.get(current.externalId);
      if (currentState === 2) {
        break;
      }
      if (currentState === 1) {
        const startIdx = stackIndex.get(current.externalId) ?? 0;
        const cycleIds = stack.slice(startIdx);
        const cycleKey = [...cycleIds].sort().join("\0");
        if (!reportedCycles.has(cycleKey)) {
          reportedCycles.add(cycleKey);
          collector.add(
            "tasks",
            "parent_cycle",
            `Cyclic parentExternalId chain detected: ${[...cycleIds, current.externalId].join(" -> ")}`,
          );
        }
        break;
      }
      state.set(current.externalId, 1);
      stackIndex.set(current.externalId, stack.length);
      stack.push(current.externalId);

      const parentId = current.parentExternalId;
      if (parentId === null || !byId.has(parentId)) {
        break;
      }
      current = byId.get(parentId);
    }

    for (const id of stack) {
      state.set(id, 2);
    }
  }
};

export const parseOpenTodoExportJson = (
  raw: string,
): OpenTodoValidationResult<OpenTodoExportBundle> => {
  const byteLength = Buffer.byteLength(raw, "utf8");
  if (byteLength > OPENTODO_MAX_BUNDLE_BYTES) {
    return {
      ok: false,
      errors: [
        {
          path: "$",
          code: "bundle_too_large",
          message: `Export bundle exceeds maximum size of ${OPENTODO_MAX_BUNDLE_BYTES} bytes`,
        },
      ],
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return {
      ok: false,
      errors: [{ path: "$", code: "invalid_json", message: "Export file is not valid JSON" }],
    };
  }
  return validateOpenTodoExport(parsed);
};

export const validateOpenTodoExport = (
  input: unknown,
): OpenTodoValidationResult<OpenTodoExportBundle> => {
  const collector = new ErrorCollector();

  if (!isRecord(input)) {
    return {
      ok: false,
      errors: [{ path: "$", code: "invalid_bundle", message: "Export root must be a JSON object" }],
    };
  }

  if (input.format !== OPENTODO_EXPORT_FORMAT) {
    collector.add("format", "invalid_format", `Expected format "${OPENTODO_EXPORT_FORMAT}"`);
  }
  if (input.version !== OPENTODO_EXPORT_VERSION) {
    collector.add("version", "invalid_version", `Expected version ${OPENTODO_EXPORT_VERSION}`);
  }

  let workspace: OpenTodoExportWorkspace = { name: "", color: null, icon: null };
  if (!isRecord(input.workspace)) {
    collector.add("workspace", "invalid_workspace", "workspace must be an object");
  } else {
    const nameResult = validateWorkspaceName(input.workspace.name);
    if (!nameResult.ok) {
      collector.add("workspace.name", nameResult.error, "Invalid workspace name");
    }
    const colorResult = validateWorkspaceColor(input.workspace.color);
    if (!colorResult.ok) {
      collector.add("workspace.color", colorResult.error, "Invalid workspace color");
    }
    const iconResult = validateWorkspaceIcon(input.workspace.icon);
    if (!iconResult.ok) {
      collector.add("workspace.icon", iconResult.error, "Invalid workspace icon");
    }
    workspace = {
      name: nameResult.ok ? nameResult.value : "",
      color: colorResult.ok ? colorResult.value : null,
      icon: iconResult.ok ? iconResult.value : null,
    };
  }

  const members: OpenTodoExportMember[] = [];
  const memberIds = new Set<string>();
  const memberEmails = new Set<string>();
  const rawMembers = validateOptionalArray(
    input.members,
    "members",
    OPENTODO_MAX_MEMBERS,
    collector,
  );
  for (let index = 0; index < rawMembers.length; index += 1) {
    const entry = rawMembers[index];
    const path = `members[${index}]`;
    if (!isRecord(entry)) {
      collector.add(path, "invalid_member", "Member entry must be an object");
      continue;
    }
    const externalId = validateExternalId(entry.externalId, `${path}.externalId`, collector);
    const emailResult = validateEmail(entry.email);
    if (!emailResult.ok) {
      collector.add(`${path}.email`, emailResult.error, "Invalid member email");
    }
    const displayNameResult = validateDisplayName(entry.displayName);
    if (!displayNameResult.ok) {
      collector.add(`${path}.displayName`, displayNameResult.error, "Invalid member displayName");
    }
    if (externalId !== null) {
      if (memberIds.has(externalId)) {
        collector.add(
          `${path}.externalId`,
          "duplicate_external_id",
          `Duplicate member externalId "${externalId}"`,
        );
      } else {
        memberIds.add(externalId);
      }
    }
    if (emailResult.ok) {
      const normalized = normalizeEmail(emailResult.value);
      if (memberEmails.has(normalized)) {
        collector.add(
          `${path}.email`,
          "duplicate_member_email",
          `Duplicate member email "${normalized}"`,
        );
      } else {
        memberEmails.add(normalized);
      }
    }
    if (externalId !== null && emailResult.ok && displayNameResult.ok) {
      members.push({
        externalId,
        email: emailResult.value,
        displayName: displayNameResult.value,
      });
    }
  }

  const tags: OpenTodoExportTag[] = [];
  const tagIds = new Set<string>();
  const tagNames = new Set<string>();
  const rawTags = validateOptionalArray(input.tags, "tags", OPENTODO_MAX_TAGS, collector);
  for (let index = 0; index < rawTags.length; index += 1) {
    const entry = rawTags[index];
    const path = `tags[${index}]`;
    if (!isRecord(entry)) {
      collector.add(path, "invalid_tag", "Tag entry must be an object");
      continue;
    }
    const externalId = validateExternalId(entry.externalId, `${path}.externalId`, collector);
    const nameResult = validateTagName(entry.name);
    if (!nameResult.ok) {
      collector.add(`${path}.name`, nameResult.error, "Invalid tag name");
    }
    const colorResult = validateTagColor(entry.color);
    if (!colorResult.ok) {
      collector.add(`${path}.color`, colorResult.error, "Invalid tag color");
    }
    if (externalId !== null) {
      if (tagIds.has(externalId)) {
        collector.add(
          `${path}.externalId`,
          "duplicate_external_id",
          `Duplicate tag externalId "${externalId}"`,
        );
      } else {
        tagIds.add(externalId);
      }
    }
    if (nameResult.ok) {
      const key = nameResult.value.toLowerCase();
      if (tagNames.has(key)) {
        collector.add(
          `${path}.name`,
          "duplicate_tag_name",
          `Duplicate tag name "${nameResult.value}"`,
        );
      } else {
        tagNames.add(key);
      }
    }
    if (externalId !== null && nameResult.ok && colorResult.ok) {
      tags.push({
        externalId,
        name: nameResult.value,
        color: colorResult.value,
      });
    }
  }

  const projects: OpenTodoExportProject[] = [];
  const projectIds = new Set<string>();
  const projectColumns = new Map<string, Set<string>>();
  const projectPrefixes = new Set<string>();
  if (!Array.isArray(input.projects)) {
    collector.add("projects", "invalid_array", "projects must be an array");
  } else if (input.projects.length > OPENTODO_MAX_PROJECTS) {
    collector.add(
      "projects",
      "limit_exceeded",
      `projects exceeds maximum length of ${OPENTODO_MAX_PROJECTS}`,
    );
  } else {
    for (let index = 0; index < input.projects.length; index += 1) {
      const entry = input.projects[index];
      const path = `projects[${index}]`;
      if (!isRecord(entry)) {
        collector.add(path, "invalid_project", "Project entry must be an object");
        continue;
      }
      const externalId = validateExternalId(entry.externalId, `${path}.externalId`, collector);
      const nameResult = validateProjectName(entry.name);
      if (!nameResult.ok) {
        collector.add(`${path}.name`, nameResult.error, "Invalid project name");
      }
      let prefix: string | null = null;
      if (entry.prefix !== undefined && entry.prefix !== null) {
        const prefixResult = validateProjectPrefix(entry.prefix);
        if (!prefixResult.ok) {
          collector.add(
            `${path}.prefix`,
            prefixResult.error,
            `Project prefix must match ^[A-Z][A-Z0-9]{0,${PROJECT_PREFIX_MAX_LENGTH - 1}}$`,
          );
        } else {
          prefix = prefixResult.value;
          if (projectPrefixes.has(prefix)) {
            collector.add(
              `${path}.prefix`,
              "duplicate_project_prefix",
              `Duplicate project prefix "${prefix}"`,
            );
          } else {
            projectPrefixes.add(prefix);
          }
        }
      }
      const descriptionResult = validateProjectDescription(entry.description);
      if (!descriptionResult.ok) {
        collector.add(
          `${path}.description`,
          descriptionResult.error,
          "Invalid project description",
        );
      }
      const colorResult = validateProjectColor(entry.color);
      if (!colorResult.ok) {
        collector.add(`${path}.color`, colorResult.error, "Invalid project color");
      }
      const iconResult = validateProjectIcon(entry.icon);
      if (!iconResult.ok) {
        collector.add(`${path}.icon`, iconResult.error, "Invalid project icon");
      }
      const archivedAt = validateOptionalIsoTimestamp(
        entry.archivedAt,
        `${path}.archivedAt`,
        collector,
      );

      const columns: OpenTodoExportColumn[] = [];
      const columnIds = new Set<string>();
      const rawColumns = validateOptionalArray(
        entry.columns,
        `${path}.columns`,
        OPENTODO_MAX_COLUMNS_PER_PROJECT,
        collector,
      );
      for (let colIdx = 0; colIdx < rawColumns.length; colIdx += 1) {
        const colEntry = rawColumns[colIdx];
        const colPath = `${path}.columns[${colIdx}]`;
        if (!isRecord(colEntry)) {
          collector.add(colPath, "invalid_column", "Column entry must be an object");
          continue;
        }
        const colExternalId = validateExternalId(
          colEntry.externalId,
          `${colPath}.externalId`,
          collector,
        );
        const colNameResult = validateColumnName(colEntry.name);
        if (!colNameResult.ok) {
          collector.add(`${colPath}.name`, colNameResult.error, "Invalid column name");
        }
        const colColorResult = validateColumnColor(colEntry.color);
        if (!colColorResult.ok) {
          collector.add(`${colPath}.color`, colColorResult.error, "Invalid column color");
        }
        const position = validateOptionalPosition(
          colEntry.position,
          colIdx,
          `${colPath}.position`,
          collector,
        );
        const isDone = validateOptionalBoolean(
          colEntry.isDone,
          false,
          `${colPath}.isDone`,
          collector,
        );
        if (colExternalId !== null) {
          if (columnIds.has(colExternalId)) {
            collector.add(
              `${colPath}.externalId`,
              "duplicate_external_id",
              `Duplicate column externalId "${colExternalId}" in project`,
            );
          } else {
            columnIds.add(colExternalId);
          }
        }
        if (colExternalId !== null && colNameResult.ok && colColorResult.ok) {
          columns.push({
            externalId: colExternalId,
            name: colNameResult.value,
            color: colColorResult.value,
            position,
            isDone,
          });
        }
      }

      if (externalId !== null) {
        if (projectIds.has(externalId)) {
          collector.add(
            `${path}.externalId`,
            "duplicate_external_id",
            `Duplicate project externalId "${externalId}"`,
          );
        } else {
          projectIds.add(externalId);
          projectColumns.set(externalId, columnIds);
        }
      }

      if (externalId !== null && nameResult.ok) {
        projects.push({
          externalId,
          name: nameResult.value,
          prefix,
          description: descriptionResult.ok ? descriptionResult.value : null,
          color: colorResult.ok ? colorResult.value : null,
          icon: iconResult.ok ? iconResult.value : null,
          archivedAt,
          columns,
        });
      }
    }
  }

  const tasks: OpenTodoExportTask[] = [];
  const taskIds = new Set<string>();
  const taskProjectMap = new Map<string, string>();
  if (!Array.isArray(input.tasks)) {
    collector.add("tasks", "invalid_array", "tasks must be an array");
  } else if (input.tasks.length > OPENTODO_MAX_TASKS) {
    collector.add(
      "tasks",
      "limit_exceeded",
      `tasks exceeds maximum length of ${OPENTODO_MAX_TASKS}`,
    );
  } else {
    for (let index = 0; index < input.tasks.length; index += 1) {
      const entry = input.tasks[index];
      const path = `tasks[${index}]`;
      if (!isRecord(entry)) {
        collector.add(path, "invalid_task", "Task entry must be an object");
        continue;
      }
      const externalId = validateExternalId(entry.externalId, `${path}.externalId`, collector);
      const projectExternalId = validateExternalId(
        entry.projectExternalId,
        `${path}.projectExternalId`,
        collector,
      );
      const parentExternalId = validateOptionalExternalId(
        entry.parentExternalId,
        `${path}.parentExternalId`,
        collector,
      );
      const columnExternalId = validateOptionalExternalId(
        entry.columnExternalId,
        `${path}.columnExternalId`,
        collector,
      );
      const titleResult = validateTaskTitle(entry.title);
      if (!titleResult.ok) {
        collector.add(`${path}.title`, titleResult.error, "Invalid task title");
      }
      const descriptionResult =
        entry.description === undefined || entry.description === null
          ? ({ ok: true, value: "" } as const)
          : validateTaskDescription(entry.description);
      if (!descriptionResult.ok) {
        collector.add(`${path}.description`, descriptionResult.error, "Invalid task description");
      }
      const priorityResult =
        entry.priority === undefined || entry.priority === null
          ? ({ ok: true, value: "none" as TaskPriority } as const)
          : validateTaskPriority(entry.priority);
      if (!priorityResult.ok) {
        collector.add(`${path}.priority`, priorityResult.error, "Invalid task priority");
      }
      const dueDateResult = validateDueDate(entry.dueDate);
      if (!dueDateResult.ok) {
        collector.add(`${path}.dueDate`, dueDateResult.error, "Invalid task dueDate");
      }
      const dueTimeResult = validateDueTime(entry.dueTime);
      if (!dueTimeResult.ok) {
        collector.add(`${path}.dueTime`, dueTimeResult.error, "Invalid task dueTime");
      }
      if (
        dueDateResult.ok &&
        dueTimeResult.ok &&
        dueTimeResult.value !== null &&
        dueDateResult.value === null
      ) {
        collector.add(
          `${path}.dueTime`,
          "due_date_required",
          "Task dueTime cannot be set without dueDate",
        );
      }
      const completedAt = validateOptionalIsoTimestamp(
        entry.completedAt,
        `${path}.completedAt`,
        collector,
      );
      const archivedAt = validateOptionalIsoTimestamp(
        entry.archivedAt,
        `${path}.archivedAt`,
        collector,
      );
      const position = validateOptionalPosition(
        entry.position,
        index,
        `${path}.position`,
        collector,
      );
      const createdByExternalId = validateOptionalExternalId(
        entry.createdByExternalId,
        `${path}.createdByExternalId`,
        collector,
      );
      const createdAt = validateOptionalIsoTimestamp(
        entry.createdAt,
        `${path}.createdAt`,
        collector,
      );
      const updatedAt = validateOptionalIsoTimestamp(
        entry.updatedAt,
        `${path}.updatedAt`,
        collector,
      );
      const assigneeExternalIds = validateExternalIdArray(
        entry.assigneeExternalIds,
        `${path}.assigneeExternalIds`,
        OPENTODO_MAX_ASSIGNEES_PER_TASK,
        collector,
      );
      const responsibleExternalId = validateOptionalExternalId(
        entry.responsibleExternalId,
        `${path}.responsibleExternalId`,
        collector,
      );
      const tagExternalIds = validateExternalIdArray(
        entry.tagExternalIds,
        `${path}.tagExternalIds`,
        OPENTODO_MAX_TAGS_PER_TASK,
        collector,
      );

      const checklists: OpenTodoExportChecklist[] = [];
      const checklistIds = new Set<string>();
      const rawChecklists = validateOptionalArray(
        entry.checklists,
        `${path}.checklists`,
        OPENTODO_MAX_CHECKLISTS_PER_TASK,
        collector,
      );
      for (let clIdx = 0; clIdx < rawChecklists.length; clIdx += 1) {
        const clEntry = rawChecklists[clIdx];
        const clPath = `${path}.checklists[${clIdx}]`;
        if (!isRecord(clEntry)) {
          collector.add(clPath, "invalid_checklist", "Checklist entry must be an object");
          continue;
        }
        const clExternalId = validateExternalId(
          clEntry.externalId,
          `${clPath}.externalId`,
          collector,
        );
        const clTitleResult = validateChecklistTitle(clEntry.title);
        if (!clTitleResult.ok) {
          collector.add(`${clPath}.title`, clTitleResult.error, "Invalid checklist title");
        }
        const clPosition = validateOptionalPosition(
          clEntry.position,
          clIdx,
          `${clPath}.position`,
          collector,
        );
        if (clExternalId !== null) {
          if (checklistIds.has(clExternalId)) {
            collector.add(
              `${clPath}.externalId`,
              "duplicate_external_id",
              `Duplicate checklist externalId "${clExternalId}"`,
            );
          } else {
            checklistIds.add(clExternalId);
          }
        }
        const items: OpenTodoExportChecklistItem[] = [];
        const itemIds = new Set<string>();
        const rawItems = validateOptionalArray(
          clEntry.items,
          `${clPath}.items`,
          OPENTODO_MAX_CHECKLIST_ITEMS_PER_CHECKLIST,
          collector,
        );
        for (let itemIdx = 0; itemIdx < rawItems.length; itemIdx += 1) {
          const itemEntry = rawItems[itemIdx];
          const itemPath = `${clPath}.items[${itemIdx}]`;
          if (!isRecord(itemEntry)) {
            collector.add(itemPath, "invalid_checklist_item", "Checklist item must be an object");
            continue;
          }
          const itemExternalId = validateExternalId(
            itemEntry.externalId,
            `${itemPath}.externalId`,
            collector,
          );
          const itemTitleResult = validateChecklistTitle(itemEntry.title);
          if (!itemTitleResult.ok) {
            collector.add(
              `${itemPath}.title`,
              itemTitleResult.error,
              "Invalid checklist item title",
            );
          }
          const itemDone = validateOptionalBoolean(
            itemEntry.done,
            false,
            `${itemPath}.done`,
            collector,
          );
          const itemPosition = validateOptionalPosition(
            itemEntry.position,
            itemIdx,
            `${itemPath}.position`,
            collector,
          );
          if (itemExternalId !== null) {
            if (itemIds.has(itemExternalId)) {
              collector.add(
                `${itemPath}.externalId`,
                "duplicate_external_id",
                `Duplicate checklist item externalId "${itemExternalId}"`,
              );
            } else {
              itemIds.add(itemExternalId);
            }
          }
          if (itemExternalId !== null && itemTitleResult.ok) {
            items.push({
              externalId: itemExternalId,
              title: itemTitleResult.value,
              done: itemDone,
              position: itemPosition,
            });
          }
        }
        if (clExternalId !== null && clTitleResult.ok) {
          checklists.push({
            externalId: clExternalId,
            title: clTitleResult.value,
            position: clPosition,
            items,
          });
        }
      }

      const comments: OpenTodoExportComment[] = [];
      const commentIds = new Set<string>();
      const rawComments = validateOptionalArray(
        entry.comments,
        `${path}.comments`,
        OPENTODO_MAX_COMMENTS_PER_TASK,
        collector,
      );
      for (let cmIdx = 0; cmIdx < rawComments.length; cmIdx += 1) {
        const cmEntry = rawComments[cmIdx];
        const cmPath = `${path}.comments[${cmIdx}]`;
        if (!isRecord(cmEntry)) {
          collector.add(cmPath, "invalid_comment", "Comment entry must be an object");
          continue;
        }
        const cmExternalId = validateExternalId(
          cmEntry.externalId,
          `${cmPath}.externalId`,
          collector,
        );
        const authorExternalId = validateOptionalExternalId(
          cmEntry.authorExternalId,
          `${cmPath}.authorExternalId`,
          collector,
        );
        const bodyResult = validateCommentBody(cmEntry.body);
        if (!bodyResult.ok) {
          collector.add(`${cmPath}.body`, bodyResult.error, "Invalid comment body");
        }
        const cmCreatedAt = validateOptionalIsoTimestamp(
          cmEntry.createdAt,
          `${cmPath}.createdAt`,
          collector,
        );
        const cmEditedAt = validateOptionalIsoTimestamp(
          cmEntry.editedAt,
          `${cmPath}.editedAt`,
          collector,
        );
        if (cmExternalId !== null) {
          if (commentIds.has(cmExternalId)) {
            collector.add(
              `${cmPath}.externalId`,
              "duplicate_external_id",
              `Duplicate comment externalId "${cmExternalId}"`,
            );
          } else {
            commentIds.add(cmExternalId);
          }
        }
        if (cmExternalId !== null && bodyResult.ok) {
          comments.push({
            externalId: cmExternalId,
            authorExternalId,
            body: bodyResult.value,
            createdAt: cmCreatedAt,
            editedAt: cmEditedAt,
          });
        }
      }

      if (externalId !== null) {
        if (taskIds.has(externalId)) {
          collector.add(
            `${path}.externalId`,
            "duplicate_external_id",
            `Duplicate task externalId "${externalId}"`,
          );
        } else {
          taskIds.add(externalId);
          if (projectExternalId !== null) {
            taskProjectMap.set(externalId, projectExternalId);
          }
        }
      }

      if (projectExternalId !== null) {
        if (!projectIds.has(projectExternalId)) {
          collector.add(
            `${path}.projectExternalId`,
            "dangling_reference",
            `Task references unknown projectExternalId "${projectExternalId}"`,
          );
        } else if (columnExternalId !== null) {
          const validCols = projectColumns.get(projectExternalId);
          if (!validCols || !validCols.has(columnExternalId)) {
            collector.add(
              `${path}.columnExternalId`,
              "dangling_reference",
              `Task references unknown columnExternalId "${columnExternalId}" in project "${projectExternalId}"`,
            );
          }
        }
      }

      for (let tagIdx = 0; tagIdx < tagExternalIds.length; tagIdx += 1) {
        const tagExtId = tagExternalIds[tagIdx];
        if (tagExtId !== undefined && !tagIds.has(tagExtId)) {
          collector.add(
            `${path}.tagExternalIds[${tagIdx}]`,
            "dangling_reference",
            `Task references unknown tagExternalId "${tagExtId}"`,
          );
        }
      }

      if (
        externalId !== null &&
        projectExternalId !== null &&
        titleResult.ok &&
        descriptionResult.ok &&
        priorityResult.ok &&
        dueDateResult.ok &&
        dueTimeResult.ok
      ) {
        tasks.push({
          externalId,
          projectExternalId,
          parentExternalId,
          columnExternalId,
          title: titleResult.value,
          description: descriptionResult.value,
          priority: priorityResult.value,
          dueDate: dueDateResult.value,
          dueTime: dueTimeResult.value,
          completedAt,
          archivedAt,
          position,
          createdByExternalId,
          createdAt,
          updatedAt,
          assigneeExternalIds,
          responsibleExternalId,
          tagExternalIds,
          checklists,
          comments,
        });
      }
    }
  }

  for (let index = 0; index < tasks.length; index += 1) {
    const task = tasks[index];
    if (!task || task.parentExternalId === null) {
      continue;
    }
    const path = `tasks[${index}].parentExternalId`;
    if (task.parentExternalId === task.externalId) {
      collector.add(path, "self_parent", `Task "${task.externalId}" cannot be its own parent`);
      continue;
    }
    const parentProject = taskProjectMap.get(task.parentExternalId);
    if (parentProject === undefined) {
      collector.add(
        path,
        "dangling_reference",
        `Task references unknown parentExternalId "${task.parentExternalId}"`,
      );
      continue;
    }
    if (parentProject !== task.projectExternalId) {
      collector.add(
        path,
        "cross_project_parent",
        `Parent task "${task.parentExternalId}" belongs to a different project`,
      );
    }
  }

  detectParentCycles(tasks, collector);

  const notes: OpenTodoExportNote[] = [];
  const noteIds = new Set<string>();
  const rawNotes = validateOptionalArray(input.notes, "notes", OPENTODO_MAX_NOTES, collector);
  for (let index = 0; index < rawNotes.length; index += 1) {
    const entry = rawNotes[index];
    const path = `notes[${index}]`;
    if (!isRecord(entry)) {
      collector.add(path, "invalid_note", "Note entry must be an object");
      continue;
    }
    const externalId = validateExternalId(entry.externalId, `${path}.externalId`, collector);
    const projectExternalId = validateOptionalExternalId(
      entry.projectExternalId,
      `${path}.projectExternalId`,
      collector,
    );
    const titleResult = validateNoteTitle(entry.title);
    if (!titleResult.ok) {
      collector.add(`${path}.title`, titleResult.error, "Invalid note title");
    }
    const bodyResult =
      entry.body === undefined || entry.body === null
        ? ({ ok: true, value: "" } as const)
        : validateNoteBody(entry.body);
    if (!bodyResult.ok) {
      collector.add(`${path}.body`, bodyResult.error, "Invalid note body");
    }
    const pinnedResult =
      entry.pinned === undefined
        ? ({ ok: true, value: false } as const)
        : validateNotePinned(entry.pinned);
    if (!pinnedResult.ok) {
      collector.add(`${path}.pinned`, pinnedResult.error, "Invalid note pinned flag");
    }
    const createdByExternalId = validateOptionalExternalId(
      entry.createdByExternalId,
      `${path}.createdByExternalId`,
      collector,
    );
    const createdAt = validateOptionalIsoTimestamp(entry.createdAt, `${path}.createdAt`, collector);
    const updatedAt = validateOptionalIsoTimestamp(entry.updatedAt, `${path}.updatedAt`, collector);
    const archivedAt = validateOptionalIsoTimestamp(
      entry.archivedAt,
      `${path}.archivedAt`,
      collector,
    );
    if (externalId !== null) {
      if (noteIds.has(externalId)) {
        collector.add(
          `${path}.externalId`,
          "duplicate_external_id",
          `Duplicate note externalId "${externalId}"`,
        );
      } else {
        noteIds.add(externalId);
      }
    }
    if (projectExternalId !== null && !projectIds.has(projectExternalId)) {
      collector.add(
        `${path}.projectExternalId`,
        "dangling_reference",
        `Note references unknown projectExternalId "${projectExternalId}"`,
      );
    }
    if (externalId !== null && titleResult.ok && bodyResult.ok && pinnedResult.ok) {
      notes.push({
        externalId,
        projectExternalId,
        title: titleResult.value,
        body: bodyResult.value,
        pinned: pinnedResult.value,
        createdByExternalId,
        createdAt,
        updatedAt,
        archivedAt,
      });
    }
  }

  if (collector.errors.length > 0) {
    return { ok: false, errors: collector.errors };
  }

  return {
    ok: true,
    value: {
      format: OPENTODO_EXPORT_FORMAT,
      version: OPENTODO_EXPORT_VERSION,
      workspace,
      members,
      tags,
      projects,
      tasks,
      notes,
    },
  };
};
