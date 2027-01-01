<template>
  <!-- Self-contained overlay modal: nut-popup rendered inline without
       overlay/card on first appearance (only a refresh fixed it), so
       this dialog owns its fixed overlay + centered card and is
       correct on first mount. No dismiss without a token. -->
  <Teleport to="body">
    <div v-if="modelValue" class="token-overlay" @keydown="onKeydown">
      <div ref="cardRef" class="token-card" role="dialog" aria-modal="true" :aria-label="$t('tokenDialog.title')">
        <h2 class="token-title">{{ $t('tokenDialog.title') }}</h2>
        <p class="token-desc">{{ desc }}</p>
        <div class="token-input-wrap">
          <input
            ref="inputRef"
            v-model="token"
            class="token-input"
            type="password"
            :placeholder="$t('tokenDialog.placeholder')"
            :aria-label="$t('tokenDialog.placeholder')"
            autocomplete="off"
            :disabled="validating"
            :aria-invalid="!!error"
            @input="error = ''"
            @keyup.enter="save"
          />
          <button
            v-if="token"
            class="token-clear"
            type="button"
            :aria-label="$t('a11y.clearToken')"
            @click="token = ''"
          >
            ×
          </button>
        </div>
        <p v-if="error" class="token-error" role="alert">{{ error }}</p>
        <button
          class="token-save"
          type="button"
          :disabled="!token.trim() || validating"
          @click="save"
        >
          {{ validating ? $t('tokenDialog.validating') : $t('tokenDialog.save') }}
        </button>
      </div>
    </div>
  </Teleport>
</template>

<script lang="ts" setup>
  import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
  import { useI18n } from 'vue-i18n';
  import { setStoredAdminToken } from '@/utils/adminToken';
  import { getCurrentBackend, getHostAPIUrl } from '@/utils/hostApi';

  const { t } = useI18n();

  const props = defineProps<{ modelValue: boolean }>();
  const emit = defineEmits(['update:modelValue', 'saved']);
  // Name the backend the token is for when a remote one is selected;
  // the token is stored in that backend's own slot. Recomputed each time
  // the dialog opens, since the selected backend lives in localStorage.
  const desc = computed(() => {
    void props.modelValue;
    const backend = getCurrentBackend();
    return backend
      ? t('tokenDialog.backendDesc', { name: backend.name, url: backend.url })
      : t('tokenDialog.desc');
  });
  const token = ref('');
  const error = ref('');
  const validating = ref(false);
  const cardRef = ref<HTMLElement | null>(null);
  const inputRef = ref<HTMLInputElement | null>(null);
  let previouslyFocused: HTMLElement | null = null;

  const focusableElements = () =>
    Array.from(
      cardRef.value?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ) ?? [],
);

  // Focus trap: the dialog cannot be dismissed without a token, so Tab
  // must cycle inside the card instead of reaching the page behind it.
  const onKeydown = (event: KeyboardEvent) => {
    if (event.key !== 'Tab') return;
    const focusable = focusableElements();
    if (!focusable.length) {
      event.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !cardRef.value?.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !cardRef.value?.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  };

  const restoreFocus = () => {
    if (previouslyFocused?.isConnected) previouslyFocused.focus();
    previouslyFocused = null;
  };

  watch(
    () => props.modelValue,
    async v => {
      if (v) {
        token.value = '';
        error.value = '';
        previouslyFocused =
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        await nextTick();
        inputRef.value?.focus();
        // Reopening right after another dialog (logout confirm) closes:
        // that dialog's teardown can steal focus back, leaving the
        // input unfocused and the card at a different height than a
        // fresh no-token open. Refocus once it has settled.
        setTimeout(() => {
          if (props.modelValue && document.activeElement !== inputRef.value) {
            inputRef.value?.focus();
          }
        }, 350);
      } else {
        restoreFocus();
      }
    },
    { immediate: true },
  );

  onBeforeUnmount(restoreFocus);

  // Validate BEFORE storing/closing: closing first flashed skeleton
  // cards, then a 401 reopened an empty dialog over a red banner and
  // the empty state. Bare fetch on purpose: the axios interceptor
  // would clear the stored token and reopen this dialog on 401.
  const save = async () => {
    const value = token.value.trim();
    if (!value || validating.value) return;
    validating.value = true;
    error.value = '';
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      let res: Response;
      try {
        res = await fetch(`${getHostAPIUrl()}/api/utils/env`, {
          headers: { Authorization: `Bearer ${value}` },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (res.status === 401 || res.status === 403) {
        error.value = t('tokenDialog.invalid');
        token.value = '';
        return;
      }
      if (!res.ok) {
        error.value = t('tokenDialog.connectFailed');
        return;
      }
    } catch {
      error.value = t('tokenDialog.connectFailed');
      return;
    } finally {
      validating.value = false;
    }
    setStoredAdminToken(value);
    emit('update:modelValue', false);
    emit('saved');
  };
</script>

<style lang="scss" scoped>
  .token-overlay {
    position: fixed;
    inset: 0;
    z-index: 11000;
    display: flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    padding: calc(16px + env(safe-area-inset-top, 0px))
      calc(16px + env(safe-area-inset-right, 0px))
      calc(16px + env(safe-area-inset-bottom, 0px))
      calc(16px + env(safe-area-inset-left, 0px));
    background: rgba(0, 0, 0, 0.7);
  }
  .token-card {
    box-sizing: border-box;
    width: 86vw;
    max-width: 420px;
    max-height: 100%;
    overflow-y: auto;
    padding: 24px 20px;
    border-radius: 16px;
    background-color: var(--popup-color, #f4f4f4);
    color: var(--primary-text-color, #303133);
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .token-title {
    margin: 0;
    font-size: 17px;
    font-weight: 600;
  }
  .token-desc {
    margin: 0;
    font-size: 13px;
    color: var(--second-text-color, #606266);
    line-height: 1.5;
  }
  .token-input-wrap {
    position: relative;
    display: flex;
    align-items: center;
    background-color: var(--card-color, #fff);
    border-radius: 8px;
  }
  .token-input {
    flex: 1;
    min-width: 0;
    box-sizing: border-box;
    height: 44px;
    padding: 0 36px 0 14px;
    border: none;
    outline: none;
    background: transparent;
    color: inherit;
    // 16px stops iOS focus zoom.
    font-size: 16px;
    &::placeholder {
      color: var(--comment-text-color, #909399);
    }
  }
  .token-clear {
    position: absolute;
    right: 6px;
    width: 28px;
    height: 28px;
    border: none;
    background: transparent;
    color: var(--comment-text-color, #909399);
    font-size: 18px;
    line-height: 1;
    cursor: pointer;
  }
  .token-error {
    margin: 0;
    font-size: 13px;
    color: var(--danger-color, #e5484d);
  }
  .token-save {
    height: 44px;
    border: none;
    border-radius: 999px;
    background: linear-gradient(
      135deg,
      var(--primary-color, #478ef2) 0%,
      var(--primary-color-end, #496af2) 100%
    );
    color: #fff;
    font-size: 15px;
    cursor: pointer;
    &:disabled {
      opacity: 0.45;
      cursor: default;
    }
  }
  .token-input:focus-visible,
  .token-clear:focus-visible,
  .token-save:focus-visible {
    outline: 2px solid var(--primary-color, #478ef2);
    outline-offset: 2px;
  }
</style>
