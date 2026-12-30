import { Hono, type Context } from "hono";
import { getCookie } from "hono/cookie";
import type { DatabaseSync } from "node:sqlite";
import { APP_NAME, APP_VERSION, type HealthResponse } from "@kanset/shared";
import { AuthService, registerAuthRoutes } from "./auth";
import { SESSION_COOKIE_NAME } from "./auth/http";
import { AutomationsService, registerAutomationRoutes } from "./automations";
import { CalendarService, registerCalendarRoutes, type CalendarFetchOptions } from "./calendar";
import {
  loadCloudEntitlements,
  loadEditionConfig,
  loadMapsConfig,
  loadMcpConfig,
  loadWallpapersDir,
  loadWebDistDir,
  TENANT_ID_PATTERN,
  type MapsConfig,
  type McpConfig,
  type ServerEdition,
} from "./config";
import { E2eeService, registerE2eeRoutes } from "./e2ee";
import {
  EntitlementsService,
  registerEntitlementsRoutes,
  StaticCloudBillingProvider,
} from "./entitlements";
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
  readonly entitlements?: EntitlementsService;
}

export const createApp = (options: CreateAppOptions = {}): Hono => {
  const app = new Hono();
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    const isHtml = c.res.headers.get("content-type")?.startsWith("text/html");
    c.header("Referrer-Policy", isHtml ? "same-origin" : "no-referrer");
  });
  app.use("/api/*", async (c, next) => {
    const method = c.req.method;
    if (["GET", "HEAD", "OPTIONS"].includes(method) || c.req.path === "/api/mcp") {
      await next();
      return;
    }
    const origin = c.req.header("origin");
    const cookie = getCookie(c, SESSION_COOKIE_NAME);
    const bearer = /^Bearer\s+\S+$/i.test(c.req.header("authorization") ?? "");
    const createsSession = c.req.path === "/api/auth/login" || c.req.path === "/api/auth/register";
    if (!cookie && bearer && !createsSession) {
      await next();
      return;
    }
    if (origin === undefined) {
      if (["cross-site", "same-site"].includes(c.req.header("sec-fetch-site") ?? "")) {
        return c.json({ error: "origin_not_allowed" }, 403);
      }
    } else {
      try {
        const parsed = new URL(origin);
        const host = c.req.header("host") ?? new URL(c.req.url).host;
        if (
          (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
          parsed.origin !== origin ||
          parsed.username !== "" ||
          parsed.password !== "" ||
          parsed.host.toLowerCase() !== host.toLowerCase()
        ) {
          return c.json({ error: "origin_not_allowed" }, 403);
        }
      } catch {
        return c.json({ error: "origin_not_allowed" }, 403);
      }
    }
    await next();
  });
  const editionConfig =
    options.edition === undefined || (options.edition === "cloud" && options.tenantId === undefined)
      ? loadEditionConfig(process.env)
      : null;
  const edition = options.edition ?? editionConfig!.edition;
  const tenantId =
    options.tenantId !== undefined ? options.tenantId : (editionConfig?.tenantId ?? null);
  if (
    (tenantId !== null && (typeof tenantId !== "string" || !TENANT_ID_PATTERN.test(tenantId))) ||
    (edition === "cloud" && tenantId === null)
  ) {
    throw new Error("Invalid KANSET_TENANT_ID: must be valid and is required for cloud");
  }
  if (options.entitlements && !options.entitlements.matchesContext(options.db, edition, tenantId)) {
    throw new Error("Entitlements service does not match app context");
  }
  const entitlements =
    options.entitlements ??
    (options.db ? new EntitlementsService(options.db, edition, tenantId, options.now) : null);
  let initialization: Promise<void> | undefined;
  const initializeEntitlements = async (): Promise<void> => {
    if (options.entitlements || !options.db || !entitlements || edition !== "cloud") return;
    if (!initialization) {
      initialization = (async () => {
        const provider = new StaticCloudBillingProvider(loadCloudEntitlements(process.env));
        await entitlements.syncFromProvider(provider);
      })().catch((error: unknown) => {
        initialization = undefined;
        throw error;
      });
    }
    await initialization;
  };
  app.use("/api/auth/register", async (c, next) => {
    if (c.req.method === "POST") await initializeEntitlements();
    await next();
  });
  app.use("/api/auth/wallpaper", async (c, next) => {
    if (c.req.method === "PUT") await initializeEntitlements();
    await next();
  });
  app.use("/api/projects/:projectId/wallpaper", async (c, next) => {
    if (c.req.method === "POST") await initializeEntitlements();
    await next();
  });
  app.use("/api/workspaces/:id/wallpaper", async (c, next) => {
    if (c.req.method === "POST") await initializeEntitlements();
    await next();
  });
  app.use("/api/tasks/:id/cover", async (c, next) => {
    if (c.req.method === "PUT") await initializeEntitlements();
    await next();
  });
  app.use("/api/tasks/:id/duplicate", async (c, next) => {
    if (c.req.method === "POST") await initializeEntitlements();
    await next();
  });
  const service = options.db
    ? new AuthService({
        db: options.db,
        now: options.now,
        revoker: options.syncAccessRevoker,
        wallpapersDir: options.wallpapersDir ?? loadWallpapersDir(process.env),
        entitlements: entitlements ?? undefined,
      })
    : null;
  const workspaceService = options.db
    ? new WorkspaceService({
        db: options.db,
        now: options.now,
        revoker: options.syncAccessRevoker,
        wallpapersDir: options.wallpapersDir ?? loadWallpapersDir(process.env),
        entitlements: entitlements ?? undefined,
      })
    : null;
  const projectService = options.db
    ? new ProjectService({
        db: options.db,
        now: options.now,
        revoker: options.syncAccessRevoker,
        wallpapersDir: options.wallpapersDir ?? loadWallpapersDir(process.env),
        entitlements: entitlements ?? undefined,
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
        wallpapersDir: options.wallpapersDir ?? loadWallpapersDir(process.env),
        entitlements: entitlements ?? undefined,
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
        wallpapersDir: options.wallpapersDir ?? loadWallpapersDir(process.env),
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
  registerEntitlementsRoutes(app, service, entitlements, initializeEntitlements);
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
