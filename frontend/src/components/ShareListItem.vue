<template>
  <div
    class="sub-item-wrapper"
    :class="{ disabled: props.disabled, 'is-dual-column': props.isDualColumn, 'is-disabled-share': props.data?.enabled === false }"
    :style="{ padding: itemPadding, '--icon-fit': shareIconFit }"
    data-testid="link-card"
    @click="onClickPreviews"
  >
    <div
      class="sub-img-wrappers"
      :style="{ 'margin-top': imageMarginTop }"
      role="button" tabindex="0"
      :aria-label="$t('a11y.preview') + ' ' + (displayName || name)"
      @click.stop="onClickLogoPreview"
    >
      <div v-if="appearanceSetting.isShowIcon">
        <div v-if="isIconColor">
          <lazy-avatar
            :size="avatarSize"
            :url="shareIcon"
            bg-color=""
           alt="" />
        </div>
        <div v-else>
          <lazy-avatar
            class="sub-item-customer-icon"
            :size="avatarSize"
            :url="shareIcon"
            bg-color=""
           alt="" />
        </div>
      </div>
    </div>
    <div class="sub-item-content">
      <div class="sub-item-title-wrapper">
        <h3
          v-if="!appearanceSetting.isSimpleMode"
          class="sub-item-title"
          :title="displayName || name"
        >
          <span class="sub-item-name" role="button" tabindex="0" :aria-label="$t('a11y.preview') + ' ' + (displayName || name)" @click.stop="onClickPreviews">{{ displayName || name }}</span>
          <span v-for="item in shareTags" :key="item" class="tag">
            <nut-tag>{{ item }}</nut-tag>
          </span>
        </h3>
        <h3
          v-else
          class="sub-item-title"
          style="color: var(--primary-text-color); font-size: 16px"
          :title="displayName || name"
        >
          <span class="sub-item-name" role="button" tabindex="0" :aria-label="$t('a11y.preview') + ' ' + (displayName || name)" @click.stop="onClickPreviews">{{ displayName || name }}</span>
          <span v-for="item in shareTags" :key="item" class="tag">
            <nut-tag>{{ item }}</nut-tag>
          </span>
        </h3>

        <div
          class="link-item-actions"
          :style="{ top: appearanceSetting.isSimpleMode ? '8px' : '0' }"
        >
          <button
            class="copy-sub-link share-enabled-toggle"
            :title="props.data?.enabled === false ? $t('cfPort.enableShare') : $t('cfPort.disableShare')"
            :aria-label="props.data?.enabled === false ? $t('cfPort.enableShare') : $t('cfPort.disableShare')"
            :disabled="props.disabled"
            @click.stop="onToggleEnabled"
          >
            <font-awesome-icon :icon="props.data?.enabled === false ? 'fa-solid fa-eye-slash' : 'fa-solid fa-eye'" />
          </button>
          <button
            class="copy-sub-link"
            :disabled="props.disabled"
            :aria-label="$t('a11y.copyLink')" @click.stop="onClickCopyLink"
          >
            <font-awesome-icon icon="fa-solid fa-clone" />
          </button>
          <button
            class="refresh-sub-flow"
            :disabled="props.disabled"
            :aria-label="$t('a11y.edit')" @click.stop="onClickEdit"
          >
            <font-awesome-icon icon="fa-solid fa-pen-nib" />
          </button>
          <button
            class="public-link-action"
            data-testid="link-delete-button"
            :aria-label="t('sharePage.selectMode.delete')"
            :title="t('sharePage.selectMode.delete')"
            :disabled="props.disabled"
            @click.stop="onClickDelete"
          >
            <font-awesome-icon icon="fa-solid fa-trash-can" />
          </button>
        </div>
      </div>
      <p class="sub-item-remark share-time-line">
        <span :title="appearanceSetting.isSimpleMode ? detailLine : nonSimpleSecondLine">{{ appearanceSetting.isSimpleMode ? detailLine : nonSimpleSecondLine }}</span>
      </p>

      <p
        v-if="remark && (
          appearanceSetting.isSimpleMode
            ? appearanceSetting.isSimpleShowRemark && !shouldInlineRemarkInSecondLine
            : !isDualNonSimpleMode
        )"
        class="sub-item-remark"
      >
        <span>{{ remark }}</span>
      </p>
    </div>
  </div>

  <CompareTable
    v-if="compareTableIsVisible"
    :name="name"
    :compare-data="compareData"
    :show-refresh="true"
    @closeCompare="closeCompare"
    @refresh="refreshCompare"
  />
  <FilePreview
    v-if="filePreviewIsVisible"
    :name="name"
    :previewData="previewData"
    :show-refresh="true"
    @closePreview="closePreview"
    @refresh="refreshPreview"
  />
</template>

<script lang="ts" setup>
import { Dialog, Toast } from "@nutui/nutui";
import LazyAvatar from "@/components/LazyAvatar.vue";
import dayjs from "dayjs";
import { storeToRefs } from "pinia";
import { computed, createVNode, defineAsyncComponent, ref } from "vue";
import { useI18n } from "vue-i18n";
import { copyText } from "@/utils/clipboard";
import { useRoute, useRouter } from "vue-router";
import logoIcon from "@/assets/icons/logo.webp";
import logoRedIcon from "@/assets/icons/logo-red.webp";
import { useBackend } from "@/hooks/useBackend";
import { useHostAPI } from "@/hooks/useHostAPI";
import { useAppNotifyStore } from "@/store/appNotify";
import { useSettingsStore } from "@/store/settings";
import { useSubsStore } from "@/store/subs";
import { useShareApi } from "@/api/share";
import { useSubsApi } from "@/api/subs";
import { useFilesApi } from "@/api/files";
import { usePopupRoute } from "@/hooks/usePopupRoute";
import { useGlobalStore } from "@/store/global";
import { formatPreviewError } from "@/utils/previewError";
import { openManagedDeleteDialog } from "@/utils/archive";
import { createGithubProxyUrlRewriter } from "@/utils/githubProxy";
import { resolveImageFit } from "@/utils/iconFit";
import {
  formatShareTimestamp,
  getShareEditPath,
  getSharePublicUrl,
  isShareLifetimeExpiration,
  resolveShareDisplayIconState,
} from "@/utils/share";
import { normalizeTagArray } from "@/utils/shareTags";

const PreviewPanel = defineAsyncComponent(() => import("@/components/PreviewPanel.vue"));
const CompareTable = defineAsyncComponent(() => import("@/views/CompareTable.vue"));
const FilePreview = defineAsyncComponent(() => import("@/views/FilePreview.vue"));
const { showNotify } = useAppNotifyStore();
const router = useRouter();
const route = useRoute();
const props = defineProps<{
  data: Share;
  disabled?: boolean;
  isDualColumn?: boolean;
}>();
const { t, locale } = useI18n();
const { env } = useBackend();
const isArchiveEnabled = computed(() => {
  return env.value?.feature?.archive;
});
const settingsStore = useSettingsStore();
const subsStore = useSubsStore();
const { appearanceSetting, githubProxy, githubProxyRegex } = storeToRefs(settingsStore);
const { currentUrl: host, currentShareBaseUrl } = useHostAPI();
const avatarSize = computed(() => {
  if (appearanceSetting.value.isSimpleMode) return "36";
  return props.isDualColumn ? "34" : "36";
});
const itemPadding = computed(() => {
  if (appearanceSetting.value.isSimpleMode) return "5px 10px";
  return props.isDualColumn ? "5px 10px" : "5px 12px";
});
const imageMarginTop = computed(() => {
  if (appearanceSetting.value.isSimpleMode) return "5px";
  return props.isDualColumn ? "2px" : "0";
});

const name = computed(() => {
  return props?.data?.name;
});

const displayName = computed(() => {
  return props?.data?.displayName;
});
const remark = computed(() => {
  return props?.data?.remark;
});
const shouldInlineRemarkInSecondLine = computed(() => {
  return Boolean(
    props.isDualColumn
    && appearanceSetting.value.isSimpleMode
    && remark.value
    && appearanceSetting.value.isSimpleShowRemark
  );
});
const isDualNonSimpleMode = computed(() => {
  return Boolean(
    props.isDualColumn
    && !appearanceSetting.value.isSimpleMode,
  );
});
const type = computed(() => {
  return props?.data?.type;
});
const token = computed(() => {
  return props?.data?.token;
});
const shareTags = computed(() => {
  return normalizeTagArray(props?.data?.tag);
});
const expiresTime = computed(() => {
  return formatShareTimestamp(props?.data?.exp, locale.value);
});
const createTime = computed(() => {
  return formatShareTimestamp(props?.data?.createdAt, locale.value);
});
const leftTime = computed(() => {
  if (props?.data?.mode === "count") {
    const count = Number(props?.data?.count);
    const usedCount = props?.data?.usedCount == null ? 0 : Number(props?.data?.usedCount);
    return Number.isSafeInteger(count)
      && count > 0
      && Number.isSafeInteger(usedCount)
      && usedCount >= 0
      ? `${t("sharePage.countUsage")} ${Math.min(usedCount, count)}/${count}`
      : t("sharePage.expired");
  }

  if (isShareLifetimeExpiration(props?.data)) {
    return t("sharePage.createShare.unit.lifetime");
  }

  return props?.data?.exp
    ? dayjs(props?.data?.exp).diff(dayjs(), "second") > 0
      ? t(
          "sharePage.leftDays",
          { count: Number(dayjs(props?.data?.exp).diff(dayjs(), "day", true).toFixed(0)) },
          Number(dayjs(props?.data?.exp).diff(dayjs(), "day", true).toFixed(0)),
        )
      : t("sharePage.expired")
    : 0;
});
// One line: created · expire · remaining (no 创建： label).
const shareTimeLine = computed(() =>
  [createTime.value, expiresTime.value, leftTime.value]
    .filter((part) => part !== "" && part != null)
    .join(" · "),
);
const detailLine = computed(() => {
  if (!shouldInlineRemarkInSecondLine.value) {
    return shareTimeLine.value;
  }

  return [shareTimeLine.value, remark.value].filter(Boolean).join(" · ");
});
const nonSimpleSecondLine = computed(() => {
  return isDualNonSimpleMode.value
    ? [shareTimeLine.value, remark.value].filter(Boolean).join(" · ")
    : shareTimeLine.value;
});

const icon = computed(() => {
  return appearanceSetting.value.isDefaultIcon ? logoIcon : logoRedIcon;
});
const githubUrlRewriter = computed(() => {
  return createGithubProxyUrlRewriter(githubProxy.value, githubProxyRegex.value);
});
const sourceItem = computed(() => {
  switch (type.value) {
    case "sub":
      return subsStore.getOneSub(name.value) || null;
    case "col":
      return subsStore.getOneCollection(name.value) || null;
    case "file":
      return subsStore.getOneFile(name.value) || null;
    default:
      return null;
  }
});
const shareIconState = computed(() => {
  return resolveShareDisplayIconState({
    share: props.data,
    source: sourceItem.value,
    fallbackIcon: icon.value,
  });
});

const shareIcon = computed(() => {
  return githubUrlRewriter.value(shareIconState.value.icon) || shareIconState.value.icon;
});

const isIconColor = computed(() => {
  return shareIconState.value.isIconColor;
});
const shareIconFit = computed(() => {
  return resolveImageFit(shareIconState.value.iconFit, appearanceSetting.value.iconFit);
});

const onDeleteConfirm = async (mode: DeleteMode = "permanent") => {
  await subsStore.deleteShare(token.value, type.value, name.value, mode);
};

const onToggleEnabled = async () => {
  if (props.disabled || !type.value || !name.value || !token.value) {
    return;
  }
  const nextEnabled = props.data.enabled === false;
  const previous = props.data.enabled;
  props.data.enabled = nextEnabled;
  try {
    const { data } = await useShareApi().setShareEnabled(
      token.value,
      type.value,
      name.value,
      nextEnabled,
    );
    if (data.status !== "success") {
      throw new Error("setShareEnabled failed");
    }
  } catch (error) {
    props.data.enabled = previous;
    console.error(error);
  }
};

const onClickEdit = () => {
  if (props.disabled) {
    return;
  }
  if (!type.value || !name.value || !token.value) {
    return;
  }
  router.push(getShareEditPath(type.value, name.value, token.value));
};

const onClickCopyLink = async () => {
  if (props.disabled) {
    return;
  }
  const url = getShareUrl();
  try {
    await copyText(url);
    showNotify({ title: t("sharePage.copyShare.succeedNotify") });
  } catch (error) {
    Toast.fail(t("globalNotify.copyFailed", { e: error?.message ?? String(error) }));
  }
};

const onClickDelete = () => {
  if (props.disabled) {
    return;
  }
  openManagedDeleteDialog({
    enabled: isArchiveEnabled.value,
    managedTitle: t("archivePage.liveDelete.title"),
    managedContent: t("archivePage.liveDelete.desc", {
      displayName: displayName.value || name.value,
    }),
    managedCancelText: t("archivePage.liveDelete.btn.archive"),
    managedOkText: t("archivePage.liveDelete.btn.permanent"),
    legacyTitle: t("sharePage.deleteShare.title"),
    legacyContent: t("sharePage.deleteShare.desc", {
      displayName: name.value,
    }),
    legacyCancelText: t("sharePage.deleteShare.btn.cancel"),
    legacyOkText: t("sharePage.deleteShare.btn.confirm"),
    onArchive: () => onDeleteConfirm("archive"),
    onPermanent: () => onDeleteConfirm("permanent"),
  });
};

const secretPath = computed(() => {
  return env.value?.meta?.node?.env?.SUB_STORE_FRONTEND_BACKEND_PATH || "";
});

const getShareUrl = () => {
  try {
    if (!props.data.type || !props.data.name || !props.data.token) {
      return "";
    }
    return getSharePublicUrl({
      host: host.value,
      shareBaseUrl: currentShareBaseUrl.value,
      secretPath: secretPath.value,
      type: props.data.type,
      name: props.data.name,
      token: props.data.token,
    });
  } catch (error) {
    Toast.fail(t("sharePage.magicPathErrorNotify"));
    console.error(error);
    return "";
  }
};

// Logo click = node preview of the shared source, like subscription
// cards (CompareTable) and file cards (FilePreview); the pen button
// remains share edit.
const subsApi = useSubsApi();
const filesApi = useFilesApi();
const globalStore = useGlobalStore();
let scrollTop = 0;
const compareTableIsVisible = ref(false);
usePopupRoute(compareTableIsVisible);
const compareData = ref();
const filePreviewIsVisible = ref(false);
usePopupRoute(filePreviewIsVisible);
const previewData = ref();

const lockScrollForPreview = () => {
  scrollTop = document.documentElement.scrollTop || document.body.scrollTop;
  globalStore.setSavedPositions(route.path, { left: 0, top: scrollTop });
  document.querySelector("html").style["overflow-y"] = "hidden";
  document.querySelector("html").style.height = "100%";
  document.body.style.height = "100%";
  document.body.style["overflow-y"] = "hidden";
  (document.querySelector("#app") as HTMLElement).style["overflow-y"] = "hidden";
  (document.querySelector("#app") as HTMLElement).style.height = "100%";
};

const unlockScrollForPreview = () => {
  document.querySelector("html").style["overflow-y"] = "";
  document.querySelector("html").style.height = "";
  document.body.style.height = "";
  document.body.style["overflow-y"] = "";
  (document.querySelector("#app") as HTMLElement).style["overflow-y"] = "";
  (document.querySelector("#app") as HTMLElement).style.height = "";
  window.scrollTo({ top: scrollTop, behavior: "instant" as any });
  router.back();
};

const closeCompare = () => {
  compareTableIsVisible.value = false;
  unlockScrollForPreview();
};

const closePreview = () => {
  filePreviewIsVisible.value = false;
  unlockScrollForPreview();
};

const fetchCompareData = async (data?: any) => {
  Toast.loading(t("extra.generatingCompare"), {
    id: "compare",
    cover: true,
    duration: 1500,
  });
  try {
    const res = await subsApi.compareSub(
      type.value === "col" ? "collection" : "sub",
      data ?? sourceItem.value,
    );
    compareData.value = res?.data?.status === "success" ? res.data.data : null;
  } catch (e) {
    console.error(e);
    compareData.value = null;
  }
  Toast.hide("compare");
};

const refreshCompare = async () => {
  try {
    const apiType = type.value === "col" ? "collection" : "sub";
    const infoRes = await subsApi.getOne(apiType, name.value);
    const latestData =
      (infoRes?.data?.status === "success" ? infoRes.data.data : null) ??
      sourceItem.value;
    await fetchCompareData(latestData);
    subsStore.setOneData(
      type.value === "col" ? "collections" : "subs",
      name.value,
      latestData,
    );
  } catch (e) {
    console.error(e);
    compareData.value = null;
    Toast.hide("compare");
  }
};

const doFilePreview = async (fileData: any) => {
  Toast.loading(t("extra.generating"), {
    id: "compare",
    cover: true,
    duration: 1500,
  });
  try {
    const res = await subsApi.compareSub("file", fileData);
    previewData.value =
      res?.data?.status === "success"
        ? res.data.data
        : { processed: formatPreviewError(res) };
  } catch (e) {
    console.error(e);
    previewData.value = { processed: formatPreviewError(e) };
  }
  Toast.hide("compare");
};

const refreshPreview = async () => {
  try {
    const fileRes = await filesApi.getWholeFile(name.value);
    const latestFile =
      (fileRes?.data?.status === "success" ? fileRes.data.data : null) ??
      sourceItem.value;
    await doFilePreview(latestFile);
    subsStore.setOneData("files", name.value, latestFile);
  } catch (e) {
    console.error(e);
    previewData.value = { processed: formatPreviewError(e) };
    Toast.hide("compare");
  }
};

const onClickLogoPreview = async () => {
  if (props.disabled || !sourceItem.value) {
    return;
  }
  if (type.value === "file") {
    await doFilePreview(sourceItem.value);
    lockScrollForPreview();
    filePreviewIsVisible.value = true;
    return;
  }
  await fetchCompareData();
  lockScrollForPreview();
  compareTableIsVisible.value = true;
};

const onClickPreviews = () => {
  if (props.disabled || type.value === "file") {
    return;
  }
  const url = getShareUrl();

  Dialog({
    title: t("subPage.previewTitle"),
    content: createVNode(PreviewPanel, {
      name: name.value,
      displayName: displayName.value,
      type: "share",
      url,
      general: t("subPage.panel.general"),
      notify: t("subPage.copyNotify.succeedWithShare"),
      includeUnsupportedProxyLabel: t("subPage.panel.options.includeUnsupportedProxy"),
      prettyYamlLabel: t("subPage.panel.options.prettyYaml"),
      noFlowLabel: t("subPage.panel.options.noFlow"),
      displayPreviewInWebPageLabel: t("moreSettingPage.displayPreviewInWebPage"),
      tipsTitle: t("subPage.panel.tips.title"),
      tipsContent: `${t("subPage.panel.tips.content")}\n${t(
        "syncPage.addArtForm.includeUnsupportedProxy.tips.content",
      )}`,
      desc: t("subPage.panel.tips.desc"),
      tipsOkText: t("subPage.panel.tips.ok"),
      tipsCancelText: t("subPage.panel.tips.cancel"),
    }),
    popClass: "auto-dialog",
    // @ts-ignore
    closeOnClickOverlay: true,
    noOkBtn: true,
    noCancelBtn: true,
    closeOnPopstate: true,
    lockScroll: false,
  });
};
</script>

<style lang="scss" scoped>
.sub-item-customer-icon {
  :deep(img) {
    & {
      opacity: 0.8;
      filter: brightness(var(--img-brightness));
    }
  }
}

.sub-item-wrapper {
  box-sizing: border-box;
  min-height: 55px;
  align-items: center;
  line-height: 1.3;
  margin-left: auto;
  margin-right: auto;
  border-radius: var(--item-card-radios);
  display: flex;
  min-width: 0;
  background: var(--card-color);
  cursor: pointer;
  overflow: hidden;

  &.disabled {
    cursor: default;
  }

  :deep(.nut-avatar) {
    flex-shrink: 0;
    width: 36px;
    height: 36px;
    margin-right: 12px;
    border-radius: 12px;

    img {
      object-fit: var(--icon-fit, cover);
      border-radius: 10px;
    }
  }

  > .sub-item-content {
    min-width: 0;
    flex: 1;
    line-height: 1.3;
    display: flex;
    flex-direction: column;

    .sub-item-title-wrapper {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 2px;

      .sub-item-title {
        flex: 1 1 auto;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 3px;
        white-space: nowrap;
        overflow: hidden;
        font-size: 16px;
        color: var(--primary-text-color);
      }

      .sub-item-name {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .tag {
        display: inline-flex;
        flex: 0 0 auto;
        margin: 0 1px;

        :deep(.nut-tag) {
          padding: 2px 3px;
          font-size: 11px;
          line-height: 1.2;
        }
      }

      .link-item-actions {
        position: relative;
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
      }

        .public-link-action,
        .copy-sub-link,
        .refresh-sub-flow {
        background-color: transparent;
        border: none;
        padding: 11px 6px;
        margin: -11px 0;
        cursor: pointer;
        display: inline-flex;
        justify-content: center;
        align-items: center;

        svg {
          width: 14px;
          height: 14px;
          color: var(--comment-text-color);
        }

        &:disabled {
          cursor: default;
          opacity: 0.45;
        }
      }

      button {
        white-space: nowrap;
      }
    }

    .sub-item-detail {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 3;
      word-wrap: break-word;
      word-break: break-all;
      overflow: hidden;
      margin-top: 1px;
      font-size: 12px;
      color: var(--comment-text-color);

      span {
        display: block;
        line-height: 1.35;
      }
    }

    .sub-item-remark {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      word-wrap: break-word;
      word-break: break-all;
      overflow: hidden;
      margin-top: 1px;
      font-size: 12px;
      color: var(--comment-text-color);

      span {
        display: block;
        line-height: 1.35;
      }
    }

    .share-time-line {
      -webkit-line-clamp: 1;
      white-space: nowrap;

      span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    }

    .sub-item-detail-isSimple {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 1;
      word-wrap: break-word;
      word-break: break-all;
      overflow: hidden;
      font-size: 12px;
      max-width: 80%;
      color: var(--comment-text-color);
    }
  }
}

.sub-item-wrapper.is-dual-column {
  :deep(.nut-avatar) {
    margin-right: 10px;
  }

  > .sub-item-content {
    .sub-item-title-wrapper {
      align-items: flex-start;
      gap: 6px;
    }

    .sub-item-title {
      font-size: 15px;
    }

    .sub-item-remark {
      -webkit-line-clamp: 1;
    }
  }
}

.desc-about {
  display: block;
  padding: 100px 30px 350px;
  color: var(--comment-text-color);
  font-size: 12px;
  line-height: 20px;
  margin-top: 8px;
  margin-bottom: 20px;
  text-align: left;
}

.desc-about span {
  display: inline-block;
  padding: 6px 0 0 0;
}

.desc-title a,
.desc-about a {
  color: var(--primary-color);
}

.subs-list-wrapper {
  margin-bottom: 36px;
  position: relative;
}

.sub-img-wrappers {
  display: flex;
  align-items: center;
}
.sub-item-wrapper.is-disabled-share {
  opacity: 0.55;
}
</style>
