import request from '@/api';
import { AxiosPromise, AxiosResponse } from 'axios';

export function useFilesApi() {
  return {
    getFiles: (): AxiosPromise<MyAxiosRes> => {
      return request({
        url: '/api/files',
        method: 'get',
      });
    },
    // Generated-file content; needs the download token (see getFileLink),
    // so this is only usable with an admin bearer already attached.
    getFile: (name: string): AxiosPromise<any> => {
      return request({
        url: `/api/file/${encodeURIComponent(name)}`,
        method: 'get',
      });
    },
    getWholeFile: (name: string): AxiosPromise<MyAxiosRes> => {
      return request({
        url: `/api/wholeFile/${encodeURIComponent(name)}`,
        method: 'get',
      });
    },
    exportFile: (name: string): AxiosPromise<Blob> => {
      return request({
        url: `/api/wholeFile/${encodeURIComponent(name)}`,
        method: 'get',
        params: { raw: 1 },
        responseType: 'blob',
      });
    },
    // Token-bearing download link for /api/file/:name, like subscription links.
    getFileLink: (name: string): AxiosPromise<MyAxiosRes> => {
      return request({
        url: `/api/link/file/${encodeURIComponent(name)}`,
        method: 'get',
      });
    },
    createFile: async (data: any): Promise<AxiosResponse<MyAxiosRes>> => {
      // Copy-config from a list summary: content was omitted there, so
      // hydrate it from the detail endpoint before creating the copy.
      let payload = data;
      if (data?.contentOmitted === true && data?.name) {
        const detail: any = await request({
          url: `/api/wholeFile/${encodeURIComponent(data.name)}`,
          method: 'get',
        });
        const detailData = detail?.data?.data;
        if (detailData) {
          payload = { ...data, content: detailData.content || '' };
          delete payload.contentOmitted;
        }
      }
      return request({
        url: '/api/files',
        method: 'post',
        data: payload,
      });
    },
    editFile: (name: string, data: any): AxiosPromise<MyAxiosRes> => {
      return request({
        url: `/api/file/${encodeURIComponent(name)}`,
        method: 'patch',
        data,
      });
    },
    deleteFile: (
      name: string,
      mode?: DeleteMode,
    ): AxiosPromise<MyAxiosRes> => {
      return request({
        url: `/api/file/${encodeURIComponent(name)}`,
        method: 'delete',
        params: mode ? { mode } : undefined,
      });
    },
  };
}
