import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { z } from "zod";
import type { CellKey } from "../lib/aggregate.ts";
import { recomputeAllMatrixCells, recomputeMatrixCell } from "../lib/aggregate.ts";
import { isMaintainerRequest } from "../lib/auth.ts";
import { recomputeAllDatasetMatrixCells } from "../lib/dataset-aggregate.ts";
import type { AccelBackend, Engine, OsFamily } from "../schema/report.ts";
import {
  engineSchema,
  gpuVendorSchema,
  osFamilySchema,
  outcomeSchema,
  parseTrainingProfile,
} from "../schema/report.ts";
import { adminDatasetRoute } from "./admin-dataset.ts";

export const adminRoute = new Hono();

interface AdminReportRow {
  id: string;
  created_at: string;
  dedupe_key: string;
  verified: number;
  schema_version: number;
  app_version: string;
  run_mode: string;
  model_id: string;
  model_arch: string;
  modality: string;
  preset_id: string | null;
  engine: Engine;
  engine_version: string | null;
  gpu_vendor: string;
  gpu_name_raw: string;
  gpu_slug: string;
  gpu_display: string;
  gpu_count: number;
  vram_tier: string;
  vram_total_mb: number;
  gpu_arch: string | null;
  compute_capability: string | null;
  supports_bf16: number;
  supports_fp8: number;
  ram_total_gb: number;
  cpu_arch: string;
  os_family: OsFamily;
  os_label: string;
  accel_backend: AccelBackend;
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

interface ReportCellRow {
  id: string;
  model_id: string;
  gpu_slug: string;
  os_family: OsFamily;
  accel_backend: AccelBackend;
  engine: Engine;
}

const patchReportSchema = z
  .object({
    verified: z.boolean(),
  })
  .strict();

const bulkDeleteSchema = z
  .object({
    ids: z.array(z.string().min(1).max(64)).min(1).max(100),
  })
  .strict();

const REPORT_SELECT_COLUMNS = `
  id,
  created_at,
  dedupe_key,
  verified,
  schema_version,
  app_version,
  run_mode,
  model_id,
  model_arch,
  modality,
  preset_id,
  engine,
  engine_version,
  gpu_vendor,
  gpu_name_raw,
  gpu_slug,
  gpu_display,
  gpu_count,
  vram_tier,
  vram_total_mb,
  gpu_arch,
  compute_capability,
  supports_bf16,
  supports_fp8,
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
`;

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

function serializeAdminReport(row: AdminReportRow) {
  return {
    id: row.id,
    created_at: row.created_at,
    dedupe_key: row.dedupe_key,
    verified: row.verified === 1,
    schema_version: row.schema_version,
    app_version: row.app_version,
    run_mode: row.run_mode,
    model_id: row.model_id,
    model_arch: row.model_arch,
    modality: row.modality,
    preset_id: row.preset_id,
    engine: row.engine,
    engine_version: row.engine_version,
    gpu_vendor: row.gpu_vendor,
    gpu_name_raw: row.gpu_name_raw,
    gpu_slug: row.gpu_slug,
    gpu_display: row.gpu_display,
    gpu_count: row.gpu_count,
    vram_tier: row.vram_tier,
    vram_total_mb: row.vram_total_mb,
    gpu_arch: row.gpu_arch,
    compute_capability: row.compute_capability,
    supports_bf16: row.supports_bf16 === 1,
    supports_fp8: row.supports_fp8 === 1,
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
  };
}

function toCellKey(row: ReportCellRow): CellKey {
  return {
    modelId: row.model_id,
    gpuSlug: row.gpu_slug,
    osFamily: row.os_family,
    accelBackend: row.accel_backend,
    engine: row.engine,
  };
}

function cellKeyId(key: CellKey): string {
  return `${key.modelId}\0${key.gpuSlug}\0${key.osFamily}\0${key.accelBackend}\0${key.engine}`;
}

adminRoute.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  if (!env.MAINTAINER_TOKEN?.trim()) {
    return c.json({ error: "Admin API is disabled: MAINTAINER_TOKEN is not configured." }, 503);
  }
  const ok = await isMaintainerRequest(c.req.header("x-maintainer-token"), env.MAINTAINER_TOKEN);
  if (!ok) {
    return c.json({ error: "Unauthorized." }, 401);
  }
  await next();
});

adminRoute.get("/reports", async (c) => {
  const conditions: Array<string> = [];
  const params: Array<string | number> = [];

  const modelId = c.req.query("model_id")?.trim();
  if (modelId) {
    conditions.push(`model_id = ?${params.length + 1}`);
    params.push(modelId);
  }

  const gpuSlug = c.req.query("gpu_slug")?.trim();
  if (gpuSlug) {
    conditions.push(`gpu_slug = ?${params.length + 1}`);
    params.push(gpuSlug);
  }

  const gpuVendor = c.req.query("gpu_vendor")?.trim();
  if (gpuVendor) {
    const parsed = gpuVendorSchema.safeParse(gpuVendor);
    if (!parsed.success) {
      return c.json({ error: "Invalid gpu_vendor filter." }, 400);
    }
    conditions.push(`gpu_vendor = ?${params.length + 1}`);
    params.push(parsed.data);
  }

  const osFamily = c.req.query("os_family")?.trim();
  if (osFamily) {
    const parsed = osFamilySchema.safeParse(osFamily);
    if (!parsed.success) {
      return c.json({ error: "Invalid os_family filter." }, 400);
    }
    conditions.push(`os_family = ?${params.length + 1}`);
    params.push(parsed.data);
  }

  const engine = c.req.query("engine")?.trim();
  if (engine) {
    const parsed = engineSchema.safeParse(engine);
    if (!parsed.success) {
      return c.json({ error: "Invalid engine filter." }, 400);
    }
    conditions.push(`engine = ?${params.length + 1}`);
    params.push(parsed.data);
  }

  const outcome = c.req.query("outcome")?.trim();
  if (outcome) {
    const parsed = outcomeSchema.safeParse(outcome);
    if (!parsed.success) {
      return c.json({ error: "Invalid outcome filter." }, 400);
    }
    conditions.push(`outcome = ?${params.length + 1}`);
    params.push(parsed.data);
  }

  const verifiedParam = c.req.query("verified")?.trim();
  if (verifiedParam === "true" || verifiedParam === "false") {
    conditions.push(`verified = ?${params.length + 1}`);
    params.push(verifiedParam === "true" ? 1 : 0);
  }

  const query = c.req.query("q")?.trim();
  if (query) {
    const escaped = query
      .replaceAll("\\", String.raw`\\`)
      .replaceAll("%", String.raw`\%`)
      .replaceAll("_", String.raw`\_`);
    const idx = params.length + 1;
    params.push(`%${escaped}%`);
    conditions.push(
      `(id LIKE ?${idx} ESCAPE '\\' OR model_id LIKE ?${idx} ESCAPE '\\' OR gpu_name_raw LIKE ?${idx} ESCAPE '\\' OR gpu_slug LIKE ?${idx} ESCAPE '\\' OR os_label LIKE ?${idx} ESCAPE '\\' OR COALESCE(failure_code, '') LIKE ?${idx} ESCAPE '\\')`,
    );
  }

  const limit = parseIntParam(c.req.query("limit"), 50, 1, 100);
  const offset = parseIntParam(c.req.query("offset"), 0, 0, 100_000);
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const countRow = await env.DB.prepare(`SELECT COUNT(*) AS total FROM reports ${whereClause}`)
    .bind(...params)
    .first<{ total: number }>();

  const rows = await env.DB.prepare(
    `SELECT ${REPORT_SELECT_COLUMNS}
    FROM reports
    ${whereClause}
    ORDER BY created_at DESC
    LIMIT ?${params.length + 1} OFFSET ?${params.length + 2}`,
  )
    .bind(...params, limit, offset)
    .all<AdminReportRow>();

  return c.json({
    total: countRow?.total ?? 0,
    limit,
    offset,
    reports: rows.results.map(serializeAdminReport),
  });
});

adminRoute.get("/reports/:id", async (c) => {
  const id = c.req.param("id");
  const row = await env.DB.prepare(`SELECT ${REPORT_SELECT_COLUMNS} FROM reports WHERE id = ?1`)
    .bind(id)
    .first<AdminReportRow>();

  if (!row) {
    return c.json({ error: "Report not found." }, 404);
  }

  return c.json(serializeAdminReport(row));
});

adminRoute.patch("/reports/:id", async (c) => {
  const id = c.req.param("id");
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: "Request body must be valid JSON." }, 400);
  }

  const parsed = patchReportSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        error: "Invalid update payload.",
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
      400,
    );
  }

  const existing = await env.DB.prepare(
    `SELECT id, model_id, gpu_slug, os_family, accel_backend, engine
    FROM reports
    WHERE id = ?1`,
  )
    .bind(id)
    .first<ReportCellRow>();

  if (!existing) {
    return c.json({ error: "Report not found." }, 404);
  }

  await env.DB.prepare("UPDATE reports SET verified = ?1 WHERE id = ?2")
    .bind(parsed.data.verified ? 1 : 0, id)
    .run();

  await recomputeMatrixCell(env.DB, toCellKey(existing));

  return c.json({
    status: "updated",
    id,
    verified: parsed.data.verified,
  });
});

adminRoute.delete("/reports/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await env.DB.prepare(
    `SELECT id, model_id, gpu_slug, os_family, accel_backend, engine
    FROM reports
    WHERE id = ?1`,
  )
    .bind(id)
    .first<ReportCellRow>();

  if (!existing) {
    return c.json({ error: "Report not found." }, 404);
  }

  await env.DB.prepare("DELETE FROM reports WHERE id = ?1").bind(id).run();
  await recomputeMatrixCell(env.DB, toCellKey(existing));

  return c.json({
    status: "deleted",
    id,
  });
});

adminRoute.post("/reports/bulk-delete", async (c) => {
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: "Request body must be valid JSON." }, 400);
  }

  const parsed = bulkDeleteSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        error: "Invalid bulk delete payload.",
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
      400,
    );
  }

  const uniqueIds = Array.from(new Set(parsed.data.ids.map((item) => item.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) {
    return c.json({ status: "deleted", deleted_count: 0, recomputed_cells: 0 });
  }

  const placeholders = uniqueIds.map((_, idx) => `?${idx + 1}`).join(", ");
  const existing = await env.DB.prepare(
    `SELECT id, model_id, gpu_slug, os_family, accel_backend, engine
    FROM reports
    WHERE id IN (${placeholders})`,
  )
    .bind(...uniqueIds)
    .all<ReportCellRow>();

  if (existing.results.length === 0) {
    return c.json({ status: "deleted", deleted_count: 0, recomputed_cells: 0 });
  }

  const foundIds = existing.results.map((row) => row.id);
  const deletePlaceholders = foundIds.map((_, idx) => `?${idx + 1}`).join(", ");
  const deleteResult = await env.DB.prepare(
    `DELETE FROM reports WHERE id IN (${deletePlaceholders})`,
  )
    .bind(...foundIds)
    .run();

  const distinctCells = new Map<string, CellKey>();
  for (const row of existing.results) {
    const key = toCellKey(row);
    distinctCells.set(cellKeyId(key), key);
  }

  for (const key of distinctCells.values()) {
    await recomputeMatrixCell(env.DB, key);
  }

  return c.json({
    status: "deleted",
    deleted_count: deleteResult.meta.changes ?? foundIds.length,
    recomputed_cells: distinctCells.size,
  });
});

adminRoute.post("/recompute", async (c) => {
  const [recomputedCells, recomputedDatasetCells] = await Promise.all([
    recomputeAllMatrixCells(env.DB),
    recomputeAllDatasetMatrixCells(env.DB),
  ]);
  return c.json({
    status: "ok",
    recomputed_cells: recomputedCells,
    recomputed_dataset_cells: recomputedDatasetCells,
  });
});

adminRoute.route("/", adminDatasetRoute);
