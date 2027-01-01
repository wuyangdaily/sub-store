<template>
  <div class="my-page-wrapper">
    <div class="profile-block">
      <div class="radio-wrapper" >
        <span class="tag current">{{ $t(`myPage.storage.manual.label`) }}</span>
        <div class="storage-language-switch">
          <LanguageSwitcherButton />
        </div>
      </div>
    
      <div class="info">
        <div class="avatar-wrapper">
          <lazy-avatar
            :key="avatarDisplayKey"
            :class="{ 'avatar-fallback': isAvatarFallback }"
            size="72"
            bg-color="var(--card-color)"
            :url="remoteAvatarUrl"
            :icon="displayAvatarIcon"
            @on-error="handleAvatarError"
           alt="" />
          <div class="name">
            <p class="title">
              {{ $t(`myPage.storage.manual.label`) }}
            </p>
            <p class="des">
              <span class="des-line1">{{ $t(`myPage.storage.manual.desc`) }}</span>
            </p>
          </div>
        </div>
        <div class="actions">
          <!-- <input type="file" @change="uploadFile" /> -->
          <!-- accept="application/json,text/json,.json"  -->
          <input type="file" ref="fileInput" @change="fileChange" style="display: none">
          <nut-button
            class="upload-btn"
            plain
            type="primary"
            :disabled="restoreIsLoading"
            size="small"
            :loading="restoreIsLoading"
            @click="upload()"
          >
            <font-awesome-icon
              icon="fa-solid fa-cloud-arrow-up"
              v-if="!restoreIsLoading"
            />
            {{ $t(`myPage.storage.manual.restore`) }}
          </nut-button>
          <nut-button
            class="download-btn"
            type="primary"
            size="small"
            :disabled="backupIsLoading"
            :loading="backupIsLoading"
            @click="downloadBackup"
          >
            <font-awesome-icon
              v-if="!backupIsLoading"
              icon="fa-solid fa-cloud-arrow-down"
            />
            {{ $t(`myPage.storage.manual.backup`) }}
          </nut-button>
        </div>
      </div>

      <div class="config-card">
        <div class="title-wrapper" :role="isRequestConfigEditing ? undefined : 'button'" :tabindex="isRequestConfigEditing ? -1 : 0" :aria-expanded="isRequestConfigEditing" @click="isRequestConfigEditing ? exitEditMode('request') : toggleEditMode('request')">
          <h1>{{ $t(`myPage.requestConfig`) }}</h1>
          <div class="config-btn-wrapper">
            <nut-button
              v-if="isRequestConfigEditing"
              class="cancel-btn"
              plain
              type="info"
              size="mini"
              @click.stop="exitEditMode('request')"
              :disabled="isEditLoading"
            >
              <font-awesome-icon icon="fa-solid fa-ban" />
              {{ $t(`myPage.btn.cancel`) }}
            </nut-button>
            <nut-button
             v-if="isRequestConfigEditing"
              class="save-btn"
              type="primary"
              size="mini"
              @click.stop="toggleEditMode('request')"
              :loading="isEditLoading"
            >
              <font-awesome-icon
                v-if="!isRequestConfigEditing"
                icon="fa-solid fa-pen-to-square"
              />
              <font-awesome-icon
                v-else-if="!isEditLoading && isRequestConfigEditing"
                icon="fa-solid fa-floppy-disk"
              />
              {{ !isRequestConfigEditing ? $t(`myPage.btn.edit`) : $t(`myPage.btn.save`) }}
            </nut-button>
             <nut-icon v-else class="right-icon" name="right"></nut-icon>
          </div>
        </div>
        <div class="config-input-wrapper" v-if="isRequestConfigEditing">
          <nut-input
            class="input"
            v-model="proxyInput"
            :disabled="!isRequestConfigEditing"
            :placeholder="$t(`myPage.placeholder.defaultProxy`)"
            type="text"
            input-align="left"
            :left-icon="iconProxy"
            right-icon="tips"
            @click-right-icon="proxyTips"
          />
          <nut-input
            class="input"
            v-model="uaInput"
            :disabled="!isRequestConfigEditing"
            :placeholder="$t(`myPage.placeholder.defaultUserAgent`)"
            type="text"
            input-align="left"
            :left-icon="iconUA"
            right-icon="tips"
            @click-right-icon="uaTips"
          />
          <nut-input
            class="input"
            v-model="flowUaInput"
            :disabled="!isRequestConfigEditing"
            :placeholder="$t(`myPage.placeholder.defaultFlowUserAgent`)"
            type="text"
            input-align="left"
            :left-icon="iconUA"
            right-icon="tips"
            @click-right-icon="flowUaTips"
          />
          <nut-input
            class="input"
            v-model="timeoutInput"
            :disabled="!isRequestConfigEditing"
            :placeholder="$t(`myPage.placeholder.defaultTimeout`)"
            type="number"
            input-align="left"
            :left-icon="iconTimeout"
            right-icon="tips"
            @click-right-icon="timeoutTips"
          />
          <nut-input
            class="input"
            v-model="githubApiTimeoutInput"
            :disabled="!isRequestConfigEditing"
            :placeholder="$t(`myPage.placeholder.githubApiTimeout`)"
            type="number"
            input-align="left"
            :left-icon="iconTimeout"
            right-icon="tips"
            @click-right-icon="githubApiTimeoutTips"
          />
          <nut-input
            class="input"
            v-model="backendRequestConcurrencyInput"
            :disabled="!isRequestConfigEditing"
            :placeholder="$t(`myPage.placeholder.backendRequestConcurrency`)"
            type="number"
            input-align="left"
            :left-icon="iconConcurrency"
            right-icon="tips"
            @click-right-icon="backendRequestConcurrencyTips"
          />
          <nut-input
            class="input"
            v-model="backendRequestConcurrencyWaitTimeInput"
            :disabled="!isRequestConfigEditing"
            :placeholder="$t(`myPage.placeholder.backendRequestConcurrencyWaitTime`)"
            type="number"
            input-align="left"
            :left-icon="iconTimeout"
            right-icon="tips"
            @click-right-icon="backendRequestConcurrencyWaitTimeTips"
          />
        </div>
      </div>
      <div class="config-card">
        <div class="title-wrapper" :role="isCacheConfigEditing ? undefined : 'button'" :tabindex="isCacheConfigEditing ? -1 : 0" :aria-expanded="isCacheConfigEditing" @click="isCacheConfigEditing ? exitEditMode('cache') : toggleEditMode('cache')">
          <h1>{{ $t(`myPage.cacheConfig`) }}</h1>
          <div class="config-btn-wrapper">
            <nut-button
              v-if="isCacheConfigEditing"
              class="cancel-btn"
              plain
              type="info"
              size="mini"
              @click.stop="exitEditMode('cache')"
              :disabled="isEditLoading"
            >
              <font-awesome-icon icon="fa-solid fa-ban" />
              {{ $t(`myPage.btn.cancel`) }}
            </nut-button>
            <nut-button
              v-if="isCacheConfigEditing"
              class="save-btn"
              type="primary"
              size="mini"
              @click.stop="toggleEditMode('cache')"
              :loading="isEditLoading"
            >
              <font-awesome-icon
                v-if="!isCacheConfigEditing"
                icon="fa-solid fa-pen-to-square"
              />
              <font-awesome-icon
                v-else-if="!isEditLoading && isCacheConfigEditing"
                icon="fa-solid fa-floppy-disk"
              />
              {{ !isCacheConfigEditing ? $t(`myPage.btn.edit`) : $t(`myPage.btn.save`) }}
            </nut-button>
            <nut-icon v-else class="right-icon" name="right"></nut-icon>
          </div>
        </div>
        <div class="config-input-wrapper" v-if="isCacheConfigEditing">
        
          <nut-input
            class="input"
            v-model="cacheThresholdInput"
            :disabled="!isCacheConfigEditing"
            :placeholder="$t(`myPage.placeholder.cacheThreshold`)"
            type="number"
            input-align="left"
            :left-icon="iconMax"
            right-icon="tips"
            @click-right-icon="cacheThresholdTips"
          />
          <nut-input
            class="input"
            v-model="resourceCacheTtlInput"
            :disabled="!isCacheConfigEditing"
            :placeholder="$t(`myPage.placeholder.resourceCacheTtl`)"
            type="number"
            input-align="left"
            :left-icon="iconResourceCacheTtl"
            right-icon="tips"
            @click-right-icon="resourceCacheTtlTips"
          />
          <nut-input
            class="input"
            v-model="headersCacheTtlInput"
            :disabled="!isCacheConfigEditing"
            :placeholder="$t(`myPage.placeholder.headersCacheTtl`)"
            type="number"
            input-align="left"
            :left-icon="iconHeadersCacheTtl"
            right-icon="tips"
            @click-right-icon="headersCacheTtlTips"
          />
          <nut-input
            class="input"
            v-model="scriptCacheTtlInput"
            :disabled="!isCacheConfigEditing"
            :placeholder="$t(`myPage.placeholder.scriptCacheTtl`)"
            type="number"
            input-align="left"
            :left-icon="iconScriptCacheTtl"
            right-icon="tips"
            @click-right-icon="scriptCacheTtlTips"
          />
          <nut-input
            class="input"
            v-model="logsMaxCountInput"
            :disabled="!isCacheConfigEditing"
            :placeholder="$t(`myPage.placeholder.logsMaxCount`)"
            type="number"
            input-align="left"
            :left-icon="iconLogsMaxCount"
            right-icon="tips"
            @click-right-icon="logsMaxCountTips"
          />
        </div>
      </div>
      <div class="config-card">
        <div class="title-wrapper" :role="isFrontEndConfigEditing ? undefined : 'button'" :tabindex="isFrontEndConfigEditing ? -1 : 0" :aria-expanded="isFrontEndConfigEditing" @click="isFrontEndConfigEditing ? exitEditMode('frontEnd') : toggleEditMode('frontEnd')">
          <h1>{{ $t(`myPage.frontEndConfig`) }}</h1>
          <div class="config-btn-wrapper">
            <nut-button
              v-if="isFrontEndConfigEditing"
              class="cancel-btn"
              plain
              type="info"
              size="mini"
              @click.stop="exitEditMode('frontEnd')"
              :disabled="isEditLoading"
            >
              <font-awesome-icon icon="fa-solid fa-ban" />
              {{ $t(`myPage.btn.cancel`) }}
            </nut-button>
            <nut-button
              v-if="isFrontEndConfigEditing"
              class="save-btn"
              type="primary"
              size="mini"
              @click.stop="toggleEditMode('frontEnd')"
              :loading="isEditLoading"
            >
              <font-awesome-icon
                v-if="!isFrontEndConfigEditing"
                icon="fa-solid fa-pen-to-square"
              />
              <font-awesome-icon
                v-else-if="!isEditLoading && isFrontEndConfigEditing"
                icon="fa-solid fa-floppy-disk"
              />
              {{ !isFrontEndConfigEditing ? $t(`myPage.btn.edit`) : $t(`myPage.btn.save`) }}
            </nut-button>
            <nut-icon v-else class="right-icon" name="right"></nut-icon>
          </div>
        </div>
        <div class="config-input-wrapper" v-if="isFrontEndConfigEditing">
        
          <nut-input
            class="input"
            v-model="concurrencyInput"
            :disabled="!isFrontEndConfigEditing"
            :placeholder="$t(`myPage.placeholder.concurrency`)"
            type="number"
            input-align="left"
            :left-icon="iconConcurrency"
            right-icon="tips"
            @click-right-icon="concurrencyTips"
          />
          <nut-input
            class="input"
            v-model="concurrencyWaitTimeInput"
            :disabled="!isFrontEndConfigEditing"
            :placeholder="$t(`myPage.placeholder.concurrencyWaitTime`)"
            type="number"
            input-align="left"
            :left-icon="iconTimeout"
            right-icon="tips"
            @click-right-icon="concurrencyWaitTimeTips"
          />
          <nut-input
            class="input"
            v-model="apiCheckTimeoutInput"
            :disabled="!isFrontEndConfigEditing"
            :placeholder="$t(`myPage.placeholder.apiCheckTimeout`)"
            type="number"
            input-align="left"
            :left-icon="iconTimeout"
            right-icon="tips"
            @click-right-icon="apiCheckTimeoutTips"
          />
          <nut-input
            class="input"
            v-model="apiRequestTimeoutInput"
            :disabled="!isFrontEndConfigEditing"
            :placeholder="$t(`myPage.placeholder.apiRequestTimeout`)"
            type="number"
            input-align="left"
            :left-icon="iconTimeout"
            right-icon="tips"
            @click-right-icon="apiRequestTimeoutTips"
          />
        
        </div>
      </div>

      <div class="config-card">
        <div class="title-wrapper" role="button" tabindex="0" :aria-expanded="templatesExpanded" @click="toggleTemplates" @keydown.enter.prevent="toggleTemplates" @keydown.space.prevent="toggleTemplates">
          <h1>{{ $t('myPage.templates.title') }}</h1>
          <div class="config-btn-wrapper">
            <nut-icon
              class="right-icon template-chevron"
              :class="{ 'is-expanded': templatesExpanded }"
              name="right"
            ></nut-icon>
          </div>
        </div>
        <div class="template-section" v-if="templatesExpanded">
          <div class="template-actions">
            <input
              ref="templateFileInput"
              type="file"
              accept="application/json,.json,.yaml,.yml,text/yaml"
              class="sr-only-input"
              @change="importTemplateFromFile"
            />
            <nut-button plain size="small" :disabled="templateImporting" @click="selectTemplateFile">
              <font-awesome-icon icon="fa-solid fa-file-import" aria-hidden="true" />
              {{ $t('myPage.templates.importFile') }}
            </nut-button>
            <nut-button plain size="small" :disabled="templateImporting" @click="openTemplateCreate">
              <font-awesome-icon icon="fa-solid fa-plus" aria-hidden="true" />
              {{ $t('myPage.templates.create') }}
            </nut-button>
          </div>
          <div class="template-list">
            <div v-for="tpl in templates" :key="tpl.name" class="template-item">
              <div class="template-text">
                <span class="template-title">{{ tpl.displayName || tpl.name }}</span>
                <span class="template-meta">
                  {{ tpl.readonly ? $t('myPage.templates.builtIn') : $t('myPage.templates.custom') }}
                  · {{ getTargetLabel(tpl.target || 'mihomo') }}
                </span>
              </div>
              <div v-if="!tpl.readonly" class="template-item-actions">
                <nut-button plain size="mini" @click="openTemplateEdit(tpl)">
                  {{ $t('myPage.btn.edit') }}
                </nut-button>
                <nut-button plain size="mini" type="danger" @click="deleteCustomTemplate(tpl)">
                  {{ $t('toolsPage.delete') }}
                </nut-button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <nut-popup
        v-model:visible="templateEditorVisible"
        position="bottom"
        round
        closeable
        :style="{ height: '88%' }"
        class="template-editor-popup"
      >
        <div class="template-editor">
          <h2 class="template-editor-title">
            {{ templateEditingId ? $t('myPage.templates.editTitle') : $t('myPage.templates.importTitle') }}
          </h2>
          <nut-input
            v-model.trim="templateForm.id"
            :placeholder="$t('myPage.templates.idPlaceholder')"
            :disabled="Boolean(templateEditingId)"
          />
          <nut-input
            v-model.trim="templateForm.name"
            :placeholder="$t('myPage.templates.namePlaceholder')"
          />
          <div class="template-target-row">
            <span>{{ $t('myPage.templates.target') }}</span>
            <select v-model="templateForm.target" class="template-target-select">
              <option value="mihomo">Mihomo</option>
              <option value="stash">Stash</option>
            </select>
          </div>
          <div class="template-content-editor">
            <CmView v-if="templateEditorVisible" :isReadOnly="false" id="TemplateEditor" />
          </div>
          <nut-button
            type="primary"
            block
            :loading="templateImporting"
            :disabled="templateImporting"
            @click="saveTemplate"
          >
            {{ $t('myPage.templates.save') }}
          </nut-button>
        </div>
      </nut-popup>
      <nut-cell-group v-if="shareBtnVisible">
        <nut-cell
          :title="$t(`moreSettingPage.shareManageTitle`)"
          class="right-icon"
          @click.stop="onClickShareManage" role="button" tabindex="0"
          is-link
        ></nut-cell>
        <nut-cell
          v-if="archiveVisible"
          :title="$t(`moreSettingPage.archiveTitle`)"
          class="right-icon"
          @click.stop="onClickArchive" role="button" tabindex="0"
          is-link
        ></nut-cell>
      </nut-cell-group>
      <nut-cell-group v-else-if="archiveVisible">
        <nut-cell
          :title="$t(`moreSettingPage.archiveTitle`)"
          class="right-icon"
          @click.stop="onClickArchive" role="button" tabindex="0"
          is-link
        ></nut-cell>
      </nut-cell-group>
      <nut-cell-group>
        <nut-cell
          :title="$t(`apiSettingPage.apiSettingTitle`)"
          class="right-icon"
          @click.stop="onClickAPISetting" role="button" tabindex="0"
          is-link
        ></nut-cell>
        <nut-cell
          :title="$t(`moreSettingPage.moreSettingTitle`)"
          class="right-icon"
          @click.stop="onClickMore" role="button" tabindex="0"
          is-link
        ></nut-cell>

        <nut-cell
          :title="$t(`navBar.pagesTitle.aboutUs`)"
          class="right-icon"
          @click.stop="onClickAbout" role="button" tabindex="0"
          is-link
        ></nut-cell>
      </nut-cell-group>
    </div>

    <div class="env-block">
      <img v-if="icon" :src="displayBackendIcon" alt="" class="auto-reverse" />
      <a
        v-if="env.hasNewVersion"
        target="_blank"
        href="https://github.com/sub-store-org/Sub-Store-Front-End/releases"
      >
        <nut-badge value="NEW">{{ $t(`aboutUsPage.projectInfo.fe`) }} v{{ env.frontendVersion || env.version }}</nut-badge>
      </a>
      <p v-else>{{ $t(`aboutUsPage.projectInfo.fe`) }} v{{ env.frontendVersion || env.version }}</p>
      <p>{{ env.meta?.node?.env?.SUB_STORE_BACKEND_CUSTOM_NAME || env.backend }}</p>
    </div>

  </div>
</template>

<script lang="ts" setup>
import { useSettingsApi } from "@/api/settings";
import avatar from "@/assets/icons/avatar.svg?url";
import iconProxy from "@/assets/icons/proxy.svg";
import iconUA from "@/assets/icons/user-agent.svg";
import iconMax from "@/assets/icons/max.svg";
import iconHeadersCacheTtl from "@/assets/icons/headersCacheTtl.svg";
import iconLogsMaxCount from "@/assets/icons/logsMaxCount.svg";
import iconResourceCacheTtl from "@/assets/icons/resourceCacheTtl.svg";
import iconScriptCacheTtl from "@/assets/icons/scriptCacheTtl.svg";
import iconTimeout from "@/assets/icons/timeout.svg";
import iconConcurrency from "@/assets/icons/concurrency.svg";
import { useAppNotifyStore } from "@/store/appNotify";
import { useGlobalStore } from "@/store/global";
import { useSettingsStore } from "@/store/settings";
import { downloadBlobResponse } from "@/utils/download";
import { createGithubProxyUrlRewriter } from "@/utils/githubProxy";
import { initStores } from "@/utils/initApp";
import { storeToRefs } from "pinia";
import { computed, defineAsyncComponent, onDeactivated, reactive, ref, watch, watchEffect } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { useBackend } from "@/hooks/useBackend";
import { useSubsApi } from "@/api/subs";
import { useCodeStore } from "@/store/codeStore";
import { getTargetLabel } from "@/constants/subscriptionTargets";

import { useHostAPI } from '@/hooks/useHostAPI';
import LanguageSwitcherButton from "@/components/LanguageSwitcherButton.vue";
import LazyAvatar from "@/components/LazyAvatar.vue";
import { Dialog } from '@nutui/nutui';

// Named for the AppLayout KeepAlive include list.
defineOptions({ name: "My" });

const CmView = defineAsyncComponent(() => import("@/views/editCode/cmView.vue"));

const { t } = useI18n();

// const route = useRoute();
const router = useRouter();
const { showNotify } = useAppNotifyStore();
const { currentUrl: host } = useHostAPI();
const settingsStore = useSettingsStore();
const { githubUser, defaultUserAgent, defaultFlowUserAgent, defaultProxy, defaultTimeout, backendRequestConcurrency, backendRequestConcurrencyWaitTime, cacheThreshold, resourceCacheTtl, headersCacheTtl, scriptCacheTtl, logsMaxCount, githubProxy, githubApiTimeout, githubProxyRegex } =
  storeToRefs(settingsStore);

const avatarLoadFailed = ref(false);
const avatarRenderNonce = ref(0);

const fallbackGithubAvatarUrl = computed(() => {
  const normalizedGithubUser = githubUser.value?.trim();

  if (!normalizedGithubUser) {
    return "";
  }

  return `https://github.com/${encodeURIComponent(normalizedGithubUser)}.png`;
});

const remoteAvatarUrl = computed(() => {
  if (!githubUser.value?.trim() || avatarLoadFailed.value) {
    return "";
  }

  return fallbackGithubAvatarUrl.value;
});

const displayAvatarIcon = computed(() => {
  return remoteAvatarUrl.value ? "" : avatar;
});

const isAvatarFallback = computed(() => {
  return !remoteAvatarUrl.value;
});

const avatarDisplayKey = computed(() => {
  return `${remoteAvatarUrl.value || "fallback"}:${avatarRenderNonce.value}`;
});

const resetAvatarState = (forceRerender = false) => {
  avatarLoadFailed.value = false;

  if (forceRerender) {
    avatarRenderNonce.value += 1;
  }
};

const handleAvatarError = () => {
  if (!remoteAvatarUrl.value) {
    return;
  }

  avatarLoadFailed.value = true;
  avatarRenderNonce.value += 1;
};

watch([githubUser], () => {
  resetAvatarState(true);
});

const { icon, env } = useBackend();
const githubUrlRewriter = computed(() => {
  return createGithubProxyUrlRewriter(githubProxy.value, githubProxyRegex.value);
});
const displayBackendIcon = computed(() => {
  return githubUrlRewriter.value(
    env.value?.meta?.node?.env?.SUB_STORE_BACKEND_CUSTOM_ICON || icon.value,
  ) || icon.value;
});

const templates = ref<any[]>([]);
const templatesExpanded = ref(false);
const templatesLoaded = ref(false);
const templateImporting = ref(false);
const templateEditorVisible = ref(false);

// Kept alive across tab switches: close the template editor popup
// when leaving, as unmounting used to (its content stays in cmStore).
onDeactivated(() => {
  templateEditorVisible.value = false;
});
const templateEditingId = ref("");
const templateFileInput = ref<HTMLInputElement | null>(null);
const templateForm = reactive({ id: "", name: "", target: "mihomo" });
const subsApi = useSubsApi();
const cmStore = useCodeStore();
const TEMPLATE_EDITOR_ID = "TemplateEditor";

const fetchTemplates = async () => {
  const res: any = await subsApi.getTemplates();
  const data = res?.data?.data;
  if (Array.isArray(data)) templates.value = data;
  templatesLoaded.value = true;
};

const toggleTemplates = () => {
  templatesExpanded.value = !templatesExpanded.value;
  if (templatesExpanded.value && !templatesLoaded.value) {
    fetchTemplates().catch(() => {});
  }
};

const selectTemplateFile = () => {
  templateFileInput.value?.click();
};

const openTemplateCreate = () => {
  templateEditingId.value = "";
  templateForm.id = "";
  templateForm.name = "";
  templateForm.target = "mihomo";
  cmStore.setEditCode(TEMPLATE_EDITOR_ID, "");
  templateEditorVisible.value = true;
};

const openTemplateEdit = async (tpl: any) => {
  // The template list omits config; fetch the detail before editing.
  let detail = tpl;
  if (tpl.configOmitted === true) {
    try {
      const res: any = await subsApi.getTemplate(tpl.name);
      if (res?.data?.data) detail = res.data.data;
    } catch {
      // Fall through with the summary; saving stays blocked by the
      // empty-content validation instead of overwriting the config.
    }
  }
  templateEditingId.value = detail.name;
  templateForm.id = detail.name;
  templateForm.name = detail.displayName || detail.name;
  templateForm.target = detail.target || "mihomo";
  cmStore.setEditCode(TEMPLATE_EDITOR_ID, JSON.stringify(detail.config || {}, null, 2));
  templateEditorVisible.value = true;
};

const importTemplateFromFile = async (event: Event) => {
  const target = event.target as HTMLInputElement;
  const file = target.files?.[0];
  target.value = "";
  if (!file) return;
  templateEditingId.value = "";
  templateForm.id = file.name.replace(/\.(json|ya?ml)$/i, "").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  templateForm.name = file.name.replace(/\.(json|ya?ml)$/i, "");
  templateForm.target = "mihomo";
  cmStore.setEditCode(TEMPLATE_EDITOR_ID, await file.text());
  templateEditorVisible.value = true;
};

const saveTemplate = async () => {
  if (templateImporting.value) return;
  const content = String(cmStore.EditCode[TEMPLATE_EDITOR_ID] || "");
  if (!templateForm.id || !content.trim()) {
    showNotify({ type: "danger", title: t("myPage.templates.validationRequired") });
    return;
  }
  templateImporting.value = true;
  try {
    const payload = {
      id: templateForm.id,
      name: templateForm.name || templateForm.id,
      target: templateForm.target,
      content,
    };
    const res: any = templateEditingId.value
      ? await subsApi.updateTemplate(templateEditingId.value, payload)
      : await subsApi.createTemplate(payload);
    if (res?.data?.status !== "success") throw new Error("import failed");
    await fetchTemplates();
    templateEditorVisible.value = false;
    templateEditingId.value = "";
    showNotify({ type: "success", title: t("myPage.templates.saveSucceed") });
  } catch (error) {
    showNotify({
      type: "danger",
      title: t("myPage.templates.saveFailed", {
        e: error instanceof Error ? error.message : String(error),
      }),
    });
  } finally {
    templateImporting.value = false;
  }
};

const deleteCustomTemplate = (tpl: any) => {
  Dialog({
    title: t("myPage.templates.deleteTitle"),
    content: t("myPage.templates.deleteContent", { name: tpl.displayName || tpl.name }),
    popClass: "auto-dialog",
    okText: t("toolsPage.delete"),
    cancelText: t("myPage.btn.cancel"),
    closeOnClickOverlay: true,
    onOk: async () => {
      const res: any = await subsApi.deleteTemplate(tpl.name);
      if (res?.data?.status === "success") {
        await fetchTemplates();
        showNotify({ type: "success", title: t("myPage.templates.deleteSucceed") });
      }
    },
  });
};

const shareBtnVisible = computed(() => {
  return env.value?.feature?.share;
});
const archiveVisible = computed(() => {
  return env.value?.feature?.archive;
});
const onClickShareManage = () => {
  router.push(`/shares`);
};
const onClickArchive = () => {
  router.push(`/archives`);
};
const onClickAPISetting = () => {
  router.push(`/settings/api`);
};
const onClickMore = () => {
  router.push(`/settings/more`);
};
const onClickAbout = () => {
  router.push(`/aboutUs`);
};


const githubApiTimeoutInput = ref("");
const uaInput = ref("");
const flowUaInput = ref("");
const proxyInput = ref("");
const timeoutInput = ref("");
const backendRequestConcurrencyInput = ref("");
const backendRequestConcurrencyWaitTimeInput = ref("");
const cacheThresholdInput = ref("");
const resourceCacheTtlInput = ref("");
const headersCacheTtlInput = ref("");
const scriptCacheTtlInput = ref("");
const logsMaxCountInput = ref("");
const concurrencyInput = ref("");
const concurrencyWaitTimeInput = ref("");
const apiCheckTimeoutInput = ref("");
const apiRequestTimeoutInput = ref("");
const isRequestConfigEditing = ref(false);
const isCacheConfigEditing = ref(false);
const isFrontEndConfigEditing = ref(false);
const isEditLoading = ref(false);
const isInit = ref(false);
const fileInput = ref(null);

const createSettingsPayload = (type: string): SettingsPostData => {
  if (type === "request") {
    return {
      defaultUserAgent: uaInput.value,
      defaultFlowUserAgent: flowUaInput.value,
      defaultProxy: proxyInput.value,
      defaultTimeout: timeoutInput.value,
      githubApiTimeout: githubApiTimeoutInput.value,
      backendRequestConcurrency: backendRequestConcurrencyInput.value,
      backendRequestConcurrencyWaitTime: backendRequestConcurrencyWaitTimeInput.value,
    };
  }

  if (type === "cache") {
    return {
      cacheThreshold: cacheThresholdInput.value,
      resourceCacheTtl: resourceCacheTtlInput.value,
      headersCacheTtl: headersCacheTtlInput.value,
      scriptCacheTtl: scriptCacheTtlInput.value,
      logsMaxCount: logsMaxCountInput.value,
    };
  }

  return {};
};

const toggleEditMode = async (type) => {
  isEditLoading.value = true;
  try {
    if ((type === 'request' && isRequestConfigEditing.value) || (type === 'cache' && isCacheConfigEditing.value)) {
      const saveSucceeded = await settingsStore.changeSettings(createSettingsPayload(type));

      if (saveSucceeded) {
        setDisplayInfo();
      }
    } else {
      githubApiTimeoutInput.value = githubApiTimeout.value || "";
      uaInput.value = defaultUserAgent.value;
      flowUaInput.value = defaultFlowUserAgent.value || "";
      proxyInput.value = defaultProxy.value;
      timeoutInput.value = defaultTimeout.value;
      backendRequestConcurrencyInput.value = backendRequestConcurrency.value || "";
      backendRequestConcurrencyWaitTimeInput.value = backendRequestConcurrencyWaitTime.value || "";
      cacheThresholdInput.value = cacheThreshold.value;
      resourceCacheTtlInput.value = resourceCacheTtl.value;
      headersCacheTtlInput.value = headersCacheTtl.value;
      scriptCacheTtlInput.value = scriptCacheTtl.value;
      logsMaxCountInput.value = logsMaxCount.value;
    }
    if (type === 'frontEnd' && isFrontEndConfigEditing.value) {
      const apiCheckTimeout = Number(apiCheckTimeoutInput.value);
      if (!isNaN(apiCheckTimeout)) {
        if (apiCheckTimeout > 0) {
          console.log(`设置超时 ${apiCheckTimeout}`)
          localStorage.setItem('timeout', apiCheckTimeout.toString());
        } else {
          console.log(`清除超时设置`)
          localStorage.removeItem('timeout');
        }
      }else {
        console.log(`清除超时设置`)
        localStorage.removeItem('timeout');
      }
      const apiRequestTimeout = Number(apiRequestTimeoutInput.value);
      if (!isNaN(apiRequestTimeout)) {
        if (apiRequestTimeout > 0) {
          console.log(`设置前端请求超时 ${apiRequestTimeout}`)
          localStorage.setItem('apiRequestTimeout', apiRequestTimeout.toString());
        } else {
          console.log(`清除前端请求超时设置`)
          localStorage.removeItem('apiRequestTimeout');
        }
      } else {
        console.log(`清除前端请求超时设置`)
        localStorage.removeItem('apiRequestTimeout');
      }
      const concurrency = parseInt(concurrencyInput.value, 10);
      if (!isNaN(concurrency)) {
        if (concurrency >= 1) {
          console.log(`设置并发数 ${concurrency}`)
          localStorage.setItem('concurrency', concurrency.toString());
        } else {
          console.log(`清除并发数设置`)
          localStorage.removeItem('concurrency');
        }
      } else {
        console.log(`清除并发数设置`)
        localStorage.removeItem('concurrency');
      }
      const concurrencyWaitTime = parseInt(concurrencyWaitTimeInput.value, 10);
      if (!isNaN(concurrencyWaitTime)) {
        if (concurrencyWaitTime > 0) {
          console.log(`设置并发等待时间 ${concurrencyWaitTime}`)
          localStorage.setItem('concurrencyWaitTime', concurrencyWaitTime.toString());
        } else {
          console.log(`清除并发等待时间设置`)
          localStorage.removeItem('concurrencyWaitTime');
        }
      } else {
        console.log(`清除并发等待时间设置`)
        localStorage.removeItem('concurrencyWaitTime');
      }
      setTimeout(() => {
        window.location.reload();
      }, 100);
    } else {
      const storedTimeout = localStorage.getItem('timeout');
      if (storedTimeout) {
        apiCheckTimeoutInput.value = storedTimeout;
      } else {
        apiCheckTimeoutInput.value = '';
      }
      const storedApiRequestTimeout = localStorage.getItem('apiRequestTimeout');
      if (storedApiRequestTimeout) {
        apiRequestTimeoutInput.value = storedApiRequestTimeout;
      } else {
        apiRequestTimeoutInput.value = '';
      }
      const storedConcurrency = localStorage.getItem('concurrency');
      if (storedConcurrency) {
        concurrencyInput.value = storedConcurrency;
      } else {
        concurrencyInput.value = '';
      }
      const storedConcurrencyWaitTime = localStorage.getItem('concurrencyWaitTime');
      if (storedConcurrencyWaitTime) {
        concurrencyWaitTimeInput.value = storedConcurrencyWaitTime;
      } else {
        concurrencyWaitTimeInput.value = '';
      }
    }
    if (type === 'cache' && !isCacheConfigEditing.value) {
      isCacheConfigEditing.value = !isCacheConfigEditing.value;
    } else if (type === 'request' && !isRequestConfigEditing.value) {
      isRequestConfigEditing.value = !isRequestConfigEditing.value;
    } else if (type === 'frontEnd' && !isFrontEndConfigEditing.value) {
      isFrontEndConfigEditing.value = !isFrontEndConfigEditing.value;
    }
  } catch (e) {
    showNotify({
      title: t('extra.updateConfigFailed'),
      type: "danger",
    });
    console.error(e);
  } finally {
    isEditLoading.value = false;
  }
};

const exitEditMode = (type) => {
  setDisplayInfo();
  if (type === 'cache') {
    isCacheConfigEditing.value = false;
  } else if (type === 'request') {
    isRequestConfigEditing.value = false;
  } else {
    isFrontEndConfigEditing.value = false;
  }
  isEditLoading.value = false;
};
const setDisplayInfo = () => {
  githubApiTimeoutInput.value = githubApiTimeout.value || "";
  uaInput.value = defaultUserAgent.value || "";
  flowUaInput.value = defaultFlowUserAgent.value || "";
  proxyInput.value = defaultProxy.value || "";
  timeoutInput.value = defaultTimeout.value || "";
  backendRequestConcurrencyInput.value = backendRequestConcurrency.value || "";
  backendRequestConcurrencyWaitTimeInput.value = backendRequestConcurrencyWaitTime.value || "";
  cacheThresholdInput.value = cacheThreshold.value || "";
  resourceCacheTtlInput.value = resourceCacheTtl.value || "";
  headersCacheTtlInput.value = headersCacheTtl.value || "";
  scriptCacheTtlInput.value = scriptCacheTtl.value || "";
  logsMaxCountInput.value = logsMaxCount.value ?? "";
};

// 手动备份/恢复
const restoreIsLoading = ref(false);
const backupIsLoading = ref(false);
const downloadBackup = async () => {
  backupIsLoading.value = true;
  try {
    const res = await useSettingsApi().downloadBackup();
    downloadBlobResponse(res, 'sub-store_data.json');
    showNotify({
      type: "success",
      title: t(`myPage.notify.download.succeed`),
    });
  } catch (e) {
    showNotify({
      type: "danger",
      title: t(`myPage.notify.download.failed`),
    });
    console.error(e);
  } finally {
    backupIsLoading.value = false;
  }
};
const fileChange = async (event) => {
  const file = event.target.files[0];
  if(!file) return
  try {
    restoreIsLoading.value = true;
    const reader = new FileReader();
    reader.readAsText(file);
    reader.onload = async () => {
      
      const res = await useSettingsApi().restoreSettings({ content: String(reader.result) });
      if (res?.data?.status === "success") {
        await initStores(false, true, true);
        showNotify({
          type: "success",
          title: t(`myPage.notify.restore.succeed`),
        });

        if ("serviceWorker" in navigator) {
          const registrations = await navigator.serviceWorker.getRegistrations();
          for (let registration of registrations) {
            await registration.unregister();
          }
        }
        if ("caches" in window) {
          const cacheNames = await caches.keys();
          for (let cacheName of cacheNames) {
            await caches.delete(cacheName);
          }
        }
        
        setTimeout(() => {
          window.location.reload();
        }, 1000);
      } else {
        throw new Error('restore failed')
      }
    }

    reader.onerror = e => {
      throw e
    }
    
  } catch (e) {
    showNotify({
      type: "danger",
      title: t(`myPage.notify.restore.failed`),
    });
    console.error(e);
  } finally {
    restoreIsLoading.value = false;
  }
};
const upload = async() => {
  try {
    fileInput.value.click()
  } catch (e) {
    console.error(e);
  }
}

const githubApiTimeoutTips = () => {
  Dialog({
      title: t('extra.githubTimeoutTitle'),
      content: t('extra.githubTimeoutContent'),
      popClass: 'auto-dialog',
      textAlign: 'left',
      okText: 'OK',
      noCancelBtn: true,
      closeOnPopstate: true,
      lockScroll: false,
    });
};
const proxyTips = () => {
  Dialog({
      title: t('extra.proxyHelpTitleDownload'),
      content: t('extra.proxyHelpContent', { priority: t('extra.proxyPrioritySub') }),
      popClass: 'auto-dialog',
      textAlign: 'left',
      okText: 'OK',
      noCancelBtn: true,
      closeOnPopstate: true,
      lockScroll: false,
    });
};
const uaTips = () => {
  Dialog({
      title: t('extra.defaultUaTitle'),
      content: t('extra.defaultUaContent'),
      popClass: 'auto-dialog',
      okText: 'OK',
      noCancelBtn: true,
      closeOnPopstate: true,
      lockScroll: false,
    });
};
const flowUaTips = () => {
  Dialog({
      title: t('extra.flowUaTitle'),
      content: t('extra.flowUaContent'),
      popClass: 'auto-dialog',
      okText: 'OK',
      noCancelBtn: true,
      closeOnPopstate: true,
      lockScroll: false,
    });
};
const timeoutTips = () => {
  Dialog({
      title: t('extra.try3000Title'),
      content: t('extra.try3000Content'),
      popClass: 'auto-dialog',
      okText: 'OK',
      noCancelBtn: true,
      closeOnPopstate: true,
      lockScroll: false,
    });
};
const backendRequestConcurrencyTips = () => {
  Dialog({
      title: t('extra.backendConcurrencyTitle'),
      content: t('extra.backendConcurrencyContent'),
      popClass: 'auto-dialog',
      textAlign: 'left',
      okText: 'OK',
      noCancelBtn: true,
      closeOnPopstate: true,
      lockScroll: false,
    });
};
const backendRequestConcurrencyWaitTimeTips = () => {
  Dialog({
      title: t('extra.backendConcurrencyWaitTitle'),
      content: t('extra.backendConcurrencyWaitContent'),
      popClass: 'auto-dialog',
      textAlign: 'left',
      okText: 'OK',
      noCancelBtn: true,
      closeOnPopstate: true,
      lockScroll: false,
    });
};
const cacheThresholdTips = () => {
  Dialog({
      title: t('extra.try1024Title'),
      content: t('extra.try1024Content'),
      popClass: 'auto-dialog',
      okText: 'OK',
      noCancelBtn: true,
      closeOnPopstate: true,
      lockScroll: false,
    });
};
const resourceCacheTtlTips = () => {
  Dialog({
      title: t('extra.resourceCacheTitle'),
      content: t('extra.resourceCacheContent'),
      popClass: 'auto-dialog',
      okText: 'OK',
      noCancelBtn: true,
      closeOnPopstate: true,
      lockScroll: false,
    });
};
const headersCacheTtlTips = () => {
  Dialog({
      title: t('extra.responseHeaderCacheTitle'),
      content: t('extra.responseHeaderCacheContent'),
      popClass: 'auto-dialog',
      okText: 'OK',
      noCancelBtn: true,
      closeOnPopstate: true,
      lockScroll: false,
    });
};
const scriptCacheTtlTips = () => {
  Dialog({
      title: t('extra.scriptCacheTitle'),
      content: t('extra.scriptCacheContent'),
      popClass: 'auto-dialog',
      okText: 'OK',
      noCancelBtn: true,
      closeOnPopstate: true,
      lockScroll: false,
    });
};
const logsMaxCountTips = () => {
  Dialog({
      title: t('extra.maxLogsTitle'),
      content: t('extra.maxLogsContent'),
      popClass: 'auto-dialog',
      okText: 'OK',
      noCancelBtn: true,
      closeOnPopstate: true,
      lockScroll: false,
    });
};
const concurrencyTips = () => {
  Dialog({
      title: t('extra.concurrencyTitle'),
      content: t('extra.concurrencyContent'),
      popClass: 'auto-dialog',
      okText: 'OK',
      noCancelBtn: true,
      closeOnPopstate: true,
      lockScroll: false,
    });
};
const concurrencyWaitTimeTips = () => {
  Dialog({
      title: t('extra.concurrencyWaitTitle'),
      content: t('extra.concurrencyWaitContent'),
      popClass: 'auto-dialog',
      okText: 'OK',
      noCancelBtn: true,
      closeOnPopstate: true,
      lockScroll: false,
    });
};
const apiCheckTimeoutTips = () => {
  Dialog({
      title: t('extra.apiCheckTimeoutTitle'),
      content: t('extra.apiCheckTimeoutContent'),
      popClass: 'auto-dialog',
      okText: 'OK',
      noCancelBtn: true,
      closeOnPopstate: true,
      lockScroll: false,
    });
};
const apiRequestTimeoutTips = () => {
  Dialog({
      title: t('extra.frontendTimeoutTitle'),
      content: t('extra.frontendTimeoutContent'),
      popClass: 'auto-dialog',
      okText: 'OK',
      noCancelBtn: true,
      closeOnPopstate: true,
      lockScroll: false,
    });
};
// store 刷新数据完成后 复制内容给 input 绑定
const { isLoading: storeIsLoading, env: backendEnv } = storeToRefs(useGlobalStore());
watchEffect(() => {
  if (!storeIsLoading.value && !isInit.value) {
    setDisplayInfo();
    isInit.value = true;
  }
});
</script>

<style lang="scss" scoped>
.my-page-wrapper {
  min-height: 100%;
  padding: var(--safe-area-side);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  align-items: center;

  .profile-block {
    width: 100%;

    .radio-wrapper {
      display: flex;
      align-items: center;
      

      .tag {
        font-size: 12px;
        color: var(--second-text-color);
        margin: 0px 5px;
        padding: 7.5px 2.5px 4px;
        cursor: pointer;
        -webkit-user-select: none;
        user-select: none;
        flex-shrink: 0;
      }
      .current {
        border-bottom: 1px solid var(--primary-color);
        color: var(--primary-color);
      }
      .storage-language-switch {
        margin-left: auto;
        flex-shrink: 0;
      }

    }

    .config-card {
      margin-top: 10px;
      width: 100%;
      padding: 6px 12px 6px 6px;
      border-radius: var(--item-card-radios);
      color: var(--second-text-color);
      background: var(--card-color);

      .title-wrapper {
        cursor: pointer;
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 0 0 0 10px;
      }

      h1 {
        font-size: 14px;
        padding: 8px 0 2px 0;
        margin-bottom: 8px;
      }

      .config-input-wrapper {
        .input.nut-input-disabled {
          :deep(input):disabled {
            -webkit-text-fill-color: var(--lowest-text-color);
          }
        }

        .input {
          background: transparent;
          padding: 12px;
          color: var(--second-text-color);

          :deep(img) {
            width: 16px;
            height: 16px;
            margin-right: 6px;
            opacity: 0.2;
            filter: brightness(var(--img-brightness));
          }
          &.input-small-left-icon {
            :deep(img) {
              width: 14px;
              height: 14px;
            }
          }
          :deep(.nut-icon-tips:before) {
            cursor: pointer;
          }
          .input-action-icons {
            display: inline-flex;
            align-items: center;
            gap: 8px;

            :deep(.age-key-helper) {
              justify-content: center;
            }
          }
          .input-action-icon {
            display: inline-flex;
            width: 22px;
            height: 22px;
            align-items: center;
            justify-content: center;
            padding: 0;
            border: 0;
            background: transparent;
            color: var(--second-text-color);
            cursor: pointer;

            &:hover {
              opacity: 1;
            }

            :deep(.nut-icon) {
              color: inherit;
            }

            :deep(.nut-icon-tips:before) {
              cursor: pointer;
            }
          }

          &.picker-input {
            cursor: pointer;

            :deep(.nut-input__text),
            :deep(input),
            :deep(img),
            :deep(.nut-icon) {
              cursor: pointer;
            }
          }

          &:not(:first-child) {
            margin-top: 8px;
          }
        }
      }

      .config-btn-wrapper {
        display: flex;
        justify-content: flex-end;

        .cancel-btn {
          background: transparent;
        }

        .save-btn {
          margin-left: 8px;
        }
      }
    }

    .info {
      width: 100%;
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 12px 0 0 0;
      margin-bottom: 20px;

      .avatar-wrapper {
        display: flex;
        align-items: center;
        max-width: 64%;

        :deep(.nut-avatar) {
          background: var(--card-color);
        }

        .avatar-fallback {
          :deep(img),
          :deep(.nut-icon__img) {
            width: 72%;
            height: 72%;
            object-fit: contain;
          }
        }

        .name {
          margin-left: 12px;
          font-size: 18px;
          font-weight: bold;
          max-width: 64%;
          display: flex;
          flex-direction: column;

          p.title {
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            color: var(--primary-text-color);
          }

          .des {
            margin-top: 6px;
            font-size: 12px;
            font-weight: normal;
            display: flex;
            flex-direction: column;
            color: var(--comment-text-color);
          }
        }

      }

      .actions {
        margin-left: 12px;
        display: flex;
        flex-direction: column;

        svg {
          margin-right: 4px;
        }

        .upload-btn,
        .download-btn {
          padding: 0 10px;
          width: 116px;
        }

        .upload-btn {
          background: transparent;
        }

        .download-btn {
          margin-top: 12px;
        }
      }
    }

    .right-icon {
      // color: var(--comment-text-color);
      box-shadow: none;
      font-weight: bold;
    }
  }

  .env-block {
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    font-size: 12px;
    color: var(--lowest-text-color);

    img {
      opacity: 0.4;
      width: 54px;
      height: 54px;
    }
  }
}

.nut-icon {
  color: var(--lowest-text-color);
}

.download-token-dialog-content {
  display: flex;
  flex-direction: column;
  gap: 12px;

  .download-token-dialog-checkbox {
    display: flex;
    align-items: center;
    align-self: center;
    gap: 6px;
    font-size: 13px;
    white-space: nowrap;
    cursor: pointer;

    input {
      width: 14px;
      height: 14px;
      margin: 0;
      accent-color: var(--primary-color);
    }
  }
}

.template-chevron {
  transition: transform 0.2s ease;

  &.is-expanded {
    transform: rotate(90deg);
  }
}

.sr-only-input {
  display: none;
}

.template-section {
  padding: 4px 10px 12px;
}

.template-actions {
  display: flex;
  gap: 8px;
  margin-bottom: 8px;

  .nut-button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
}

.template-list {
  display: flex;
  flex-direction: column;
}

.template-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  border-top: 1px solid var(--divider-color);

  &:first-child {
    border-top: 0;
  }
}

.template-text {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  text-align: left;
}

.template-title {
  color: var(--primary-text-color);
  font-size: 14px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.template-meta {
  color: var(--comment-text-color);
  font-size: 12px;
}

.template-item-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.template-editor {
  height: 100%;
  box-sizing: border-box;
  padding: 20px 16px calc(16px + env(safe-area-inset-bottom));
  display: flex;
  flex-direction: column;
  gap: 12px;
  text-align: left;
}

.template-editor-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--primary-text-color);
}

.template-target-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  color: var(--second-text-color);
  font-size: 14px;
}

.template-target-select {
  min-height: 36px;
  padding: 0 10px;
  border: 1px solid var(--divider-color);
  border-radius: 8px;
  background: var(--background-color);
  color: var(--primary-text-color);
  font-size: 14px;
}

.template-content-editor {
  flex: 1;
  min-height: 0;
  overflow: auto;
  border: 1px solid var(--divider-color);
  border-radius: 8px;
}
</style>
