import { useCloudflareApi, type DownloadLinkOptions } from '@/api/cloudflare';
import { AxiosPromise } from 'axios';

// Official UI API surface, backed by the Cloudflare adapter
// (src/api/cloudflare.ts) which converts shapes to the D1 backend.
export function useSubsApi() {
  const api = useCloudflareApi();
  return {
    getSubs: (): AxiosPromise<MyAxiosRes> => api.getSources(),
    getCollections: (): AxiosPromise<MyAxiosRes> => api.getCollections(),
    getOne: (type: string, name: string): AxiosPromise<MyAxiosRes> => api.getOne(type, name),
    exportOne: async (type: 'sub' | 'collection', name: string): Promise<any> => {
      const res = await api.getOne(type, name);
      const data = (res as any)?.data?.data ?? {};
      return { data: new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }) };
    },
    downloadOne: (name: string, params?: any): AxiosPromise<MyAxiosRes> =>
      api.downloadSource(name, params),
    getFlow: (name: string, signal?: AbortSignal): AxiosPromise<MyAxiosRes> =>
      api.getFlow(name, signal),
    createSub: (type: string, data: Sub | Collection): AxiosPromise<MyAxiosRes> =>
      api.createItem(type, data),
    editSub: (type: string, name: string, data: Sub | Collection): AxiosPromise<MyAxiosRes> =>
      api.editItem(type, name, data),
    deleteSub: (type: string, name: string, mode?: DeleteMode): AxiosPromise<MyAxiosRes> =>
      api.deleteItem(type, name, mode),
    compareSub: (type: string, data: Sub | Collection | any): AxiosPromise<MyAxiosRes> =>
      api.previewItem(type, data),
    sortSub: (type: string, data: any): AxiosPromise<MyAxiosRes> => api.sortItems(type, data),
    newSortSub: (type: string, data: any): AxiosPromise<MyAxiosRes> =>
      api.reorderItems(type, data),
    // Cloudflare-only: rule templates + token-bearing download links
    getTemplates: (): AxiosPromise<MyAxiosRes> => api.getTemplates(),
    getTemplate: (name: string): AxiosPromise<MyAxiosRes> => api.getTemplate(name),
    createTemplate: (data: any): AxiosPromise<MyAxiosRes> => api.createTemplate(data),
    updateTemplate: (name: string, data: any): AxiosPromise<MyAxiosRes> => api.updateTemplate(name, data),
    deleteTemplate: (name: string): AxiosPromise<MyAxiosRes> => api.deleteTemplate(name),
    getDownloadLink: (type: 'sub' | 'collection', name: string, target?: string, options?: DownloadLinkOptions) =>
      api.getDownloadLink(type, name, target, options),
  };
}
