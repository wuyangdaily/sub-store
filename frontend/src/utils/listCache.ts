import { getHostAPIUrl, normalizeHostApiUrl } from "@/utils/hostApi";

// Stale-while-revalidate cache for the subs/collections list so a repeat
// open renders instantly instead of a blank page while init fetches run.
// Display fields only: subscription URLs, local content, UA, subUserinfo,
// age keys and process args (scripts) are NEVER cached. The editor
// refetches the full record by name on open, so a stale row cannot be
// saved back over the real config.
const CACHE_PREFIX = "substore_list_cache_v1";
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const cacheKey = () => `${CACHE_PREFIX}@${normalizeHostApiUrl(getHostAPIUrl()) || "same-origin"}`;

const pick = (item: any, fields: string[]) => {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (item?.[field] !== undefined) out[field] = item[field];
  }
  return out;
};

export const sanitizeSubForCache = (sub: any) => ({
  ...pick(sub, [
    "name", "displayName", "remark", "source", "icon", "isIconColor",
    "iconFit", "tag", "enabled", "noFlow",
  ]),
  process: [],
});

export const sanitizeCollectionForCache = (collection: any) => ({
  ...pick(collection, [
    "name", "displayName", "remark", "subscriptions", "subscriptionTags",
    "firstSubFlow", "noFlow", "icon", "isIconColor", "iconFit", "tag",
    "templateId", "ignoreFailedRemoteSub", "enabled",
  ]),
  process: [],
});

export interface CachedList {
  subs: any[];
  collections: any[];
}

export const saveListCache = (subs: any[], collections: any[]) => {
  try {
    localStorage.setItem(cacheKey(), JSON.stringify({
      savedAt: Date.now(),
      subs: subs.map(sanitizeSubForCache),
      collections: collections.map(sanitizeCollectionForCache),
    }));
  } catch {
    // Quota/private mode: caching is best-effort.
  }
};

export const loadListCache = (): CachedList | null => {
  try {
    const raw = localStorage.getItem(cacheKey());
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed?.subs) || !Array.isArray(parsed?.collections)) return null;
    if (!parsed.savedAt || Date.now() - parsed.savedAt > MAX_AGE_MS) {
      localStorage.removeItem(cacheKey());
      return null;
    }
    // Re-sanitize on read too, in case an older build stored more.
    return {
      subs: parsed.subs.map(sanitizeSubForCache),
      collections: parsed.collections.map(sanitizeCollectionForCache),
    };
  } catch {
    return null;
  }
};

// Drop every backend's cached list (token change, backend switch, 401).
export const clearListCache = () => {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(`${CACHE_PREFIX}@`)) keys.push(key);
    }
    keys.forEach((key) => localStorage.removeItem(key));
  } catch {
    // ignore
  }
};
