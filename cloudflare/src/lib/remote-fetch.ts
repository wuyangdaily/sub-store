/**
 * Guarded outbound fetch for every remote load (subscriptions, files,
 * scripts, flow, DoH, node-info).
 *
 * The platform fetch follows redirects opaquely, which lets a remote
 * URL bounce the Worker back into its own download/share/API routes
 * (self-reference recursion: each hop re-enters the app and fans out
 * again) or at private/reserved targets. This wrapper therefore:
 * - validates the initial URL and every redirect hop: http(s) only,
 *   no private/reserved IP literals, localhost or intranet-style
 *   hostnames, and no app routes on the Worker's own host (an external
 *   URL redirecting back to the own host at all is refused; a static
 *   file the admin configured on the own host may still redirect
 *   within that host, but never into an app route);
 * - follows redirects manually (bounded, loop-detected), counting
 *   each hop through the caller's subrequest budget callback and
 *   stripping credential headers when a hop crosses origins;
 * - enforces a shared total deadline across serial fetches, so a
 *   chain of slow upstreams cannot pin a request for
 *   sources x per-request-timeout. Callers size their AbortController
 *   with effectiveTimeoutMs() so the deadline also covers body reads.
 *
 * Known limit: a public hostname that resolves to a private address
 * (DNS rebinding) cannot be detected here without a pre-resolution
 * subrequest that would still race the real lookup; the edge fetch
 * itself refuses private destinations, this guard covers literals,
 * redirect targets and self-reference.
 */

export class RemoteFetchBlockedError extends Error {}
export class RemoteFetchTimeoutError extends Error {}

/** True for guard rejections that must not be negative-cached. */
export function isRemoteFetchGuardError(error: unknown): boolean {
  return error instanceof RemoteFetchBlockedError || error instanceof RemoteFetchTimeoutError;
}

export type FetchDeadline = {
  deadlineAt: number;
  totalMs: number;
};

/**
 * Total remote-fetch budget for one top-level operation, derived from
 * the per-request timeout: at least a minute of serial fetching, at
 * most three minutes, and never less than one full per-request
 * timeout so a single slow upstream keeps its configured allowance.
 */
export function totalFetchBudgetMs(perRequestTimeoutMs: number): number {
  const perRequest =
    Number.isFinite(perRequestTimeoutMs) && perRequestTimeoutMs > 0 ? perRequestTimeoutMs : 30_000;
  return Math.min(Math.max(2 * perRequest, 60_000), 180_000);
}

export function createFetchDeadline(totalMs: number, now = Date.now()): FetchDeadline {
  return { deadlineAt: now + totalMs, totalMs };
}

export function deadlineFromPerRequestTimeout(perRequestTimeoutMs: number): FetchDeadline {
  return createFetchDeadline(totalFetchBudgetMs(perRequestTimeoutMs));
}

export function remainingFetchMs(deadline?: FetchDeadline, now = Date.now()): number {
  if (!deadline) return Number.POSITIVE_INFINITY;
  return deadline.deadlineAt - now;
}

export function assertFetchDeadline(deadline?: FetchDeadline): void {
  if (deadline && remainingFetchMs(deadline) <= 0) {
    throw new RemoteFetchTimeoutError(
      `Remote fetch total time limit exceeded (${Math.round(deadline.totalMs / 1000)}s across serial fetches)`,
    );
  }
}

/** Per-fetch timeout clamped to whatever is left of the total budget. */
export function effectiveTimeoutMs(perRequestTimeoutMs: number, deadline?: FetchDeadline): number {
  assertFetchDeadline(deadline);
  return Math.max(1, Math.min(perRequestTimeoutMs, remainingFetchMs(deadline)));
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_MAX_REDIRECTS = 5;
const APP_ROUTE = /^\/(?:download|share|api)(?:\/|$)/;
const ALWAYS_SENSITIVE_HEADERS = [
  "authorization",
  "cookie",
  "proxy-authorization",
  "x-sub-store-token",
];

export type GuardedFetchOptions = {
  /** Host (host[:port]) of the incoming request, when known. */
  selfHost?: string;
  deadline?: FetchDeadline;
  maxRedirects?: number;
  /** Extra header names to strip when a redirect crosses origins. */
  sensitiveHeaders?: string[];
  /**
   * Called before each redirect hop is fetched (the initial fetch is
   * the caller's to count). Throw to abort, e.g. budget exhausted.
   */
  onRedirect?: () => void;
};

export async function guardedFetch(
  rawUrl: string,
  init: RequestInit,
  options: GuardedFetchOptions = {},
): Promise<Response> {
  const selfHostname = normalizeHostname(options.selfHost);
  let current = assertRemoteUrlAllowed(rawUrl, { selfHostname, initial: true });
  const initialWasSelf =
    selfHostname !== undefined && normalizeHostname(current.hostname) === selfHostname;
  const visited = new Set([current.href]);
  const headers: Record<string, string> = Object.fromEntries(new Headers(init.headers).entries());
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;

  for (let hop = 0; ; hop += 1) {
    assertFetchDeadline(options.deadline);
    const response = await fetch(current.href, { ...init, headers, redirect: "manual" });
    const location = response.headers.get("location");
    if (!REDIRECT_STATUSES.has(response.status) || !location) return response;

    const cancelBody = () => response.body?.cancel().catch(() => undefined);
    if (hop >= maxRedirects) {
      await cancelBody();
      throw new RemoteFetchBlockedError(
        `Remote fetch blocked: too many redirects (>${maxRedirects}) from ${current.host}`,
      );
    }
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      await cancelBody();
      throw new RemoteFetchBlockedError(
        `Remote fetch blocked: invalid redirect from ${current.host}`,
      );
    }
    next.hash = "";
    try {
      assertRemoteUrlAllowed(next.href, { selfHostname, initial: false, initialWasSelf });
    } catch (error) {
      await cancelBody();
      throw error;
    }
    if (visited.has(next.href)) {
      await cancelBody();
      throw new RemoteFetchBlockedError(`Remote fetch blocked: redirect loop at ${next.host}`);
    }
    visited.add(next.href);
    try {
      options.onRedirect?.();
    } catch (error) {
      await cancelBody();
      throw error;
    }
    if (next.origin !== current.origin) {
      for (const name of [...ALWAYS_SENSITIVE_HEADERS, ...(options.sensitiveHeaders ?? [])]) {
        delete headers[name.toLowerCase()];
      }
      // URL userinfo is a credential too; never forward it cross-origin.
      next.username = "";
      next.password = "";
    }
    await cancelBody();
    current = next;
  }
}

/** Validate one remote URL (initial or redirect hop); returns it parsed. */
export function assertRemoteUrlAllowed(
  rawUrl: string,
  options: {
    selfHost?: string;
    selfHostname?: string;
    initial?: boolean;
    initialWasSelf?: boolean;
  } = {},
): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new RemoteFetchBlockedError("Remote fetch blocked: invalid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new RemoteFetchBlockedError(`Remote fetch blocked: unsupported scheme ${url.protocol}`);
  }
  const hostname = normalizeHostname(url.hostname);
  if (!hostname || isPrivateHostname(hostname)) {
    throw new RemoteFetchBlockedError(
      `Remote fetch blocked: private or reserved target ${url.host}`,
    );
  }
  const selfHostname = options.selfHostname ?? normalizeHostname(options.selfHost);
  if (selfHostname && hostname === selfHostname) {
    const initial = options.initial ?? true;
    if (APP_ROUTE.test(url.pathname)) {
      throw new RemoteFetchBlockedError(
        "Remote fetch blocked: URL points back at this service's own download/share/API route",
      );
    }
    if (!initial && !options.initialWasSelf) {
      throw new RemoteFetchBlockedError(
        "Remote fetch blocked: redirect back to this service's own host",
      );
    }
  }
  url.hash = "";
  return url;
}

function normalizeHostname(host: string | undefined): string | undefined {
  if (!host) return undefined;
  let value = host.trim().toLowerCase();
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    value = end > 0 ? value.slice(1, end) : value.slice(1);
  } else {
    // Strip a :port suffix (bare IPv6 without brackets has several colons).
    const colon = value.lastIndexOf(":");
    if (colon > 0 && value.indexOf(":") === colon) value = value.slice(0, colon);
  }
  value = value.replace(/%25.*$/, "").replace(/\.$/, "");
  return value || undefined;
}

const INTRANET_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".home.arpa",
  ".lan",
  ".intranet",
  ".corp",
  ".home",
];

/** Private/reserved IP literal or intranet-style hostname. */
export function isPrivateHostname(hostname: string): boolean {
  const host = normalizeHostname(hostname) ?? "";
  if (!host) return true;
  if (host === "localhost" || INTRANET_SUFFIXES.some((suffix) => host.endsWith(suffix)))
    return true;
  const ipv4 = parseIpv4(host);
  if (ipv4) return isPrivateIpv4(ipv4);
  if (host.includes(":")) {
    const groups = parseIpv6(host);
    // An unparseable colon host is not a public hostname either.
    return groups === undefined || isPrivateIpv6(groups);
  }
  // Single-label names only resolve inside a private network.
  return !host.includes(".");
}

function parseIpv4(host: string): number[] | undefined {
  const parts = host.split(".");
  if (parts.length !== 4) return undefined;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN));
  return octets.every((octet) => octet <= 255) ? octets : undefined;
}

const PRIVATE_IPV4_RANGES: Array<[number[], number]> = [
  [[0, 0, 0, 0], 8], // "this network"
  [[10, 0, 0, 0], 8], // RFC1918
  [[100, 64, 0, 0], 10], // CGNAT shared address space
  [[127, 0, 0, 0], 8], // loopback
  [[169, 254, 0, 0], 16], // link-local (cloud metadata)
  [[172, 16, 0, 0], 12], // RFC1918
  [[192, 0, 0, 0], 24], // IETF protocol assignments
  [[192, 0, 2, 0], 24], // TEST-NET-1
  [[192, 168, 0, 0], 16], // RFC1918
  [[198, 18, 0, 0], 15], // benchmarking
  [[198, 51, 100, 0], 24], // TEST-NET-2
  [[203, 0, 113, 0], 24], // TEST-NET-3
  [[224, 0, 0, 0], 4], // multicast
  [[240, 0, 0, 0], 4], // reserved (incl. broadcast)
];

function isPrivateIpv4(octets: number[]): boolean {
  const value = octets.reduce((acc, octet) => acc * 256 + octet, 0);
  return PRIVATE_IPV4_RANGES.some(([base, prefix]) => {
    const baseValue = base.reduce((acc, octet) => acc * 256 + octet, 0);
    const divisor = 2 ** (32 - prefix);
    return Math.floor(value / divisor) === Math.floor(baseValue / divisor);
  });
}

function parseIpv6(host: string): number[] | undefined {
  let value = host;
  // Embedded dotted IPv4 tail (::ffff:127.0.0.1 before normalization).
  const lastColon = value.lastIndexOf(":");
  const tail = value.slice(lastColon + 1);
  if (tail.includes(".")) {
    const ipv4 = parseIpv4(tail);
    if (!ipv4) return undefined;
    const hi = (ipv4[0] << 8) | ipv4[1];
    const lo = (ipv4[2] << 8) | ipv4[3];
    value = `${value.slice(0, lastColon)}:${hi.toString(16)}:${lo.toString(16)}`;
  }
  const halves = value.split("::");
  if (halves.length > 2) return undefined;
  const left = parseIpv6Half(halves[0]);
  const right = halves.length === 2 ? parseIpv6Half(halves[1]) : [];
  if (!left || !right) return undefined;
  if (halves.length === 1) return left.length === 8 ? left : undefined;
  if (left.length + right.length > 7) return undefined;
  return [...left, ...Array.from({ length: 8 - left.length - right.length }, () => 0), ...right];
}

function parseIpv6Half(half: string): number[] | undefined {
  if (!half) return [];
  const groups = half
    .split(":")
    .map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? Number.parseInt(group, 16) : Number.NaN));
  return groups.every((group) => Number.isFinite(group)) ? groups : undefined;
}

function isPrivateIpv6(groups: number[]): boolean {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  if (groups.every((group) => group === 0)) return true; // :: unspecified
  if (groups.slice(0, 7).every((group) => group === 0) && g7 === 1) return true; // ::1 loopback
  // IPv4-mapped / compatible: judge by the embedded IPv4.
  if (groups.slice(0, 5).every((group) => group === 0) && (g5 === 0xffff || g5 === 0)) {
    return isPrivateIpv4([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]);
  }
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true; // 100::/64 discard
  if (g0 === 0x2001 && g1 === 0x0db8) return true; // documentation
  if (g0 === 0x2001 && g1 === 0x0000) {
    // Teredo embeds the client IPv4 XORed in the last 32 bits.
    return isPrivateIpv4([(~g6 >> 8) & 0xff, ~g6 & 0xff, (~g7 >> 8) & 0xff, ~g7 & 0xff]);
  }
  if (g0 === 0x2002) {
    // 6to4 embeds the IPv4 in groups 1-2.
    return isPrivateIpv4([g1 >> 8, g1 & 0xff, g2 >> 8, g2 & 0xff]);
  }
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    // NAT64 well-known prefix embeds the IPv4 in the last 32 bits.
    return isPrivateIpv4([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]);
  }
  return false;
}
