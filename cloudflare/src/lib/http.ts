import type { Context } from "hono";
/** Malformed or wrongly-shaped JSON request body; mapped to 400 in index onError. */
export class InvalidJsonError extends Error {}

export function success(c: Context<{ Bindings: SubStoreEnv }>, data: unknown) {
  return c.json({ status: "success", data });
}

export function failed(c: Context<{ Bindings: SubStoreEnv }>, message: string, status = 400, code?: string) {
  return c.json(
    {
      status: "failed",
      error: {
        code: code ?? status,
        message,
      },
    },
    status as 400,
  );
}

export async function isTokenValid(secret: string | undefined, input: string | undefined) {
  if (!secret) return false;
  if (!input) return false;

  const encoder = new TextEncoder();
  const [inputDigest, secretDigest] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(input)),
    crypto.subtle.digest("SHA-256", encoder.encode(secret)),
  ]);
  return crypto.subtle.timingSafeEqual(inputDigest, secretDigest);
}

export function getBearerToken(c: Context<{ Bindings: SubStoreEnv }>) {
  const authorization = c.req.header("authorization") || "";
  // The admin token is accepted from headers only; a ?token= query string would end up in logs and history.
  return authorization.match(/^Bearer\s+(.+)$/i)?.[1] || c.req.header("x-sub-store-token");
}

/**
 * ExecutionContext waitUntil for non-blocking cache writes, or
 * undefined when the context has none (direct handler invocation).
 */
export function waitUntilOf(c: Context<{ Bindings: SubStoreEnv }>) {
  try {
    const ctx = c.executionCtx;
    return (promise: Promise<unknown>) => ctx.waitUntil(promise);
  } catch {
    return undefined;
  }
}

export async function requireAdmin(c: Context<{ Bindings: SubStoreEnv }>) {
  if (await isTokenValid(c.env.SUB_STORE_ADMIN_TOKEN, getBearerToken(c))) return undefined;
  return failed(c, "Admin token is invalid", 401);
}

const HASHED_ASSET = /^\/(?:chunks|css|fonts|images)\/[^/]+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/i;
const HASHED_ENTRY = /^\/[^/]+-[A-Za-z0-9_-]{8,}\.js$/;
const NO_CACHE_PATHS = new Set([
  "/",
  "/index.html",
  "/sw.js",
  "/registerSW.js",
  "/manifest.webmanifest",
]);

// Hashed build assets never change under the same URL, so cache them for a
// year; the HTML shell and service worker must revalidate so a deploy is
// picked up immediately. API/download/share responses keep whatever
// Cache-Control their handler set (no-store, or s-maxage for downloads).
function applyCacheHeaders(headers: Headers, response: Response, requestUrl?: string) {
  if (!requestUrl || response.status >= 400) return;
  let pathname: string;
  try {
    pathname = new URL(requestUrl).pathname;
  } catch {
    return;
  }
  if (/^\/(api|download|share)(\/|$)/.test(pathname)) {
    if (!headers.has("cache-control")) headers.set("cache-control", "no-store");
    return;
  }
  if (HASHED_ASSET.test(pathname) || HASHED_ENTRY.test(pathname)) {
    headers.set("cache-control", "public, max-age=31536000, immutable");
  } else if (NO_CACHE_PATHS.has(pathname) || !/\.[a-z0-9]+$/i.test(pathname)) {
    // Shell, service worker, manifest, and SPA fallback routes.
    headers.set("cache-control", "no-cache");
  } else {
    // Unhashed static files (root icons, favicon): short cache.
    headers.set("cache-control", "public, max-age=86400");
  }
}

export function applySecurityHeaders(response: Response, requestUrl?: string) {
  // Copy into a new Response once so headers are mutable (ASSETS responses are immutable).
  const secured = new Response(response.body, response);
  const headers = secured.headers;
  // No 'unsafe-eval': vue-i18n runs in JIT mode (AST interpreter, see
  // frontend/vite.config.ts), Vue is the runtime-only build, NutUI's
  // `unmount: new Function` noop is patched out (patches/), and the
  // editor (CodeMirror + Shiki JS regex engine; Monaco is not bundled)
  // needs no eval or wasm. Keep frontend/public/_headers in sync.
  headers.set(
    "Content-Security-Policy",
    "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; worker-src 'self' blob:; manifest-src 'self'",
  );
  headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  applyCacheHeaders(headers, secured, requestUrl);
  return secured;
}

/**
 * Outward-facing failure for share/download-token holders: the real
 * error (which can embed upstream subscription URLs, script URLs or
 * internal details) is logged server-side with URLs/tokens redacted,
 * and the caller only ever sees a generic 500. Main/admin token holders
 * keep the detailed message for debugging.
 */
export function outwardFailed(
  c: Context<{ Bindings: SubStoreEnv }>,
  error: unknown,
  scope: string,
) {
  console.error(JSON.stringify({
    level: "error",
    scope,
    route: c.req.path.split("/").map((segment, index) => (index >= 5 && c.req.path.startsWith("/download/") ? ":token" : segment)).join("/"),
    message: redactErrorText(error instanceof Error ? error.message : String(error)),
  }));
  return failed(c, "Internal server error", 500);
}

/**
 * Server-side log for an upstream failure the request swallowed
 * (stale-cache fallback, ignoreFailed source/file, DNS resolution):
 * without it those degradations are invisible. Only the upstream
 * host is logged — never the URL path/query, headers or tokens —
 * and the message is redacted the same way as outward errors.
 */
export function logUpstreamFailure(scope: string, error: unknown, upstream?: string) {
  console.warn(JSON.stringify({
    level: "warn",
    scope,
    host: upstreamHost(upstream),
    message: redactErrorText(error instanceof Error ? error.message : String(error)).slice(0, 200),
  }));
}

function upstreamHost(upstream?: string): string | undefined {
  if (!upstream) return undefined;
  const urlMatch = upstream.match(/https?:\/\/[^\s"')\]]+/i);
  if (urlMatch) {
    try {
      return new URL(urlMatch[0]).host;
    } catch {
      return undefined;
    }
  }
  return /^[a-z0-9.-]+(?::\d+)?$/i.test(upstream.trim()) ? upstream.trim() : undefined;
}

export function redactErrorText(text: string) {
  return text
    .replace(/https?:\/\/[^\s"')\]]+/gi, "[url]")
    .replace(/([?&;]token=)[^&\s"']*/gi, "$1[redacted]");
}

/** Strong ETag over the exact response body bytes. */
export async function etagForBody(body: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `"${hash}"`;
}

export function ifNoneMatchMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((candidate) => {
    const value = candidate.trim();
    return value === "*" || value === etag || value === `W/${etag}`;
  });
}

/**
 * Download response with ETag/304 revalidation. Cache-Control stays
 * whatever the handler set (no-store for downloads), so shared caches
 * never store token-bearing responses; clients that keep the body can
 * still revalidate with If-None-Match and save the transfer. Age-
 * encrypted bodies are randomized per response, so callers skip the
 * ETag there (it would never match and would only add noise).
 */
export async function downloadResponse(
  c: Context<{ Bindings: SubStoreEnv }>,
  body: string,
  headers: Headers,
  options: { status?: number; etag?: boolean } = {},
): Promise<Response> {
  const status = options.status ?? 200;
  if (status === 200 && options.etag !== false) {
    const etag = await etagForBody(body);
    headers.set("etag", etag);
    if (ifNoneMatchMatches(c.req.header("if-none-match"), etag)) {
      const notModified = new Headers({
        etag,
        "cache-control": headers.get("cache-control") || "no-store",
      });
      const cacheStatus = headers.get("x-sub-store-cache");
      if (cacheStatus) notModified.set("x-sub-store-cache", cacheStatus);
      return new Response(null, { status: 304, headers: notModified });
    }
  }
  return new Response(body, { status, headers });
}
