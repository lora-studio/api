import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { recomputeMatrixCell } from "../lib/aggregate.ts";
import { isMaintainerRequest } from "../lib/auth.ts";
import { inferGpuArch, normalizeGpu } from "../lib/normalize-gpu.ts";
import { getKnownModelIds, RegistryUnavailableError } from "../lib/registry.ts";
import { hardwareReportV1Schema } from "../schema/report.ts";

export const reportsRoute = new Hono();

const MAX_REPORT_BYTES = 4096;

reportsRoute.post(
  "/reports",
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

    const parsed = hardwareReportV1Schema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid hardware report payload.",
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
        400,
      );
    }

    const report = parsed.data;

    let knownModelIds: Set<string>;
    try {
      knownModelIds = await getKnownModelIds(env.REGISTRY_URL);
    } catch (error) {
      if (error instanceof RegistryUnavailableError) {
        console.error("Registry validation unavailable:", error.message);
        return c.json({ error: "Model registry is temporarily unavailable." }, 503);
      }
      throw error;
    }

    if (!knownModelIds.has(report.model_id)) {
      return c.json(
        {
          error: `Unknown model_id '${report.model_id}'. Only models published in lora-studio/registry are accepted.`,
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
      `INSERT INTO reports (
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
      ) VALUES (
        ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
        ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20,
        ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30,
        ?31, ?32, ?33, ?34, ?35, ?36, ?37, ?38, ?39, ?40,
        ?41, ?42, ?43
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
        report.model_id,
        report.model_arch,
        report.modality,
        report.preset_id ?? null,
        report.engine,
        report.engine_version ?? null,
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
        report.result.steps_completed,
        report.result.steps_total,
        report.result.avg_steps_per_sec ?? null,
        report.result.peak_vram_mb ?? null,
        report.result.peak_ram_mb ?? null,
        report.result.duration_sec ?? null,
        profileJson,
      )
      .run();

    if ((insertResult.meta.changes ?? 0) === 0) {
      return c.json({ status: "duplicate" }, 200);
    }

    await recomputeMatrixCell(env.DB, {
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
