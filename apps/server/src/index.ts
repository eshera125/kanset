import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { APP_NAME, APP_VERSION, type HealthResponse } from "@kanset/shared";

export const app = new Hono();

app.get("/api/health", (c) => {
  const body: HealthResponse = {
    name: APP_NAME,
    version: APP_VERSION,
    status: "ok",
  };
  return c.json(body);
});

app.get("/", (c) => c.text(`${APP_NAME} server — pre-alpha`));

const port = Number(process.env.PORT ?? 3000);

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`${APP_NAME} server listening on http://localhost:${info.port}`);
});
