import type { DatasetAccelBackend, DatasetEngine, DatasetTask } from "../schema/dataset-report.ts";
import type { GpuVendor, Modality, OsFamily, VramTier } from "../schema/report.ts";

export interface DatasetCellKey {
  task: DatasetTask;
  modelId: string;
  gpuSlug: string;
  osFamily: OsFamily;
  accelBackend: DatasetAccelBackend;
  engine: DatasetEngine;
}

export interface DatasetMatrixAggregateRow {
  task: DatasetTask;
  model_id: string;
  gpu_slug: string;
  os_family: OsFamily;
  accel_backend: DatasetAccelBackend;
  engine: DatasetEngine;
  gpu_vendor: GpuVendor;
  gpu_display: string;
  vram_tier: VramTier;
  vram_total_mb: number;
  modality: Modality;
  total_runs: number;
  pass_count: number;
  oom_count: number;
  fail_count: number;
  verified_pass_count: number;
  avg_items_per_sec: number | null;
  max_peak_vram_mb: number | null;
  sample_working_profile_json: string | null;
  last_reported_at: string;
}

interface DatasetAggregateStatsRow {
  gpu_vendor: GpuVendor;
  gpu_display: string;
  vram_tier: VramTier;
  vram_total_mb: number;
  modality: Modality;
  total_runs: number;
  pass_count: number;
  oom_count: number;
  fail_count: number;
  verified_pass_count: number;
  avg_items_per_sec: number | null;
  max_peak_vram_mb: number | null;
  last_reported_at: string;
}

interface SampleProfileRow {
  profile_json: string;
}

const PASS_EXPR =
  "(outcome = 'completed' OR (outcome = 'stopped' AND items_processed >= MIN(3, items_total)))";

export async function recomputeDatasetMatrixCell(
  db: D1Database,
  key: DatasetCellKey,
): Promise<void> {
  const stats = await db
    .prepare(
      `SELECT
        gpu_vendor,
        gpu_display,
        vram_tier,
        vram_total_mb,
        modality,
        COUNT(*) AS total_runs,
        SUM(CASE WHEN ${PASS_EXPR} THEN 1 ELSE 0 END) AS pass_count,
        SUM(CASE WHEN failure_code IN ('cuda_oom', 'system_ram_oom') THEN 1 ELSE 0 END) AS oom_count,
        SUM(CASE WHEN outcome = 'failed' THEN 1 ELSE 0 END) AS fail_count,
        SUM(CASE WHEN verified = 1 AND ${PASS_EXPR} THEN 1 ELSE 0 END) AS verified_pass_count,
        AVG(CASE WHEN ${PASS_EXPR} THEN avg_items_per_sec END) AS avg_items_per_sec,
        MAX(CASE WHEN ${PASS_EXPR} THEN peak_vram_mb END) AS max_peak_vram_mb,
        MAX(created_at) AS last_reported_at
      FROM dataset_reports
      WHERE task = ?1
        AND model_id = ?2
        AND gpu_slug = ?3
        AND os_family = ?4
        AND accel_backend = ?5
        AND engine = ?6`,
    )
    .bind(key.task, key.modelId, key.gpuSlug, key.osFamily, key.accelBackend, key.engine)
    .first<DatasetAggregateStatsRow>();

  if (!stats || stats.total_runs === 0) {
    await db
      .prepare(
        `DELETE FROM dataset_matrix_aggregates
        WHERE task = ?1
          AND model_id = ?2
          AND gpu_slug = ?3
          AND os_family = ?4
          AND accel_backend = ?5
          AND engine = ?6`,
      )
      .bind(key.task, key.modelId, key.gpuSlug, key.osFamily, key.accelBackend, key.engine)
      .run();
    return;
  }

  const sampleProfile = await db
    .prepare(
      `SELECT profile_json
      FROM dataset_reports
      WHERE task = ?1
        AND model_id = ?2
        AND gpu_slug = ?3
        AND os_family = ?4
        AND accel_backend = ?5
        AND engine = ?6
        AND ${PASS_EXPR}
      ORDER BY verified DESC, created_at DESC
      LIMIT 1`,
    )
    .bind(key.task, key.modelId, key.gpuSlug, key.osFamily, key.accelBackend, key.engine)
    .first<SampleProfileRow>();

  await db
    .prepare(
      `INSERT INTO dataset_matrix_aggregates (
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
      ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)
      ON CONFLICT(task, model_id, gpu_slug, os_family, accel_backend, engine) DO UPDATE SET
        gpu_vendor = excluded.gpu_vendor,
        gpu_display = excluded.gpu_display,
        vram_tier = excluded.vram_tier,
        vram_total_mb = excluded.vram_total_mb,
        modality = excluded.modality,
        total_runs = excluded.total_runs,
        pass_count = excluded.pass_count,
        oom_count = excluded.oom_count,
        fail_count = excluded.fail_count,
        verified_pass_count = excluded.verified_pass_count,
        avg_items_per_sec = excluded.avg_items_per_sec,
        max_peak_vram_mb = excluded.max_peak_vram_mb,
        sample_working_profile_json = excluded.sample_working_profile_json,
        last_reported_at = excluded.last_reported_at`,
    )
    .bind(
      key.task,
      key.modelId,
      key.gpuSlug,
      key.osFamily,
      key.accelBackend,
      key.engine,
      stats.gpu_vendor,
      stats.gpu_display,
      stats.vram_tier,
      stats.vram_total_mb,
      stats.modality,
      stats.total_runs,
      stats.pass_count,
      stats.oom_count,
      stats.fail_count,
      stats.verified_pass_count,
      stats.avg_items_per_sec,
      stats.max_peak_vram_mb,
      sampleProfile?.profile_json ?? null,
      stats.last_reported_at,
    )
    .run();
}

export async function recomputeAllDatasetMatrixCells(db: D1Database): Promise<number> {
  await db.prepare("DELETE FROM dataset_matrix_aggregates").run();
  const cells = await db
    .prepare(
      `SELECT DISTINCT task, model_id, gpu_slug, os_family, accel_backend, engine
      FROM dataset_reports`,
    )
    .all<{
      task: DatasetTask;
      model_id: string;
      gpu_slug: string;
      os_family: OsFamily;
      accel_backend: DatasetAccelBackend;
      engine: DatasetEngine;
    }>();

  for (const row of cells.results) {
    await recomputeDatasetMatrixCell(db, {
      task: row.task,
      modelId: row.model_id,
      gpuSlug: row.gpu_slug,
      osFamily: row.os_family,
      accelBackend: row.accel_backend,
      engine: row.engine,
    });
  }

  return cells.results.length;
}
