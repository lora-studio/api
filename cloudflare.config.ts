import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "lora-studio-api",
    compatibilityDate: "2026-12-17",
    entrypoint,
    observability: {
      enabled: true,
      logs: { enabled: true },
      traces: { enabled: true, headSamplingRate: 0.05 },
      issues: { enabled: true },
    },
    env: {
      DB: bindings.d1({
        id: "a645d676-7e4e-4dca-bbd4-b5fab64a4b52",
        name: "lora-studio-api",
      }),
      REPORTS_RATE_LIMITER: bindings.rateLimit({
        namespace: "1001",
        simple: { limit: 20, period: 60 },
      }),
      REGISTRY_URL: bindings.text("https://lora-studio.github.io/registry/index.json"),
      CORS_ORIGINS: bindings.text("https://lora-studio.rodio.sh,http://localhost:3000"),
      MAINTAINER_TOKEN: bindings.secret(),
    },
  },
});
