import { Hono } from "hono";
import { apiRoutes } from "./routes/api";
import { downloadRoutes } from "./routes/download";
import { applySecurityHeaders, InvalidJsonError, redactErrorText } from "./lib/http";
import { PayloadTooLargeError } from "./lib/limits";
import { ensureMigrated } from "./lib/migrations";

const app = new Hono<{ Bindings: SubStoreEnv }>();

app.onError((error, c) => {
  // Oversized stored text is a client error, not a server fault, so it is not logged.
  if (error instanceof InvalidJsonError) {
    return c.json({ status: "failed", error: { code: 400, message: error.message } }, 400);
  }
  if (error instanceof PayloadTooLargeError) {
    return c.json({ status: "failed", error: { code: 413, message: error.message } }, 413);
  }
  console.error(JSON.stringify({
    level: "error",
    method: c.req.method,
    // Only the redacted path is logged; query strings can carry tokens and are never logged.
    route: redactPath(c.req.path),
    requestId: c.req.header("cf-ray") || undefined,
    message: redactErrorText(error.message),
    stack: error.stack ? redactErrorText(error.stack) : undefined,
  }));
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
app.notFound((c) => c.env.ASSETS?.fetch(c.req.raw) || c.text("Not Found", 404));

export default {
  async fetch(request: Request, env: SubStoreEnv, ctx: ExecutionContext) {
    const url = new URL(request.url);
    const hostname = url.hostname.toLowerCase();
    const publicDownloadHosts = (env.SUB_STORE_PUBLIC_DOWNLOAD_HOSTS || "")
      .split(",")
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean);

    if (
      publicDownloadHosts.includes(hostname)
      && !url.pathname.startsWith("/download/")
      && !url.pathname.startsWith("/share/")
    ) {
      return applySecurityHeaders(new Response("Not Found", {
        status: 404,
        headers: {
          "cache-control": "no-store",
        },
      }), request.url);
    }

    // DB-backed routes auto-apply any missing D1 migrations first (once
    // per isolate). Static assets and CORS preflights never touch D1, so
    // they stay up even if the database is unreachable.
    const needsDatabase = request.method !== "OPTIONS"
      && (url.pathname.startsWith("/api/")
        || url.pathname.startsWith("/download/")
        || url.pathname.startsWith("/share/"));
    if (needsDatabase && env.DB) {
      try {
        await ensureMigrated(env.DB);
      } catch (error) {
        console.error(JSON.stringify({
          level: "error",
          route: redactPath(url.pathname),
          requestId: request.headers.get("cf-ray") || undefined,
          message: `D1 auto-migration failed: ${redactErrorText(error instanceof Error ? error.message : String(error))}`,
        }));
        return applySecurityHeaders(new Response(
          JSON.stringify({ status: "failed", error: { code: 500, message: "Internal server error" } }),
          { status: 500, headers: { "content-type": "application/json", "cache-control": "no-store" } },
        ), request.url);
      }
    }

    const response = await app.fetch(request, env, ctx);
    return applySecurityHeaders(response, request.url);
  },
} satisfies ExportedHandler<SubStoreEnv>;

// /download/:type/:name/:target/:token carries a share or download token in its fifth segment.
function redactPath(path: string) {
  const segments = path.split("/");
  if (segments[1] === "download") {
    for (let index = 5; index < segments.length; index += 1) segments[index] = ":token";
  }
  return segments.join("/");
}

