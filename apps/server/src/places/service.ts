import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  PLACE_LIST_DEFAULT_LIMIT,
  PLACE_LIST_MAX_LIMIT,
  validatePlaceAddress,
  validatePlaceCoordinates,
  validatePlaceName,
  type PlaceDto,
  type PlaceListResponse,
  type PlaceTasksResponse,
  type ValidationResult,
} from "@kanset/shared";
import { HttpError } from "../errors";
import { SyncMaterializer } from "../sync/materializer";
import type { SyncAccessRevoker } from "../sync/registry";
import { TaskService } from "../tasks/service";

export type PlaceErrorCode =
  | "invalid_input"
  | "workspace_not_found"
  | "workspace_not_team"
  | "forbidden"
  | "place_not_found"
  | "maps_disabled"
  | "geocoder_unavailable"
  | "service_unavailable";

export class PlaceError extends HttpError {
  readonly code: PlaceErrorCode;

  constructor(code: PlaceErrorCode, status: number) {
    super(code, status);
    this.name = "PlaceError";
    this.code = code;
  }
}

export interface PlacesServiceOptions {
  readonly db: DatabaseSync;
  readonly now?: () => Date;
  readonly revoker?: SyncAccessRevoker;
  readonly onTaskPlaceChanged?: (documentName: string) => void;
}

export interface CreatePlaceInput {
  readonly name?: unknown;
  readonly address?: unknown;
  readonly lat?: unknown;
  readonly lon?: unknown;
}

export interface UpdatePlaceInput extends CreatePlaceInput {}

export interface PlaceListQueryInput {
  readonly limit?: unknown;
  readonly offset?: unknown;
}

interface PlaceRow {
  id: string;
  workspace_id: string;
  name: string;
  address: string | null;
  lat: number | null;
  lon: number | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

const PLACE_SELECT =
  "SELECT id, workspace_id, name, address, lat, lon, created_by, created_at, updated_at " +
  "FROM places ";

const invalidInput: () => never = () => {
  throw new PlaceError("invalid_input", 400);
};

const unwrap = <T>(result: ValidationResult<T>): T => {
  if (!result.ok) {
    return invalidInput();
  }
  return result.value;
};

const parseNonNegativeInt = (raw: unknown, fallback: number, min: number, max: number): number => {
  if (raw === undefined || raw === null || raw === "") {
    return fallback;
  }
  let value: number;
  if (typeof raw === "number") {
    value = raw;
  } else if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    value = Number(raw.trim());
  } else {
    return invalidInput();
  }
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return invalidInput();
  }
  return value;
};

export class PlacesService {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private readonly syncMaterializer: SyncMaterializer;
  private readonly taskService: TaskService;
  private readonly onTaskPlaceChanged?: (documentName: string) => void;

  constructor({ db, now, revoker, onTaskPlaceChanged }: PlacesServiceOptions) {
    this.db = db;
    this.now = now ?? (() => new Date());
    this.syncMaterializer = new SyncMaterializer({ db, now: this.now });
    this.taskService = new TaskService({ db, now: this.now, revoker });
    this.onTaskPlaceChanged = onTaskPlaceChanged;
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private findWorkspaceMembership(
    userId: string,
    workspaceId: string,
  ): { kind: string; role: string } | undefined {
    return this.db
      .prepare(
        "SELECT w.kind AS kind, wm.role AS role FROM workspaces w " +
          "JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = ? " +
          "WHERE w.id = ?",
      )
      .get(userId, workspaceId) as { kind: string; role: string } | undefined;
  }

  private requireWorkspaceMembership(
    userId: string,
    workspaceId: string,
  ): { workspaceId: string; role: string } {
    const membership = this.findWorkspaceMembership(userId, workspaceId);
    if (membership) {
      if (membership.kind !== "team") {
        throw new PlaceError("workspace_not_team", 400);
      }
      return { workspaceId, role: membership.role };
    }
    const workspace = this.db
      .prepare("SELECT kind FROM workspaces WHERE id = ?")
      .get(workspaceId) as { kind: string } | undefined;
    if (!workspace || workspace.kind !== "team") {
      throw new PlaceError("workspace_not_found", 404);
    }
    throw new PlaceError("forbidden", 403);
  }

  private getPlaceRow(placeId: string): PlaceRow | undefined {
    const row = this.db.prepare(`${PLACE_SELECT}WHERE id = ?`).get(placeId);
    return row as unknown as PlaceRow | undefined;
  }

  private requirePlaceRead(
    userId: string,
    placeId: string,
  ): { row: PlaceRow; workspaceRole: string } {
    const row = this.getPlaceRow(placeId);
    if (!row) {
      throw new PlaceError("place_not_found", 404);
    }
    const membership = this.findWorkspaceMembership(userId, row.workspace_id);
    if (!membership) {
      throw new PlaceError("place_not_found", 404);
    }
    if (membership.kind !== "team") {
      throw new PlaceError("workspace_not_team", 400);
    }
    return { row, workspaceRole: membership.role };
  }

  private requirePlaceWrite(
    userId: string,
    placeId: string,
  ): { row: PlaceRow; workspaceRole: string } {
    const access = this.requirePlaceRead(userId, placeId);
    if (
      access.row.created_by !== userId &&
      access.workspaceRole !== "owner" &&
      access.workspaceRole !== "admin"
    ) {
      throw new PlaceError("forbidden", 403);
    }
    return access;
  }

  private toPlaceDto(row: PlaceRow): PlaceDto {
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      name: row.name,
      address: row.address,
      lat: row.lat === null ? null : Number(row.lat),
      lon: row.lon === null ? null : Number(row.lon),
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private parseListQuery(input: PlaceListQueryInput): { limit: number; offset: number } {
    return {
      limit: parseNonNegativeInt(input.limit, PLACE_LIST_DEFAULT_LIMIT, 1, PLACE_LIST_MAX_LIMIT),
      offset: parseNonNegativeInt(input.offset, 0, 0, Number.MAX_SAFE_INTEGER),
    };
  }

  listWorkspacePlaces(
    userId: string,
    workspaceId: string,
    input: PlaceListQueryInput = {},
  ): PlaceListResponse {
    const membership = this.requireWorkspaceMembership(userId, workspaceId);
    const query = this.parseListQuery(input);
    const totalRow = this.db
      .prepare("SELECT COUNT(*) AS count FROM places WHERE workspace_id = ?")
      .get(membership.workspaceId) as { count: number };
    const rows = this.db
      .prepare(
        `${PLACE_SELECT}WHERE workspace_id = ? ` +
          "ORDER BY name COLLATE NOCASE ASC, created_at ASC, id ASC LIMIT ? OFFSET ?",
      )
      .all(membership.workspaceId, query.limit, query.offset) as unknown as PlaceRow[];
    return {
      places: rows.map((row) => this.toPlaceDto(row)),
      total: Number(totalRow.count),
      limit: query.limit,
      offset: query.offset,
    };
  }

  createPlace(userId: string, workspaceId: string, input: CreatePlaceInput): PlaceDto {
    const membership = this.requireWorkspaceMembership(userId, workspaceId);
    const name = unwrap(validatePlaceName(input.name));
    const address = unwrap(validatePlaceAddress(input.address));
    const coordinates = unwrap(validatePlaceCoordinates(input.lat, input.lon));
    const placeId = randomUUID();
    const now = this.nowIso();
    this.db
      .prepare(
        "INSERT INTO places (id, workspace_id, name, address, lat, lon, created_by, " +
          "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        placeId,
        membership.workspaceId,
        name,
        address,
        coordinates.lat,
        coordinates.lon,
        userId,
        now,
        now,
      );
    return this.toPlaceDto(this.getPlaceRow(placeId) as PlaceRow);
  }

  getPlace(userId: string, placeId: string): PlaceDto {
    const { row } = this.requirePlaceRead(userId, placeId);
    return this.toPlaceDto(row);
  }

  updatePlace(userId: string, placeId: string, input: UpdatePlaceInput): PlaceDto {
    const { row } = this.requirePlaceWrite(userId, placeId);
    const name = input.name === undefined ? row.name : unwrap(validatePlaceName(input.name));
    const address =
      input.address === undefined ? row.address : unwrap(validatePlaceAddress(input.address));
    let lat = row.lat;
    let lon = row.lon;
    if (input.lat !== undefined || input.lon !== undefined) {
      const rawLat = input.lat === undefined ? row.lat : input.lat;
      const rawLon = input.lon === undefined ? row.lon : input.lon;
      const coordinates = unwrap(validatePlaceCoordinates(rawLat, rawLon));
      lat = coordinates.lat;
      lon = coordinates.lon;
    }
    if (name === row.name && address === row.address && lat === row.lat && lon === row.lon) {
      return this.toPlaceDto(row);
    }
    const now = this.nowIso();
    this.db
      .prepare(
        "UPDATE places SET name = ?, address = ?, lat = ?, lon = ?, updated_at = ? WHERE id = ?",
      )
      .run(name, address, lat, lon, now, row.id);
    return this.toPlaceDto(this.getPlaceRow(row.id) as PlaceRow);
  }

  deletePlace(userId: string, placeId: string): void {
    const { row } = this.requirePlaceWrite(userId, placeId);
    const now = this.nowIso();
    const affectedTaskRows = this.db
      .prepare("SELECT id FROM tasks WHERE place_id = ? ORDER BY id ASC")
      .all(row.id) as unknown as { id: string }[];
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM places WHERE id = ?").run(row.id);
      const updateTask = this.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?");
      for (const task of affectedTaskRows) {
        updateTask.run(now, task.id);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    for (const task of affectedTaskRows) {
      const documentName = `task:${task.id}`;
      this.syncMaterializer.syncDocumentFromReadModel(documentName);
      this.onTaskPlaceChanged?.(documentName);
    }
  }

  listPlaceTasks(
    userId: string,
    placeId: string,
    input: PlaceListQueryInput = {},
  ): PlaceTasksResponse {
    const { row } = this.requirePlaceRead(userId, placeId);
    const query = this.parseListQuery(input);
    return this.taskService.listTasksByPlace(userId, row.id, query);
  }
}
