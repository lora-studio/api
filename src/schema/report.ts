import { z } from "zod";

export const MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
export const DEDUPE_KEY_RE = /^[a-f0-9]{32,64}$/;
export const VERSION_RE = /^[a-zA-Z0-9._+-]{1,40}$/;

export const gpuVendorSchema = z.enum(["nvidia", "amd", "apple", "intel", "cpu"]);
export const osFamilySchema = z.enum(["windows", "linux", "wsl2", "macos"]);
export const accelBackendSchema = z.enum(["cuda", "rocm", "mps", "mlx", "cpu"]);
export const engineSchema = z.enum(["ai-toolkit", "mflux"]);
export const modalitySchema = z.enum(["image", "video"]);
export const runModeSchema = z.enum(["desktop", "headless", "remote"]);
export const outcomeSchema = z.enum(["completed", "failed", "stopped"]);
export const failureCodeSchema = z.enum([
  "cuda_oom",
  "system_ram_oom",
  "missing_cuda",
  "missing_dependency",
  "unknown",
]);
export const vramTierSchema = z.enum(["cpu", "8gb", "12gb", "16gb", "24gb", "32gb_plus"]);

export const hardwareInfoSchema = z
  .object({
    gpu_vendor: gpuVendorSchema,
    gpu_name_raw: z.string().trim().min(1).max(160),
    gpu_count: z.number().int().min(1).max(16),
    vram_total_mb: z.number().int().min(0).max(2_097_152),
    gpu_arch: z.string().trim().min(1).max(64).nullable().optional(),
    compute_capability: z.string().trim().min(1).max(16).nullable().optional(),
    supports_bf16: z.boolean(),
    supports_fp8: z.boolean(),
    ram_total_gb: z.number().int().min(1).max(4096),
    cpu_arch: z.enum(["x86_64", "arm64", "other"]),
  })
  .strict();

export const trainingProfileSchema = z
  .object({
    resolution: z.array(z.number().int().min(64).max(4096)).min(1).max(8),
    dtype: z.enum(["bf16", "fp16"]),
    quantize: z.boolean(),
    low_vram: z.boolean(),
    gradient_checkpointing: z.boolean(),
    cache_text_embeddings: z.boolean(),
    optimizer: z.enum(["adamw8bit", "prodigy", "adamw"]),
    lora_rank: z.number().int().min(4).max(128),
    lora_alpha: z.number().int().min(4).max(128),
    batch_size: z.number().int().min(1).max(16),
    gradient_accumulation: z.number().int().min(1).max(32),
    preview_mode: z.enum(["during", "post_training", "off"]),
    video_num_frames: z.number().int().min(1).max(257).nullable().optional(),
    video_fps: z.number().int().min(1).max(60).nullable().optional(),
  })
  .strict();

export const hardwareReportV1Schema = z
  .object({
    schema_version: z.literal(1),
    dedupe_key: z.string().regex(DEDUPE_KEY_RE),
    app_version: z.string().regex(VERSION_RE),
    run_mode: runModeSchema,
    model_id: z
      .string()
      .regex(MODEL_ID_RE)
      .refine((id) => id.toLowerCase() !== "custom", {
        message: "Reports for custom models are not accepted.",
      }),
    model_arch: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
    modality: modalitySchema,
    preset_id: z.string().regex(MODEL_ID_RE).nullable().optional(),
    engine: engineSchema,
    engine_version: z.string().regex(VERSION_RE).nullable().optional(),
    hardware: hardwareInfoSchema,
    system: z
      .object({
        os_family: osFamilySchema,
        os_label: z.string().trim().min(1).max(64),
        accel_backend: accelBackendSchema,
        cuda_version: z.string().trim().min(1).max(32).nullable().optional(),
        rocm_version: z.string().trim().min(1).max(32).nullable().optional(),
        driver_version: z.string().trim().min(1).max(48).nullable().optional(),
        torch_version: z.string().trim().min(1).max(48).nullable().optional(),
        python_minor: z
          .string()
          .regex(/^\d+\.\d{1,2}$/)
          .nullable()
          .optional(),
      })
      .strict(),
    profile: trainingProfileSchema,
    result: z
      .object({
        outcome: outcomeSchema,
        failure_code: failureCodeSchema.nullable().optional(),
        steps_completed: z.number().int().min(0).max(100_000),
        steps_total: z.number().int().min(10).max(100_000),
        avg_steps_per_sec: z.number().positive().max(10_000).nullable().optional(),
        peak_vram_mb: z.number().int().positive().max(2_097_152).nullable().optional(),
        peak_ram_mb: z.number().int().positive().max(4_194_304).nullable().optional(),
        duration_sec: z.number().int().min(0).max(604_800).nullable().optional(),
      })
      .strict(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const { outcome, failure_code: failureCode, steps_completed, steps_total } = data.result;

    if (data.system.os_family === "windows" && data.system.accel_backend === "rocm") {
      ctx.addIssue({
        code: "custom",
        path: ["system", "accel_backend"],
        message:
          "Native Windows AMD ROCm is unsupported; use WSL2 (os_family='wsl2') or native Linux.",
      });
    }

    if (outcome === "completed") {
      const minCompleted = Math.min(20, steps_total);
      if (steps_completed < minCompleted) {
        ctx.addIssue({
          code: "custom",
          path: ["result", "steps_completed"],
          message: `Completed runs must reach at least ${minCompleted} steps.`,
        });
      }
    }

    if (outcome === "stopped" && steps_completed < 20) {
      ctx.addIssue({
        code: "custom",
        path: ["result", "steps_completed"],
        message: "Stopped runs must complete at least 20 steps to be included.",
      });
    }

    if (outcome !== "failed" && failureCode !== null && failureCode !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["result", "failure_code"],
        message: "failure_code must be null unless outcome is 'failed'.",
      });
    }
  });

export type GpuVendor = z.infer<typeof gpuVendorSchema>;
export type OsFamily = z.infer<typeof osFamilySchema>;
export type AccelBackend = z.infer<typeof accelBackendSchema>;
export type Engine = z.infer<typeof engineSchema>;
export type Modality = z.infer<typeof modalitySchema>;
export type Outcome = z.infer<typeof outcomeSchema>;
export type VramTier = z.infer<typeof vramTierSchema>;
export type TrainingProfile = z.infer<typeof trainingProfileSchema>;
export type HardwareReportV1 = z.infer<typeof hardwareReportV1Schema>;

export function parseTrainingProfile(raw: string | null): TrainingProfile | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = trainingProfileSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
