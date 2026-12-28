<template>
  <div
    ref="panelRef"
    class="tab-panel-wrapper node-info-panel"
    role="dialog"
    aria-modal="true"
    tabindex="-1"
    :aria-label="$t('comparePage.nodeInfo.node.title')"
  >
    <button
      ref="closeBtnRef"
      type="button"
      class="panel-close-btn tone-touch-target"
      :aria-label="$t('comparePage.actions.close')"
      :title="$t('comparePage.actions.close')"
      @click="closePanel"
    >
      <font-awesome-icon icon="fa-solid fa-xmark" aria-hidden="true" />
    </button>
    <div class="panel-tabs" role="tablist">
      <button
        v-for="(title, index) in [$t('comparePage.nodeInfo.node.title'), 'JSON', $t('comparePage.nodeInfo.ipApi.title')]"
        :key="title"
        type="button"
        role="tab"
        :aria-selected="currentTab === index"
        :class="['panel-tab', { active: currentTab === index }]"
        @click="currentTab = index"
      >
        {{ title }}
      </button>
    </div>
    <div class="panel-tab-body">
      <ul v-if="currentTab === 0" class="info-ul">
        <li class="info-header-row">
          <strong class="node-name">
            <nut-tag class="type-tag">{{ props.nodeInfo.type }} </nut-tag
            >{{ props.nodeInfo.name }}</strong
          >
        </li>
        <li v-for="(value, key) in displayNodeInfo" :key="key" class="info-row">
          <span class="info-key">{{ key }}</span>
          <span class="info-sep" aria-hidden="true">:</span>
          <span class="info-value">{{ value }}</span>
        </li>
      </ul>
      <pre v-else-if="currentTab === 1" class="json-view">{{ JSON.stringify(props.nodeInfo, null, 2) }}</pre>
      <template v-else>
        <div v-if="ipLoading" class="ip-api-state ip-api-loading">{{ $t('comparePage.nodeInfo.ipApi.loading') }}</div>
        <div v-else-if="ipError || !Object.keys(ipInfo).length" class="ip-api-state">
          <span class="state-title">{{ $t('comparePage.nodeInfo.ipApi.loadFailed') }}</span>
          <nut-button class="ip-api-retry-btn" plain type="primary" size="small" @click="loadIpInfo">{{ $t('comparePage.nodeInfo.ipApi.retry') }}</nut-button>
        </div>
        <ul v-else class="info-ul">
          <li v-for="(value, key) in ipInfo" :key="key" class="info-row">
            <span class="info-key">{{ key }}</span>
            <span class="info-sep" aria-hidden="true">:</span>
            <span class="info-value">{{ typeof value === 'object' ? JSON.stringify(value) : value }}</span>
          </li>
        </ul>
      </template>
    </div>
  </div>
  <!-- lock-scroll -->
  <nut-overlay
    v-model:visible="overlayVisible"
    :z-index="1001"
    @click="closePanel"
  ></nut-overlay>
</template>

<script lang="ts" setup>
  import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
  import { useCloudflareApi } from '@/api/cloudflare';

  const emit = defineEmits(['close']);
  const props = defineProps<{
    nodeInfo: NodeInfo;
  }>();

  const overlayVisible = ref(true);
  const currentTab = ref(0);
  const ipLoading = ref(false);
  const ipError = ref(false);
  const ipInfo = ref<Record<string, unknown>>({});
  const panelRef = ref<HTMLElement | null>(null);
  const closeBtnRef = ref<HTMLButtonElement | null>(null);
  let previouslyFocusedEl: HTMLElement | null = null;
  const api = useCloudflareApi();

  const loadIpInfo = async () => {
    ipLoading.value = true;
    ipError.value = false;
    try {
      const response = await api.getNodeInfo({ server: props.nodeInfo.server });
      ipInfo.value = (response?.data as any)?.data || {};
    } catch {
      ipError.value = true;
    } finally {
      ipLoading.value = false;
    }
  };

  const displayNodeInfo = computed(() => {
    const result = {};
    Object.keys(props.nodeInfo).forEach(key => {
      switch (key) {
        case 'id':
        case 'type':
        case 'name':
          break;
        default:
          result[key] = props.nodeInfo[key];
          break;
      }
    });
    return result;
  });

  const closePanel = () => {
    emit('close');
  };

  const handleKeydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closePanel();
    }
  };

  onMounted(() => {
    previouslyFocusedEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    window.addEventListener('keydown', handleKeydown);
    nextTick(() => {
      if (closeBtnRef.value) closeBtnRef.value.focus();
      else panelRef.value?.focus();
    });
    loadIpInfo();
  });

  onBeforeUnmount(() => {
    window.removeEventListener('keydown', handleKeydown);
    previouslyFocusedEl?.focus?.();
  });
</script>

<style lang="scss" scoped>
  .node-info-panel {
    background: var(--compare-item-background-color, #fff);
    color: var(--primary-text-color);
    /* Above the nut-overlay (z-index 1001) so the panel itself is not dimmed */
    z-index: 1002;
    height: min(560px, calc(100vh - 120px));
    max-height: calc(100vh - 120px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    padding-bottom: 0;
  }

  .panel-close-btn {
    position: absolute;
    top: 8px;
    right: 8px;
    z-index: 2;
    width: 32px;
    height: 32px;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--comment-text-color);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 0.2s ease,
      color 0.2s ease;

    &:hover {
      background: var(--background-color);
      color: var(--primary-text-color);
    }

    &:focus-visible {
      outline: none;
      box-shadow: 0 0 0 2px var(--primary-color);
    }

    :deep(svg) {
      width: 14px;
      height: 14px;
    }
  }

  .panel-tabs {
    flex-shrink: 0;
    display: flex;
    padding-right: 44px;
    border-bottom: 1px solid var(--divider-color);
  }

  .panel-tab {
    padding: 12px 16px;
    border: 0;
    border-bottom: 2px solid transparent;
    margin-bottom: -1px;
    background: transparent;
    color: var(--comment-text-color);
    font-size: 14px;
    cursor: pointer;
  }

  .panel-tab.active {
    color: var(--primary-text-color);
    font-weight: 600;
    border-bottom-color: var(--primary-color);
  }

  .panel-tab-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 16px 20px 20px;
    box-sizing: border-box;
    text-align: left;
  }

  .json-view {
    margin: 0;
    padding: 10px 12px;
    background: var(--background-color);
    border: 1px solid var(--tone-border-control-soft, var(--divider-color));
    border-radius: 10px;
    color: var(--primary-text-color);
    font-family: ui-monospace, monospace;
    font-size: 12px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    user-select: text;
  }

  .type-tag {
    color: var(--primary-text-color) !important;
    border: 1px solid var(--divider-color) !important;
    background: var(--background-color) !important;
    border-radius: 6px !important;
    margin-right: 6px;
  }

  .node-name {
    font-size: 13px;
    font-weight: 500;
    color: var(--primary-text-color);
    overflow: hidden;
    text-overflow: ellipsis;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    -webkit-box-orient: vertical;
  }

  .info-ul {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    justify-content: flex-start;
    width: 100%;
    font-size: 12px;

    .info-header-row {
      width: 100%;
      margin-bottom: 12px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--divider-color);
    }

    .info-row {
      width: 100%;
      display: flex;
      align-items: baseline;
      gap: 6px;
      padding: 6px 0;
      border-bottom: 1px solid var(--divider-color);
      color: var(--second-text-color);
      overflow-wrap: anywhere;
    }

    .info-key {
      color: var(--comment-text-color);
      font-weight: 500;
      flex-shrink: 0;
    }

    .info-sep {
      color: var(--lowest-text-color);
      flex-shrink: 0;
    }

    .info-value {
      color: var(--primary-text-color);
      min-width: 0;
      overflow-wrap: anywhere;
    }
  }

  .ip-api-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-start;
    padding: 40px 20px;
    text-align: center;
  }

  .ip-api-loading {
    color: var(--comment-text-color);
  }

  .state-title {
    color: var(--comment-text-color);
  }

  .ip-api-retry-btn {
    margin-top: 12px;
  }


  @media (pointer: coarse), (max-width: 767px) {
    .panel-close-btn {
      width: 44px;
      height: 44px;
      top: 4px;
      right: 4px;
    }

    .panel-tabs {
      padding-right: 52px;
    }
  }
</style>
