import { Hono } from "hono";
import type { DatabaseSync } from "node:sqlite";
import { APP_NAME, APP_VERSION, type HealthResponse } from "@kanset/shared";
import { AuthService, registerAuthRoutes } from "./auth";
import { AutomationsService, registerAutomationRoutes } from "./automations";
import { CalendarService, registerCalendarRoutes, type CalendarFetchOptions } from "./calendar";
import { loadMapsConfig, loadWallpapersDir, type MapsConfig } from "./config";
import { E2eeService, registerE2eeRoutes } from "./e2ee";
import { FieldsService, registerFieldRoutes } from "./fields";
import { NotesService, registerNoteRoutes } from "./notes";
import {
  createMailerFromEnv,
  NotificationService,
  registerNotificationRoutes,
  type Mailer,
} from "./notifications";
import { GeocoderService, PlacesService, registerPlaceRoutes } from "./places";
import { ProjectService, registerProjectRoutes } from "./projects";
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
  readonly calendarFetch?: CalendarFetchOptions;
  readonly mailer?: Mailer;
  readonly notifications?: NotificationService;
  readonly wallpapersDir?: string;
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

  app.get("/api/health", (c) => {
    const body: HealthResponse = {
      name: APP_NAME,
      version: APP_VERSION,
      status: "ok",
    };
    return c.json(body);
  });

  registerAuthRoutes(app, {
    service,
    secureCookies: options.secureCookies ?? process.env.NODE_ENV === "production",
  });
  registerWorkspaceRoutes(app, { authService: service, workspaceService });
  registerE2eeRoutes(app, { authService: service, e2eeService });
  registerProjectRoutes(app, { authService: service, projectService });
  registerTaskRoutes(app, { authService: service, taskService });
  registerViewRoutes(app, { authService: service, viewsService });
  registerFieldRoutes(app, { authService: service, fieldsService });
  registerAutomationRoutes(app, { authService: service, automationsService });
  registerNoteRoutes(app, { authService: service, notesService });
  registerPlaceRoutes(app, { authService: service, placesService, geocoderService });
  registerCalendarRoutes(app, { authService: service, calendarService });
  registerNotificationRoutes(app, { authService: service, notificationsService });

  app.get("/", (c) => c.text(`${APP_NAME} server — pre-alpha`));

  return app;
};
