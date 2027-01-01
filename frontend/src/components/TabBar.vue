<template>
  <div class="tab-bar-wrapper" :class="{ 'is-wide-screen-visible': isWideScreenNarrowModeActive }">
    <nut-tabbar
      unactive-color=""
      v-model:visible="activeTab"
      :bottom="true"
      class="tabbar"
      size="22px"
    >
      <nut-tabbar-item class="tabbar-item" to="/subs" icon="link" :aria-label="$t('tabBar.sub')" :aria-current="activeTab === 0 ? 'page' : undefined" />
      <nut-tabbar-item
        v-show="!shouldHideFilesTab"
        class="tabbar-item"
        to="/files"
        icon="category"
        :aria-label="$t('tabBar.file')"
        :aria-current="activeTab === 1 ? 'page' : undefined"
      />
      <nut-tabbar-item
        v-show="shouldShowShareTab"
        class="tabbar-item"
        to="/shares"
        :aria-label="$t('tabBar.share')"
        :aria-current="activeTab === 2 ? 'page' : undefined"
      >
        <template #icon>
          <OutlineTabIcon name="share" />
        </template>
      </nut-tabbar-item>
      <nut-tabbar-item class="tabbar-item" to="/archives" :aria-label="$t('tabBar.archive')" :aria-current="activeTab === 3 ? 'page' : undefined">
        <template #icon>
          <OutlineTabIcon name="archive" />
        </template>
      </nut-tabbar-item>
      <nut-tabbar-item class="tabbar-item" to="/my" icon="setting" :dot="env.hasNewVersion" :aria-label="$t('tabBar.my')" :aria-current="activeTab === 4 ? 'page' : undefined"/>
    </nut-tabbar>
  </div>
</template>

<script lang="ts" setup>
  import OutlineTabIcon from '@/components/OutlineTabIcon.vue';
  import { useWideScreenNarrowMode } from '@/hooks/useWideScreenNarrowMode';
  import { useGlobalStore } from '@/store/global';
  import { useSettingsStore } from '@/store/settings';
  import { storeToRefs } from 'pinia';
  import { computed } from 'vue';
  import { useRoute } from 'vue-router';

  const route = useRoute();
  const globalStore = useGlobalStore();
  const { bottomSafeArea, env } = storeToRefs(globalStore);
  const activeTab = computed({
    get: () => {
      if (route.path.startsWith('/files')) return 1;
      if (route.path.startsWith('/archives')) return 3;
      if (route.path.startsWith('/shares') || route.path.startsWith('/edit/shares')) return 2;
      if (
        route.path.startsWith('/my') ||
        route.path.startsWith('/settings') ||
        route.path.startsWith('/aboutUs')
      )
        return 4;
      return 0;
    },
    set: () => {},
  });
  const settingsStore = useSettingsStore();
  const { appearanceSetting, hasFetchedSettings, hasCachedAppearanceNavigationSetting } =
    storeToRefs(settingsStore);
  const shouldHideFilesTab = computed(() => {
    if (hasCachedAppearanceNavigationSetting.value) {
      return !!appearanceSetting.value.istabBar2;
    }
    if (!hasFetchedSettings.value) {
      return false;
    }
    return !!appearanceSetting.value.istabBar2;
  });
  const shouldHideShareTab = computed(() => {
    if (hasCachedAppearanceNavigationSetting.value) {
      return !!appearanceSetting.value.istabBar3;
    }
    if (!hasFetchedSettings.value) {
      return false;
    }
    return !!appearanceSetting.value.istabBar3;
  });
  const shouldShowShareTab = computed(() => {
    // env loads only after the admin token connects; default to showing
    // the tab until a backend explicitly reports no share feature,
    // otherwise the tab is missing on the token-dialog first screen.
    return env.value?.feature?.share !== false && !shouldHideShareTab.value;
  });
const { isWideScreenNarrowModeActive } = useWideScreenNarrowMode();

  const style = {
    height: `${bottomSafeArea.value + 12 + 44}px`,
    paddingBottom: bottomSafeArea.value + 'px',
  };
</script>

<style lang="scss" scoped>
  .tab-bar-wrapper {
    z-index: 101;
    bottom: 0;
    @include centered-fixed-container;

    @media screen and (min-width: 768px) {
      display: none !important;
    }

    &.is-wide-screen-visible {
      @media screen and (min-width: 768px) {
        display: block !important;
      }
    }

    .tabbar {
      padding-top: 8px;
      padding-bottom: v-bind('style.paddingBottom');
      box-shadow: none;
      backdrop-filter: blur(var(--tab-bar-blur));
      -webkit-backdrop-filter: blur(var(--tab-bar-blur));
      background: var(--tab-bar-color);
      @media screen and (min-width: 768px) {
        border-radius: var(--item-card-radios);
        overflow: hidden;
      }
    }

    // Keep all five icons on one optical line: nut font icons sit in an
    // inline wrapper whose line-height strut shifts them up vs the
    // block-level outline SVGs. Normalize line-height and give every
    // icon box the same 22px height, flex-centered.
    :deep(.nut-tabbar-item_icon-box) {
      line-height: 1;
    }

    :deep(.nut-tabbar-item_icon-box_icon) {
      display: flex;
      align-items: center;
      justify-content: center;
      height: 22px;
      line-height: 1;
    }

    :deep(.nut-tabbar-item .nut-icon) {
      display: block;
      line-height: 1;
      vertical-align: top;
    }

    :deep(.tabbar-item) {
      cursor: pointer;

      &.nut-tabbar-item__icon--unactive {
        color: var(--lowest-text-color);
      }

      & > .nut-tabbar-item_icon-box > .nut-tabbar-item_icon-box_nav-word {
        margin-top: 8px;
        font-weight: 600;
      }


    }
  }
</style>
