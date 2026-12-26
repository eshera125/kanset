import { serve } from "@hono/node-server";
import { APP_NAME } from "@kanset/shared";
import { createApp } from "./app";

const app = createApp();
const port = Number(process.env.PORT ?? 3000);

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`${APP_NAME} server listening on http://localhost:${info.port}`);
});
