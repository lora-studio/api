import { env } from "cloudflare:workers";
import { Hono } from "hono";

export const statsRoute = new Hono();

interface TotalsRow {
  total_reports: number;
  verified_reports: number;
  unique_models: number;
  unique_gpus: number;
}

interface BreakdownRow {
  key: string;
  count: number;
}

function toCountMap(rows: Array<BreakdownRow>): Record<string, number> {
  const result: Record<string, number> = {};
  for (const row of rows) {
    result[row.key] = row.count;
  }
  return result;
}

statsRoute.get("/stats", async (c) => {
  const [totals, vendorRows, osRows, dsTotals, dsTaskRows, dsVendorRows, dsOsRows] =
    await Promise.all([
      env.DB.prepare(
        `SELECT
        COUNT(*) AS total_reports,
        COALESCE(SUM(CASE WHEN verified = 1 THEN 1 ELSE 0 END), 0) AS verified_reports,
        COUNT(DISTINCT model_id) AS unique_models,
        COUNT(DISTINCT gpu_slug) AS unique_gpus
      FROM reports`,
      ).first<TotalsRow>(),
      env.DB.prepare(
        `SELECT gpu_vendor AS key, COUNT(*) AS count
      FROM reports
      GROUP BY gpu_vendor
      ORDER BY count DESC`,
      ).all<BreakdownRow>(),
      env.DB.prepare(
        `SELECT os_family AS key, COUNT(*) AS count
      FROM reports
      GROUP BY os_family
      ORDER BY count DESC`,
      ).all<BreakdownRow>(),
      env.DB.prepare(
        `SELECT
        COUNT(*) AS total_reports,
        COALESCE(SUM(CASE WHEN verified = 1 THEN 1 ELSE 0 END), 0) AS verified_reports,
        COUNT(DISTINCT model_id) AS unique_models,
        COUNT(DISTINCT gpu_slug) AS unique_gpus
      FROM dataset_reports`,
      ).first<TotalsRow>(),
      env.DB.prepare(
        `SELECT task AS key, COUNT(*) AS count
      FROM dataset_reports
      GROUP BY task
      ORDER BY count DESC`,
      ).all<BreakdownRow>(),
      env.DB.prepare(
        `SELECT gpu_vendor AS key, COUNT(*) AS count
      FROM dataset_reports
      GROUP BY gpu_vendor
      ORDER BY count DESC`,
      ).all<BreakdownRow>(),
      env.DB.prepare(
        `SELECT os_family AS key, COUNT(*) AS count
      FROM dataset_reports
      GROUP BY os_family
      ORDER BY count DESC`,
      ).all<BreakdownRow>(),
    ]);

  c.header("Cache-Control", "public, max-age=600, stale-while-revalidate=1200");
  return c.json({
    total_reports: totals?.total_reports ?? 0,
    verified_reports: totals?.verified_reports ?? 0,
    unique_models: totals?.unique_models ?? 0,
    unique_gpus: totals?.unique_gpus ?? 0,
    by_vendor: toCountMap(vendorRows.results),
    by_os: toCountMap(osRows.results),
    dataset: {
      total_reports: dsTotals?.total_reports ?? 0,
      verified_reports: dsTotals?.verified_reports ?? 0,
      unique_models: dsTotals?.unique_models ?? 0,
      unique_gpus: dsTotals?.unique_gpus ?? 0,
      by_task: toCountMap(dsTaskRows.results),
      by_vendor: toCountMap(dsVendorRows.results),
      by_os: toCountMap(dsOsRows.results),
    },
  });
});
