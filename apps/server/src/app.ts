import { Hono, type Context } from "hono";
import type { DatabaseSync } from "node:sqlite";
import { APP_NAME, APP_VERSION, type HealthResponse } from "@kanset/shared";
import { AuthService, registerAuthRoutes } from "./auth";
import { AutomationsService, registerAutomationRoutes } from "./automations";
import { CalendarService, registerCalendarRoutes, type CalendarFetchOptions } from "./calendar";
import {
  loadEditionConfig,
  loadMapsConfig,
  loadMcpConfig,
  loadWallpapersDir,
  loadWebDistDir,
  type MapsConfig,
  type McpConfig,
  type ServerEdition,
} from "./config";
import { E2eeService, registerE2eeRoutes } from "./e2ee";
import { FieldsService, registerFieldRoutes } from "./fields";
import { McpService, registerMcpRoutes } from "./mcp";
import { NotesService, registerNoteRoutes } from "./notes";
import {
  createMailerFromEnv,
  DisabledMailer,
  NotificationService,
  registerNotificationRoutes,
  type Mailer,
} from "./notifications";
import { GeocoderService, PlacesService, registerPlaceRoutes } from "./places";
import { ProjectService, registerProjectRoutes } from "./projects";
import { ReseedService, registerReseedRoutes } from "./reseed";
import { registerStaticAssetRoutes } from "./static";
import { TaskService, registerTaskRoutes } from "./tasks";
import type { SyncAccessRevoker } from "./sync/registry";
import { ViewsService, registerViewRoutes } from "./views";
import { WorkspaceService, registerWorkspaceRoutes } from "./workspaces";

export interface CreateAppOptions {
  readonly db?: DatabaseSync;
  readonly now?: () => Date;
  readonly secureCookies?: boolean;
  readonly syncAccessRevoker?: SyncAccessRevoker;
  readonly onTaskPlaceChanged?: (documentName: string) => void;
  readonly mapsConfig?: MapsConfig;
  readonly mcpConfig?: Partial<McpConfig>;
  readonly calendarFetch?: CalendarFetchOptions;
  readonly mailer?: Mailer;
  readonly notifications?: NotificationService;
  readonly wallpapersDir?: string;
  readonly reseedMaxBodyBytes?: number;
  readonly webDistDir?: string | null;
  readonly edition?: ServerEdition;
  readonly tenantId?: string | null;
}

export const createApp = (options: CreateAppOptions = {}): Hono => {
  const app = new Hono();
  const service = options.db
    ? new AuthService({
        db: options.db,
        now: options.now,
        revoker: options.syncAccessRevoker,
      })
    : null;
  const workspaceService = options.db
    ? new WorkspaceService({
        db: options.db,
        now: options.now,
        revoker: options.syncAccessRevoker,
        wallpapersDir: options.wallpapersDir ?? loadWallpapersDir(process.env),
      })
    : null;
  const projectService = options.db
    ? new ProjectService({
        db: options.db,
        now: options.now,
        revoker: options.syncAccessRevoker,
        wallpapersDir: options.wallpapersDir ?? loadWallpapersDir(process.env),
      })
    : null;
  const notificationsService = options.db
    ? (options.notifications ??
      new NotificationService({
        db: options.db,
        now: options.now,
        mailer: options.mailer ?? createMailerFromEnv(process.env),
      }))
    : null;
  const taskService = options.db
    ? new TaskService({
        db: options.db,
        now: options.now,
        revoker: options.syncAccessRevoker,
        notifications: notificationsService ?? undefined,
      })
    : null;
  const fieldsService = options.db
    ? new FieldsService({
        db: options.db,
        now: options.now,
        revoker: options.syncAccessRevoker,
      })
    : null;
  const viewsService =
    options.db && taskService
      ? new ViewsService({
          db: options.db,
          taskService,
          now: options.now,
          revoker: options.syncAccessRevoker,
        })
      : null;
  const automationsService = options.db
    ? new AutomationsService({
        db: options.db,
        now: options.now,
      })
    : null;
  const notesService = options.db
    ? new NotesService({
        db: options.db,
        now: options.now,
        revoker: options.syncAccessRevoker,
      })
    : null;
  const placesService = options.db
    ? new PlacesService({
        db: options.db,
        now: options.now,
        revoker: options.syncAccessRevoker,
        onTaskPlaceChanged: options.onTaskPlaceChanged,
      })
    : null;
  const mapsConfig = options.mapsConfig ?? loadMapsConfig(process.env);
  const geocoderService = new GeocoderService({ config: mapsConfig });
  const calendarService = options.db
    ? new CalendarService({
        ...(options.calendarFetch ?? {}),
        db: options.db,
        now: options.now,
      })
    : null;
  const e2eeService = options.db
    ? new E2eeService({
        db: options.db,
        now: options.now,
      })
    : null;
  const reseedService = options.db
    ? new ReseedService({
        db: options.db,
        now: options.now,
        revoker: options.syncAccessRevoker,
      })
    : null;
  const mcpConfig: McpConfig = {
    ...loadMcpConfig(process.env),
    ...(options.mcpConfig ?? {}),
  };
  // MCP task mutations must never trigger outbound SMTP/network actions.
  const mcpNotificationsService = options.db
    ? new NotificationService({
        db: options.db,
        now: options.now,
        mailer: new DisabledMailer(),
      })
    : null;
  const mcpTaskService = options.db
    ? new TaskService({
        db: options.db,
        now: options.now,
        revoker: options.syncAccessRevoker,
        notifications: mcpNotificationsService ?? undefined,
      })
    : null;
  const mcpService =
    options.db && workspaceService && projectService && mcpTaskService && notesService
      ? new McpService({
          db: options.db,
          now: options.now,
          config: mcpConfig,
          workspaceService,
          projectService,
          taskService: mcpTaskService,
          notesService,
        })
      : null;

  const resolveEdition = (): { edition: ServerEdition; tenantId: string | null } => {
    if (options.edition === undefined && options.tenantId === undefined) {
      return loadEditionConfig(process.env);
    }
    if (options.edition === undefined) {
      return {
        edition: loadEditionConfig(process.env).edition,
        tenantId: options.tenantId ?? null,
      };
    }
    if (options.tenantId !== undefined) {
      return { edition: options.edition, tenantId: options.tenantId };
    }
    if (options.edition === "self_hosted") {
      return { edition: "self_hosted", tenantId: null };
    }
    return { edition: "cloud", tenantId: loadEditionConfig(process.env).tenantId };
  };
  const { edition, tenantId } = resolveEdition();

  app.get("/api/health", (c) => {
    const body: HealthResponse = {
      name: APP_NAME,
      version: APP_VERSION,
      status: "ok",
    };
    return c.json(body);
  });

  app.get("/api/ready", (c) => {
    try {
      if (!options.db) {
        return c.json({ status: "unavailable" }, 503);
      }
      options.db.prepare("SELECT 1").get();
      return c.json({ status: "ready", edition, tenantId }, 200);
    } catch {
      return c.json({ status: "unavailable" }, 503);
    }
  });

  registerAuthRoutes(app, {
    service,
    secureCookies: options.secureCookies ?? process.env.NODE_ENV === "production",
  });
  registerWorkspaceRoutes(app, { authService: service, workspaceService });
  registerE2eeRoutes(app, { authService: service, e2eeService });
  registerReseedRoutes(app, {
    authService: service,
    reseedService,
    maxBodyBytes: options.reseedMaxBodyBytes,
  });
  registerProjectRoutes(app, { authService: service, projectService });
  registerTaskRoutes(app, { authService: service, taskService });
  registerViewRoutes(app, { authService: service, viewsService });
  registerFieldRoutes(app, { authService: service, fieldsService });
  registerAutomationRoutes(app, { authService: service, automationsService });
  registerNoteRoutes(app, { authService: service, notesService });
  registerPlaceRoutes(app, { authService: service, placesService, geocoderService });
  registerCalendarRoutes(app, { authService: service, calendarService });
  registerNotificationRoutes(app, { authService: service, notificationsService });
  registerMcpRoutes(app, { authService: service, mcpService });

  const notFoundApi = (c: Context) => c.json({ error: "not_found" }, 404);
  app.all("/api", notFoundApi);
  app.all("/api/*", notFoundApi);

  const webDistDir =
    options.webDistDir !== undefined ? options.webDistDir : loadWebDistDir(process.env);
  const staticEnabled = webDistDir !== null && registerStaticAssetRoutes(app, webDistDir);
  if (!staticEnabled) {
    app.get("/", (c) => c.text(`${APP_NAME} server — pre-alpha`));
  }

  return app;
};
