import { Hono } from "hono";
import { apiRoutes } from "./routes/api";
import { downloadRoutes } from "./routes/download";
import {
  applySecurityHeaders,
  InvalidJsonError,
  mainTokenWarnings,
  redactErrorText,
  redactPath,
} from "./lib/http";
import { PayloadTooLargeError } from "./lib/limits";
import { ConflictError } from "./lib/store";
import { ensureMigrated } from "./lib/migrations";

const app = new Hono<{ Bindings: SubStoreEnv }>();

app.onError((error, c) => {
  // Oversized stored text is a client error, not a server fault, so it is not logged.
  if (error instanceof InvalidJsonError) {
    return c.json({ status: "failed", error: { code: 400, message: error.message } }, 400);
  }
  if (error instanceof ConflictError) {
    return c.json({ status: "failed", error: { code: 409, message: error.message } }, 409);
  }
  if (error instanceof PayloadTooLargeError) {
    return c.json({ status: "failed", error: { code: 413, message: error.message } }, 413);
  }
  console.error(
    JSON.stringify({
      level: "error",
      method: c.req.method,
      // Only the redacted path is logged; query strings can carry tokens and are never logged.
      route: redactPath(c.req.path),
      requestId: c.req.header("cf-ray") || undefined,
      message: redactErrorText(error.message),
      stack: error.stack ? redactErrorText(error.stack) : undefined,
    }),
  );
  return c.json(
    {
      status: "failed",
      error: {
        code: 500,
        message: "Internal server error",
      },
    },
    500,
  );
});

app.route("/api", apiRoutes);
app.route("/", downloadRoutes);
app.notFound((c) => {
  // Unknown API/download/share paths are JSON 404s, never the SPA
  // shell: a typo'd API or download URL must not look like a 200
  // HTML page to clients, and must not leak the admin UI on
  // download-shaped paths. Everything else keeps the SPA fallback.
  // (The download-only host boundary above still runs first, so
  // non-download paths on that host stay plain 404s.)
  if (/^\/(?:api|download|share)(?:\/|$)/.test(c.req.path)) {
    return c.json({ status: "failed", error: { code: 404, message: "Not Found" } }, 404);
  }
  return c.env.ASSETS?.fetch(c.req.raw) || c.text("Not Found", 404);
});

// Main-token strength/distinctness warnings are logged once per
// isolate (codes only, never values) and also exposed to the admin
// via /api/env. They never block a request: an existing deployment
// with weak/equal tokens keeps working until rotated.
const loggedTokenWarningSignatures = new Set<string>();

function warnOnMainTokenConfig(env: SubStoreEnv) {
  const warnings = mainTokenWarnings(env);
  if (warnings.length === 0) return;
  const signature = warnings.map((warning) => warning.code).join(",");
  if (loggedTokenWarningSignatures.has(signature)) return;
  loggedTokenWarningSignatures.add(signature);
  console.warn(
    JSON.stringify({
      level: "warn",
      scope: "main-token-config",
      warnings: warnings.map((warning) => warning.code),
      message: warnings.map((warning) => warning.message).join("; "),
    }),
  );
}

export default {
  async fetch(request: Request, env: SubStoreEnv, ctx: ExecutionContext) {
    warnOnMainTokenConfig(env);
    const url = new URL(request.url);
    const hostname = url.hostname.toLowerCase();
    const publicDownloadHosts = (env.SUB_STORE_PUBLIC_DOWNLOAD_HOSTS || "")
      .split(",")
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean);

    if (
      publicDownloadHosts.includes(hostname) &&
      !url.pathname.startsWith("/download/") &&
      !url.pathname.startsWith("/share/")
    ) {
      return applySecurityHeaders(
        new Response("Not Found", {
          status: 404,
          headers: {
            "cache-control": "no-store",
          },
        }),
        request.url,
      );
    }

    // DB-backed routes auto-apply any missing D1 migrations first (once
    // per isolate). Static assets and CORS preflights never touch D1, so
    // they stay up even if the database is unreachable.
    const needsDatabase =
      request.method !== "OPTIONS" &&
      (url.pathname.startsWith("/api/") ||
        url.pathname.startsWith("/download/") ||
        url.pathname.startsWith("/share/"));
    if (needsDatabase && env.DB) {
      try {
        await ensureMigrated(env.DB);
      } catch (error) {
        console.error(
          JSON.stringify({
            level: "error",
            route: redactPath(url.pathname),
            requestId: request.headers.get("cf-ray") || undefined,
            message: `D1 auto-migration failed: ${redactErrorText(error instanceof Error ? error.message : String(error))}`,
          }),
        );
        return applySecurityHeaders(
          new Response(
            JSON.stringify({
              status: "failed",
              error: { code: 500, message: "Internal server error" },
            }),
            {
              status: 500,
              headers: { "content-type": "application/json", "cache-control": "no-store" },
            },
          ),
          request.url,
        );
      }
    }

    const response = await app.fetch(request, env, ctx);
    return applySecurityHeaders(response, request.url);
  },
} satisfies ExportedHandler<SubStoreEnv>;
