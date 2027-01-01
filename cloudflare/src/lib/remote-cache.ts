import { readResponseText } from "./read";

/**
 * Cache API text cache for remote files and remote user scripts, mirroring
 * the remote-subscription cache: keys are SHA-256 hashes (URLs and custom
 * headers never appear in a key), entries outlive their freshness TTL so
 * stale-on-error can serve them, and every operation is best-effort — a
 * cache failure must never fail the download itself.
 */

const CACHED_AT_HEADER = "x-sub-store-cached-at";
const CACHE_STORE_TTL_SECONDS = 7 * 24 * 60 * 60;
// Failed upstream fetches are negative-cached briefly (mirroring remote
// subscriptions) so a down upstream is not re-hit — and its full
// timeout not re-waited — on every download. #noCache bypasses the
// negative entry, and fixing the URL/headers changes the key anyway.
export const NEGATIVE_CACHE_TTL_SECONDS = 30;

export type WaitUntil = (promise: Promise<unknown>) => void;

/**
 * Runs a cache write off the response path when an ExecutionContext
 * waitUntil is available; without one (direct library calls, tests)
 * the write is awaited so the entry is stored deterministically.
 */
export async function scheduleCacheWrite(
  waitUntil: WaitUntil | undefined,
  write: Promise<void>,
): Promise<void> {
  if (waitUntil) {
    try {
      waitUntil(write);
      return;
    } catch {
      // Fall through to awaiting the write.
    }
  }
  await write;
}

export async function remoteTextCacheKey(
  namespace: string,
  material: string,
): Promise<Request | undefined> {
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
    const hash = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    return new Request(`https://sub-store-cache.invalid/${namespace}/${hash}`);
  } catch {
    return undefined;
  }
}

export type CachedText = { text: string; fresh: boolean };

export async function readCachedText(
  key: Request,
  ttlSeconds: number,
  maxBytes: number,
  label: string,
): Promise<CachedText | undefined> {
  try {
    const cached = await caches.default.match(key);
    if (!cached) return undefined;
    const cachedAt = Number(cached.headers.get(CACHED_AT_HEADER));
    const age = Date.now() - cachedAt;
    const fresh = Number.isFinite(cachedAt) && cachedAt > 0 && age >= 0 && age < ttlSeconds * 1000;
    const text = await readResponseText(cached.clone(), maxBytes, label);
    return { text, fresh };
  } catch {
    return undefined;
  }
}

export async function writeCachedText(key: Request, text: string): Promise<void> {
  try {
    await caches.default.put(
      key,
      new Response(text, {
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": `public, s-maxage=${CACHE_STORE_TTL_SECONDS}`,
          [CACHED_AT_HEADER]: String(Date.now()),
        },
      }),
    );
  } catch {
    // Cache API is optional.
  }
}

export function negativeTextCacheKey(key: Request): Request {
  return new Request(`${key.url}-negative`);
}

/**
 * Fresh negative-cache message for a key, "" for a fresh entry with no
 * message, or undefined when there is no fresh failure recorded.
 */
export async function readNegativeCachedText(key: Request): Promise<string | undefined> {
  try {
    const cached = await caches.default.match(key);
    if (!cached) return undefined;
    const cachedAt = Number(cached.headers.get(CACHED_AT_HEADER));
    const age = Date.now() - cachedAt;
    if (
      !Number.isFinite(cachedAt) ||
      cachedAt <= 0 ||
      age < 0 ||
      age >= NEGATIVE_CACHE_TTL_SECONDS * 1000
    ) {
      return undefined;
    }
    return (await cached.text().catch(() => "")).slice(0, 200);
  } catch {
    return undefined;
  }
}

export async function writeNegativeCachedText(key: Request, error: unknown): Promise<void> {
  try {
    const message = (error instanceof Error ? error.message : String(error))
      .replace(/https?:\/\/[^\s"')\]]+/gi, "[url]")
      .slice(0, 200);
    await caches.default.put(
      key,
      new Response(message, {
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": `public, s-maxage=${NEGATIVE_CACHE_TTL_SECONDS}`,
          [CACHED_AT_HEADER]: String(Date.now()),
        },
      }),
    );
  } catch {
    // Cache API is optional.
  }
}

export async function deleteNegativeCachedText(key: Request): Promise<void> {
  try {
    await caches.default.delete(key);
  } catch {
    // Cache API is optional.
  }
}

export type CacheKeyEntry = { namespace: string; key: Request };

export type ClearCacheResult = {
  cleared: number;
  attempted: number;
  /** Keys not attempted because maxDeletes capped this refresh. */
  skipped: number;
  truncated: boolean;
  byNamespace: Record<string, { attempted: number; cleared: number }>;
};

const MAX_CACHE_DELETE_CONCURRENCY = 6;

/**
 * Deletes cache entries across namespaces under one shared budget.
 * Cache deletes count as subrequests, so a refresh over many sources /
 * files / scripts must not issue unbounded deletes: at most maxDeletes
 * keys are attempted (callers derive it from the subrequest limit),
 * the rest are reported as skipped/truncated instead of silently
 * pretending the cache was fully cleared. Deletes run with bounded
 * concurrency, every attempted key is tried even if one fails, and
 * the first failure is then surfaced.
 */
export async function clearCacheKeys(
  entries: CacheKeyEntry[],
  maxDeletes = Number.POSITIVE_INFINITY,
): Promise<ClearCacheResult> {
  if (typeof caches === "undefined" || !caches.default) {
    throw new Error("Cache API is not available in this runtime");
  }
  const unique = new Map<string, CacheKeyEntry>();
  for (const entry of entries) {
    if (!unique.has(entry.key.url)) unique.set(entry.key.url, entry);
  }
  const all = [...unique.values()];
  const attemptedEntries = all.slice(0, Math.max(0, Math.trunc(maxDeletes)));
  const results = new Array<PromiseSettledResult<boolean>>(attemptedEntries.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < attemptedEntries.length) {
      const index = cursor;
      cursor += 1;
      try {
        results[index] = {
          status: "fulfilled",
          value: await caches.default.delete(attemptedEntries[index].key),
        };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(MAX_CACHE_DELETE_CONCURRENCY, attemptedEntries.length) }, worker),
  );
  const byNamespace: ClearCacheResult["byNamespace"] = {};
  let cleared = 0;
  attemptedEntries.forEach((entry, index) => {
    const bucket = (byNamespace[entry.namespace] ??= { attempted: 0, cleared: 0 });
    bucket.attempted += 1;
    const result = results[index];
    if (result.status === "fulfilled" && result.value) {
      bucket.cleared += 1;
      cleared += 1;
    }
  });
  const failure = results.find((result) => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
  return {
    cleared,
    attempted: attemptedEntries.length,
    skipped: all.length - attemptedEntries.length,
    truncated: all.length > attemptedEntries.length,
    byNamespace,
  };
}
