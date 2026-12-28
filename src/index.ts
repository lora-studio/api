import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { adminRoute } from "./routes/admin.ts";
import { datasetReportsRoute } from "./routes/dataset-reports.ts";
import { healthRoute } from "./routes/health.ts";
import { matrixRoute } from "./routes/matrix.ts";
import { modelReportsRoute } from "./routes/model-reports.ts";
import { reportsRoute } from "./routes/reports.ts";
import { statsRoute } from "./routes/stats.ts";

const app = new Hono();

app.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
});

app.use(
  "/api/*",
  cors({
    origin: (origin) => {
      const allowed = env.CORS_ORIGINS.split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      return allowed.includes(origin) ? origin : "";
    },
    allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "X-Maintainer-Token"],
    maxAge: 86_400,
  }),
);

app.get("/", (c) =>
  c.json({
    name: "lora-studio-api",
    version: "0.1.0",
    endpoints: [
      "GET /api/v1/health",
      "POST /api/v1/reports",
      "GET /api/v1/matrix",
      "GET /api/v1/models/:modelId/reports",
      "POST /api/v1/dataset/reports",
      "GET /api/v1/dataset/matrix",
      "GET /api/v1/dataset/models/:modelId/reports",
      "GET /api/v1/stats",
    ],
    docs: "https://github.com/lora-studio/api",
  }),
);

app.route("/api/v1", healthRoute);
app.route("/api/v1", reportsRoute);
app.route("/api/v1", datasetReportsRoute);
app.route("/api/v1", matrixRoute);
app.route("/api/v1", modelReportsRoute);
app.route("/api/v1", statsRoute);
app.route("/api/v1/admin", adminRoute);

app.notFound((c) => c.json({ error: "Not found" }, 404));

app.onError((error, c) => {
  console.error("Unhandled Worker error:", error);
  return c.json({ error: "Internal server error" }, 500);
});

export default {
  fetch: app.fetch,
} satisfies ExportedHandler;
