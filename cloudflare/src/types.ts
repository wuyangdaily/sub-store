export type FilterRule = {
  type:
    | "include"
    | "exclude"
    | "rename"
    | "dedupe"
    | "sort"
    | "delete-field"
    | "regex-sort"
    | "flag"
    | "quick"
    | "resolve"
    | "response"
    | (string & {});
  field?: string;
  fields?: string[];
  pattern?: string;
  patterns?: string[];
  expressions?: string[];
  replacement?: string;
  direction?: "asc" | "desc" | "random" | "original";
  action?: "delete" | "rename";
  link?: string;
  position?: "front" | "back";
  template?: string;
  provider?: string;
  recordType?: "A" | "AAAA" | (string & {});
  filter?: "disabled" | "removeFailed" | "IPOnly" | "IPv4Only" | "IPv6Only" | (string & {});
  url?: string;
  edns?: string;
  concurrency?: number | string;
  scriptId?: string;
  scriptKind?: "filter" | "operator";
  /**
   * Shared by several action types: Script Filter/Operator and Response
   * Transformer use "link" (remote script URL in `content`) or "script"
   * (local JS source in `content`); the flag action uses "add"/"remove".
   */
  mode?: "link" | "script" | "add" | "remove";
  content?: string;
  arguments?: Record<string, unknown>;
  // 「修改响应」 (type "response"): structured fields and/or the official
  // $res shortcut script text. See lib/response-transform.ts.
  status?: number;
  headers?: Record<string, string | number | null>;
  body?: string;
  bodyPrefix?: string;
  bodySuffix?: string;
  script?: string;
  customName?: string;
  [key: string]: unknown;
};

export type ProxyNode = Record<string, unknown> & {
  name: string;
  type: string;
  server?: string;
  port?: number;
};

export type SubscriptionSource = {
  id: string;
  name: string;
  type: "remote" | "local";
  url: string;
  content: string;
  filters?: FilterRule[];
  enabled?: boolean;
  meta?: Record<string, unknown>;
};

export type SubscriptionCollection = {
  id: string;
  name: string;
  sourceIds?: string[];
  filters?: FilterRule[];
  templateId?: string;
  ignoreFailed?: boolean;
  enabled?: boolean;
  meta?: Record<string, unknown>;
};

export type RoutingTemplate = {
  id?: string;
  name?: string;
  target?: SubscriptionTarget;
  config: RoutingTemplateConfig;
};

export type RoutingTemplateConfig = {
  mixedPort?: number;
  "mixed-port"?: number;
  allowLan?: boolean;
  "allow-lan"?: boolean;
  mode?: string;
  logLevel?: string;
  "log-level"?: string;
  dns?: Record<string, unknown>;
  sniffer?: Record<string, unknown>;
  proxyGroups?: TemplateProxyGroup[];
  "proxy-groups"?: TemplateProxyGroup[];
  ruleProviders?: Record<string, unknown>;
  "rule-providers"?: Record<string, unknown>;
  rules?: string[];
  [key: string]: unknown;
};

export type TemplateProxyGroup = {
  name: string;
  type: "select" | "url-test" | "fallback" | "load-balance" | (string & {});
  proxies?: string[];
  filter?: string;
  url?: string;
  interval?: number;
  tolerance?: number;
  [key: string]: unknown;
};

export type SubscriptionTarget =
  | "mihomo"
  | "stash"
  | "surge"
  | "surge-mac"
  | "surfboard"
  | "loon"
  | "egern"
  | "shadowrocket"
  | "qx"
  | "sing-box"
  | "v2ray"
  | "uri"
  | "json";

export type SubscriptionResponseMetadata = {
  subscriptionUserinfo?: string;
  profileTitle?: string;
  profileWebPageUrl?: string;
  profileUpdateInterval?: string;
  contentDisposition?: string;
  etag?: string;
  lastModified?: string;
  cacheStatus?: "hit" | "miss" | "refresh" | "stale" | "disabled";
};

export type ShareResourceType = "source" | "collection" | "file";
export type ShareExpirationMode = "duration" | "datetime" | "count";

/**
 * One row of download_grants: a toolbox scoped grant and an official
 * share are the same record. `token` is the plain share token (absent
 * for legacy toolbox grants created before B7, which only kept the
 * hash and are addressed by grant id in the official page).
 */
export type DownloadGrantRecord = {
  id: string;
  token?: string;
  resourceType: ShareResourceType;
  resourceId: string;
  target?: SubscriptionTarget;
  expiresAt?: number;
  enabled: boolean;
  displayName: string;
  remark: string;
  tag: string[];
  icon?: string;
  isIconColor?: boolean;
  iconFit?: string;
  agePublicKey?: string;
  mode?: ShareExpirationMode;
  expiresIn?: string;
  expiresValue?: string;
  expiresUnit?: string;
  count?: number;
  usedCount: number;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
};

export type FileProcessAction = {
  id?: string;
  type: string;
  args?: Record<string, unknown>;
  customName?: string;
  disabled?: boolean;
  [key: string]: unknown;
};

/** A managed file: plain content, or a generated mihomo config. `name` is the key. */
export type FileRecord = {
  name: string;
  displayName: string;
  type: "file" | "mihomoConfig";
  source: "local" | "remote";
  sourceType: string;
  sourceName: string;
  mode: "config" | "proxy";
  url: string;
  content: string;
  process: FileProcessAction[];
  meta: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
  /** List projection: content was not loaded; fetch the detail before editing/copying. */
  contentOmitted?: boolean;
};

export type RecycleBinRecord = {
  id: string;
  resourceType: "source" | "collection" | "template" | "share" | "file";
  resourceId: string;
  snapshot: Record<string, unknown>;
  deletedAt: number;
};

export type SourceRecord = {
  id: string;
  name: string;
  type: "remote" | "local";
  url: string;
  content: string;
  enabled: boolean;
  filters: FilterRule[];
  meta: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
  /** List projection: content was not loaded; fetch the detail before editing/copying. */
  contentOmitted?: boolean;
};

export type CollectionRecord = {
  id: string;
  name: string;
  sourceIds: string[];
  filters: FilterRule[];
  templateId: string;
  ignoreFailed: boolean;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  meta: Record<string, unknown>;
};

export type TemplateRecord = {
  id: string;
  name: string;
  target: SubscriptionTarget;
  config: RoutingTemplateConfig;
  createdAt: number;
  updatedAt: number;
  /** List projection: config was not loaded ({} placeholder); fetch the detail before editing. */
  configOmitted?: boolean;
};

export type AppSettings = Record<string, unknown> & {
  /** Per-request subrequest budget (default 45, clamped to 10..1000; 0/"off" disables). Raise on paid Workers plans. */
  subrequestLimit?: number | string | boolean;
};

export type AppConfig = {
  sources: SourceRecord[];
  collections: CollectionRecord[];
  templates: TemplateRecord[];
  files: FileRecord[];
  settings?: AppSettings;
};

declare global {
  interface SubStoreEnv {
    // Optional env vars not declared in wrangler.jsonc.
    SUB_STORE_APP_NAME?: string;
    SUB_STORE_PUBLIC_DOWNLOAD_HOSTS?: string;
    /** Per-request subrequest budget override; "0"/"off" disables the app-level cap. */
    SUB_STORE_SUBREQUEST_LIMIT?: string;
  }
}
