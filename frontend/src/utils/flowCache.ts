// Persist last known flow values (by sub name, never by URL —
// subscription URLs can carry tokens) so a reload/refresh keeps showing
// known values instead of 加载中 while flow refetches. Definitive
// no-flow results (无流量信息) are cached too: otherwise a sub without
// flow info re-fails on every refresh and alternates between
// 无流量信息 / 刷新后可获取流量情况 / 加载中.
const KEY = 'flowCache:v1';
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;

type FlowCache = Record<string, { at: number; flow: any }>;

const read = (): FlowCache => {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as FlowCache) : {};
  } catch {
    return {};
  }
};

export const loadFlowCache = (): Record<string, any> => {
  const now = Date.now();
  const out: Record<string, any> = {};
  for (const [name, entry] of Object.entries(read())) {
    if (entry && now - entry.at < MAX_AGE_MS && isCacheableFlow(entry.flow)) {
      out[name] = entry.flow;
    }
  }
  return out;
};

export const isCacheableFlow = (flow: any): boolean =>
  flow?.status === 'success'
  || flow?.status === 'noFlow'
  || (flow?.status === 'failed' && flow?.error?.code === 'NO_FLOW_INFO');

export const saveFlowCacheEntry = (name: string, flow: any) => {
  if (!name || !isCacheableFlow(flow)) return;
  try {
    const cache = read();
    cache[name] = { at: Date.now(), flow };
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    // storage full/unavailable: flow cache is best-effort
  }
};

export const clearFlowCache = () => {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // best-effort
  }
};
