<template>
  <div class="side-bar-wrapper" :class="{ 'is-expanded': isExpanded }">
    <div class="sidebar-content">
      <div class="menu-items">
        <div
          class="menu-item"
          :class="{ active: activeTab === 0 }"
          role="button"
          tabindex="0"
          :aria-label="$t('tabBar.sub')"
          :aria-current="activeTab === 0 ? 'page' : undefined"
          @click="router.push('/subs')"
          @keydown.enter.prevent="router.push('/subs')"
          @keydown.space.prevent="router.push('/subs')"
        >
          <nut-icon name="link" size="22px" />
          <span class="label" v-show="isExpanded">{{ $t('tabBar.sub') }}</span>
        </div>

        <div
          v-show="!shouldHideFilesTab"
          class="menu-item"
          :class="{ active: activeTab === 1 }"
          role="button"
          tabindex="0"
          :aria-label="$t('tabBar.file')"
          :aria-current="activeTab === 1 ? 'page' : undefined"
          @click="router.push('/files')"
          @keydown.enter.prevent="router.push('/files')"
          @keydown.space.prevent="router.push('/files')"
        >
          <nut-icon name="category" size="22px" />
          <span class="label" v-show="isExpanded">{{ $t('tabBar.file') }}</span>
        </div>

        <div
          v-show="shouldShowShareTab"
          class="menu-item"
          :class="{ active: activeTab === 2 }"
          role="button"
          tabindex="0"
          :aria-label="$t('tabBar.share')"
          :aria-current="activeTab === 2 ? 'page' : undefined"
          @click="router.push('/shares')"
          @keydown.enter.prevent="router.push('/shares')"
          @keydown.space.prevent="router.push('/shares')"
        >
          <OutlineTabIcon name="share" />
          <span class="label" v-show="isExpanded">{{ $t('tabBar.share') }}</span>
        </div>

        <div
          class="menu-item"
          :class="{ active: activeTab === 3 }"
          role="button"
          tabindex="0"
          :aria-label="$t('tabBar.archive')"
          :aria-current="activeTab === 3 ? 'page' : undefined"
          @click="router.push('/archives')"
          @keydown.enter.prevent="router.push('/archives')"
          @keydown.space.prevent="router.push('/archives')"
        >
          <OutlineTabIcon name="archive" />
          <span class="label" v-show="isExpanded">{{ $t('tabBar.archive') }}</span>
        </div>

        <div
          class="menu-item"
          :class="{ active: activeTab === 4 }"
          role="button"
          tabindex="0"
          :aria-label="$t('tabBar.my')"
          :aria-current="activeTab === 4 ? 'page' : undefined"
          @click="router.push('/my')"
          @keydown.enter.prevent="router.push('/my')"
          @keydown.space.prevent="router.push('/my')"
        >
          <div class="icon-container">
            <nut-icon name="setting" size="22px" />
            <div v-if="env.hasNewVersion" class="nut-badge__content sup is-dot"></div>
          </div>
          <span class="label" v-show="isExpanded">{{ $t('tabBar.my') }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import OutlineTabIcon from '@/components/OutlineTabIcon.vue';
import { useGlobalStore } from '@/store/global';
import { useSettingsStore } from '@/store/settings';
import { useSystemStore } from "@/store/system";
import { SIDEBAR_EXPANDED_BREAKPOINT } from "@/store/system";
import { storeToRefs } from 'pinia';
import { ref, computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useWindowSize } from '@vueuse/core';

const route = useRoute();
const router = useRouter();
const routeList = ['/subs', '/files', '/shares', '/archives', '/my'];
const activeTab = ref(routeList.indexOf(route.path));

watch(
  () => route.fullPath,
  () => {
    const newPath = route.path;
    let matchedIndex = routeList.indexOf(newPath);
    if (matchedIndex === -1) {
      if (newPath.includes('/files')) matchedIndex = 1;
      else if (newPath.includes('/archives')) matchedIndex = 3;
      else if (newPath.includes('/shares')) matchedIndex = 2;
      else if (newPath.includes('/my') || newPath.includes('/settings') || newPath.includes('/aboutUs')) matchedIndex = 4;
      else if (newPath.includes('/subs')) matchedIndex = 0;
    }
    if (matchedIndex !== -1) {
      activeTab.value = matchedIndex;
    }
  },
  { immediate: true }
);

const { width: windowWidth } = useWindowSize();

const isExpanded = computed(() => {
  return windowWidth.value >= SIDEBAR_EXPANDED_BREAKPOINT;
});

const globalStore = useGlobalStore();
const settingsStore = useSettingsStore();
const systemStore = useSystemStore();

const { appearanceSetting, hasFetchedSettings, hasCachedAppearanceNavigationSetting } = storeToRefs(settingsStore);
const { env } = storeToRefs(globalStore);
const { navBarHeight } = storeToRefs(systemStore);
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
  // See TabBar: show until a backend explicitly reports no share feature.
  return env.value?.feature?.share !== false && !shouldHideShareTab.value;
});

</script>

<style lang="scss" scoped>
.side-bar-wrapper {
  display: none; // Hidden by default, shown on medium+ screens

  @media screen and (min-width: 768px) {
    display: flex;
    flex-direction: column;
    position: fixed;
    height: max-content;
    top: calc(v-bind(navBarHeight) + 16px);
    width: 60px;
    padding: 8px 0;
    transition: width 0.3s cubic-bezier(0.4, 0, 0.2, 1);
    z-index: 101;
    
    // User requested border & card background
    background: var(--tab-bar-color);
    border: 1px solid var(--divider-color);
    border-radius: var(--item-card-radios, 20px);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);
    backdrop-filter: blur(var(--tab-bar-blur, 20px));
    -webkit-backdrop-filter: blur(var(--tab-bar-blur, 20px));

    // Anchor purely to the left of the .page-body
    left: calc(50vw - 315px);
    transform: translateX(-100%);
  }

  @media screen and (min-width: 900px) {
    left: calc(50vw - 350px);
  }

  @media screen and (min-width: 1200px) {
    left: calc(50vw - 450px);
  }

  &.is-expanded {
    width: 160px;
  }

  .sidebar-content {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    width: 100%;
  }

  .menu-items {
    display: flex;
    flex-direction: column;
    gap: 4px;
    width: 100%;
  }

  .menu-item {
    cursor: pointer;
    display: flex;
    flex-direction: row;
    align-items: center;
    justify-content: flex-start;
    line-height: 1;

    // Same optical line as the outline SVG icons (see TabBar).
    :deep(.nut-icon) {
      display: block;
      line-height: 1;
      vertical-align: top;
    }
    color: var(--lowest-text-color);
    width: 100%;
    padding: 14px 24px;
    transition: color 0.2s, background 0.2s;

    &.active {
      color: var(--primary-color);
    }

    &:hover:not(.active) {
      color: var(--primary-text-color);
    }

    .icon-container {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .label {
      margin-left: 14px;
      font-weight: 600;
      white-space: nowrap;
      font-size: 14px;
      line-height: 1;
    }
  }

  // Adjustments for collapsed icon-only mode
  &:not(.is-expanded) {
    .menu-item {
      padding: 14px 0;
      justify-content: center;
    }
  }

  .nut-badge__content.is-dot {
    position: absolute;
    top: -2px;
    right: -2px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--nut-badge-background-color, #e2231a);
  }
}
</style>
