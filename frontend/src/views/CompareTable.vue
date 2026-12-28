<template>
  <Teleport to="#app">
    <div
      class="compare-page-wrapper"
      role="dialog"
      aria-modal="true"
      :aria-label="$t('comparePage.title')"
    >
      <header class="compare-page-header preview-popup-header">
        <div class="btn-groups preview-leading">
          <button
            ref="closeBtnRef"
            type="button"
            class="btn close"
            :aria-label="$t('comparePage.actions.close')"
            :title="$t('comparePage.actions.close')"
            @click="clickClose"
          >
            <font-awesome-icon icon="fa-solid fa-xmark" aria-hidden="true" />
          </button>
          <button
            v-if="showRefresh"
            type="button"
            class="btn refresh"
            :aria-label="$t('comparePage.actions.refresh')"
            :title="$t('comparePage.actions.refresh')"
            @click="emit('refresh')"
          >
            <font-awesome-icon icon="fa-solid fa-arrows-rotate" aria-hidden="true" />
          </button>
        </div>
        <h1 class="preview-popup-title">{{ $t(`comparePage.title`) }}</h1>
        <div class="btn-groups preview-trailing" />
      </header>
      <div class="compare-page-body">
        <div class="block-wrapper">
          <!--块标题-->
          <div class="sticky-title-wrapperse compare-title">
            <p>
              <span>{{ $t(`comparePage.remain.title`) }}({{ remainDesc }})</span>
              <button
                v-if="filteredOriginalData.length > 0"
                type="button"
                class="filter-jump-btn"
                @click="goToFilterRef"
              >
                {{ $t(`comparePage.filter.title`) }}({{ filterDesc }})
              </button>
            </p>
          </div>


          <!--节点卡片-->
          <div class="node-card-list">
            <article
              v-for="[processed = {}, original] in data"
              :key="processed.id"
              class="node-card"
              tabindex="0"
              role="button"
              @click="openNodeInfoPanel(mainNode(processed))"
              @keydown.enter.prevent="openNodeInfoPanel(mainNode(processed))"
              @keydown.space.prevent="openNodeInfoPanel(mainNode(processed))"
            >
              <div class="node-card-main">
                <nut-tag v-if="mainNode(processed).type" class="type-tag">{{ mainNode(processed).type }}</nut-tag>
                <span class="node-card-name">{{ mainNode(processed).name }}</span>
                <span v-if="nodeFlags(mainNode(processed)).length" class="node-card-flags">
                  <span v-for="flag in nodeFlags(mainNode(processed))" :key="flag">{{ flag }} ✓</span>
                </span>
              </div>
              <div v-if="formatNodeEndpoint(mainNode(processed))" class="endpoint-text">{{ formatNodeEndpoint(mainNode(processed)) }}</div>
              <div v-if="showBeforeLine(original)" class="node-card-before">
                <span v-if="isUnchanged(processed, original)" class="node-card-unchanged">{{ $t('cfPort.unchanged') }}</span>
                <template v-else>
                  <span class="before-label">{{ $t('comparePage.remain.beforeIndicator') }}</span>
                  <s>{{ original.name }}</s>
                  <span class="before-arrow">→</span>
                  <span class="after-name">{{ processed.name }}</span>
                </template>
              </div>
            </article>
          </div>
        </div>

        <nut-divider
          v-if="filteredOriginalData.length > 0"
          class="divider"
          dashed
          hairline
          :style="{
            padding: '0 16px',
          }"
          >{{ $t(`comparePage.divider`) }}
        </nut-divider>

        <div ref="filterRef" class="block-wrapper" v-if="filteredOriginalData.length > 0">
          <!--块标题-->
          <div class="sticky-title-wrapperse compare-title">
            <p>{{ $t(`comparePage.filter.title`) }}({{ filterDesc }})</p>
          </div>

          <!--被过滤的节点卡片-->
          <div class="node-card-list">
            <article
              v-for="node in filteredOriginalData"
              :key="node.id"
              class="node-card is-filtered"
              tabindex="0"
              role="button"
              @click="openNodeInfoPanel(node)"
              @keydown.enter.prevent="openNodeInfoPanel(node)"
              @keydown.space.prevent="openNodeInfoPanel(node)"
            >
              <div class="node-card-main">
                <nut-tag v-if="node.type" class="type-tag">{{ node.type }}</nut-tag>
                <span class="node-card-name">{{ node.name }}</span>
                <span class="node-card-badge">{{ $t('cfPort.filtered') }}</span>
              </div>
              <div v-if="formatNodeEndpoint(node)" class="endpoint-text">{{ formatNodeEndpoint(node) }}</div>
            </article>
          </div>
        </div>
      </div>
    </div>

    <NodeInfoPanel
      :key="nodeInfoPanelKey"
      :nodeInfo="nodeInfo"
      v-if="nodeInfoIsVisible"
      @close="closeNodeInfoPanel"
    />
  </Teleport>
</template>

<script lang="ts" setup>
  import NodeInfoPanel from '@/components/NodeInfoPanel.vue';
  import { useSubsStore } from '@/store/subs';
  import { computed, nextTick, onBeforeUnmount, onMounted, ref, toRaw } from 'vue';

  const subsStore = useSubsStore();
  const props = defineProps<{
    compareData: any;
    name: string;
    showRefresh?: boolean;
  }>();

  const showRefresh = computed(() => props.showRefresh !== false);


  const emit = defineEmits(['closeCompare', 'refresh']);

  const filterRef = ref(null);
  const closeBtnRef = ref<HTMLButtonElement | null>(null);
  let previouslyFocusedEl: HTMLElement | null = null;

  const nodeInfoIsVisible = ref(false);
  const nodeInfoPanelKey = ref(0);
  const nodeInfo = ref<NodeInfo>(null);

  const displayName = computed(() => {
    const sub = subsStore.getOneSub(props.name) || subsStore.getOneCollection(props.name);
    return sub?.displayName || sub?.['display-name'] || props.name;
  });

  const processedData = computed(() => props.compareData?.processed || []);
  const originalData = computed(() => props.compareData?.original || []);
  const data = computed(() => {
    const original = originalData.value;
    const result = [];
    for (let i = 0; i < processedData.value.length; i++) {
      const item = [];
      item.push(processedData.value[i]);
      const id = processedData.value[i].id;
      const originalItem = original.find(item => item.id === id);
      item.push(originalItem);
      result.push(item);
    }
    return result;
  });

  const normalizeEndpointPart = (value: unknown) => {
    if (value == null) {
      return '';
    }

    if (Array.isArray(value)) {
      return value
        .map(item => normalizeEndpointPart(item))
        .filter(Boolean)
        .join(',');
    }

    return String(value).trim();
  };

  const formatNodeEndpoint = (node: Record<string, any> | null | undefined) => {
    const host = normalizeEndpointPart(node?.server)
      || normalizeEndpointPart(node?.addresses);
    const port = normalizeEndpointPart(node?.port ?? node?.['local-port']);

    if (host && port) {
      return `${host}:${port}`;
    }

    return host || port;
  };

  const hasNodeDisplayInfo = (node: Record<string, any> | null | undefined) => {
    return Boolean(node?.name || node?.type || formatNodeEndpoint(node));
  };
  const mainNode = (processed: Record<string, any>): any => processed;

  const showBeforeLine = (original: Record<string, any> | undefined) => hasNodeDisplayInfo(original);

  const isUnchanged = (processed: Record<string, any>, original: Record<string, any>) => {
    return processed.name === original.name
      && formatNodeEndpoint(processed) === formatNodeEndpoint(original);
  };

  const nodeFlags = (node: Record<string, any>) => {
    return [
      node.udp && 'UDP',
      (node.tfo || node['fast-open']) && 'TFO',
      node['skip-cert-verify'] && 'SCERT',
      node.aead && 'AEAD',
    ].filter(Boolean) as string[];
  };


  // 被过滤掉的节点：original 中未被 processed 匹配到的
  const filteredOriginalData = computed(() => {
    const original = originalData.value;
    const processedIds = new Set(processedData.value.map(item => item.id));
    return original.filter(item => !processedIds.has(item.id));
  });

  const remainDesc = computed(() => {
    const remainSize = processedData.value?.length || 0
    const filterSize = filteredOriginalData.value?.length || 0
    const totalSize = remainSize + filterSize
    if (!remainSize) {
      return 0
    }
    return filterSize > 0 ? `${remainSize}/${totalSize}` : remainSize
  });
  const filterDesc = computed(() => {
    const remainSize = processedData.value?.length || 0
    const filterSize = filteredOriginalData.value?.length || 0
    const totalSize = remainSize + filterSize
    if (!filterSize) {
      return 0
    }
    return remainSize > 0 ? `${filterSize}/${totalSize}` : filterSize
  });

  const goToFilterRef = () => {
    filterRef.value?.scrollIntoView()
  }

  const clickClose = () => {
    emit('closeCompare');
  };

  const closeNodeInfoPanel = () => {
    nodeInfoIsVisible.value = false;
    nodeInfo.value = null;
  };

  const openNodeInfoPanel = (val: NodeInfo) => {
    const nodeData = toRaw(val);
    nodeInfo.value = nodeData;
    nodeInfoIsVisible.value = true;
    nodeInfoPanelKey.value += 1;
  };

  const handleKeydown = (event: KeyboardEvent) => {
    if (
      event.key === 'Escape' &&
      !event.defaultPrevented &&
      !nodeInfoIsVisible.value
    ) {
      event.preventDefault();
      clickClose();
    }
  };

  onMounted(() => {
    previouslyFocusedEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    window.addEventListener('keydown', handleKeydown);
    nextTick(() => {
      closeBtnRef.value?.focus();
    });
  });

  onBeforeUnmount(() => {
    window.removeEventListener('keydown', handleKeydown);
    previouslyFocusedEl?.focus?.();
  });
</script>

<style lang="scss" scoped>
  .type-tag {
    padding: 2px 6px;
    border-radius: 6px;
    line-height: 1;
    margin-right: 4px;
    font-size: 12px;
    font-weight: 500;
    color: var(--second-text-color);
    background: var(--background-color);
  }

  .item-true {
    color: var(--primary-text-color);
  }

  .item-false {
    width: 8px;
    height: 1px;
    border-radius: 2px;
    background: var(--lowest-text-color);
  }

  .name-wrapper {
    display: flex;
    flex-direction: column;
    flex: 1;
    width: 100%;
    min-width: 0;

    > div {
      width: 100%;
      min-width: 0;
      max-width: 100%;
      white-space: normal;
      overflow-wrap: anywhere;
      word-break: break-all;
    }
  }

  .compare-table-body {
    display: block;
    width: 100%;

    thead,
    tbody {
      display: block;
      width: 100%;
    }

    th,
    td {
      border-bottom: none;
      padding: 0;
    }

    tbody tr:hover td {
      background-color: transparent;
    }

    .compare-table-row {
      padding-top: 14px;
      padding-bottom: 14px;
      border-bottom: 1px solid var(--divider-color);
      transition: background-color 0.2s ease;

      &:hover {
        background: var(--background-color);
      }

      &:focus-visible {
        outline: none;
        box-shadow: inset 0 0 0 2px var(--primary-color);
        background: var(--background-color);
      }
    }

    &--paired {
      .processed-tr {
        padding-bottom: 0;
        border-bottom: none;
      }

      .processed-tr--unpaired {
        padding-bottom: 14px;
        border-bottom: 1px solid var(--divider-color);
      }

      .original-tr {
        padding-top: 10px;
      }
    }
  }

  .compare-table-row {
    padding: 0 var(--safe-area-side);
    width: 100%;
    cursor: pointer;
    box-sizing: border-box;
  }

  .compare-table-head-row {
    padding: 10px var(--safe-area-side);
    width: 100%;
    box-sizing: border-box;
  }

  .compare-table-head-row,
  .compare-table-row {
    margin: 0;
    display: grid;
    grid-template-columns: 46% 1fr 1fr 1fr 1fr;

    th,
    td {
      display: flex;
      justify-content: center;
      align-items: center;
      min-width: 0;
      background: transparent;
    }

    th:first-child,
    td:first-child {
      justify-content: start;
    }
  }

  .compare-table-head {
    border-bottom: 1px solid var(--divider-color);
    font-weight: 600;
    background: var(--background-color);
    color: var(--second-text-color);
  }

  @media (max-width: 767px) {
    .compare-table-head-row,
    .compare-table-row {
      grid-template-columns: 58% 1fr 1fr 1fr 1fr;
    }
  }

  .endpoint-text {
    color: var(--comment-text-color);
  }

  .processed-item,
  .original-item {
    display: flex;
    align-items: center;
    width: 100%;
    min-width: 0;

    &::before {
      content: '';
      display: block;
      width: 2px;
      height: 14px;
      border-radius: 1px;
      margin-right: 10px;
      background: var(--comment-text-color);
      flex-shrink: 0;
    }
  }

  .indicator-group {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin-right: 24px;
    min-width: 0;

    .processed-item,
    .original-item {
      width: auto;
    }
  }

  .indicator {
    display: inline-flex;
    align-items: center;
    width: auto;
    padding: 5px 10px;
    border: 1px solid transparent;
    border-radius: 999px;
    background: transparent;
    color: var(--comment-text-color);
    font: inherit;
    line-height: 1;
    cursor: pointer;
    flex-shrink: 0;
    transition: background-color 0.2s ease,
      border-color 0.2s ease,
      color 0.2s ease;

    &.is-active {
      background: var(--background-color);
      border-color: var(--divider-color);
    }

    &.is-inactive {
      color: var(--comment-text-color);
      background: transparent;
      border-color: var(--divider-color);

      &::before {
        background: var(--divider-color);
      }
    }

    &.is-disabled {
      color: var(--lowest-text-color);
      background: transparent;
      border-color: var(--divider-color);
      cursor: not-allowed;
      box-shadow: none;

      &::before {
        background: var(--lowest-text-color);
      }
    }

    &.original-item.is-active {
      color: var(--primary-text-color);

      &::before {
        background: var(--primary-text-color);
      }
    }

    &.processed-item.is-active {
      color: #07c160;
    }

    &:focus-visible {
      outline: none;
      box-shadow: 0 0 0 2px var(--primary-color);
    }
  }

  .node-names-action {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    padding: 4px 8px;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--comment-text-color);
    cursor: pointer;
    font: inherit;
    font-size: 12px;
    line-height: 1;
    white-space: nowrap;
    transition: background-color 0.2s ease,
      color 0.2s ease;

    &:hover:not(.is-disabled) {
      color: var(--primary-text-color);
      background: var(--background-color);
    }

    &:focus-visible {
      outline: none;
      box-shadow: 0 0 0 2px var(--primary-color);
    }

    &.is-disabled {
      color: var(--lowest-text-color);
      cursor: not-allowed;
    }

    :deep(svg) {
      width: 12px;
      height: 12px;
      color: currentColor;
      flex-shrink: 0;
    }
  }

  .processed-item::before {
    background: #07c160;
  }

  .block-wrapper {
    position: relative;
    background: var(--compare-item-background-color);

    .compare-title {
      padding: 0 var(--safe-area-side);
      z-index: 9;
      margin-top: 0;
      top: var(--compare-header-offset);
      background: var(--background-color);
      p {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .filter-jump-btn {
        border: 0;
        padding: 2px 4px;
        border-radius: 6px;
        background: transparent;
        color: var(--second-text-color);
        font: inherit;
        font-size: 12px;
        cursor: pointer;
        text-decoration: underline;
        text-underline-offset: 2px;

        &:hover {
          color: var(--primary-text-color);
        }

        &:focus-visible {
          outline: none;
          box-shadow: 0 0 0 2px var(--primary-color);
        }
      }
    }

  }

  .compare-page-body {
    font-size: 12px;
    background: inherit;
    color: var(--second-text-color);
    width: 100%;
    flex: 1;
  }

  .compare-page-header {
    padding: env(safe-area-inset-top) var(--safe-area-side) 0;
    position: sticky;
    top: 0;
    z-index: 100;
    display: flex;
    gap: 12px;
    justify-content: space-between;
    align-items: center;
    min-height: var(--compare-header-offset);
    box-sizing: border-box;
    border-bottom: 1px solid var(--divider-color);
    color: var(--primary-text-color);
    background: var(--background-color);
    width: 100%;

    &.preview-popup-header {
      display: grid;
      grid-template-columns: 1fr auto 1fr;
      gap: 0;
    }

    .title {
      white-space: nowrap;
      flex-shrink: 0;
    }
    .displayName {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      min-width: 0;
      overflow: hidden;
      flex: 0 1 40vw;

      @media screen and (min-width: 768px) {
        flex-basis: 300px;
      }

      @media screen and (min-width: 1024px) {
        flex-basis: 400px;
      }

      > svg {
        flex-shrink: 0;
      }

      .displayNameText {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    }
    h1 {
      display: flex;
      align-items: center;
      gap: 8px;
      flex: 1;
      min-width: 0;
      margin: 0;
      font-size: 17px;
      line-height: 1;
      font-weight: 500;

      > svg {
        width: 20px;
        height: 20px;
        flex-shrink: 0;
      }

      span {
        font-size: 13px;
        color: var(--second-text-color);

        > svg {
          color: var(--comment-text-color);
        }
      }
    }
    .btn-groups {
      display: flex;
      align-items: center;
      flex-shrink: 0;
      gap: 10px;
    }
    button {
      cursor: pointer;
      background: none;
      border: none;
      border-radius: 6px;
      font-size: 18px;
      padding: 8px;
      color: var(--comment-text-color);
      margin: 0;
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

      &.refresh {
        font-size: 16px;
      }
    }
  }

  .compare-page-header .preview-leading {
    gap: 0;
    justify-content: flex-start;
  }

  .compare-page-header .preview-trailing {
    grid-column: 3;
    justify-self: end;
    gap: 0;
    justify-content: flex-end;
  }

  .compare-page-header .preview-leading button,
  .compare-page-header .preview-trailing button {
    width: 32px;
    height: 32px;
    padding: 0;
    color: var(--second-text-color);
    display: inline-flex;
    align-items: center;
    justify-content: center;

    :deep(svg) {
      width: 14px;
      height: 14px;
      font-size: 14px;
    }
  }

  @media (pointer: coarse), (max-width: 767px) {
    .compare-page-header .preview-leading button,
    .compare-page-header .preview-trailing button {
      width: 44px;
      height: 44px;
    }
  }

  .compare-page-header .preview-popup-title {
    grid-column: 2;
    justify-self: center;
    display: block;
    flex: none;
    margin: 0;
    min-width: 20px;
    font-size: 17px;
    line-height: 1;
    font-weight: 600;
    color: var(--primary-text-color);
    text-align: center;
    overflow: hidden;
  }

  .compare-page-wrapper {
    --compare-header-height: 56px;
    --compare-header-offset: calc(var(--compare-header-height) + env(safe-area-inset-top));
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100vh;
    z-index: 1000;
    overflow-x: hidden;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    background: var(--background-color);
    display: flex;
    flex-direction: column;
    align-items: center;

    @media screen and (min-width: 768px) {
      .compare-page-header,
      .compare-page-body {
        width: 85%;
        max-width: 800px;
      }
    }

    @media screen and (min-width: 900px) {
      .compare-page-header,
      .compare-page-body {
        width: 80%;
        max-width: 900px;
      }
    }

    @media screen and (min-width: 1200px) {
      .compare-page-header,
      .compare-page-body {
        width: 75%;
        max-width: 1000px;
      }
    }
  }


  .node-card-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px var(--safe-area-side) 16px;
    background: var(--background-color);
  }

  .node-card {
    padding: 12px 14px;
    border: 1px solid var(--divider-color);
    border-radius: 14px;
    background: var(--compare-item-background-color);
    cursor: pointer;
    box-sizing: border-box;

    &:focus-visible {
      outline: none;
      box-shadow: inset 0 0 0 2px var(--primary-color);
    }

    &.is-filtered {
      background: var(--background-color);
      opacity: 0.75;

      .node-card-name {
        color: var(--comment-text-color);
        text-decoration: line-through;
      }
    }
  }

  .node-card-main {
    display: flex;
    align-items: flex-start;
    gap: 8px;

    .type-tag {
      margin-top: 2px;
      margin-right: 0;
      flex-shrink: 0;
    }
  }

  .node-card-name {
    flex: 1;
    min-width: 0;
    font-size: 16px;
    line-height: 1.35;
    color: var(--primary-text-color);
    overflow-wrap: anywhere;
  }

  .node-card-flags {
    display: inline-flex;
    gap: 8px;
    flex-shrink: 0;
    margin-top: 3px;
    color: var(--comment-text-color);
    white-space: nowrap;
  }

  .node-card-badge {
    flex-shrink: 0;
    margin-top: 2px;
    padding: 1px 7px;
    border-radius: 6px;
    background: color-mix(in srgb, #ee0a24 10%, transparent);
    color: #ee0a24;
    white-space: nowrap;
  }

  .node-card .endpoint-text {
    margin-top: 4px;
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .node-card-before {
    margin-top: 9px;
    padding-top: 9px;
    border-top: 1px dashed var(--divider-color);
    color: var(--comment-text-color);
    line-height: 1.5;
    overflow-wrap: anywhere;

    .before-label {
      margin-right: 6px;
      color: var(--lowest-text-color);
    }

    .before-arrow {
      margin: 0 4px;
    }

    .after-name {
      color: #07c160;
      font-weight: 600;
    }
  }

  .node-card-unchanged {
    color: var(--lowest-text-color);
  }

  .divider,
  .divider::before,
  .divider::after {
    color: var(--lowest-text-color);
    border-color: var(--divider-color);
  }
</style>
