export const APP_NAME = "KanSet";
export const APP_VERSION = "0.0.0";
export const APP_TAGLINE = "Local-first team task management";

export type WorkspaceKind = "personal" | "team";
export type WorkspaceRole = "owner" | "admin" | "member";
export type TaskPriority = "none" | "low" | "medium" | "high" | "urgent";

export interface HealthResponse {
  name: string;
  version: string;
  status: "ok";
}

export type {
  Checklist,
  ChecklistItem,
  ParentValidationError,
  ParentValidationInput,
  ParentValidationResult,
  Task,
  TaskTitleError,
  TaskTitleValidationResult,
} from "./tasks";
export { TASK_TITLE_MAX_LENGTH, validateParent, validateTaskTitle } from "./tasks";
