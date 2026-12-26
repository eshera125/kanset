import type { Server as HttpServer } from "node:http";
import { serve } from "@hono/node-server";
import { APP_NAME } from "@kanset/shared";
import { createApp } from "./app";
import { loadServerConfig } from "./config";
import { openDatabase, runMigrations } from "./db";
import { ConnectionRegistry, SyncGateway } from "./sync";

const config = loadServerConfig();
const db = openDatabase(config.databasePath);
runMigrations(db);
const registry = new ConnectionRegistry();
const app = createApp({ db, syncAccessRevoker: registry });
const gateway = new SyncGateway({ db, registry });

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`${APP_NAME} server listening on http://localhost:${info.port}`);
}) as unknown as HttpServer;

server.on("upgrade", (request, socket, head) => {
  gateway.handleUpgrade(request, socket, head);
});
