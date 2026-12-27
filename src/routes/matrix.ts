import { env } from "cloudflare:workers";
import { Hono } from "hono";
import type { MatrixAggregateRow } from "../lib/aggregate.ts";
import { deriveCellStatus } from "../lib/aggregate.ts";
import {
  engineSchema,
  gpuVendorSchema,
  modalitySchema,
  osFamilySchema,
  parseTrainingProfile,
  vramTierSchema,
} from "../schema/report.ts";

export const matrixRoute = new Hono();

matrixRoute.get("/matrix", async (c) => {
  const conditions: Array<string> = [];
  const params: Array<string | number> = [];

  const vendor = c.req.query("vendor");
  if (vendor) {
    const parsed = gpuVendorSchema.safeParse(vendor);
    if (!parsed.success) {
      return c.json({ error: "Invalid vendor filter." }, 400);
    }
    conditions.push(`gpu_vendor = ?${params.length + 1}`);
    params.push(parsed.data);
  }

  const os = c.req.query("os");
  if (os) {
    const parsed = osFamilySchema.safeParse(os);
    if (!parsed.success) {
      return c.json({ error: "Invalid os filter." }, 400);
    }
    conditions.push(`os_family = ?${params.length + 1}`);
    params.push(parsed.data);
  }

  const engine = c.req.query("engine");
  if (engine) {
    const parsed = engineSchema.safeParse(engine);
    if (!parsed.success) {
      return c.json({ error: "Invalid engine filter." }, 400);
    }
    conditions.push(`engine = ?${params.length + 1}`);
    params.push(parsed.data);
  }

  const modality = c.req.query("modality");
  if (modality) {
    const parsed = modalitySchema.safeParse(modality);
    if (!parsed.success) {
      return c.json({ error: "Invalid modality filter." }, 400);
    }
    conditions.push(`modality = ?${params.length + 1}`);
    params.push(parsed.data);
  }

  const vramTier = c.req.query("vram_tier");
  if (vramTier) {
    const parsed = vramTierSchema.safeParse(vramTier);
    if (!parsed.success) {
      return c.json({ error: "Invalid vram_tier filter." }, 400);
    }
    conditions.push(`vram_tier = ?${params.length + 1}`);
    params.push(parsed.data);
  }

  const modelId = c.req.query("model_id");
  if (modelId) {
    conditions.push(`model_id = ?${params.length + 1}`);
    params.push(modelId);
  }

  if (c.req.query("verified_only") === "true") {
    conditions.push("verified_pass_count > 0");
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const query = `
    SELECT
      model_id,
      gpu_slug,
      os_family,
      accel_backend,
      engine,
      gpu_vendor,
      gpu_display,
      vram_tier,
      vram_total_mb,
      modality,
      total_runs,
      pass_count,
      oom_count,
      fail_count,
      verified_pass_count,
      avg_steps_per_sec,
      max_peak_vram_mb,
      sample_working_profile_json,
      last_reported_at
    FROM matrix_aggregates
    ${whereClause}
    ORDER BY model_id ASC, gpu_vendor ASC, vram_total_mb ASC, gpu_slug ASC
  `;

  const result = await env.DB.prepare(query)
    .bind(...params)
    .all<MatrixAggregateRow>();

  const cells = result.results.map((row) => ({
    model_id: row.model_id,
    gpu_slug: row.gpu_slug,
    gpu_vendor: row.gpu_vendor,
    gpu_display: row.gpu_display,
    vram_tier: row.vram_tier,
    vram_total_mb: row.vram_total_mb,
    os_family: row.os_family,
    accel_backend: row.accel_backend,
    engine: row.engine,
    modality: row.modality,
    status: deriveCellStatus(row),
    total_runs: row.total_runs,
    pass_count: row.pass_count,
    oom_count: row.oom_count,
    fail_count: row.fail_count,
    verified_pass_count: row.verified_pass_count,
    avg_steps_per_sec: row.avg_steps_per_sec,
    max_peak_vram_mb: row.max_peak_vram_mb,
    sample_working_profile: parseTrainingProfile(row.sample_working_profile_json),
    last_reported_at: row.last_reported_at,
  }));

  c.header("Cache-Control", "public, max-age=300, stale-while-revalidate=600");
  return c.json({
    generated_at: new Date().toISOString(),
    count: cells.length,
    cells,
  });
});
