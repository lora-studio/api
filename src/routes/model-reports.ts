import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { osFamilySchema, outcomeSchema, parseTrainingProfile } from "../schema/report.ts";

export const modelReportsRoute = new Hono();

interface ReportRow {
  id: string;
  created_at: string;
  verified: number;
  app_version: string;
  run_mode: string;
  model_id: string;
  model_arch: string;
  modality: string;
  preset_id: string | null;
  engine: string;
  engine_version: string | null;
  gpu_vendor: string;
  gpu_slug: string;
  gpu_display: string;
  gpu_count: number;
  vram_tier: string;
  vram_total_mb: number;
  ram_total_gb: number;
  cpu_arch: string;
  os_family: string;
  os_label: string;
  accel_backend: string;
  cuda_version: string | null;
  rocm_version: string | null;
  driver_version: string | null;
  torch_version: string | null;
  python_minor: string | null;
  outcome: string;
  failure_code: string | null;
  steps_completed: number;
  steps_total: number;
  avg_steps_per_sec: number | null;
  peak_vram_mb: number | null;
  peak_ram_mb: number | null;
  duration_sec: number | null;
  profile_json: string;
}

function parseIntParam(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!raw) {
    return fallback;
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, value));
}

modelReportsRoute.get("/models/:modelId/reports", async (c) => {
  const modelId = c.req.param("modelId");
  const conditions: Array<string> = ["model_id = ?1"];
  const params: Array<string | number> = [modelId];

  const gpuSlug = c.req.query("gpu_slug");
  if (gpuSlug) {
    conditions.push(`gpu_slug = ?${params.length + 1}`);
    params.push(gpuSlug);
  }

  const osFamily = c.req.query("os_family");
  if (osFamily) {
    const parsed = osFamilySchema.safeParse(osFamily);
    if (!parsed.success) {
      return c.json({ error: "Invalid os_family filter." }, 400);
    }
    conditions.push(`os_family = ?${params.length + 1}`);
    params.push(parsed.data);
  }

  const outcome = c.req.query("outcome");
  if (outcome) {
    const parsed = outcomeSchema.safeParse(outcome);
    if (!parsed.success) {
      return c.json({ error: "Invalid outcome filter." }, 400);
    }
    conditions.push(`outcome = ?${params.length + 1}`);
    params.push(parsed.data);
  }

  const limit = parseIntParam(c.req.query("limit"), 20, 1, 50);
  const offset = parseIntParam(c.req.query("offset"), 0, 0, 10_000);
  const whereClause = `WHERE ${conditions.join(" AND ")}`;

  const countRow = await env.DB.prepare(`SELECT COUNT(*) AS total FROM reports ${whereClause}`)
    .bind(...params)
    .first<{ total: number }>();

  const rows = await env.DB.prepare(
    `SELECT
      id,
      created_at,
      verified,
      app_version,
      run_mode,
      model_id,
      model_arch,
      modality,
      preset_id,
      engine,
      engine_version,
      gpu_vendor,
      gpu_slug,
      gpu_display,
      gpu_count,
      vram_tier,
      vram_total_mb,
      ram_total_gb,
      cpu_arch,
      os_family,
      os_label,
      accel_backend,
      cuda_version,
      rocm_version,
      driver_version,
      torch_version,
      python_minor,
      outcome,
      failure_code,
      steps_completed,
      steps_total,
      avg_steps_per_sec,
      peak_vram_mb,
      peak_ram_mb,
      duration_sec,
      profile_json
    FROM reports
    ${whereClause}
    ORDER BY verified DESC, created_at DESC
    LIMIT ?${params.length + 1} OFFSET ?${params.length + 2}`,
  )
    .bind(...params, limit, offset)
    .all<ReportRow>();

  c.header("Cache-Control", "public, max-age=300, stale-while-revalidate=600");
  return c.json({
    model_id: modelId,
    total: countRow?.total ?? 0,
    limit,
    offset,
    reports: rows.results.map((row) => ({
      id: row.id,
      created_at: row.created_at,
      verified: row.verified === 1,
      app_version: row.app_version,
      run_mode: row.run_mode,
      model_id: row.model_id,
      model_arch: row.model_arch,
      modality: row.modality,
      preset_id: row.preset_id,
      engine: row.engine,
      engine_version: row.engine_version,
      gpu_vendor: row.gpu_vendor,
      gpu_slug: row.gpu_slug,
      gpu_display: row.gpu_display,
      gpu_count: row.gpu_count,
      vram_tier: row.vram_tier,
      vram_total_mb: row.vram_total_mb,
      ram_total_gb: row.ram_total_gb,
      cpu_arch: row.cpu_arch,
      os_family: row.os_family,
      os_label: row.os_label,
      accel_backend: row.accel_backend,
      cuda_version: row.cuda_version,
      rocm_version: row.rocm_version,
      driver_version: row.driver_version,
      torch_version: row.torch_version,
      python_minor: row.python_minor,
      outcome: row.outcome,
      failure_code: row.failure_code,
      steps_completed: row.steps_completed,
      steps_total: row.steps_total,
      avg_steps_per_sec: row.avg_steps_per_sec,
      peak_vram_mb: row.peak_vram_mb,
      peak_ram_mb: row.peak_ram_mb,
      duration_sec: row.duration_sec,
      profile: parseTrainingProfile(row.profile_json),
    })),
  });
});
