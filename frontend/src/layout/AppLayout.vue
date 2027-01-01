<template>
  <div class="app-layout-wrapper">
    <router-view v-slot="{ Component, route }">
      <!-- Keep the five tab pages alive across tab switches (scroll,
           selection, search and form state survive); editor and other
           routes are not included and still mount fresh per visit.
           Tab pages re-run their onMounted refresh via
           useTabReactivated and close popups on deactivation. -->
      <keep-alive :include="TAB_COMPONENTS" :max="5">
        <component :is="Component" v-if="Component" :key="route.path" />
      </keep-alive>
    </router-view>
  </div>
  <TabBar v-if="shouldShowTabBar" />
</template>

<script lang="ts" setup>
  import TabBar from '@/components/TabBar.vue';
  import { computed } from 'vue';
  import { storeToRefs } from 'pinia';
  import { useWideScreenNarrowMode } from '@/hooks/useWideScreenNarrowMode';
  import { useGlobalStore } from '@/store/global';

  const TAB_COMPONENTS = ['Sub', 'File', 'Share', 'Archive', 'My'];
  const globalStore = useGlobalStore();
  const { bottomSafeArea } = storeToRefs(globalStore);
  const { shouldShowTabBar } = useWideScreenNarrowMode();

  const height = computed(() => {
    if (shouldShowTabBar.value) {
      return 44 + 12 + bottomSafeArea.value + 'px';
    } else {
      return '16px';
    }
  });
</script>

<style scoped lang="scss">
  .app-layout-wrapper {
    flex: 1;
    padding: 56px 0 v-bind(height) 0;
    overflow: auto;
    // Opaque background + no transition/animation on the page root:
    // tab switches must be instant, with no crossfade ghost of the
    // previous page (titles/cards overlapping) on iOS repaint.
    // Dialogs/popups are teleported out, so their animations stay.
    background: var(--background-color);

    > * {
      transition: none !important;
      animation: none !important;
    }
  }

</style>
