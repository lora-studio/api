import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deriveCellStatus } from "../lib/aggregate.ts";
import type { DatasetMatrixAggregateRow } from "../lib/dataset-aggregate.ts";
import { recomputeDatasetMatrixCell } from "../lib/dataset-aggregate.ts";
import { isMaintainerRequest } from "../lib/auth.ts";
import { inferGpuArch, normalizeGpu } from "../lib/normalize-gpu.ts";
import { getKnownDatasetModels, RegistryUnavailableError } from "../lib/registry.ts";
import {
  datasetEngineSchema,
  datasetHardwareReportV1Schema,
  datasetTaskSchema,
  parseDatasetProfile,
} from "../schema/dataset-report.ts";
import {
  gpuVendorSchema,
  modalitySchema,
  osFamilySchema,
  outcomeSchema,
  vramTierSchema,
} from "../schema/report.ts";

export const datasetReportsRoute = new Hono();

const MAX_REPORT_BYTES = 4096;

interface DatasetReportRow {
  id: string;
  created_at: string;
  verified: number;
  app_version: string;
  run_mode: string;
  task: string;
  model_id: string;
  modality: string;
  engine: string;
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
  items_processed: number;
  items_total: number;
  avg_items_per_sec: number | null;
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

datasetReportsRoute.post(
  "/dataset/reports",
  bodyLimit({
    maxSize: MAX_REPORT_BYTES,
    onError: (c) => c.json({ error: "Payload too large. Maximum size is 4096 bytes." }, 413),
  }),
  async (c) => {
    const clientKey = c.req.header("cf-connecting-ip") ?? "anonymous";
    const rateLimitResult = await env.REPORTS_RATE_LIMITER.limit({ key: clientKey });
    if (!rateLimitResult.success) {
      return c.json({ error: "Rate limit exceeded. Please try again later." }, 429);
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: "Request body must be valid JSON." }, 400);
    }

    const parsed = datasetHardwareReportV1Schema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid dataset hardware report payload.",
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
        400,
      );
    }

    const report = parsed.data;

    let knownDatasetModels;
    try {
      knownDatasetModels = await getKnownDatasetModels(env.REGISTRY_URL);
    } catch (error) {
      if (error instanceof RegistryUnavailableError) {
        console.error("Registry validation unavailable:", error.message);
        return c.json({ error: "Model registry is temporarily unavailable." }, 503);
      }
      throw error;
    }

    const registryEntry = knownDatasetModels.get(report.model_id);
    if (!registryEntry) {
      return c.json(
        {
          error: `Unknown dataset model_id '${report.model_id}'. Only models published in lora-studio/registry dataset_models are accepted.`,
        },
        422,
      );
    }
    if (!registryEntry.tasks.has(report.task)) {
      return c.json(
        {
          error: `Model '${report.model_id}' does not support task '${report.task}'.`,
        },
        422,
      );
    }
    if (!registryEntry.engines.has(report.engine)) {
      return c.json(
        {
          error: `Model '${report.model_id}' does not support engine '${report.engine}'.`,
        },
        422,
      );
    }

    const verified = await isMaintainerRequest(
      c.req.header("x-maintainer-token"),
      env.MAINTAINER_TOKEN,
    );
    const { gpuSlug, gpuDisplay, vramTier } = normalizeGpu(
      report.hardware.gpu_vendor,
      report.hardware.gpu_name_raw,
      report.hardware.vram_total_mb,
    );
    const gpuArch = inferGpuArch(
      report.hardware.gpu_vendor,
      report.hardware.gpu_arch,
      report.hardware.compute_capability,
    );

    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const profileJson = JSON.stringify(report.profile);

    const insertResult = await env.DB.prepare(
      `INSERT INTO dataset_reports (
        id,
        created_at,
        dedupe_key,
        verified,
        schema_version,
        app_version,
        run_mode,
        task,
        model_id,
        modality,
        engine,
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
        items_processed,
        items_total,
        avg_items_per_sec,
        peak_vram_mb,
        peak_ram_mb,
        duration_sec,
        profile_json
      ) VALUES (
        ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
        ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20,
        ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30,
        ?31, ?32, ?33, ?34, ?35, ?36, ?37, ?38, ?39, ?40,
        ?41
      )
      ON CONFLICT(dedupe_key) DO NOTHING`,
    )
      .bind(
        id,
        createdAt,
        report.dedupe_key,
        verified ? 1 : 0,
        report.schema_version,
        report.app_version,
        report.run_mode,
        report.task,
        report.model_id,
        report.modality,
        report.engine,
        report.hardware.gpu_vendor,
        report.hardware.gpu_name_raw,
        gpuSlug,
        gpuDisplay,
        report.hardware.gpu_count,
        vramTier,
        report.hardware.vram_total_mb,
        gpuArch,
        report.hardware.compute_capability ?? null,
        report.hardware.supports_bf16 ? 1 : 0,
        report.hardware.supports_fp8 ? 1 : 0,
        report.hardware.ram_total_gb,
        report.hardware.cpu_arch,
        report.system.os_family,
        report.system.os_label,
        report.system.accel_backend,
        report.system.cuda_version ?? null,
        report.system.rocm_version ?? null,
        report.system.driver_version ?? null,
        report.system.torch_version ?? null,
        report.system.python_minor ?? null,
        report.result.outcome,
        report.result.failure_code ?? null,
        report.result.items_processed,
        report.result.items_total,
        report.result.avg_items_per_sec ?? null,
        report.result.peak_vram_mb ?? null,
        report.result.peak_ram_mb ?? null,
        report.result.duration_sec ?? null,
        profileJson,
      )
      .run();

    if ((insertResult.meta.changes ?? 0) === 0) {
      return c.json({ status: "duplicate" }, 200);
    }

    await recomputeDatasetMatrixCell(env.DB, {
      task: report.task,
      modelId: report.model_id,
      gpuSlug,
      osFamily: report.system.os_family,
      accelBackend: report.system.accel_backend,
      engine: report.engine,
    });

    return c.json(
      {
        status: "accepted",
        id,
        verified,
        gpu_slug: gpuSlug,
        vram_tier: vramTier,
      },
      201,
    );
  },
);

datasetReportsRoute.get("/dataset/matrix", async (c) => {
  const conditions: Array<string> = [];
  const params: Array<string | number> = [];

  const task = c.req.query("task");
  if (task) {
    const parsed = datasetTaskSchema.safeParse(task);
    if (!parsed.success) {
      return c.json({ error: "Invalid task filter." }, 400);
    }
    conditions.push(`task = ?${params.length + 1}`);
    params.push(parsed.data);
  }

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
    const parsed = datasetEngineSchema.safeParse(engine);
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
  const result = await env.DB.prepare(
    `SELECT
      task,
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
      avg_items_per_sec,
      max_peak_vram_mb,
      sample_working_profile_json,
      last_reported_at
    FROM dataset_matrix_aggregates
    ${whereClause}
    ORDER BY task ASC, model_id ASC, gpu_vendor ASC, vram_total_mb ASC, gpu_slug ASC`,
  )
    .bind(...params)
    .all<DatasetMatrixAggregateRow>();

  const cells = result.results.map((row) => ({
    task: row.task,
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
    avg_items_per_sec: row.avg_items_per_sec,
    max_peak_vram_mb: row.max_peak_vram_mb,
    sample_working_profile: parseDatasetProfile(row.sample_working_profile_json),
    last_reported_at: row.last_reported_at,
  }));

  c.header("Cache-Control", "public, max-age=300, stale-while-revalidate=600");
  return c.json({
    generated_at: new Date().toISOString(),
    count: cells.length,
    cells,
  });
});

datasetReportsRoute.get("/dataset/models/:modelId/reports", async (c) => {
  const modelId = c.req.param("modelId");
  const conditions: Array<string> = ["model_id = ?1"];
  const params: Array<string | number> = [modelId];

  const task = c.req.query("task");
  if (task) {
    const parsed = datasetTaskSchema.safeParse(task);
    if (!parsed.success) {
      return c.json({ error: "Invalid task filter." }, 400);
    }
    conditions.push(`task = ?${params.length + 1}`);
    params.push(parsed.data);
  }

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

  const countRow = await env.DB.prepare(
    `SELECT COUNT(*) AS total FROM dataset_reports ${whereClause}`,
  )
    .bind(...params)
    .first<{ total: number }>();

  const rows = await env.DB.prepare(
    `SELECT
      id,
      created_at,
      verified,
      app_version,
      run_mode,
      task,
      model_id,
      modality,
      engine,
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
      items_processed,
      items_total,
      avg_items_per_sec,
      peak_vram_mb,
      peak_ram_mb,
      duration_sec,
      profile_json
    FROM dataset_reports
    ${whereClause}
    ORDER BY verified DESC, created_at DESC
    LIMIT ?${params.length + 1} OFFSET ?${params.length + 2}`,
  )
    .bind(...params, limit, offset)
    .all<DatasetReportRow>();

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
      task: row.task,
      model_id: row.model_id,
      modality: row.modality,
      engine: row.engine,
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
      items_processed: row.items_processed,
      items_total: row.items_total,
      avg_items_per_sec: row.avg_items_per_sec,
      peak_vram_mb: row.peak_vram_mb,
      peak_ram_mb: row.peak_ram_mb,
      duration_sec: row.duration_sec,
      profile: parseDatasetProfile(row.profile_json),
    })),
  });
});
