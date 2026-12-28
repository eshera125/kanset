import type { Server as HttpServer } from "node:http";
import { existsSync } from "node:fs";
import { serve } from "@hono/node-server";
import { APP_NAME } from "@kanset/shared";
import { createApp } from "./app";
import { loadBackupConfig } from "./backups/config";
import { backupDue, BackupService } from "./backups/service";
import { provisionBackupVolumes } from "./backups/volumes";
import { AutomationsService } from "./automations";
import { loadServerConfig } from "./config";
import { openDatabase, runMigrations } from "./db";
import { createMailerFromEnv, NotificationService } from "./notifications";
import { ConnectionRegistry, SyncGateway } from "./sync";

const config = loadServerConfig();
const newInstance = !existsSync(config.databasePath);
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
  webDistDir: config.webDistDir,
  edition: config.edition,
  tenantId: config.tenantId,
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

const backupConfig = loadBackupConfig(process.env, config.databasePath);
if (backupConfig)
  provisionBackupVolumes(
    db,
    {
      attachments: backupConfig.attachments,
      wallpapers: config.wallpapersDir,
    },
    newInstance,
  );
const backupService = backupConfig
  ? new BackupService({
      db,
      drive: backupConfig.drive,
      attachments: backupConfig.attachments,
      wallpapers: config.wallpapersDir,
      passphrase: backupConfig.passphrase,
      retention: backupConfig.retention,
    })
  : null;
const backupTimer =
  backupConfig && backupService
    ? setInterval(() => {
        const state = db
          .prepare(
            "SELECT last_status, last_started_at, lease_expires_at FROM backup_job WHERE id = 1",
          )
          .get() as {
          last_status: string;
          last_started_at: string | null;
          lease_expires_at: string | null;
        };
        if (backupDue(state, Date.now(), backupConfig.intervalMs)) {
          void backupService
            .run()
            .catch(() =>
              console.error("backup job failed; inspect configuration and Drive access"),
            );
        }
      }, 60_000)
    : null;
backupTimer?.unref();

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`${APP_NAME} server listening on http://localhost:${info.port}`);
}) as unknown as HttpServer;

server.on("close", () => {
  clearInterval(automationSweepTimer);
  clearInterval(notificationSweepTimer);
  if (backupTimer) clearInterval(backupTimer);
});

server.on("upgrade", (request, socket, head) => {
  gateway.handleUpgrade(request, socket, head);
});

let shuttingDown = false;
const shutdown = async (): Promise<void> => {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  clearInterval(automationSweepTimer);
  clearInterval(notificationSweepTimer);
  if (backupTimer) {
    clearInterval(backupTimer);
  }
  const serverClosed = new Promise<void>((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
    server.closeIdleConnections?.();
  });
  try {
    await gateway.destroy();
    await serverClosed;
  } catch (error) {
    console.error("graceful shutdown failed", error instanceof Error ? error.message : error);
  } finally {
    try {
      db.close();
    } catch (error) {
      console.error("database close failed", error instanceof Error ? error.message : error);
    }
    process.off("SIGTERM", handleSignal);
    process.off("SIGINT", handleSignal);
  }
};

function handleSignal(): void {
  void shutdown();
}
process.on("SIGTERM", handleSignal);
process.on("SIGINT", handleSignal);
