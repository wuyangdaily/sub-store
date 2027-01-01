import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const projectRoot = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      main: "./src/index.ts",
      wrangler: { configPath: "../wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(`${projectRoot}migrations`),
          ADMIN_TOKEN: "test-admin-token",
          DOWNLOAD_TOKEN: "test-download-token",
          SUB_STORE_APP_NAME: "Sub-Store Cloudflare Test",
          SUB_STORE_PUBLIC_DOWNLOAD_HOSTS: "downloads.example.com",
        },
      },
    })),
  ],
  test: {
    setupFiles: ["./test/setup.ts"],
    testTimeout: 15000,
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      reportsDirectory: "./coverage",
      // Whole backend, not only imported files. The generated script
      // registry and the generated env types are build output.
      include: ["src/**/*.ts"],
      exclude: ["src/generated/**", "src/worker-configuration.d.ts"],
      // Ratchet just below the measured totals (2026-12-28: statements
      // 79, branches 67, functions 88, lines 84); see the frontend
      // config for the policy.
      thresholds: {
        statements: 76,
        branches: 64,
        functions: 85,
        lines: 82,
      },
    },
  },
});
