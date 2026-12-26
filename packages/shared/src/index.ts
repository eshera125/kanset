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
