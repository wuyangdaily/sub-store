// Bundle the Cloudflare Worker (cloudflare/src/index.ts) into
// frontend/dist/_worker.js so Cloudflare Pages serves the API from the
// same deployment as the static frontend (Pages "Advanced mode").
//
// Run after `pnpm run build`, which builds frontend/dist and generates
// cloudflare/src/generated/script-registry.ts. esbuild is fetched on
// demand with `pnpm dlx`, so no new dependency is added to the repo.
import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const entry = resolve(root, "cloudflare/src/index.ts");
const distDir = resolve(root, "frontend/dist");
const outfile = resolve(distDir, "_worker.js");

if (!existsSync(distDir)) {
  console.error("frontend/dist not found. Run `pnpm run build` first.");
  process.exit(1);
}

const result = spawnSync(
  "pnpm",
  [
    "dlx",
    "esbuild@0.25.5",
    entry,
    "--bundle",
    "--format=esm",
    "--platform=browser",
    "--target=es2022",
    `--outfile=${outfile}`,
    "--minify",
    "--log-level=warning",
  ],
  { stdio: "inherit", cwd: root },
);
if (result.status !== 0) process.exit(result.status ?? 1);

const sizeKb = (statSync(outfile).size / 1024).toFixed(1);
console.log(`Pages worker bundled: frontend/dist/_worker.js (${sizeKb} KB)`);
