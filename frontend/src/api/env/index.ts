import request from '@/api';
import { semverGtVersion } from '@/utils/semver';
import { AxiosPromise } from 'axios';

// New-version dot tracks the official *frontend* release, compared
// against this build's frontend version (env.version carries the
// same value for backend compatibility). Bare fetch on purpose:
// request() attaches the admin token, which must never go to GitHub.
// Any failure (offline, rate limit, bad payload) is silent: no dot.
//
// This must NOT block getEnv(): initStores races the env load against a
// 3s backend-connection timeout, while this GitHub check alone may take
// up to 5s (slow/blocked api.github.com). Awaiting it here made the
// first load report 数据加载失败 even though the backend answered
// instantly; a refresh then worked once the GitHub connection was warm.
export async function checkFrontendUpdate(
  frontendVersion: string,
): Promise<Record<string, unknown> | null> {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    try {
      const release = await fetch(
        'https://api.github.com/repos/sub-store-org/Sub-Store-Front-End/releases/latest',
        {
          headers: { accept: 'application/vnd.github+json' },
          signal: controller.signal,
        },
      );
      if (!release.ok) return null;
      const latestFrontendVersion = (await release.json())?.tag_name;
      if (typeof latestFrontendVersion !== 'string' || !latestFrontendVersion) {
        return null;
      }
      const hasNewFrontendVersion = semverGtVersion(
        latestFrontendVersion,
        frontendVersion,
      );
      return {
        frontendVersion,
        latestFrontendVersion,
        hasNewFrontendVersion,
        // Legacy field names the tab/sidebar dots already read.
        latestVersion: latestFrontendVersion,
        hasNewVersion: hasNewFrontendVersion,
      };
    } finally {
      clearTimeout(timeoutId);
    }
  } catch {
    // Offline or GitHub unreachable: keep env as-is, no new-version dot.
    return null;
  }
}

export function useEnvApi() {
  const localStorageKey = 'envCache'; // env 读取加入缓存 重启会自动清理

  return {
    getEnv: (options?: { bypassCache?: boolean }): AxiosPromise<MyAxiosRes> => {
      const bypassCache = options?.bypassCache === true;
      const cachedData = bypassCache ? null : localStorage.getItem(localStorageKey);

      if (cachedData && !bypassCache) {
        try {
          const parsedCachedData = JSON.parse(cachedData);

          if (parsedCachedData.expiry > Date.now()) {
            return Promise.resolve(parsedCachedData.data);
          }
        } catch (error) {
          console.error('Failed to parse env cache', error);
        }
      }

      const promise = request({
        url: '/api/utils/env',
        method: 'get',
      }).then(response => {
        const expiry = Date.now() + 60 * 60 * 1000;
        const dataToCache = { data: response, expiry };
        localStorage.setItem(localStorageKey, JSON.stringify(dataToCache));
        return response;
      });
      return promise;
    },
    refreshCache: (): AxiosPromise<MyAxiosRes> => {
      // Clears the backend's cached remote subscription responses; the
      // next download/preview refetches upstream instead of serving cache.
      return request({
        url: '/api/utils/refresh',
        method: 'get',
      });
    },
  };
}
