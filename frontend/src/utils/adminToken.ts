import { ref } from 'vue';
import {
  getCurrentBackend,
  isSameOriginBackendUrl,
  normalizeHostApiUrl,
} from '@/utils/hostApi';
import { clearListCache } from '@/utils/listCache';

// Admin tokens are stored per backend. The same-origin default backend
// keeps the original key, so existing stored tokens keep working; a named
// remote backend gets its own slot keyed by its URL (renaming a backend
// keeps its token, deleting it removes the slot).
export const ADMIN_TOKEN_STORAGE_KEY = 'substore_admin_token';

export const adminTokenStorageKeyForUrl = (url: string): string => {
  if (isSameOriginBackendUrl(url)) return ADMIN_TOKEN_STORAGE_KEY;
  return `${ADMIN_TOKEN_STORAGE_KEY}@${normalizeHostApiUrl(url)}`;
};

const currentTokenStorageKey = (): string => {
  const backend = getCurrentBackend();
  return adminTokenStorageKeyForUrl(backend?.url || '');
};

const readStoredAdminToken = () => {
  if (typeof window === 'undefined') return '';
  return localStorage.getItem(currentTokenStorageKey()) || '';
};

// 响应式镜像，便于登出 / 401 清除后让 UI（如 Sub.vue 的 token 输入框）同步
export const adminTokenState = ref(readStoredAdminToken());

// Re-read the mirror after switching backends.
export const refreshAdminTokenState = () => {
  adminTokenState.value = readStoredAdminToken();
};

/**
 * 从 URL 读取管理 token 并写入本地存储，然后把它从地址栏移除。
 * 优先读取 `#token=...`（hash 不会发送到服务器），兼容旧的 `?token=...`。
 * 路由使用 history 模式，hash 不参与路由，只移除 token 参数并保留其它 hash 内容。
 * 写入的是当前选中后端的 token 槽位（配合 ?api= 链接时先切换后端再调用）。
 */
export const syncAdminTokenFromUrl = () => {
  if (typeof window === 'undefined') return;

  const url = new URL(window.location.href);
  let token = '';
  let changed = false;

  const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''));
  if (hashParams.has('token')) {
    token = (hashParams.get('token') || '').trim();
    hashParams.delete('token');
    const nextHash = hashParams.toString();
    url.hash = nextHash ? `#${nextHash}` : '';
    changed = true;
  }

  if (url.searchParams.has('token')) {
    // hash 中的 token 优先
    if (!token) token = (url.searchParams.get('token') || '').trim();
    url.searchParams.delete('token');
    changed = true;
  }

  if (token) setStoredAdminToken(token);
  if (changed) {
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }
};

export const getStoredAdminToken = () => {
  return readStoredAdminToken();
};

// Token stored for a specific backend URL ('' = same-origin default),
// used to probe a backend before switching to it.
export const getStoredAdminTokenForUrl = (url: string) => {
  if (typeof window === 'undefined') return '';
  return localStorage.getItem(adminTokenStorageKeyForUrl(url)) || '';
};

export const setStoredAdminToken = (token: string) => {
  if (typeof window === 'undefined') return;

  const normalized = token.trim();
  if (normalized !== readStoredAdminToken()) {
    // A different token may see a different list; never show the
    // previous token's cached rows.
    clearListCache();
  }
  if (normalized) {
    localStorage.setItem(currentTokenStorageKey(), normalized);
  } else {
    localStorage.removeItem(currentTokenStorageKey());
  }
  adminTokenState.value = normalized;
};

export const clearStoredAdminToken = () => setStoredAdminToken('');

// Drop a deleted backend's token slot. Never touches the default slot.
export const removeStoredAdminTokenForUrl = (url: string) => {
  if (typeof window === 'undefined') return;
  const key = adminTokenStorageKeyForUrl(url);
  if (key === ADMIN_TOKEN_STORAGE_KEY) return;
  localStorage.removeItem(key);
};

// Bumped when the backend rejects the stored token (401); App.vue watches
// this to reopen the token dialog.
export const unauthorizedSignal = ref(0);
export const notifyUnauthorized = () => {
  unauthorizedSignal.value += 1;
};
