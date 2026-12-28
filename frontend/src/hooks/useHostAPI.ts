import { ref, watch, computed } from 'vue';
import i18n from '@/locales';
import { useGlobalStore } from '@/store/global';
import { useAppNotifyStore } from '@/store/appNotify';
import axios from 'axios';
import { isValidShareBaseUrl, normalizeShareBaseUrl } from '@/utils/share';
import {
  getHostAPI,
  setHostAPI,
  normalizeHostAPIItem,
} from '@/utils/hostApi';
import {
  getStoredAdminTokenForUrl,
  refreshAdminTokenState,
  removeStoredAdminTokenForUrl,
} from '@/utils/adminToken';

export { getHostAPIUrl, getHostAPIShareBaseUrl } from '@/utils/hostApi';

// The default backend is this same origin (relative API paths), not a
// remote public instance.
const defaultAPI = '';

// Probe a backend's env endpoint. This deployment's backend requires the
// admin token even for env, so a 401 means "reachable, needs token" rather
// than unreachable. Sends the token stored for that backend when present.
export const probeBackend = async (
  url: string,
): Promise<'ok' | 'unauthorized' | 'unreachable'> => {
  try {
    const token = getStoredAdminTokenForUrl(url);
    const res = await axios.get<{ status: 'success' | 'failed' }>(
      url + '/api/utils/env',
      {
        timeout: Number(localStorage.getItem('timeout')) || 5000,
        ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
      },
    );
    return res?.data?.status === 'success' ? 'ok' : 'unreachable';
  } catch (e: any) {
    return e?.response?.status === 401 ? 'unauthorized' : 'unreachable';
  }
};

// Shared across every useHostAPI() caller so switching in the settings page
// immediately updates download-link hosts etc. elsewhere. Watchers are
// registered once, on first use.
const apis = ref<HostAPI[]>(getHostAPI().apis);
const currentName = ref(getHostAPI().current);
let skipNextCurrentInit = false;
let watchersRegistered = false;

const registerWatchers = () => {
  if (watchersRegistered) return;
  watchersRegistered = true;

  watch(currentName, async (newName, oldName) => {
    if (newName === oldName) return;
    const skipInit = skipNextCurrentInit;
    skipNextCurrentInit = false;

    setHostAPI({
      ...getHostAPI(),
      current: newName,
    });

    const url =
      apis.value.find(api => api.name === newName)?.url ?? defaultAPI;
    const oldUrl =
      apis.value.find(api => api.name === oldName)?.url ?? defaultAPI;

    // Renaming the current backend keeps the same URL: nothing to reload.
    if (url === oldUrl) return;

    const globalStore = useGlobalStore();
    globalStore.setFetchResult(false);
    refreshAdminTokenState();

    // Point the API service at the new backend and reload all stores.
    await globalStore.setHostAPI(url, { skipInit });
  });
  watch(
    apis,
    newApis => {
      setHostAPI({
        ...getHostAPI(),
        apis: newApis.map(normalizeHostAPIItem),
      });
    },
    { deep: true }
  );
};

export const useHostAPI = () => {
  const { showNotify } = useAppNotifyStore();
  registerWatchers();
  const currentApi = computed(() => {
    return apis.value.find(api => api.name === currentName.value);
  });
  const currentUrl = computed(() => {
    const url = currentApi.value?.url ?? defaultAPI;
    return url === '' || url.startsWith('/')
      ? `${window.location.origin}${url}`
      : url;
  });
  const currentShareBaseUrl = computed(() => {
    return normalizeShareBaseUrl(currentApi.value?.shareBaseUrl);
  });

  const setCurrent = (name: string, options?: { skipInit?: boolean }) => {
    if (name !== '' && !apis.value.find(api => api.name === name)) {
      return;
    }
    if (options?.skipInit && currentName.value !== name) {
      skipNextCurrentInit = true;
    }
    currentName.value = name;
  };

  const addApi = async (apiInput: HostAPI, skipConnectionCheck = false) => {
    const { name, url } = apiInput;
    if (apis.value.find(api => api.name === name)) {
      console.log('apis', apis.value);
      
      showNotify({
        title: i18n.global.t('extra.apiNameDuplicate'),
        type: 'danger',
      });
      return false;
    } else {
      const api = normalizeHostAPIItem(apiInput);

      // 如果跳过连接检查，直接添加API
      if (skipConnectionCheck) {
        apis.value.push(api);
        return true;
      }

      try {
        const probe = await probeBackend(url);
        if (probe !== 'unreachable') {
          apis.value.push(api);
          return true;
        } else {
          showNotify({
            title: i18n.global.t('extra.apiAddressInvalid'),
            type: 'danger',
          });
          return false;
        }
      } catch {
        showNotify({
          title: i18n.global.t('extra.apiAddressInvalid'),
          type: 'danger',
        });
        return false;
      }
    }
  };

  const deleteApi = (name: string) => {
    const index = apis.value.findIndex(api => api.name === name);
    if (index === -1) return;
    removeStoredAdminTokenForUrl(apis.value[index].url);
    apis.value.splice(index, 1);
    if (currentName.value === name) {
      currentName.value = apis.value[0]?.name || '';
    }
  };

  const editApi = ({ name, url, shareBaseUrl }: HostAPI) => {
    const index = apis.value.findIndex(api => api.name === name);
    if (index === -1) return false;
    const nextApi = normalizeHostAPIItem({
      ...apis.value[index],
      url,
      shareBaseUrl,
    });
    const urlChanged = apis.value[index].url !== nextApi.url;
    apis.value[index] = nextApi;
    if (urlChanged && currentName.value === name) {
      // Current backend moved: reload stores from the new address.
      refreshAdminTokenState();
      void useGlobalStore().setHostAPI(nextApi.url);
    }
    return true;
  };

  const editApiName = async ({ name, url}: { name: string; url: string }) => {
    const index = apis.value.findIndex(api => api.url === url);
    if (index === -1) return false;
    if (apis.value.some((api, apiIndex) => apiIndex !== index && api.name === name)) {
      showNotify({
        title: i18n.global.t('extra.apiNameDuplicate'),
        type: 'danger',
      });
      return false;
    }
    const oldName = apis.value[index].name;
    apis.value[index].name = name;
    if (currentName.value === oldName) {
      currentName.value = name;
    }
    return true;
  };

  const handleUrlQuery = async ({
    errorCb,
  }: {
    errorCb?: () => Promise<void>;
  }) => {
    const query = window.location.search;
    if (!query) {
      await errorCb?.();
      return false; // 没有URL参数，返回false
    }

    // 处理 concurrency 参数
    const concurrency = query
      .slice(1)
      .split('&')
      .map(i => i.split('='))
      .find(i => i[0] === 'concurrency');
    if (concurrency) {
      const value = parseInt(concurrency[1], 10);
      if (!isNaN(value)) {
        if (value >= 1) {
          console.log(`设置并发数 ${value}`)
          localStorage.setItem('concurrency', value.toString());
        } else {
          console.log(`清除并发数设置`)
          localStorage.removeItem('concurrency');
        }
      }
    }
    // 处理 concurrencyWaitTime 参数
    const concurrencyWaitTime = query
      .slice(1)
      .split('&')
      .map(i => i.split('='))
      .find(i => i[0] === 'concurrencyWaitTime');
    if (concurrencyWaitTime) {
      const value = parseInt(concurrencyWaitTime[1], 10);
      if (!isNaN(value)) {
        if (value > 0) {
          console.log(`设置并发等待时间 ${value}`)
          localStorage.setItem('concurrencyWaitTime', value.toString());
        } else {
          console.log(`清除并发等待时间设置`)
          localStorage.removeItem('concurrencyWaitTime');
        }
      }
    }
    // 处理 timeout 参数
    const timeout = query
      .slice(1)
      .split('&')
      .map(i => i.split('='))
      .find(i => i[0] === 'timeout');
    if (timeout) {
      const value = Number(timeout[1]);
      if (!isNaN(value)) {
        if (value > 0) {
          console.log(`设置超时 ${value}`)
          localStorage.setItem('timeout', value.toString());
        } else {
          console.log(`清除超时设置`)
          localStorage.removeItem('timeout');
        }
      }
    }

    const shareBaseUrlParam = query
      .slice(1)
      .split('&')
      .map(i => i.split('='))
      .find(i => i[0] === 'shareBaseUrl');
    const queryShareBaseUrl = shareBaseUrlParam
      ? normalizeShareBaseUrl(decodeURIComponent(shareBaseUrlParam[1] || ''))
      : undefined;
    const validQueryShareBaseUrl = isValidShareBaseUrl(queryShareBaseUrl)
      ? queryShareBaseUrl
      : undefined;

    // 处理api参数
    const apiUrl = query
      .slice(1)
      .split('&')
      .map(i => i.split('='))
      .find(i => i[0] === 'api');

    // 处理magicpath参数
    const magicPathParam = query
      .slice(1)
      .split('&')
      .map(i => i.split('='))
      .find(i => i[0] === 'magicpath');

    // 获取全局状态管理
    const globalStore = useGlobalStore();

    // 优先处理api参数
    if (apiUrl) {
      const url = decodeURIComponent(apiUrl[1]).replace(/\/$/, ''); // 去除末尾斜杠;
      if (!url) return await errorCb?.();

      // 检查是否已存在相同URL的API
      const isExist = apis.value.find(api => api.url === url);

      if (isExist) {
        if (validQueryShareBaseUrl !== undefined) {
          editApi({
            ...isExist,
            shareBaseUrl: validQueryShareBaseUrl,
          });
        }

        // 如果已存在且不是当前API，则切换到该API
        if (isExist.name === currentName.value) {
          // 如果是当前API，尝试重新连接
          try {
            const probe = await probeBackend(url);

            if (probe !== 'unreachable') {
              // 连接成功
              globalStore.setFetchResult(true);
              localStorage.setItem('backendConfigured', 'true');
              return true;
            } else {
              // 连接失败
              globalStore.setFetchResult(false);
              return false;
            }
          } catch (e) {
            // 连接失败
            console.error('测试当前API连接时出错:', e);
            globalStore.setFetchResult(false);
            return false;
          }
        }

        // 清除旧的连接状态
        globalStore.setFetchResult(false);

        // 切换到新API
        setCurrent(isExist.name, { skipInit: true });

        // 设置已配置标志，表示用户已通过URL参数成功配置了后端
        localStorage.setItem('backendConfigured', 'true');
        return true; // 返回true表示成功处理了URL参数
      }

      try {
        // 生成API名称
        const name = url.slice(0, 10) + (Math.random() * 100).toFixed(0);

        // 无论连接是否成功，都先添加到列表并设置为当前API
        // 使用skipConnectionCheck=true跳过连接检查直接添加
        const addResult = await addApi({ name, url, shareBaseUrl: validQueryShareBaseUrl }, true);
        if (addResult) {
          // 设置为当前API
          setCurrent(name, { skipInit: true });

          // 清除旧的连接状态
          globalStore.setFetchResult(false);

          try {
            const probe = await probeBackend(url);
            if (probe !== 'unreachable') {
              // 设置已配置标志，表示用户已通过URL参数成功配置了后端
              localStorage.setItem('backendConfigured', 'true');
              // 设置fetchResult为true，表示连接成功
              globalStore.setFetchResult(true);
            } else {
              // API连接无效，但已添加到列表
              console.error('URL参数指定的API无效:', url);
              // 设置fetchResult为false，表示连接失败
              globalStore.setFetchResult(false);
            }
          } catch (connectionError) {
            // API连接测试失败，但已添加到列表
            console.error('测试URL参数指定的API时出错:', connectionError);
            // 设置fetchResult为false，表示连接失败
            globalStore.setFetchResult(false);
          }

          // 无论连接是否成功，都返回true表示已处理URL参数
          return true;
        }

        // 如果添加API失败（例如名称重复），返回false
        return false;
      } catch (e) {
        // 处理过程中出现其他错误
        console.error('处理URL参数指定的API时出错:', e);
        // 设置fetchResult为false，表示连接失败
        globalStore.setFetchResult(false);
        return false;
      }
    }

    // 处理magicpath参数
    if (magicPathParam) {
      const magicPath = decodeURIComponent(magicPathParam[1]);
      if (!magicPath) return await errorCb?.();

      // 构建完整的API URL
      const currentHost = window.location.origin;
      const apiUrl = `${currentHost}/${magicPath.replace(/^\/+/, '')}`;

      // 检查是否已存在相同URL的API
      const isExist = apis.value.find(api => api.url === apiUrl);

      if (isExist) {
        // 如果已存在且不是当前API，则切换到该API
        if (isExist.name === currentName.value) {
          // 如果是当前API，尝试重新连接
          try {
            const probe = await probeBackend(apiUrl);

            if (probe !== 'unreachable') {
              // 连接成功
              globalStore.setFetchResult(true);
              localStorage.setItem('backendConfigured', 'true');
              localStorage.setItem('magicPathConfigured', 'true');
              return true;
            } else {
              // 连接失败
              globalStore.setFetchResult(false);
              return false;
            }
          } catch (e) {
            // 连接失败
            console.error('测试当前magicpath连接时出错:', e);
            globalStore.setFetchResult(false);
            return false;
          }
        }

        // 清除旧的连接状态
        globalStore.setFetchResult(false);

        // 切换到新API
        setCurrent(isExist.name, { skipInit: true });

        // 设置已配置标志
        localStorage.setItem('magicPathConfigured', 'true');
        localStorage.setItem('backendConfigured', 'true');
        return true; // 返回true表示成功处理了URL参数
      }

      try {
        // 生成API名称
        const name = `Custom_${new Date().getTime()}`;

        // 无论连接是否成功，都先添加到列表并设置为当前API
        // 使用skipConnectionCheck=true跳过连接检查直接添加
        const addResult = await addApi({ name, url: apiUrl }, true);
        if (addResult) {
          // 设置为当前API
          setCurrent(name, { skipInit: true });

          // 清除旧的连接状态
          globalStore.setFetchResult(false);

          try {
            const probe = await probeBackend(apiUrl);
            if (probe !== 'unreachable') {
              // 设置已配置标志
              localStorage.setItem('magicPathConfigured', 'true');
              localStorage.setItem('backendConfigured', 'true');
              // 设置fetchResult为true，表示连接成功
              globalStore.setFetchResult(true);
            } else {
              // API连接无效，但已添加到列表
              console.error('URL参数指定的magicpath无效:', apiUrl);
              // 设置fetchResult为false，表示连接失败
              globalStore.setFetchResult(false);
            }
          } catch (connectionError) {
            // API连接测试失败，但已添加到列表
            console.error('测试URL参数指定的magicpath时出错:', connectionError);
            // 设置fetchResult为false，表示连接失败
            globalStore.setFetchResult(false);
          }

          // 无论连接是否成功，都返回true表示已处理URL参数
          return true;
        }

        // 如果添加API失败（例如名称重复），返回false
        return false;
      } catch (e) {
        // 处理过程中出现其他错误
        console.error('处理URL参数指定的magicpath时出错:', e);
        // 设置fetchResult为false，表示连接失败
        globalStore.setFetchResult(false);
        return false;
      }
    }

    // 如果没有处理任何参数，执行错误回调
    try {
      // 执行错误回调，通常是尝试使用默认或已配置的后端
      await errorCb?.();

      // 检查是否成功连接到后端
      const hasBackendEnv = Object.keys(globalStore.env).length > 0 && globalStore.env.backend;

      if (!hasBackendEnv) {
        // 如果没有连接到后端，设置fetchResult为false
        globalStore.setFetchResult(false);
        return false;
      } else {
        // 如果成功连接到后端，设置fetchResult为true
        globalStore.setFetchResult(true);
        return true;
      }
    } catch (e) {
      console.error('Error in errorCb:', e);
      globalStore.setFetchResult(false);
      return false;
    }
  };

  return {
    currentName,
    currentUrl,
    currentShareBaseUrl,
    apis,
    setCurrent,
    addApi,
    deleteApi,
    editApi,
    editApiName,
    handleUrlQuery,
    defaultAPI,
  };
};
