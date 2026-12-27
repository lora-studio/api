import { applyD1Migrations, reset } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { HardwareReportV1 } from "../src/schema/report.ts";

const MOCK_REGISTRY_RESPONSE = {
  schema_version: 1,
  models: [{ id: "flux-dev" }, { id: "sdxl" }, { id: "wan21-14b" }],
};

function makeReport(overrides: Partial<HardwareReportV1> = {}): HardwareReportV1 {
  const base: HardwareReportV1 = {
    schema_version: 1,
    dedupe_key: "a".repeat(64),
    app_version: "1.9.0",
    run_mode: "desktop",
    model_id: "sdxl",
    model_arch: "sdxl",
    modality: "image",
    preset_id: "sdxl-anime-12gb",
    engine: "ai-toolkit",
    engine_version: "abc1234",
    hardware: {
      gpu_vendor: "nvidia",
      gpu_name_raw: "NVIDIA GeForce RTX 3070",
      gpu_count: 1,
      vram_total_mb: 8192,
      gpu_arch: "ampere",
      compute_capability: "8.6",
      supports_bf16: true,
      supports_fp8: false,
      ram_total_gb: 32,
      cpu_arch: "x86_64",
    },
    system: {
      os_family: "windows",
      os_label: "Windows 11",
      accel_backend: "cuda",
      cuda_version: "12.4",
      driver_version: "566.14",
      torch_version: "2.5.1+cu124",
      python_minor: "3.12",
    },
    profile: {
      resolution: [512, 768, 1024],
      dtype: "bf16",
      quantize: true,
      low_vram: true,
      gradient_checkpointing: true,
      cache_text_embeddings: true,
      optimizer: "adamw8bit",
      lora_rank: 16,
      lora_alpha: 16,
      batch_size: 1,
      gradient_accumulation: 1,
      preview_mode: "during",
    },
    result: {
      outcome: "completed",
      failure_code: null,
      steps_completed: 500,
      steps_total: 500,
      avg_steps_per_sec: 1.25,
      peak_vram_mb: 7420,
      peak_ram_mb: 11_200,
      duration_sec: 400,
    },
  };

  return {
    ...base,
    ...overrides,
    hardware: { ...base.hardware, ...overrides.hardware },
    system: { ...base.system, ...overrides.system },
    profile: { ...base.profile, ...overrides.profile },
    result: { ...base.result, ...overrides.result },
  };
}

async function postReport(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return exports.default.fetch("https://lora-studio-api.example/api/v1/reports", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("lora-studio-api", () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : "href" in input ? input.href : input.url;
      if (url === env.REGISTRY_URL) {
        return new Response(JSON.stringify(MOCK_REGISTRY_RESPONSE), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not found", { status: 404 });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("serves root metadata and health check", async () => {
    const rootRes = await exports.default.fetch("https://lora-studio-api.example/");
    expect(rootRes.status).toBe(200);
    const rootJson = await rootRes.json<{ name: string; version: string }>();
    expect(rootJson.name).toBe("lora-studio-api");

    const healthRes = await exports.default.fetch("https://lora-studio-api.example/api/v1/health");
    expect(healthRes.status).toBe(200);
    const healthJson = await healthRes.json<{ status: string; db: string }>();
    expect(healthJson.status).toBe("ok");
    expect(healthJson.db).toBe("ok");
  });

  it("accepts a valid report, rejects duplicates, and updates matrix aggregates", async () => {
    const report = makeReport();

    const first = await postReport(report);
    expect(first.status).toBe(201);
    const firstJson = await first.json<{
      status: string;
      verified: boolean;
      gpu_slug: string;
      vram_tier: string;
    }>();
    expect(firstJson.status).toBe("accepted");
    expect(firstJson.verified).toBe(false);
    expect(firstJson.gpu_slug).toBe("nvidia-rtx-3070-8gb");
    expect(firstJson.vram_tier).toBe("8gb");

    const dup = await postReport(report);
    expect(dup.status).toBe(200);
    expect(await dup.json()).toEqual({ status: "duplicate" });

    const matrixRes = await exports.default.fetch("https://lora-studio-api.example/api/v1/matrix");
    expect(matrixRes.status).toBe(200);
    expect(matrixRes.headers.get("Cache-Control")).toContain("max-age=300");

    const matrixJson = await matrixRes.json<{
      count: number;
      cells: Array<{
        status: string;
        total_runs: number;
        pass_count: number;
        avg_steps_per_sec: number;
        max_peak_vram_mb: number;
      }>;
    }>();
    expect(matrixJson.count).toBe(1);
    expect(matrixJson.cells[0]?.status).toBe("works");
    expect(matrixJson.cells[0]?.total_runs).toBe(1);
    expect(matrixJson.cells[0]?.pass_count).toBe(1);
    expect(matrixJson.cells[0]?.avg_steps_per_sec).toBe(1.25);
    expect(matrixJson.cells[0]?.max_peak_vram_mb).toBe(7420);
  });

  it("marks maintainer-authenticated reports as verified", async () => {
    const res = await postReport(makeReport({ dedupe_key: "b".repeat(64) }), {
      "X-Maintainer-Token": "test-maintainer-secret",
    });
    expect(res.status).toBe(201);
    const json = await res.json<{ verified: boolean }>();
    expect(json.verified).toBe(true);

    const matrixRes = await exports.default.fetch(
      "https://lora-studio-api.example/api/v1/matrix?verified_only=true",
    );
    const matrixJson = await matrixRes.json<{ cells: Array<{ status: string }> }>();
    expect(matrixJson.cells).toHaveLength(1);
    expect(matrixJson.cells[0]?.status).toBe("verified");
  });

  it("validates schema, custom models, unknown registry models, and payload size", async () => {
    const invalidRes = await postReport({ schema_version: 2 });
    expect(invalidRes.status).toBe(400);

    const customRes = await postReport(
      makeReport({ dedupe_key: "c".repeat(64), model_id: "custom" }),
    );
    expect(customRes.status).toBe(400);

    const unknownModelRes = await postReport(
      makeReport({ dedupe_key: "d".repeat(64), model_id: "does-not-exist" }),
    );
    expect(unknownModelRes.status).toBe(422);

    const oversizedRes = await exports.default.fetch(
      "https://lora-studio-api.example/api/v1/reports",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pad: "x".repeat(5000) }),
      },
    );
    expect(oversizedRes.status).toBe(413);
  });

  it("aggregates mixed pass and OOM runs, filters model reports, and computes stats", async () => {
    await postReport(makeReport({ dedupe_key: "1".repeat(64) }));
    await postReport(
      makeReport({
        dedupe_key: "2".repeat(64),
        result: {
          outcome: "failed",
          failure_code: "cuda_oom",
          steps_completed: 3,
          steps_total: 500,
        },
      }),
    );
    await postReport(
      makeReport({
        dedupe_key: "3".repeat(64),
        model_id: "flux-dev",
        model_arch: "flux",
        hardware: {
          gpu_vendor: "amd",
          gpu_name_raw: "AMD Radeon RX 6700 XT (navi22)",
          gpu_count: 1,
          vram_total_mb: 12_288,
          supports_bf16: true,
          supports_fp8: false,
          ram_total_gb: 32,
          cpu_arch: "x86_64",
        },
        system: {
          os_family: "linux",
          os_label: "Ubuntu 24.04",
          accel_backend: "rocm",
        },
      }),
    );

    const matrixRes = await exports.default.fetch(
      "https://lora-studio-api.example/api/v1/matrix?vendor=nvidia&os=windows",
    );
    const matrixJson = await matrixRes.json<{
      cells: Array<{ status: string; total_runs: number; pass_count: number; oom_count: number }>;
    }>();
    expect(matrixJson.cells).toHaveLength(1);
    expect(matrixJson.cells[0]?.status).toBe("tight");
    expect(matrixJson.cells[0]?.total_runs).toBe(2);
    expect(matrixJson.cells[0]?.pass_count).toBe(1);
    expect(matrixJson.cells[0]?.oom_count).toBe(1);

    const modelReportsRes = await exports.default.fetch(
      "https://lora-studio-api.example/api/v1/models/sdxl/reports?outcome=failed&limit=10",
    );
    expect(modelReportsRes.status).toBe(200);
    const modelReportsJson = await modelReportsRes.json<{
      total: number;
      reports: Array<{ failure_code: string }>;
    }>();
    expect(modelReportsJson.total).toBe(1);
    expect(modelReportsJson.reports[0]?.failure_code).toBe("cuda_oom");

    const statsRes = await exports.default.fetch("https://lora-studio-api.example/api/v1/stats");
    expect(statsRes.status).toBe(200);
    const statsJson = await statsRes.json<{
      total_reports: number;
      unique_models: number;
      unique_gpus: number;
      by_vendor: Record<string, number>;
      by_os: Record<string, number>;
    }>();
    expect(statsJson.total_reports).toBe(3);
    expect(statsJson.unique_models).toBe(2);
    expect(statsJson.unique_gpus).toBe(2);
    expect(statsJson.by_vendor.nvidia).toBe(2);
    expect(statsJson.by_vendor.amd).toBe(1);
    expect(statsJson.by_os.windows).toBe(2);
    expect(statsJson.by_os.linux).toBe(1);
  });

  it("applies CORS headers only for allowed origins", async () => {
    const allowedRes = await exports.default.fetch("https://lora-studio-api.example/api/v1/stats", {
      headers: { Origin: "https://lora-studio.rodio.sh" },
    });
    expect(allowedRes.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://lora-studio.rodio.sh",
    );

    const disallowedRes = await exports.default.fetch(
      "https://lora-studio-api.example/api/v1/stats",
      {
        headers: { Origin: "https://evil.example" },
      },
    );
    expect(disallowedRes.headers.get("Access-Control-Allow-Origin")).toBeNull();

    const preflightRes = await exports.default.fetch(
      "https://lora-studio-api.example/api/v1/admin/reports/123",
      {
        method: "OPTIONS",
        headers: {
          Origin: "https://lora-studio.rodio.sh",
          "Access-Control-Request-Method": "PATCH",
          "Access-Control-Request-Headers": "Content-Type, X-Maintainer-Token",
        },
      },
    );
    expect(preflightRes.status).toBe(204);
    expect(preflightRes.headers.get("Access-Control-Allow-Methods")).toContain("PATCH");
    expect(preflightRes.headers.get("Access-Control-Allow-Methods")).toContain("DELETE");
  });

  it("auto-fills NVIDIA gpu_arch from compute_capability when null", async () => {
    const res = await postReport(
      makeReport({
        dedupe_key: "f".repeat(64),
        hardware: {
          gpu_vendor: "nvidia",
          gpu_name_raw: "NVIDIA GeForce RTX 3070",
          gpu_count: 1,
          vram_total_mb: 8192,
          gpu_arch: null,
          compute_capability: "8.6",
          supports_bf16: true,
          supports_fp8: false,
          ram_total_gb: 16,
          cpu_arch: "x86_64",
        },
      }),
    );
    expect(res.status).toBe(201);
    const created = await res.json<{ id: string }>();

    const adminRes = await exports.default.fetch(
      `https://lora-studio-api.example/api/v1/admin/reports/${created.id}`,
      {
        headers: { "X-Maintainer-Token": env.MAINTAINER_TOKEN ?? "test-token" },
      },
    );
    expect(adminRes.status).toBe(200);
    expect(adminRes.headers.get("Cache-Control")).toBe("no-store");
    const report = await adminRes.json<{ gpu_arch: string | null }>();
    expect(report.gpu_arch).toBe("ampere");
  });

  it("protects admin endpoints and supports list, verify, delete, bulk-delete, and recompute", async () => {
    const token = env.MAINTAINER_TOKEN ?? "test-token";

    // Unauthorized without or with wrong token
    const unauthRes = await exports.default.fetch(
      "https://lora-studio-api.example/api/v1/admin/reports",
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("Cache-Control")).toBe("no-store");

    const wrongTokenRes = await exports.default.fetch(
      "https://lora-studio-api.example/api/v1/admin/reports",
      { headers: { "X-Maintainer-Token": "wrong-token" } },
    );
    expect(wrongTokenRes.status).toBe(401);

    // Seed 3 reports across 2 cells
    const r1 = await (
      await postReport(makeReport({ dedupe_key: "1".repeat(64), model_id: "sdxl" }))
    ).json<{ id: string }>();
    const r2 = await (
      await postReport(
        makeReport({
          dedupe_key: "2".repeat(64),
          model_id: "sdxl",
          result: {
            outcome: "failed",
            failure_code: "cuda_oom",
            steps_completed: 5,
            steps_total: 500,
          },
        }),
      )
    ).json<{ id: string }>();
    const r3 = await (
      await postReport(makeReport({ dedupe_key: "3".repeat(64), model_id: "flux-dev" }))
    ).json<{ id: string }>();

    // List + filter + search
    const listRes = await exports.default.fetch(
      "https://lora-studio-api.example/api/v1/admin/reports?model_id=sdxl&q=cuda_oom",
      { headers: { "X-Maintainer-Token": token } },
    );
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json<{ total: number; reports: Array<{ id: string }> }>();
    expect(listJson.total).toBe(1);
    expect(listJson.reports[0]?.id).toBe(r2.id);

    // Toggle verified on r1 and confirm matrix flips to verified
    const patchRes = await exports.default.fetch(
      `https://lora-studio-api.example/api/v1/admin/reports/${r1.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-Maintainer-Token": token },
        body: JSON.stringify({ verified: true }),
      },
    );
    expect(patchRes.status).toBe(200);

    const matrixAfterVerify = await (
      await exports.default.fetch("https://lora-studio-api.example/api/v1/matrix?model_id=sdxl")
    ).json<{ cells: Array<{ status: string }> }>();
    expect(matrixAfterVerify.cells[0]?.status).toBe("verified");

    // Delete last report in flux-dev cell -> aggregate row is removed
    const delRes = await exports.default.fetch(
      `https://lora-studio-api.example/api/v1/admin/reports/${r3.id}`,
      { method: "DELETE", headers: { "X-Maintainer-Token": token } },
    );
    expect(delRes.status).toBe(200);
    const matrixFlux = await (
      await exports.default.fetch("https://lora-studio-api.example/api/v1/matrix?model_id=flux-dev")
    ).json<{ count: number }>();
    expect(matrixFlux.count).toBe(0);

    // 404 on deleting missing report
    const delMissing = await exports.default.fetch(
      `https://lora-studio-api.example/api/v1/admin/reports/${r3.id}`,
      { method: "DELETE", headers: { "X-Maintainer-Token": token } },
    );
    expect(delMissing.status).toBe(404);

    // Recompute rebuilds remaining cell cleanly
    const recomputeRes = await exports.default.fetch(
      "https://lora-studio-api.example/api/v1/admin/recompute",
      { method: "POST", headers: { "X-Maintainer-Token": token } },
    );
    expect(recomputeRes.status).toBe(200);
    const recomputeJson = await recomputeRes.json<{ recomputed_cells: number }>();
    expect(recomputeJson.recomputed_cells).toBe(1);

    // Bulk delete remaining reports -> matrix empty
    const bulkRes = await exports.default.fetch(
      "https://lora-studio-api.example/api/v1/admin/reports/bulk-delete",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Maintainer-Token": token },
        body: JSON.stringify({ ids: [r1.id, r2.id] }),
      },
    );
    expect(bulkRes.status).toBe(200);
    const bulkJson = await bulkRes.json<{ deleted_count: number; recomputed_cells: number }>();
    expect(bulkJson.deleted_count).toBe(2);
    expect(bulkJson.recomputed_cells).toBe(1);

    const matrixEmpty = await (
      await exports.default.fetch("https://lora-studio-api.example/api/v1/matrix")
    ).json<{ count: number }>();
    expect(matrixEmpty.count).toBe(0);
  });
});
