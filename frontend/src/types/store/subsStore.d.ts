interface SubsStoreState {
  subs: Sub[];
  collections: Collection[];
  flows: FlowsDict;
  files: any[];
  shares: Share[];
}

interface FlowsDict {
  [key: string]: Flow | ErrorResponse;
}

// 结构有点乱 太难定义
// type Process1 = {
//   key: string;
//   value: boolean;
// };
//
// type Process2 = {
//   [key: string]: string;
// };

type ProcessArg = any;

interface Process {
  type: string;
  id?: string;
  customName?: string;
  args?: ProcessArg;
  disabled?: boolean;
}

interface Sub {
  name: string;
  content?: string;
  displayName?: string;
  remark?: string;
  url?: string;
  source: 'remote' | 'local';
  icon?: string;
  isIconColor?: boolean;
  iconFit?: ImageFit | null;
  ua?: string;
  mergeSources?: string;
  noCache?: boolean;
  noFlow?: boolean;
  subUserinfo?: string;
  tag?: string[];
  'age-public-key'?: string;
  process: Process[];
  // Cloudflare backend: disabled sources are excluded from collections
  enabled?: boolean;
}

interface Collection {
  name: string;
  displayName?: string;
  remark?: string;
  process: Process[];
  subscriptions: string[];
  subscriptionTags?: string[];
  firstSubFlow?: boolean;
  noFlow?: boolean;
  subUserinfo?: string;
  proxy?: string;
  icon?: string;
  isIconColor?: boolean;
  iconFit?: ImageFit | null;
  tag?: string[];
  'age-public-key'?: string;
  // Cloudflare backend: bound rule template id (e.g. daily-mihomo)
  templateId?: string;
  ignoreFailedRemoteSub?: 'skip' | 'disabled';
  enabled?: boolean;
}

interface Artifacts {
  name: string;
  displayName?: string;
  remark?: string;
  type: string;
  source: string;
  platform: string;
  tag?: string[];
  sync:boolean;
  updated:number;
  url:string;
}

interface Flow {
  status: 'success' | 'noFlow';
  showRemaining?: boolean;
  hideExpire?: boolean;
  data: {
    planName?: string;
    appUrl?: string;
    remainingDays?: number;
    expires?: number;
    total: number;
    usage: {
      upload: number;
      download: number;
    };
  };
}

interface Share {
  type?: 'sub' | 'col'| 'file',
  name?: string;
  displayName?: string | null;
  remark?: string | null;
  tag?: string[];
  icon?: string | null;
  isIconColor?: boolean | null;
  iconFit?: ImageFit | null;
  token?: string | null;
  'age-public-key'?: string | null;
  mode?: 'duration' | 'datetime' | 'count' | null;
  expiresIn?: string | null;
  expiresValue?: string | null;
  expiresUnit?: 'day' | 'month' | 'season' | 'year' | 'lifetime' | null;
  expiresAt?: number | null;
  exp?: number | null;
  count?: number | null;
  usedCount?: number | null;
  createdAt?: number | null;
  // Cloudflare backend: shares can be disabled in place, and toolbox
  // grants may be restricted to one download target.
  enabled?: boolean;
  target?: string | null;
  sortOrder?: number;
}

interface SharePayload {
  type: 'sub' | 'col' | 'file';
  name: string;
  displayName?: string | null;
  remark?: string | null;
  tag?: string[];
  icon?: string | null;
  isIconColor?: boolean | null;
  iconFit?: ImageFit | null;
  token?: string | null;
  'age-public-key'?: string | null;
  enabled?: boolean;
  target?: string | null;
  sortOrder?: number;
}

interface ShareToken {
  payload: SharePayload;
  options?: {
    expiresIn?: number | string | undefined;
    expiresValue?: number | string | undefined;
    expiresUnit?: 'day' | 'month' | 'season' | 'year' | 'lifetime' | undefined;
    exp?: number | string | null | undefined;
    count?: number | string | undefined;
    usedCount?: number | string | undefined;
    mode?: 'duration' | 'datetime' | 'count' | undefined;
  }
}

type GetOne<T extends Sub | Collection | Share> = (name: string) => T;
