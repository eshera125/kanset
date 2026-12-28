import type { Server as HttpServer } from "node:http";
import { serve } from "@hono/node-server";
import { APP_NAME } from "@kanset/shared";
import { createApp } from "./app";
import { AutomationsService } from "./automations";
import { loadServerConfig } from "./config";
import { openDatabase, runMigrations } from "./db";
import { createMailerFromEnv, NotificationService } from "./notifications";
import { ConnectionRegistry, SyncGateway } from "./sync";

const config = loadServerConfig();
const db = openDatabase(config.databasePath);
runMigrations(db);
const registry = new ConnectionRegistry();
const notificationsService = new NotificationService({
  db,
  mailer: createMailerFromEnv(process.env),
});
const gateway = new SyncGateway({ db, registry, notifications: notificationsService });
const app = createApp({
  db,
  notifications: notificationsService,
  syncAccessRevoker: registry,
  wallpapersDir: config.wallpapersDir,
  mcpConfig: config.mcp,
  onTaskPlaceChanged: (documentName) => gateway.refreshTaskPlace(documentName),
});

const automationSweepIntervalMs = 60_000;
const automationsService = new AutomationsService({ db });
const automationSweepTimer = setInterval(() => {
  try {
    automationsService.runScheduledAutomations();
  } catch (error) {
    console.error("automation sweep failed", error instanceof Error ? error.message : error);
  }
}, automationSweepIntervalMs);
automationSweepTimer.unref?.();

const notificationSweepIntervalMs = 60_000;
const notificationSweepTimer = setInterval(() => {
  try {
    notificationsService.runScheduledNotifications();
  } catch (error) {
    console.error("notification sweep failed", error instanceof Error ? error.message : error);
  }
}, notificationSweepIntervalMs);
notificationSweepTimer.unref?.();

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`${APP_NAME} server listening on http://localhost:${info.port}`);
}) as unknown as HttpServer;

server.on("close", () => {
  clearInterval(automationSweepTimer);
  clearInterval(notificationSweepTimer);
});

server.on("upgrade", (request, socket, head) => {
  gateway.handleUpgrade(request, socket, head);
});
