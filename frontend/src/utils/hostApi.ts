import { isValidShareBaseUrl, normalizeShareBaseUrl } from '@/utils/share';

// Multi-backend ("host API") storage, shared by the axios service, the
// admin-token storage and useHostAPI. Kept dependency-light so api/index.ts
// can read the current backend at module init without an import cycle.
//
// The default backend (current === '') is this same origin: its base URL is
// '' and requests stay relative, exactly as before multi-backend support.
// A stored named backend is respected as-is.

const lsKey = 'hostAPI';

export const normalizeHostApiUrl = (url: string) => {
  return (url || '').trim().replace(/\/$/, '');
};

export const normalizeHostAPIItem = (api: HostAPI): HostAPI => {
  const normalizedShareBaseUrl = normalizeShareBaseUrl(api.shareBaseUrl);
  const normalizedApi: HostAPI = {
    name: api.name,
    url: normalizeHostApiUrl(api.url),
  };

  if (normalizedShareBaseUrl && isValidShareBaseUrl(normalizedShareBaseUrl)) {
    normalizedApi.shareBaseUrl = normalizedShareBaseUrl;
  }

  return normalizedApi;
};

export const getHostAPI = (): HostAPIStorage => {
  try {
    const item = localStorage.getItem(lsKey);
    if (item) {
      const parsed = JSON.parse(item) as HostAPIStorage;
      return {
        current: parsed.current || '',
        apis: Array.isArray(parsed.apis)
          ? parsed.apis
              .filter(api => api && typeof api.name === 'string' && typeof api.url === 'string')
              .map(normalizeHostAPIItem)
          : [],
      };
    }
  } catch {
    // Corrupt stored config: fall back to the same-origin default instead
    // of breaking app startup.
  }
  return { current: '', apis: [] };
};

export const setHostAPI = (hostAPI: HostAPIStorage) => {
  const previous = getHostAPI().current;
  localStorage.setItem(lsKey, JSON.stringify(hostAPI));
  if (previous !== (hostAPI.current || '')) {
    // Backend switch: drop cached lists (see utils/listCache.ts; the
    // prefix is duplicated here to avoid an import cycle).
    try {
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith('substore_list_cache_v1@')) keys.push(key);
      }
      keys.forEach((key) => localStorage.removeItem(key));
    } catch {
      // ignore
    }
  }
};

// The currently selected named backend, or null for the same-origin default
// (including a stored `current` that no longer exists in the list).
export const getCurrentBackend = (): HostAPI | null => {
  const { current, apis } = getHostAPI();
  if (!current) return null;
  return apis.find(api => api.name === current) || null;
};

// Base URL for API requests: '' (same-origin) by default, otherwise the
// selected backend's URL.
export const getHostAPIUrl = (): string => {
  return getCurrentBackend()?.url || '';
};

export const getHostAPIShareBaseUrl = (): string => {
  return normalizeShareBaseUrl(getCurrentBackend()?.shareBaseUrl);
};

// True when a backend URL points at this very origin, so it shares the
// default backend's token slot.
export const isSameOriginBackendUrl = (url: string): boolean => {
  const normalized = normalizeHostApiUrl(url);
  if (!normalized || normalized === '/') return true;
  try {
    return new URL(normalized, window.location.origin).origin === window.location.origin
      && new URL(normalized, window.location.origin).pathname.replace(/\/$/, '') === '';
  } catch {
    return false;
  }
};
