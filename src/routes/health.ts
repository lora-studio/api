import { env } from "cloudflare:workers";
import { Hono } from "hono";

export const healthRoute = new Hono();

healthRoute.get("/health", async (c) => {
  await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
  return c.json({
    status: "ok",
    db: "ok",
    timestamp: new Date().toISOString(),
  });
});
