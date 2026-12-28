// Validate the single root wrangler.jsonc (Workers deploy config).
// Pages bindings live in the Pages project settings, not in the repo.
import { existsSync, readFileSync } from "node:fs";

const configPath = process.argv.slice(2).find((arg) => arg !== "--") ?? "wrangler.jsonc";

if (!existsSync(configPath)) {
  console.error(`${configPath}: missing Wrangler config.`);
  process.exit(1);
}

let config;
try {
  config = JSON.parse(stripJsonComments(readFileSync(configPath, "utf8")));
} catch (error) {
  console.error(`${configPath}: invalid JSONC: ${error.message}`);
  process.exit(1);
}

const findings = [];
const check = (ok, message) => {
  if (!ok) findings.push(message);
};

check(config.main === "cloudflare/src/index.ts", 'main must be "cloudflare/src/index.ts"');
check(
  Array.isArray(config.compatibility_flags) && config.compatibility_flags.includes("nodejs_compat"),
  'compatibility_flags must include "nodejs_compat"',
);
check(config.assets?.directory === "frontend/dist", 'assets.directory must be "frontend/dist"');
check(config.assets?.binding === "ASSETS", 'assets.binding must be "ASSETS"');
check(
  config.assets?.not_found_handling === "single-page-application",
  'assets.not_found_handling must be "single-page-application"',
);
check(config.assets?.run_worker_first === true, "assets.run_worker_first must be true");

const requiredSecrets = config.secrets?.required ?? [];
for (const secret of ["SUB_STORE_ADMIN_TOKEN", "SUB_STORE_PUBLIC_DOWNLOAD_TOKEN"]) {
  check(requiredSecrets.includes(secret), `secrets.required must include ${secret}`);
}

const d1 = (config.d1_databases ?? []).find((db) => db.binding === "DB");
check(Boolean(d1), 'd1_databases must declare the "DB" binding');
check(
  d1?.migrations_dir === "cloudflare/migrations",
  'DB migrations_dir must be "cloudflare/migrations"',
);

if (findings.length > 0) {
  console.error(`${configPath}: invalid deployment config`);
  console.error(findings.map((finding) => `- ${finding}`).join("\n"));
  process.exit(1);
}

console.log(`${configPath}: deployment config scan passed.`);

function stripJsonComments(input) {
  let output = "";
  let inString = false;
  let quote = "";
  let escaped = false;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    const next = input[index + 1];

    if (inString) {
      output += char;
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === quote) {
        inString = false;
      }
      continue;
    }

    if (char === '"' || char === "'") {
      inString = true;
      quote = char;
      output += char;
      continue;
    }

    if (char === "/" && next === "/") {
      while (index < input.length && input[index] !== "\n") index += 1;
      output += "\n";
      continue;
    }

    if (char === "/" && next === "*") {
      index += 2;
      while (index < input.length && !(input[index] === "*" && input[index + 1] === "/")) index += 1;
      index += 1;
      continue;
    }

    output += char;
  }

  return output;
}
