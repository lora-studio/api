<div align="center">

# LoRA Studio API

**Hardware compatibility telemetry and matrix API for [LoRA Studio](https://github.com/lora-studio/lora-studio), running on Cloudflare Workers, Hono, and D1.**

[![CI](https://img.shields.io/github/actions/workflow/status/lora-studio/api/ci.yml?style=flat-square&label=ci)](https://github.com/lora-studio/api/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green?style=flat-square)](./LICENSE)

[LoRA Studio App](https://github.com/lora-studio/lora-studio) · [Model Registry](https://github.com/lora-studio/registry) · [Website](https://lora-studio.rodio.sh)

</div>

---

## Architecture

This service is the lightweight write/aggregation backend for the LoRA Studio ecosystem:

```text
lora-studio/registry (GitHub Pages)
  └── index.json  ──────────────────────────┐
                                            ▼
lora-studio (Desktop / Headless App) ──► lora-studio/api (Cloudflare Worker + Hono + D1)
  └── opt-in POST /api/v1/reports           ▲
                                            │ ISR / drill-down
lora-studio/website (Next.js on Vercel) ────┘
  └── lora-studio.rodio.sh
```

- **`POST /api/v1/reports`** validates anonymous hardware run reports against `HardwareReportV1` (Zod) and checks `model_id` against `lora-studio/registry`.
- Raw GPU strings are normalized into canonical slugs and VRAM tiers (e.g., `NVIDIA GeForce RTX 4070 Laptop GPU` → `nvidia-rtx-4070-laptop-8gb`, `8gb`).
- Every accepted report updates the corresponding pre-aggregated cell in `matrix_aggregates` for fast cached reads.

## Endpoints

| Method & Path                                    | Purpose                                                                                                                                                                                           | Cache         |
| :----------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------ |
| `GET /`                                          | Service metadata and endpoint directory                                                                                                                                                           | —             |
| `GET /api/v1/health`                             | Worker + D1 connectivity check                                                                                                                                                                    | —             |
| `POST /api/v1/reports`                           | Submit an anonymous `HardwareReportV1` payload (max 4 KB, rate-limited)                                                                                                                           | —             |
| `GET /api/v1/matrix`                             | Aggregated compatibility matrix (filters: `vendor`, `os`, `engine`, `modality`, `vram_tier`, `model_id`, `verified_only`)                                                                         | `max-age=300` |
| `GET /api/v1/models/:modelId/reports`            | Paginated recent reports for a model (filters: `gpu_slug`, `os_family`, `outcome`, `limit`, `offset`)                                                                                             | `max-age=300` |
| `POST /api/v1/dataset/reports`                   | Submit an anonymous `DatasetHardwareReportV1` payload (max 4 KB, rate-limited, validated against `dataset_models`)                                                                                | —             |
| `GET /api/v1/dataset/matrix`                     | Aggregated Dataset Studio compatibility matrix (filters: `task`, `vendor`, `os`, `engine`, `modality`, `vram_tier`, `model_id`, `verified_only`)                                                  | `max-age=300` |
| `GET /api/v1/dataset/models/:modelId/reports`    | Paginated recent Dataset Studio reports for a model (filters: `task`, `gpu_slug`, `os_family`, `outcome`, `limit`, `offset`)                                                                      | `max-age=300` |
| `GET /api/v1/stats`                              | Ecosystem summary counts for training and Dataset Studio broken down by vendor, OS (`windows`, `linux`, `wsl2`, `macos`), and task                                                                | `max-age=600` |
| `GET /api/v1/admin/reports`                      | Maintainer-only report listing (`X-Maintainer-Token`, filters: `model_id`, `gpu_slug`, `gpu_vendor`, `os_family`, `engine`, `outcome`, `verified`, `q`, `limit`, `offset`)                        | `no-store`    |
| `GET /api/v1/admin/reports/:id`                  | Maintainer-only full report inspection                                                                                                                                                            | `no-store`    |
| `PATCH /api/v1/admin/reports/:id`                | Maintainer-only toggle `verified` flag and recompute matrix cell                                                                                                                                  | `no-store`    |
| `DELETE /api/v1/admin/reports/:id`               | Maintainer-only delete report and recompute (or remove empty) matrix cell                                                                                                                         | `no-store`    |
| `POST /api/v1/admin/reports/bulk-delete`         | Maintainer-only delete up to 100 reports by `ids` and recompute affected cells                                                                                                                    | `no-store`    |
| `GET /api/v1/admin/dataset-reports`              | Maintainer-only Dataset Studio report listing (`X-Maintainer-Token`, filters: `task`, `model_id`, `gpu_slug`, `gpu_vendor`, `os_family`, `engine`, `outcome`, `verified`, `q`, `limit`, `offset`) | `no-store`    |
| `GET /api/v1/admin/dataset-reports/:id`          | Maintainer-only full Dataset Studio report inspection                                                                                                                                             | `no-store`    |
| `PATCH /api/v1/admin/dataset-reports/:id`        | Maintainer-only toggle `verified` flag on a Dataset Studio report and recompute cell                                                                                                              | `no-store`    |
| `DELETE /api/v1/admin/dataset-reports/:id`       | Maintainer-only delete a Dataset Studio report and recompute cell                                                                                                                                 | `no-store`    |
| `POST /api/v1/admin/dataset-reports/bulk-delete` | Maintainer-only delete up to 100 Dataset Studio reports by `ids` and recompute affected cells                                                                                                     | `no-store`    |
| `POST /api/v1/admin/recompute`                   | Maintainer-only full rebuild of `matrix_aggregates` and `dataset_matrix_aggregates`                                                                                                               | `no-store`    |

## Privacy Guarantees

The API only accepts strictly validated anonymous compatibility metrics (`schema_version: 1`). It never stores or accepts:

- filesystem paths, OS usernames, or hostnames;
- dataset names, job names, trigger words, or prompts;
- Hugging Face tokens, auth headers, or logs;
- client IP addresses (used only ephemerally by the Cloudflare rate limiter).

Reports for `"custom"` models are rejected, and duplicate submissions are ignored via a client-generated SHA-256 `dedupe_key`.

## Local Development

### Prerequisites

- **Node.js** `26` (`.node-version`)
- **pnpm** `12` (`corepack enable`)

### Quick Start

```bash
# 1. Install dependencies and Git hooks
pnpm install

# 2. Apply D1 migrations locally
pnpm db:migrate:local

# 3. Optional: enable local maintainer token testing
cp .dev.vars.example .dev.vars

# 4. Run the local Worker
pnpm dev
```

### Verification

```bash
pnpm check   # cf workers types + vp check (oxfmt, oxlint, typecheck) + vitest
pnpm build   # cf build
```

## Deployment

Production deploys run via GitHub Actions (`.github/workflows/deploy.yml`) on push to `main` when `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets are configured.

To deploy manually:

```bash
pnpm db:migrate:remote
pnpm deploy
```

Set the optional `MAINTAINER_TOKEN` Worker secret to allow maintainer-submitted reports (`X-Maintainer-Token` header) to be marked `verified = 1`.

## License

[MIT](./LICENSE) © 2026 Nikita Rodionov
