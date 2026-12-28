CREATE TABLE IF NOT EXISTS dataset_reports (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  verified INTEGER NOT NULL DEFAULT 0,
  schema_version INTEGER NOT NULL,
  app_version TEXT NOT NULL,
  run_mode TEXT NOT NULL,
  task TEXT NOT NULL,
  model_id TEXT NOT NULL,
  modality TEXT NOT NULL,
  engine TEXT NOT NULL,
  gpu_vendor TEXT NOT NULL,
  gpu_name_raw TEXT NOT NULL,
  gpu_slug TEXT NOT NULL,
  gpu_display TEXT NOT NULL,
  gpu_count INTEGER NOT NULL DEFAULT 1,
  vram_tier TEXT NOT NULL,
  vram_total_mb INTEGER NOT NULL,
  gpu_arch TEXT,
  compute_capability TEXT,
  supports_bf16 INTEGER NOT NULL DEFAULT 0,
  supports_fp8 INTEGER NOT NULL DEFAULT 0,
  ram_total_gb INTEGER NOT NULL,
  cpu_arch TEXT NOT NULL,
  os_family TEXT NOT NULL,
  os_label TEXT NOT NULL,
  accel_backend TEXT NOT NULL,
  cuda_version TEXT,
  rocm_version TEXT,
  driver_version TEXT,
  torch_version TEXT,
  python_minor TEXT,
  outcome TEXT NOT NULL,
  failure_code TEXT,
  items_processed INTEGER NOT NULL,
  items_total INTEGER NOT NULL,
  avg_items_per_sec REAL,
  peak_vram_mb INTEGER,
  peak_ram_mb INTEGER,
  duration_sec INTEGER,
  profile_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dataset_reports_cell
  ON dataset_reports (task, model_id, gpu_slug, os_family, accel_backend, engine);

CREATE INDEX IF NOT EXISTS idx_dataset_reports_model_created
  ON dataset_reports (model_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_dataset_reports_gpu
  ON dataset_reports (gpu_slug);

CREATE TABLE IF NOT EXISTS dataset_matrix_aggregates (
  task TEXT NOT NULL,
  model_id TEXT NOT NULL,
  gpu_slug TEXT NOT NULL,
  os_family TEXT NOT NULL,
  accel_backend TEXT NOT NULL,
  engine TEXT NOT NULL,
  gpu_vendor TEXT NOT NULL,
  gpu_display TEXT NOT NULL,
  vram_tier TEXT NOT NULL,
  vram_total_mb INTEGER NOT NULL,
  modality TEXT NOT NULL,
  total_runs INTEGER NOT NULL,
  pass_count INTEGER NOT NULL,
  oom_count INTEGER NOT NULL,
  fail_count INTEGER NOT NULL,
  verified_pass_count INTEGER NOT NULL,
  avg_items_per_sec REAL,
  max_peak_vram_mb INTEGER,
  sample_working_profile_json TEXT,
  last_reported_at TEXT NOT NULL,
  PRIMARY KEY (task, model_id, gpu_slug, os_family, accel_backend, engine)
);

CREATE INDEX IF NOT EXISTS idx_dataset_matrix_filters
  ON dataset_matrix_aggregates (task, gpu_vendor, os_family, engine, modality);

CREATE INDEX IF NOT EXISTS idx_dataset_matrix_tier
  ON dataset_matrix_aggregates (vram_tier);
