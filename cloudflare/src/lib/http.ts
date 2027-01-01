import type { Context } from "hono";
/** Malformed or wrongly-shaped JSON request body; mapped to 400 in index onError. */
export class InvalidJsonError extends Error {}

export function success(c: Context<{ Bindings: SubStoreEnv }>, data: unknown) {
  return c.json({ status: "success", data });
}

export function failed(
  c: Context<{ Bindings: SubStoreEnv }>,
  message: string,
  status = 400,
  code?: string,
) {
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
  if (await isTokenValid(c.env.ADMIN_TOKEN, getBearerToken(c))) return undefined;
  return failed(c, "Admin token is invalid", 401);
}

export type MainTokenWarning = { code: string; message: string };

/** Recommended minimum length for both main tokens (random, e.g. `openssl rand -hex 32`). */
export const MIN_MAIN_TOKEN_LENGTH = 32;

const COMMON_WEAK_TOKENS = new Set([
  "admin",
  "password",
  "changeme",
  "sub-store",
  "substore",
  "token",
  "123456",
  "12345678",
  "123456789",
  "qwerty",
  "letmein",
  "default",
]);

/**
 * Strength/distinctness check for the two main tokens. This only
 * ever warns (log + admin-only /api/env payload); it never rejects
 * a request, so an existing deployment with short or equal tokens
 * keeps working until the operator rotates them. Messages name the
 * environment variable only, never the value. Equal tokens are the
 * dangerous case: anyone holding a download link would also hold
 * full admin API access.
 */
export function mainTokenWarnings(env: {
  ADMIN_TOKEN?: string;
  DOWNLOAD_TOKEN?: string;
}): MainTokenWarning[] {
  const warnings: MainTokenWarning[] = [];
  const check = (name: string, value: string | undefined) => {
    if (!value) {
      warnings.push({ code: `${name}_missing`, message: `${name} is not set` });
      return;
    }
    const distinct = new Set(value).size;
    if (
      value.length < MIN_MAIN_TOKEN_LENGTH ||
      distinct < 8 ||
      COMMON_WEAK_TOKENS.has(value.toLowerCase())
    ) {
      warnings.push({
        code: `${name}_weak`,
        message: `${name} looks weak: use a random value of at least ${MIN_MAIN_TOKEN_LENGTH} characters`,
      });
    }
  };
  check("ADMIN_TOKEN", env.ADMIN_TOKEN);
  check("DOWNLOAD_TOKEN", env.DOWNLOAD_TOKEN);
  if (env.ADMIN_TOKEN && env.DOWNLOAD_TOKEN && env.ADMIN_TOKEN === env.DOWNLOAD_TOKEN) {
    warnings.push({
      code: "main_tokens_equal",
      message:
        "ADMIN_TOKEN and DOWNLOAD_TOKEN are identical: download-link holders would have admin access; set two different random values",
    });
  }
  return warnings;
}

const HASHED_ASSET = /^\/(?:chunks|css|fonts|images)\/[^/]+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/i;
const HASHED_ENTRY = /^\/[^/]+-[A-Za-z0-9_-]{8,}\.js$/;
const NO_CACHE_PATHS = new Set(["/", "/index.html", "/sw.js", "/manifest.webmanifest"]);

// Hashed build assets never change under the same URL, so cache them for a
// year; the HTML shell must revalidate so a deploy is picked up
// immediately. /sw.js is a self-destroying worker (no offline cache);
// it must revalidate so legacy clients pick it up and unregister. API/download/share responses keep whatever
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
    // Shell, self-destroying SW, manifest, and SPA fallback routes.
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
  // needs no eval or wasm. The script-src sha256 hash whitelists the
  // one inline script in frontend/index.html (hides the shell skeleton
  // cards before paint when no admin token is stored); editing that
  // script requires recomputing the hash here and in _headers —
  // frontend/tests/shell-skeleton.spec.ts enforces the sync. Keep
  // frontend/public/_headers in sync.
  headers.set(
    "Content-Security-Policy",
    "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' 'sha256-K6r2muHlUCCy3ebpZJLQCVkDPSgPkh0hCVMhBvg6WAU='; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; worker-src 'self' blob:; manifest-src 'self'",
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
  console.error(
    JSON.stringify({
      level: "error",
      scope,
      route: redactPath(c.req.path),
      message: redactErrorText(error instanceof Error ? error.message : String(error)),
    }),
  );
  return failed(c, "Internal server error", 500);
}

/**
 * Path safe for logs: token-bearing segments are replaced, never
 * logged verbatim. Covers /download/:type/:name/:target/:token and
 * /api/token/:token (share-token edit/delete), plus any other
 * ".../token/<value>" shape. Query strings are never part of the
 * logged path in the first place.
 */
export function redactPath(path: string) {
  const segments = path.split("/");
  if (segments[1] === "download") {
    for (let index = 5; index < segments.length; index += 1) segments[index] = ":token";
  }
  for (let index = 1; index < segments.length - 1; index += 1) {
    if (segments[index] === "token") {
      for (let rest = index + 1; rest < segments.length; rest += 1) segments[rest] = ":token";
      break;
    }
  }
  return segments.join("/");
}

/**
 * Server-side log for an upstream failure the request swallowed
 * (stale-cache fallback, ignoreFailed source/file, DNS resolution):
 * without it those degradations are invisible. Only the upstream
 * host is logged — never the URL path/query, headers or tokens —
 * and the message is redacted the same way as outward errors.
 */
export function logUpstreamFailure(scope: string, error: unknown, upstream?: string) {
  console.warn(
    JSON.stringify({
      level: "warn",
      scope,
      host: upstreamHost(upstream),
      message: redactErrorText(error instanceof Error ? error.message : String(error)).slice(
        0,
        200,
      ),
    }),
  );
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

/**
 * Redact secret shapes from text headed for server logs (error
 * messages, stacks, upstream failures). Covers whole URLs (any
 * scheme, so node URIs like trojan://<password>@host go too),
 * Authorization Bearer/Basic credentials, password/secret/token/
 * private-key key=value and key: value pairs (JSON, YAML, headers,
 * query strings), age secret keys (X25519 and MLKEM768-X25519),
 * PEM private-key blocks and bare JWTs. Only ever applied to log
 * output, never to responses, so over-redacting a log line is the
 * safe failure mode.
 */
export function redactErrorText(text: string) {
  // Bound the input first: log text can embed upstream/script
  // strings, and redaction must never become the expensive part.
  return text
    .slice(0, 16_384)
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
      "[redacted]",
    )
    .replace(/\bAGE-SECRET-KEY(?:-PQ)?-1[0-9A-Za-z]{20,}\b/gi, "[redacted]")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"')\]]+/gi, "[url]")
    .replace(
      /((?:["']?[\w-]*(?:password|passwd|secret|token|api[-_]?key|private[-_]?key|age[-_]?secret[-_]?key|authorization)["']?|["']?(?:pwd|psk)["']?)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}\]]+)/gi,
      "$1[redacted]",
    )
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g, "[redacted]");
}

/**
 * Admin audit log: one structured line per authenticated admin mutation
 * (and per rejected admin attempt / sensitive export). Method, redacted
 * route, status and duration only — never the query string, body,
 * headers or token values, so settings/share payloads and age keys that
 * pass through these routes cannot land in Worker logs.
 */
export function logAdminAudit(
  c: Context<{ Bindings: SubStoreEnv }>,
  status: number,
  startedAt: number,
) {
  console.info(
    JSON.stringify({
      level: "info",
      scope: "admin-audit",
      method: c.req.method,
      route: redactPath(c.req.path),
      status,
      durationMs: Math.max(0, Date.now() - startedAt),
      requestId: c.req.header("cf-ray") || undefined,
    }),
  );
}

/** Strong ETag over the exact response body bytes. */
export async function etagForBody(body: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  const hash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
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
 * Download response with ETag/304 revalidation. Every caller serves a
 * token-bearing response, so Cache-Control is forced to no-store here
 * regardless of handler/transform headers: shared caches must never
 * store it. Clients that keep the body can still revalidate with
 * If-None-Match and save the transfer; the 304 keeps
 * subscription-userinfo so clients refresh flow info on revalidation
 * instead of keeping stale usage. Age-encrypted bodies are randomized
 * per response, so callers skip the ETag there (it would never match
 * and would only add noise).
 */
export async function downloadResponse(
  c: Context<{ Bindings: SubStoreEnv }>,
  body: string,
  headers: Headers,
  options: { status?: number; etag?: boolean } = {},
): Promise<Response> {
  const status = options.status ?? 200;
  headers.set("cache-control", "no-store");
  if (status === 200 && options.etag !== false) {
    const etag = await etagForBody(body);
    headers.set("etag", etag);
    if (ifNoneMatchMatches(c.req.header("if-none-match"), etag)) {
      const notModified = new Headers({
        etag,
        "cache-control": "no-store",
      });
      const cacheStatus = headers.get("x-sub-store-cache");
      if (cacheStatus) notModified.set("x-sub-store-cache", cacheStatus);
      const userinfo = headers.get("subscription-userinfo");
      if (userinfo) notModified.set("subscription-userinfo", userinfo);
      return new Response(null, { status: 304, headers: notModified });
    }
  }
  return new Response(body, { status, headers });
}
