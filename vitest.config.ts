import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => {
      const migrationsPath = path.join(import.meta.dirname, "migrations");
      const migrations = await readD1Migrations(migrationsPath);

      return {
        config: true,
        miniflare: {
          bindings: {
            MAINTAINER_TOKEN: "test-maintainer-secret",
            TEST_MIGRATIONS: migrations,
          },
        },
      };
    }),
  ],
});
