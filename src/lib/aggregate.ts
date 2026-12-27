import type {
  AccelBackend,
  Engine,
  GpuVendor,
  Modality,
  OsFamily,
  VramTier,
} from "../schema/report.ts";

export interface CellKey {
  modelId: string;
  gpuSlug: string;
  osFamily: OsFamily;
  accelBackend: AccelBackend;
  engine: Engine;
}

export type CellStatus = "verified" | "works" | "tight" | "oom" | "mixed";

export interface MatrixAggregateRow {
  model_id: string;
  gpu_slug: string;
  os_family: OsFamily;
  accel_backend: AccelBackend;
  engine: Engine;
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
  avg_steps_per_sec: number | null;
  max_peak_vram_mb: number | null;
  sample_working_profile_json: string | null;
  last_reported_at: string;
}

export function deriveCellStatus(
  row: Pick<
    MatrixAggregateRow,
    "total_runs" | "pass_count" | "oom_count" | "fail_count" | "verified_pass_count"
  >,
): CellStatus {
  if (row.verified_pass_count > 0) {
    return "verified";
  }
  if (row.pass_count > 0 && row.oom_count === 0 && row.fail_count === 0) {
    return "works";
  }
  if (row.pass_count > 0 && row.total_runs > 0 && row.pass_count / row.total_runs >= 0.7) {
    return "works";
  }
  if (row.pass_count > 0) {
    return "tight";
  }
  if (row.oom_count > 0) {
    return "oom";
  }
  return "mixed";
}

interface AggregateStatsRow {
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
  avg_steps_per_sec: number | null;
  max_peak_vram_mb: number | null;
  last_reported_at: string;
}

interface SampleProfileRow {
  profile_json: string;
}

export async function recomputeMatrixCell(db: D1Database, key: CellKey): Promise<void> {
  const stats = await db
    .prepare(
      `SELECT
        gpu_vendor,
        gpu_display,
        vram_tier,
        vram_total_mb,
        modality,
        COUNT(*) AS total_runs,
        SUM(CASE WHEN outcome = 'completed' OR (outcome = 'stopped' AND steps_completed >= 20) THEN 1 ELSE 0 END) AS pass_count,
        SUM(CASE WHEN failure_code IN ('cuda_oom', 'system_ram_oom') THEN 1 ELSE 0 END) AS oom_count,
        SUM(CASE WHEN outcome = 'failed' THEN 1 ELSE 0 END) AS fail_count,
        SUM(CASE WHEN verified = 1 AND (outcome = 'completed' OR (outcome = 'stopped' AND steps_completed >= 20)) THEN 1 ELSE 0 END) AS verified_pass_count,
        AVG(CASE WHEN outcome = 'completed' OR (outcome = 'stopped' AND steps_completed >= 20) THEN avg_steps_per_sec END) AS avg_steps_per_sec,
        MAX(CASE WHEN outcome = 'completed' OR (outcome = 'stopped' AND steps_completed >= 20) THEN peak_vram_mb END) AS max_peak_vram_mb,
        MAX(created_at) AS last_reported_at
      FROM reports
      WHERE model_id = ?1
        AND gpu_slug = ?2
        AND os_family = ?3
        AND accel_backend = ?4
        AND engine = ?5`,
    )
    .bind(key.modelId, key.gpuSlug, key.osFamily, key.accelBackend, key.engine)
    .first<AggregateStatsRow>();

  if (!stats || stats.total_runs === 0) {
    await db
      .prepare(
        `DELETE FROM matrix_aggregates
        WHERE model_id = ?1
          AND gpu_slug = ?2
          AND os_family = ?3
          AND accel_backend = ?4
          AND engine = ?5`,
      )
      .bind(key.modelId, key.gpuSlug, key.osFamily, key.accelBackend, key.engine)
      .run();
    return;
  }

  const sampleProfile = await db
    .prepare(
      `SELECT profile_json
      FROM reports
      WHERE model_id = ?1
        AND gpu_slug = ?2
        AND os_family = ?3
        AND accel_backend = ?4
        AND engine = ?5
        AND (outcome = 'completed' OR (outcome = 'stopped' AND steps_completed >= 20))
      ORDER BY verified DESC, created_at DESC
      LIMIT 1`,
    )
    .bind(key.modelId, key.gpuSlug, key.osFamily, key.accelBackend, key.engine)
    .first<SampleProfileRow>();

  await db
    .prepare(
      `INSERT INTO matrix_aggregates (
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
      ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
      ON CONFLICT(model_id, gpu_slug, os_family, accel_backend, engine) DO UPDATE SET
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
        avg_steps_per_sec = excluded.avg_steps_per_sec,
        max_peak_vram_mb = excluded.max_peak_vram_mb,
        sample_working_profile_json = excluded.sample_working_profile_json,
        last_reported_at = excluded.last_reported_at`,
    )
    .bind(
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
      stats.avg_steps_per_sec,
      stats.max_peak_vram_mb,
      sampleProfile?.profile_json ?? null,
      stats.last_reported_at,
    )
    .run();
}

export async function recomputeAllMatrixCells(db: D1Database): Promise<number> {
  await db.prepare("DELETE FROM matrix_aggregates").run();
  const cells = await db
    .prepare(
      `SELECT DISTINCT model_id, gpu_slug, os_family, accel_backend, engine
      FROM reports`,
    )
    .all<{
      model_id: string;
      gpu_slug: string;
      os_family: OsFamily;
      accel_backend: AccelBackend;
      engine: Engine;
    }>();

  for (const row of cells.results) {
    await recomputeMatrixCell(db, {
      modelId: row.model_id,
      gpuSlug: row.gpu_slug,
      osFamily: row.os_family,
      accelBackend: row.accel_backend,
      engine: row.engine,
    });
  }

  return cells.results.length;
}
