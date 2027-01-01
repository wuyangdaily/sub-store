<template>
  <NavBar />
  <SideBar v-show="shouldShowSideBar" />
  <main class="page-body">
    <router-view />
  </main>
  <TokenDialog v-model="showTokenDialog" @saved="onTokenSaved" />
</template>

<script setup lang="ts">
import SideBar from "@/components/SideBar.vue";
import NavBar from "@/components/NavBar.vue";
import TokenDialog from "@/components/TokenDialog.vue";
import { useWideScreenNarrowMode } from "@/hooks/useWideScreenNarrowMode";
import { useThemes } from "@/hooks/useThemes";
import { useGlobalStore } from "@/store/global";
import { useSubsStore } from "@/store/subs";
import { getFlowsUrlList } from "@/utils/getFlowsUrlList";
import { initStores } from "@/utils/initApp";
import {
  getStoredAdminToken,
  syncAdminTokenFromUrl,
  unauthorizedSignal,
} from "@/utils/adminToken";
import { useHostAPI } from "@/hooks/useHostAPI";
import { getCurrentBackend, getHostAPIUrl } from "@/utils/hostApi";
import { storeToRefs } from "pinia";
import { ref, watch, watchEffect } from "vue";

const subsStore = useSubsStore();
const globalStore = useGlobalStore();
const { shouldShowSideBar } = useWideScreenNarrowMode();
const { subs, flows } = storeToRefs(subsStore);

const allLength = ref(null);
const showTokenDialog = ref(false);

type NavigatorExtend = Navigator & { standalone?: boolean };
const navigator: NavigatorExtend = window.navigator;

function isLegacyDevices() {
  const screenWidth = window.screen.width;
  const screenHeight = window.screen.height;
  return (
    (screenWidth === 375 && screenHeight === 667) ||
    (screenWidth === 414 && screenHeight === 736)
  );
}

globalStore.setBottomSafeArea(
  navigator.standalone && !isLegacyDevices() ? 18 : 0
);

// Default backend is same-origin /api; a stored named backend (后端管理)
// or a ?api= / ?magicpath= link selects another backend instead. Each
// backend has its own stored admin token.
const boot = async () => {
  const query = window.location.search;
  if (/[?&](api|magicpath|concurrency|concurrencyWaitTime|timeout|shareBaseUrl)=/.test(query)) {
    const { handleUrlQuery } = useHostAPI();
    await handleUrlQuery({ errorCb: async () => {} });
    // handleUrlQuery switches with skipInit; make sure the API service
    // points at the selected backend before loading stores.
    await globalStore.setHostAPI(getHostAPIUrl(), { skipInit: true });
  }
  // After any ?api= switch, so a #token= in the link lands in that
  // backend's token slot.
  syncAdminTokenFromUrl();
  if (getStoredAdminToken() || getCurrentBackend()) {
    // Named backend without a token: try anyway (tokenless official
    // backends work); a 401 reopens the token dialog via the signal.
    void initStores(true, true, false);
  } else {
    showTokenDialog.value = true;
  }
};
void boot();

watch(unauthorizedSignal, () => {
  showTokenDialog.value = true;
});

const onTokenSaved = () => {
  localStorage.removeItem("envCache");
  void initStores(true, true, false);
};

useThemes();

watchEffect(() => {
  const flowKeys = getFlowsUrlList(subs.value);
  allLength.value = flowKeys.length;
  globalStore.setFlowFetching(
    flowKeys.some(([url, name]) => !(url in flows.value) && !(name in flows.value)),
  );
});
</script>

<style lang="scss">
#app {
  font-family: "Roboto", "nutui-iconfont", "Noto Sans", Arial, "PingFang SC",
    "Source Han Sans SC", "Source Han Sans CN", "Microsoft YaHei", "ST Heiti",
    SimHei, sans-serif;
  display: flex;
  align-items: center;
  flex-direction: column;
  position: absolute;
  min-height: 100%;
  width: 100%;
  background: var(--background-color);
  overflow: hidden;

  .page-body {
    flex: 1;
    display: flex;
    flex-direction: column;
    overflow: auto;
    width: 100%;
    @include responsive-container-width;
  }

  overflow-y: auto;
}
</style>
