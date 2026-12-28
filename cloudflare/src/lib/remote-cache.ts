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
export async function scheduleCacheWrite(waitUntil: WaitUntil | undefined, write: Promise<void>): Promise<void> {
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

export async function remoteTextCacheKey(namespace: string, material: string): Promise<Request | undefined> {
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
    const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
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
    await caches.default.put(key, new Response(text, {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": `public, s-maxage=${CACHE_STORE_TTL_SECONDS}`,
        [CACHED_AT_HEADER]: String(Date.now()),
      },
    }));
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
    if (!Number.isFinite(cachedAt) || cachedAt <= 0 || age < 0 || age >= NEGATIVE_CACHE_TTL_SECONDS * 1000) {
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
    await caches.default.put(key, new Response(message, {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": `public, s-maxage=${NEGATIVE_CACHE_TTL_SECONDS}`,
        [CACHED_AT_HEADER]: String(Date.now()),
      },
    }));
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
