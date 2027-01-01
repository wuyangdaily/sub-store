import { useEnvApi } from "@/api/env";
import i18n from "@/locales";
import { useAppNotifyStore } from "@/store/appNotify";
import { useGlobalStore } from "@/store/global";
import { useArchiveStore } from "@/store/archive";
import { useSettingsStore } from "@/store/settings";
import { useSubsStore } from "@/store/subs";
import { useCodeStore } from "@/store/codeStore";
import { useListSearchStore } from "@/store/listSearch";

let manualRefreshInFlight: Promise<void> | null = null;

// Logout: drop every in-memory copy of backend data so the home tab
// behind the token dialog looks like a fresh no-token load (empty
// state), not the previous session's cards. Local appearance/theme
// preferences survive — they are this device's, not the backend's.
export const clearSessionStores = () => {
  const subsStore = useSubsStore();
  subsStore.cancelFetchFlows();
  subsStore.$reset();
  useArchiveStore().$reset();
  useCodeStore().$reset();
  useListSearchStore().$reset();

  const settingsStore = useSettingsStore();
  const { theme, appearanceSetting } = settingsStore;
  settingsStore.$reset();
  settingsStore.theme = theme;
  settingsStore.appearanceSetting = appearanceSetting;

  const globalStore = useGlobalStore();
  globalStore.env = {};
  globalStore.isDockerDeployment = false;
  globalStore.savedPositions = {};
  globalStore.setFlowFetching(false);
  // Match the fresh no-token boot state exactly (global store initial
  // values, initStores never ran): loading + no fetch result, so Sub.vue
  // shows neither skeleton (gated on a token) nor the empty-state
  // illustration behind the token dialog.
  globalStore.setFetchResult(false);
  globalStore.setLoading(true);
};

export const initStores = (
  needNotify: boolean,
  needFetchFlow: boolean,
  needRefreshCache: boolean
): Promise<void> => {
  // Repeated refresh taps while one is running join it instead of
  // restarting everything (and re-banner-ing 数据刷新完成 each time).
  if (needRefreshCache && manualRefreshInFlight) return manualRefreshInFlight;
  const run = initStoresInner(needNotify, needFetchFlow, needRefreshCache);
  if (needRefreshCache) {
    manualRefreshInFlight = run.finally(() => {
      manualRefreshInFlight = null;
    });
    return manualRefreshInFlight;
  }
  return run;
};

const initStoresInner = async (
  needNotify: boolean,
  needFetchFlow: boolean,
  needRefreshCache: boolean
) => {
  const { showNotify } = useAppNotifyStore();
  const globalStore = useGlobalStore();
  const subsStore = useSubsStore();
  const settingsStore = useSettingsStore();
  const { t } = i18n.global;

  if (needRefreshCache) {
    showNotify({ title: t("globalNotify.refresh.loading"), type: "primary" });
  }

  // Stale-while-revalidate: show last time's list immediately; the
  // fetches below replace it when they land.
  const hasCachedList = subsStore.hydrateListCache();
  globalStore.setLoading(!hasCachedList);
  globalStore.setFetchResult(true);
  localStorage.removeItem("envCache");

  // Everything in parallel. Previously env (with its 3s race + retry)
  // fully blocked subs/settings, so a slow env meant a blank page even
  // though the list endpoints were ready.
  const loadEnvOnce = async () => {
    const timeoutMs = localStorage.getItem("timeout")
      ? parseInt(localStorage.getItem("timeout") as string, 10)
      : 3000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Backend connection timeout")), timeoutMs);
    });
    try {
      await Promise.race([globalStore.setEnv(), timeoutPromise]);
    } finally {
      clearTimeout(timer);
    }
    const hasBackendEnv = Object.keys(globalStore.env).length > 0 && globalStore.env.backend;
    if (!hasBackendEnv) {
      throw new Error("Failed to get backend environment info");
    }
  };
  const envPromise = (async () => {
    try {
      await loadEnvOnce();
    } catch (firstError) {
      // One retry: a cold Worker isolate (first hit after a deploy)
      // or a transient network stall must not strand the first load
      // on the 数据加载失败 screen when a manual refresh would work.
      console.error("First env load failed, retrying once:", firstError);
      await loadEnvOnce();
    }
  })();

  let coreReady = false;
  const onCoreReady = () => {
    coreReady = true;
    // The list is renderable now; settings/files/shares/env may still
    // be in flight and must not keep the page in loading state.
    globalStore.setLoading(false);
    if (needFetchFlow && !needRefreshCache) {
      // Flow starts the moment the list is renderable, in parallel
      // with files/shares/settings, at queue priority above them.
      void subsStore.fetchFlows(undefined, { priority: 50 }).catch(() => undefined);
    }
  };
  const subsPromise = subsStore.fetchSubsData(onCoreReady);
  // Preload the archive at files/shares priority so its first tab
  // switch renders instantly instead of waiting on its own fetch.
  // Fire-and-forget: never blocks init or the first screen.
  void useArchiveStore().fetchEntries({ priority: -10 }).catch(() => undefined);
  const settingsPromise = (async () => {
    await settingsStore.fetchSettings();
    await settingsStore.syncLocalAppearanceSetting();
  })();

  const [envResult, subsResult, settingsResult] = await Promise.allSettled([
    envPromise,
    subsPromise,
    settingsPromise,
  ]);
  if (!coreReady) onCoreReady();

  const envOk = envResult.status === "fulfilled";
  const subsOk = subsResult.status === "fulfilled" && subsResult.value;
  if (envResult.status === "rejected") {
    console.error("Error getting backend environment:", envResult.reason);
  }
  if (settingsResult.status === "rejected") {
    console.error("Error fetching settings:", settingsResult.reason);
  }

  // Failure screen only when nothing usable arrived. With a cached
  // list on screen, a transient failure keeps showing it instead of
  // wiping to the error page.
  let isSucceed = envOk || subsOk;
  if (!isSucceed && !hasCachedList) {
    globalStore.setFetchResult(false);
    subsStore.subs = [];
    subsStore.collections = [];
  } else if (!isSucceed && hasCachedList) {
    isSucceed = false;
  }

  if (needRefreshCache && isSucceed) {
    try {
      const { data } = await useEnvApi().refreshCache();
      if (data.status !== "success") {
        throw new Error(data.error?.message || "refresh cache failed");
      }
    } catch (refreshError) {
      console.error("Failed to clear backend cache:", refreshError);
      isSucceed = false;
      showNotify({
        title: t("globalNotify.refresh.cacheFailed", {
          e: refreshError instanceof Error ? refreshError.message : String(refreshError),
        }),
        type: "danger",
      });
    }
  }

  if (needFetchFlow && needRefreshCache) {
    // Manual refresh: flow only after the backend cache clear above,
    // so it does not read the stale cached flow values.
    void subsStore.fetchFlows().catch(() => undefined);
  }
  if (isSucceed && needNotify) {
    showNotify({ title: t("globalNotify.refresh.succeed"), type: "primary" });
  }
  globalStore.setLoading(false);
};
