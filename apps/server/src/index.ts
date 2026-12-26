import { serve } from "@hono/node-server";
import { APP_NAME } from "@kanset/shared";
import { createApp } from "./app";
import { loadServerConfig } from "./config";
import { openDatabase, runMigrations } from "./db";

const config = loadServerConfig();
const db = openDatabase(config.databasePath);
runMigrations(db);
const app = createApp({ db });

serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`${APP_NAME} server listening on http://localhost:${info.port}`);
});
