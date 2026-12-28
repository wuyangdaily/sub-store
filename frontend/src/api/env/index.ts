import request from '@/api';
import { semverGtVersion } from '@/utils/semver';
import { AxiosPromise } from 'axios';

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
      }).then(async response => {
        // New-version dot tracks the official *frontend* release, compared
        // against this build's frontend version (env.version carries the
        // same value for backend compatibility). Bare fetch on purpose:
        // request() attaches the admin token, which must never go to GitHub.
        // Any failure (offline, rate limit, bad payload) is silent: no dot.
        try {
          const frontendVersion =
            (import.meta as any).env?.PACKAGE_VERSION || response.data.data.version;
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
            if (release.ok) {
              const latestFrontendVersion = (await release.json())?.tag_name;
              if (typeof latestFrontendVersion === 'string' && latestFrontendVersion) {
                const hasNewFrontendVersion = semverGtVersion(
                  latestFrontendVersion,
                  frontendVersion,
                );
                response.data.data.frontendVersion = frontendVersion;
                response.data.data.latestFrontendVersion = latestFrontendVersion;
                response.data.data.hasNewFrontendVersion = hasNewFrontendVersion;
                // Legacy field names the tab/sidebar dots already read.
                response.data.data.latestVersion = latestFrontendVersion;
                response.data.data.hasNewVersion = hasNewFrontendVersion;
              }
            }
          } finally {
            clearTimeout(timeoutId);
          }
        } catch {
          // Offline or GitHub unreachable: keep env as-is, no new-version dot.
        }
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
