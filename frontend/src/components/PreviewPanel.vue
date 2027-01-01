<template>
  <div>
    <div v-if="previewTarget" class="content-preview">
      <div class="content-preview-head">
        <button type="button" class="content-preview-back" @click="closeContentPreview">
          {{ t('cfPort.previewBack') }}
        </button>
        <span class="content-preview-title">{{ previewTarget }}</span>
        <button
          type="button"
          class="content-preview-copy"
          :disabled="!previewContent"
          @click="copyPreviewContent"
        >
          {{ t('cfPort.copyContent') }}
        </button>
      </div>
      <p v-if="previewLoading" class="content-preview-status">{{ t('cfPort.previewLoading') }}</p>
      <p v-else-if="previewError" class="content-preview-status is-error">{{ previewError }}</p>
      <pre v-else class="content-preview-body">{{ previewContent }}</pre>
    </div>
    <template v-else>
    <div class="desc" role="button" tabindex="0" @click="tips">
      <span>{{ desc }}</span>
      <nut-icon name="tips"></nut-icon>
    </div>
    <div class="preview-options">
      <div class="preview-option-item">
        <input type="checkbox" id="includeUnsupportedProxy" name="includeUnsupportedProxy" value="includeUnsupportedProxy" v-model="includeUnsupportedProxy">
        <label for="includeUnsupportedProxy">{{ includeUnsupportedProxyLabel }}</label>
      </div>
      <div class="preview-option-item">
        <input
          type="checkbox"
          id="prettyYaml"
          name="prettyYaml"
          value="prettyYaml"
          v-model="prettyYaml"
        >
        <label for="prettyYaml">{{ prettyYamlLabel }}</label>
      </div>
      <div class="preview-option-item">
        <label>
          <input
            type="checkbox"
            name="noFlow"
            value="noFlow"
            v-model="noFlow"
          >
          {{ noFlowLabel }}
        </label>
      </div>
      <div class="preview-option-item">
        <input
          type="checkbox"
          id="displayPreviewInWebPage"
          name="displayPreviewInWebPage"
          :checked="appearanceSetting.displayPreviewInWebPage"
          @change="setDisplayPreviewInWebPage"
        >
        <label for="displayPreviewInWebPage">{{ displayPreviewInWebPageLabel }}</label>
      </div>
    </div>
    <ul class="preview-list">
      <li v-for="platform in platformList" :key="platform.name">
        <div class="infos">
          <div>
            <img :src="platform.icon" class="auto-reverse" alt="" />
          </div>
          <p>{{ platform.name }}</p>
          <nut-icon name="tips" v-if="platform.path === 'SurgeMac'" role="button" tabindex="0" :aria-label="t('a11y.tips')" @click="tips" @keydown.enter.prevent="tips" @keydown.space.prevent="tips"></nut-icon>
          <nut-icon name="tips" v-if="platform.path === 'QX'" role="button" tabindex="0" :aria-label="t('a11y.tips')" @click="qxTips" @keydown.enter.prevent="qxTips" @keydown.space.prevent="qxTips"></nut-icon>
        </div>

        <div class="actions">
          <a href="#" :aria-label="t('a11y.openPlatform', { name: platform.name })" @click.prevent="targetOpen(platform)">
            <svg-icon
              name="view"
              class="action-icon"
              color="var(--comment-text-color)"
            />
          </a>
          <button class="copy-sub-link" :aria-label="t('a11y.copyPlatformLink', { name: platform.name })" @click.stop="targetCopy(platform.path)">
            <svg-icon
              name="copy"
              class="action-icon"
              color="var(--comment-text-color)"
            />
          </button>
        </div>
      </li>
    </ul>
    </template>
  </div>
</template>

<script lang="ts" setup>
  import { onMounted, ref, watch } from 'vue';
  import { Toast } from '@nutui/nutui';
  import json from '@/assets/icons/json.svg';
  import uri from '@/assets/icons/uri.svg';
  import surfboard from '@/assets/icons/surfboard.webp';
  import surge from '@/assets/icons/surge.webp';
  import surgeMac from '@/assets/icons/surgeformac_text.webp';
  import clash from '@/assets/icons/clash.webp';
  import egern from '@/assets/icons/egern.webp';
  import quanx from '@/assets/icons/quanx.webp';
  import loon from '@/assets/icons/loon.webp';
  import stash from '@/assets/icons/stash.webp';
  import shadowrocket from '@/assets/icons/shadowrocket.webp';
  import v2ray from '@/assets/icons/v2ray.webp';
  import singbox from '@/assets/icons/sing-box.webp';
  import clashmeta from '@/assets/icons/clashmeta.webp';
  import logoIcon from '@/assets/icons/logo.webp';
  import { copyText } from '@/utils/clipboard';
  import i18n from '@/locales';
  import { useAppNotifyStore } from '@/store/appNotify';
  import SvgIcon from '@/components/SvgIcon.vue';
  import { storeToRefs } from "pinia";
  import { useSettingsStore } from '@/store/settings';

  const settingsStore = useSettingsStore();
  const { changeAppearanceSetting } = settingsStore;
  const { appearanceSetting } = storeToRefs(settingsStore);

  const includeUnsupportedProxy = ref(false);
  const prettyYaml = ref(false);
  const noFlow = ref(false);
  const { showNotify } = useAppNotifyStore();
  const { t } = i18n.global;
  const {
    name,
    displayName,
    type,
    url,
    general,
    notify,
    tipsTitle,
    tipsContent,
    desc,
    tipsCancelText,
    tipsOkText,
    includeUnsupportedProxyLabel,
    prettyYamlLabel,
    noFlowLabel,
    displayPreviewInWebPageLabel,
  } = defineProps<{
    name: string;
    displayName?: string;
    type: 'sub' | 'collection' | 'share';
    general: string;
    notify: string;
    desc: string;
    includeUnsupportedProxyLabel: string;
    prettyYamlLabel: string;
    noFlowLabel: string;
    displayPreviewInWebPageLabel: string;
    url?: string;
    tipsTitle?: string;
    tipsContent?: string;
    tipsCancelText?: string;
    tipsOkText?: string;
  }>();


  const PREVIEW_INCLUDE_UNSUPPORTED_PROXY_KEY = "preview.includeUnsupportedProxy";
  const PREVIEW_PRETTY_YAML_KEY = "preview.prettyYaml";
  const PREVIEW_NO_FLOW_KEY = "preview.noFlow";

  const getLocalStorageBoolean = (key: string): boolean => {
    if (typeof window === 'undefined' || !window.localStorage) {
      return false;
    }
    try {
      return window.localStorage.getItem(key) === "true";
    } catch {
      return false;
    }
  };

  const setLocalStorageBoolean = (key: string, value: boolean) => {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    try {
      window.localStorage.setItem(key, String(value));
    } catch {
      // ignore localStorage write failures in restricted environments
    }
  };

  onMounted(() => {
    includeUnsupportedProxy.value = getLocalStorageBoolean(PREVIEW_INCLUDE_UNSUPPORTED_PROXY_KEY);
    prettyYaml.value = getLocalStorageBoolean(PREVIEW_PRETTY_YAML_KEY);
    noFlow.value = getLocalStorageBoolean(PREVIEW_NO_FLOW_KEY);
  });

  watch(includeUnsupportedProxy, (value) => {
    setLocalStorageBoolean(PREVIEW_INCLUDE_UNSUPPORTED_PROXY_KEY, value);
  });
  watch(prettyYaml, (value) => {
    setLocalStorageBoolean(PREVIEW_PRETTY_YAML_KEY, value);
  });
  watch(noFlow, (value) => {
    setLocalStorageBoolean(PREVIEW_NO_FLOW_KEY, value);
  });
  const setDisplayPreviewInWebPage = async (event: Event) => {
    const input = event.target as HTMLInputElement;
    try {
      await changeAppearanceSetting({
        appearanceSetting: {
          displayPreviewInWebPage: input.checked,
        },
      });
    } catch (e) {
      console.error(e);
    } finally {
      input.checked = appearanceSetting.value.displayPreviewInWebPage;
    }
  };
  const buildUrlWithQuery = (url: string, query: Record<string, string | boolean>): string => {
    if (!url) {
      return '';
    }
    const queryString = Object.entries(query)
      .filter(([_, value]) => value !== undefined && value !== null)
      .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
      .join('&');
      
    if (!queryString) {
      return url;
    }
    
    const hasQueryParams = url.includes('?');
    return `${url}${hasQueryParams ? '&' : '?'}${queryString}`;
  };

  const downloadOptions = () => ({
    includeUnsupportedProxy: includeUnsupportedProxy.value,
    prettyYaml: prettyYaml.value,
    noFlow: noFlow.value,
  });

  // Token-bearing download URL carrying the checked options. Share panels
  // already hold a scoped URL, so options are appended to it directly;
  // sub/collection links come from /api/link, which embeds the options.
  const resolveDownloadUrl = async (path: string | null): Promise<string> => {
    const options = downloadOptions();
    if (url) {
      const query: Record<string, string | boolean> = {};
      if (path) query.target = path;
      if (options.includeUnsupportedProxy) query.includeUnsupportedProxy = true;
      if (options.prettyYaml) query.prettyYaml = true;
      if (options.noFlow) query.noFlow = true;
      return buildUrlWithQuery(url, query);
    }
    const { useSubsApi } = await import('@/api/subs');
    const res = await useSubsApi().getDownloadLink(
      type === 'collection' ? 'collection' : 'sub',
      name,
      path || undefined,
      options,
    );
    const link = (res as any)?.data?.data?.url;
    if (!link) throw new Error('No download link');
    return link;
  };

  const buildPreviewPageUrl = (downloadUrl: string) => {
    const previewQuery: Record<string, string | boolean> = {
      url: downloadUrl,
      name: displayName || name,
    };
    if (type === 'sub' || type === 'collection') {
      previewQuery.sourceType = type;
      previewQuery.sourceName = name;
    }
    return buildUrlWithQuery('/preview', previewQuery);
  };

  const previewTarget = ref('');
  const previewContent = ref('');
  const previewLoading = ref(false);
  const previewError = ref('');

  const closeContentPreview = () => {
    previewTarget.value = '';
    previewContent.value = '';
    previewError.value = '';
    previewLoading.value = false;
  };

  const copyPreviewContent = async () => {
    try {
      await copyText(previewContent.value);
      showNotify({ title: notify });
    } catch (error) {
      Toast.fail(t("globalNotify.copyFailed", { e: error?.message ?? String(error) }));
    }
  };

  const showContentInDialog = async (platform: { name: string; path: string | null }, downloadUrl?: string) => {
    previewTarget.value = platform.name;
    previewContent.value = '';
    previewError.value = '';
    previewLoading.value = true;
    try {
      const link = downloadUrl ?? (await resolveDownloadUrl(platform.path));
      const response = await fetch(link);
      const text = await response.text();
      if (!response.ok) {
        throw new Error(text.slice(0, 200) || `HTTP ${response.status}`);
      }
      previewContent.value = text;
    } catch (error) {
      previewError.value = t('cfPort.previewFailed', {
        e: error?.message ?? String(error),
      });
      Toast.fail(previewError.value);
    } finally {
      previewLoading.value = false;
    }
  };

  // Eye: in-dialog by default. With 在网页中预览 checked, open the /preview
  // page instead; the blank tab must be opened synchronously on click or
  // iOS Safari popup-blocks it after the awaited link request.
  const targetOpen = async (platform: { name: string; path: string | null }) => {
    if (!appearanceSetting.value.displayPreviewInWebPage) {
      await showContentInDialog(platform);
      return;
    }
    const previewWindow = window.open('about:blank', '_blank');
    try {
      const link = await resolveDownloadUrl(platform.path);
      if (previewWindow) {
        previewWindow.location.href = buildPreviewPageUrl(link);
      } else {
        Toast.fail(t('cfPort.previewPopupBlocked'));
        await showContentInDialog(platform, link);
      }
    } catch (error) {
      previewWindow?.close();
      Toast.fail(t('cfPort.previewFailed', {
        e: error?.message ?? String(error),
      }));
    }
  };
  const targetCopy = async (path: string) => {
    try {
      const link = await resolveDownloadUrl(path || null);
      await copyText(link);
      showNotify({ title: notify });
    } catch (error) {
      Toast.fail(t("globalNotify.copyFailed", { e: error?.message ?? String(error) }));
    }
  };
  const platformList = [
    {
      name: general,
      path: null,
      icon: logoIcon,
    },
    {
      name: 'Stash',
      path: 'Stash',
      icon: stash,
    },
    {
      name: 'mihomo',
      path: 'ClashMeta',
      icon: clashmeta,
    },
    // {
    //   name: 'Clash(Deprecated)',
    //   path: 'Clash',
    //   icon: clash,
    // },
    {
      name: 'Egern',
      path: 'Egern',
      icon: egern,
    },
    {
      name: 'Surfboard',
      path: 'Surfboard',
      icon: surfboard,
    },
    {
      name: 'Surge',
      path: 'Surge',
      icon: surge,
    },
    {
      name: 'Surge Mac',
      path: 'SurgeMac',
      icon: surgeMac,
    },

    {
      name: 'Loon',
      path: 'Loon',
      icon: loon,
    },
    {
      name: 'Shadowrocket',
      path: 'ShadowRocket',
      icon: shadowrocket,
    },
    {
      name: 'Quantumult X',
      path: 'QX',
      icon: quanx,
    },
    {
      name: 'sing-box',
      path: 'sing-box',
      icon: singbox,
    },
    {
      name: 'V2Ray',
      path: 'V2Ray',
      icon: v2ray,
    },
    {
      name: 'URI',
      path: 'URI',
      icon: uri,
    },
    {
      name: 'JSON',
      path: 'JSON',
      icon: json,
    },
  ];
  const tips = () => {
    window.open('https://github.com/sub-store-org/Sub-Store/wiki/%E9%93%BE%E6%8E%A5%E5%8F%82%E6%95%B0%E8%AF%B4%E6%98%8E');
    // Dialog({
    //   title: tipsTitle,
    //   content: tipsContent,
    //   popClass: 'auto-dialog',
    //   onOk: () => {
    //     window.open('https://github.com/sub-store-org/Sub-Store/wiki/%E9%93%BE%E6%8E%A5%E5%8F%82%E6%95%B0%E8%AF%B4%E6%98%8E');
    //   },
    //   okText: tipsOkText,
    //   cancelText: tipsCancelText,
    //   // noCancelBtn: true,
    //   closeOnPopstate: true,
    //   lockScroll: false,
    // });

  };
  const qxTips = () => {
    Toast.warn(t('extra.qxParserWarning'), {
      duration: 5000
    });
  }
</script>

<style lang="scss" scoped>
  .content-preview {
    width: 100%;

    .content-preview-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 4px 0 8px;

      button {
        background: transparent;
        border: none;
        padding: 4px 2px;
        font-size: 14px;
        color: var(--primary-color, #1989fa);
        cursor: pointer;

        &:disabled {
          opacity: 0.4;
          cursor: default;
        }
      }

      .content-preview-title {
        flex: 1;
        text-align: center;
        font-size: 14px;
        color: var(--second-text-color);
      }
    }

    .content-preview-status {
      padding: 24px 0;
      text-align: center;
      font-size: 14px;
      color: var(--second-text-color);

      &.is-error {
        color: var(--danger-color, #ee0a24);
        word-break: break-all;
      }
    }

    .content-preview-body {
      margin: 0;
      padding: 8px;
      max-height: 55vh;
      overflow: auto;
      text-align: left;
      font-size: 12px;
      line-height: 1.5;
      white-space: pre-wrap;
      word-break: break-all;
      background: var(--card-color, rgba(0, 0, 0, 0.03));
      border-radius: 8px;
      -webkit-user-select: text;
      user-select: text;
    }
  }
  .preview-options {
    width: max-content;
    max-width: 100%;
    margin: 6px auto 4px;
    display: flex;
    justify-content: flex-start;
    align-items: center;
    column-gap: 18px;
    row-gap: 8px;
    flex-wrap: wrap;

    .preview-option-item {
      display: flex;
      align-items: center;
      font-size: 12px;
      gap: 4px;
      white-space: nowrap;
    }

    input {
      cursor: pointer;
      padding: 0;
      margin: 0;
    }

    label {
      cursor: pointer;
    }
  }
  .desc {
    display: flex;
    justify-content: center;
    align-items: center;
    cursor: pointer;
  }
  .preview-list {
    flex: 1;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 100%;

    > li {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;

      &:not(:last-child) {
        border-bottom: 1px solid var(--divider-color);
      }

      .infos {
        flex: 1;
        padding: 3px 0;
        display: flex;
        align-items: center;
        gap: 4px;

        div {
          width: 32px;
          aspect-ratio: 1;
        }

        p {
          font-size: 14px;
          color: var(--second-text-color);
        }
      }

      .actions {
        flex-shrink: 0;
        flex-grow: 0;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        font-size: 20px;

        > button {
          background-color: transparent;
          border: none;
          padding: 0;
          cursor: pointer;
        }
      }
    }
  }
</style>
