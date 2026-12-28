import { z } from "zod";
import {
  DEDUPE_KEY_RE,
  MODEL_ID_RE,
  VERSION_RE,
  failureCodeSchema,
  hardwareInfoSchema,
  modalitySchema,
  osFamilySchema,
  outcomeSchema,
  runModeSchema,
} from "./report.ts";

export const datasetTaskSchema = z.enum(["autotag", "autocrop", "upscale", "video_caption"]);
export const datasetEngineSchema = z.enum([
  "transformers",
  "mlx-vlm",
  "timm",
  "onnxruntime",
  "spandrel",
]);
export const datasetAccelBackendSchema = z.enum(["cuda", "rocm", "mps", "mlx", "coreml", "cpu"]);

const RESERVED_DATASET_MODELS = new Set(["custom", "heuristic", "lanczos"]);

export const datasetProfileSchema = z
  .object({
    quantization: z.enum(["4bit", "bf16", "fp16", "none"]).nullable().optional(),
    prompt_style: z.enum(["detailed", "booru_tags", "concise"]).nullable().optional(),
    aspect: z.string().trim().min(1).max(32).nullable().optional(),
    framing_preset: z.enum(["auto", "headshot", "upper_body", "full_body"]).nullable().optional(),
    scale: z.number().int().min(1).max(8).nullable().optional(),
    tile_size: z.number().int().min(64).max(2048).nullable().optional(),
    frame_count: z.number().int().min(1).max(64).nullable().optional(),
    sampling_strategy: z.enum(["uniform", "scene"]).nullable().optional(),
  })
  .strict();

export const datasetHardwareReportV1Schema = z
  .object({
    schema_version: z.literal(1),
    dedupe_key: z.string().regex(DEDUPE_KEY_RE),
    app_version: z.string().regex(VERSION_RE),
    run_mode: runModeSchema,
    task: datasetTaskSchema,
    model_id: z
      .string()
      .regex(MODEL_ID_RE)
      .refine((id) => !RESERVED_DATASET_MODELS.has(id.toLowerCase()), {
        message: "Reports for custom, heuristic, or lanczos models are not accepted.",
      }),
    modality: modalitySchema,
    engine: datasetEngineSchema,
    hardware: hardwareInfoSchema,
    system: z
      .object({
        os_family: osFamilySchema,
        os_label: z.string().trim().min(1).max(64),
        accel_backend: datasetAccelBackendSchema,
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
    profile: datasetProfileSchema,
    result: z
      .object({
        outcome: outcomeSchema,
        failure_code: failureCodeSchema.nullable().optional(),
        items_processed: z.number().int().min(0).max(100_000),
        items_total: z.number().int().min(1).max(100_000),
        avg_items_per_sec: z.number().positive().max(10_000).nullable().optional(),
        peak_vram_mb: z.number().int().positive().max(2_097_152).nullable().optional(),
        peak_ram_mb: z.number().int().positive().max(4_194_304).nullable().optional(),
        duration_sec: z.number().int().min(0).max(604_800).nullable().optional(),
      })
      .strict(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const { outcome, failure_code: failureCode, items_processed, items_total } = data.result;

    if (data.system.os_family === "windows" && data.system.accel_backend === "rocm") {
      ctx.addIssue({
        code: "custom",
        path: ["system", "accel_backend"],
        message:
          "Native Windows AMD ROCm is unsupported; use WSL2 (os_family='wsl2') or native Linux.",
      });
    }

    if (outcome === "completed" && items_processed < 1) {
      ctx.addIssue({
        code: "custom",
        path: ["result", "items_processed"],
        message: "Completed dataset runs must process at least 1 item.",
      });
    }

    if (outcome === "stopped") {
      const minProcessed = Math.min(3, items_total);
      if (items_processed < minProcessed) {
        ctx.addIssue({
          code: "custom",
          path: ["result", "items_processed"],
          message: `Stopped dataset runs must process at least ${minProcessed} item(s) to be included.`,
        });
      }
    }

    if (outcome !== "failed" && failureCode !== null && failureCode !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["result", "failure_code"],
        message: "failure_code must be null unless outcome is 'failed'.",
      });
    }
  });

export type DatasetTask = z.infer<typeof datasetTaskSchema>;
export type DatasetEngine = z.infer<typeof datasetEngineSchema>;
export type DatasetAccelBackend = z.infer<typeof datasetAccelBackendSchema>;
export type DatasetProfile = z.infer<typeof datasetProfileSchema>;
export type DatasetHardwareReportV1 = z.infer<typeof datasetHardwareReportV1Schema>;

export function parseDatasetProfile(raw: string | null): DatasetProfile | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = datasetProfileSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
