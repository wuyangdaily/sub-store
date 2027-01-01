import { Hono } from "hono";
import type { Context } from "hono";
import { downloadResponse, failed, isTokenValid, outwardFailed, waitUntilOf } from "../lib/http";
import { encryptAgeArmored } from "../lib/age";
import { consumeShareDownload, peekShareDownload } from "../lib/compatibility-resources";
import { generateFileContent } from "../lib/files";
import {
  applySubrequestSettings,
  buildSubscriptionResult,
  convertSubscriptionContent,
  createProvisionalSubrequestBudget,
  getTargetContentType,
  normalizeTarget,
  normalizeTargetAlias,
  SubrequestBudgetError,
  withCountedD1,
  type DownloadRenderOptions,
  type SubrequestBudget,
} from "../lib/subscription";
import { applyResponseTransforms } from "../lib/response-transform";
import {
  getFile,
  getRoutingTemplate,
  getSettings,
  getSource,
  getSubscriptionCollection,
  getSubscriptionSources,
  sourceToSubscription,
} from "../lib/store";
import type {
  AppSettings,
  DownloadGrantRecord,
  RoutingTemplate,
  SubscriptionCollection,
  SubscriptionSource,
  SubscriptionTarget,
} from "../types";

export const downloadRoutes = new Hono<{ Bindings: SubStoreEnv }>();

type DownloadContext = Context<{ Bindings: SubStoreEnv }>;

downloadRoutes.get("/download/collection/:name/:target?/:token?", async (c) => {
  const target = getDownloadTarget(c);
  if (!target) return failed(c, "Unsupported target", 400);
  const renderOptions = parseDownloadRenderOptions(c);
  if (typeof renderOptions === "string") return failed(c, renderOptions, 400);
  const budget = createProvisionalSubrequestBudget(c.env.SUB_STORE_SUBREQUEST_LIMIT);
  const env = withCountedD1(c.env, budget);
  // Auth peek, collection and settings are independent D1 reads; run
  // them together. Auth is still judged first, so a bad token learns
  // nothing about whether the collection exists.
  const [auth, collection, settings] = await Promise.all([
    authenticateDownloadToken(c, env, "collection", c.req.param("name"), target),
    getSubscriptionCollection(env, c.req.param("name")),
    getSettings(env),
  ]);
  const effectiveBudget = applySubrequestSettings(
    budget,
    settings,
    c.env.SUB_STORE_SUBREQUEST_LIMIT,
  );
  if (!auth) return invalidShareResponse(c, target, undefined, settings);
  const tokenKind = auth.kind;
  if (!collection) {
    // A scoped share whose collection was disabled/deleted is an invalid
    // share; the main token still gets the explicit 404. The share count
    // is not spent: consumption happens only after this check.
    if (tokenKind === "scoped")
      return invalidShareResponse(c, target, "Collection not found", settings);
    return failed(c, "Collection not found", 404);
  }
  const [grant, sources, template] = await Promise.all([
    consumeScopedGrant(env, auth),
    getSubscriptionSources(env, collection.sourceIds),
    getRoutingTemplate(env, collection.templateId),
  ]);
  if (grant === null) return invalidShareResponse(c, target, undefined, settings);

  return renderDownload(c, {
    collection,
    sources,
    target,
    template,
    settings,
    budget: effectiveBudget,
    renderOptions,
    allowOverrides: tokenKind === "main",
    shareAgePublicKey: grant?.agePublicKey,
  });
});

downloadRoutes.get("/download/source/:name/:target?/:token?", async (c) => {
  const target = getDownloadTarget(c);
  if (!target) return failed(c, "Unsupported target", 400);
  const renderOptions = parseDownloadRenderOptions(c);
  if (typeof renderOptions === "string") return failed(c, renderOptions, 400);
  const budget = createProvisionalSubrequestBudget(c.env.SUB_STORE_SUBREQUEST_LIMIT);
  const env = withCountedD1(c.env, budget);
  const [auth, source, settings, template] = await Promise.all([
    authenticateDownloadToken(c, env, "source", c.req.param("name"), target),
    getSource(env, c.req.param("name")),
    getSettings(env),
    getRoutingTemplate(env, undefined),
  ]);
  const effectiveBudget = applySubrequestSettings(
    budget,
    settings,
    c.env.SUB_STORE_SUBREQUEST_LIMIT,
  );
  if (!auth) return invalidShareResponse(c, target, undefined, settings);
  const tokenKind = auth.kind;
  if (!source || !source.enabled) {
    if (tokenKind === "scoped")
      return invalidShareResponse(c, target, "Subscription not found", settings);
    return failed(c, "Subscription not found", 404);
  }
  const grant = await consumeScopedGrant(env, auth);
  if (grant === null) return invalidShareResponse(c, target, undefined, settings);
  const subscriptionSource = sourceToSubscription(source);

  return renderDownload(c, {
    source: subscriptionSource,
    sources: [subscriptionSource],
    target,
    template,
    settings,
    budget: effectiveBudget,
    renderOptions,
    allowOverrides: tokenKind === "main",
    shareAgePublicKey: grant?.agePublicKey,
  });
});

/**
 * Official share URL: /share/:type/:name?token=... (type sub|col|file).
 * Clients may append ?target=...; without it the target follows the
 * User-Agent, like /download. Only share tokens work here (the main
 * download token keeps using /download), and count-limited shares
 * spend one use per request, exactly like the scoped download path.
 */
downloadRoutes.get("/share/:type/:name", async (c) => {
  const type = c.req.param("type");
  const name = c.req.param("name");
  if (type === "file") return renderFileShare(c, name);
  if (type !== "sub" && type !== "col") return failed(c, "Unsupported share type", 400);
  const target = getDownloadTarget(c);
  if (!target) return failed(c, "Unsupported target", 400);
  const renderOptions = parseDownloadRenderOptions(c);
  if (typeof renderOptions === "string") return failed(c, renderOptions, 400);
  const resourceType = type === "col" ? "collection" : "source";
  const budget = createProvisionalSubrequestBudget(c.env.SUB_STORE_SUBREQUEST_LIMIT);
  const env = withCountedD1(c.env, budget);
  const [peeked, collection, source, settings] = await Promise.all([
    peekShareDownload(env, getDownloadToken(c), resourceType, name, target),
    resourceType === "collection"
      ? getSubscriptionCollection(env, name)
      : Promise.resolve(undefined),
    resourceType === "source" ? getSource(env, name) : Promise.resolve(undefined),
    getSettings(env),
  ]);
  const effectiveBudget = applySubrequestSettings(
    budget,
    settings,
    c.env.SUB_STORE_SUBREQUEST_LIMIT,
  );
  if (!peeked) return invalidShareResponse(c, target, undefined, settings);

  if (resourceType === "collection") {
    if (!collection) return invalidShareResponse(c, target, "Collection not found", settings);
    const [grant, sources, template] = await Promise.all([
      consumeShareDownload(env, peeked),
      getSubscriptionSources(env, collection.sourceIds),
      getRoutingTemplate(env, collection.templateId),
    ]);
    if (!grant) return invalidShareResponse(c, target, undefined, settings);
    return renderDownload(c, {
      collection,
      sources,
      target,
      template,
      settings,
      budget: effectiveBudget,
      renderOptions,
      allowOverrides: false,
      shareAgePublicKey: grant.agePublicKey,
    });
  }
  if (!source || !source.enabled)
    return invalidShareResponse(c, target, "Subscription not found", settings);
  const [grant, template] = await Promise.all([
    consumeShareDownload(env, peeked),
    getRoutingTemplate(env, undefined),
  ]);
  if (!grant) return invalidShareResponse(c, target, undefined, settings);
  const subscriptionSource = sourceToSubscription(source);
  return renderDownload(c, {
    source: subscriptionSource,
    sources: [subscriptionSource],
    target,
    template,
    settings,
    renderOptions,
    allowOverrides: false,
    shareAgePublicKey: grant.agePublicKey,
  });
});

async function renderFileShare(c: DownloadContext, name: string) {
  const budget = createProvisionalSubrequestBudget(c.env.SUB_STORE_SUBREQUEST_LIMIT);
  const env = withCountedD1(c.env, budget);
  const [peeked, file, settings] = await Promise.all([
    peekShareDownload(env, getDownloadToken(c), "file", name),
    getFile(env, name),
    getSettings(env),
  ]);
  const effectiveBudget = applySubrequestSettings(
    budget,
    settings,
    c.env.SUB_STORE_SUBREQUEST_LIMIT,
  );
  if (!peeked) return invalidFileShareResponse(c);
  if (!file) return invalidFileShareResponse(c, "File not found");
  const grant = await consumeShareDownload(env, peeked);
  if (!grant) return invalidFileShareResponse(c);
  try {
    const generated = await generateFileContent(env, file, {
      requestUrl: new URL(c.req.url),
      settings,
      budget: effectiveBudget ?? null,
      waitUntil: waitUntilOf(c),
    });
    const fileAgeKey =
      typeof file.meta["age-public-key"] === "string" ? file.meta["age-public-key"].trim() : "";
    const agePublicKey = grant.agePublicKey?.trim() || fileAgeKey;
    const body = agePublicKey
      ? await encryptAgeArmored(new TextEncoder().encode(generated.body), agePublicKey)
      : generated.body;
    const headers = new Headers({
      "content-type": agePublicKey ? "text/plain; charset=utf-8" : generated.contentType,
      "cache-control": "no-store",
    });
    if (file.meta.download === true) {
      const filename = file.displayName || file.name;
      headers.set(
        "content-disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      );
    }
    return downloadResponse(c, body, headers, { etag: !agePublicKey });
  } catch (error) {
    // The budget message carries no secrets and tells the holder what
    // to ask the owner to change, so it stays readable.
    if (error instanceof SubrequestBudgetError) return failed(c, error.message, 500);
    // Share holders never see upstream URLs or internal errors.
    return outwardFailed(c, error, "share-file");
  }
}

// Files have no fake-node form; an invalid file share is a plain error,
// matching the official backend's file download failure.
function invalidFileShareResponse(c: DownloadContext, message = "Download token is invalid") {
  return failed(c, message, message === "File not found" ? 404 : 403);
}

async function renderDownload(
  c: DownloadContext,
  options: {
    source?: SubscriptionSource;
    collection?: SubscriptionCollection;
    sources: SubscriptionSource[];
    target: SubscriptionTarget;
    template?: RoutingTemplate;
    settings: AppSettings;
    budget?: SubrequestBudget;
    renderOptions: DownloadRenderOptions;
    allowOverrides: boolean;
    shareAgePublicKey?: string;
  },
) {
  // ?url=, ?content= and ?ua= make the Worker fetch or parse caller-chosen input, so only the main download
  // token may use them. Scoped share tokens silently ignore these parameters.
  const sourceOverride = options.allowOverrides ? getTemporarySourceOverride(c) : undefined;
  const sources = sourceOverride
    ? applyTemporarySourceOverride(options.sources, sourceOverride, options.collection)
    : options.sources;
  const source =
    sourceOverride && options.source
      ? applyTemporarySourceOverride([options.source], sourceOverride)[0]
      : options.source;
  try {
    const result = await buildSubscriptionResult({
      source,
      collection: options.collection,
      sources,
      requestUrl: new URL(c.req.url),
      target: options.target,
      template: options.template,
      settings: options.settings,
      budget: options.budget,
      envSubrequestLimit: c.env.SUB_STORE_SUBREQUEST_LIMIT,
      requestUserAgent: c.req.header("user-agent") || "",
      ...options.renderOptions,
      // Bypassing the upstream cache is also caller-controlled load, so it follows the same rule.
      forceRefresh:
        options.allowOverrides &&
        ["1", "true"].includes(c.req.query("refresh") || c.req.query("noCache") || ""),
      waitUntil: waitUntilOf(c),
    });
    // A share's own age key wins over the resource's: the recipient the
    // share was made for holds that secret key.
    const agePublicKey = options.shareAgePublicKey?.trim() || agePublicKeyOf(options);
    // age output encryption: never fall back to plaintext on a bad key.
    const body = agePublicKey
      ? await encryptAgeArmored(new TextEncoder().encode(result.body), agePublicKey)
      : result.body;
    const headers = new Headers({
      "content-type": agePublicKey
        ? "text/plain; charset=utf-8"
        : getTargetContentType(options.target),
      "profile-update-interval": result.metadata.profileUpdateInterval || "6",
      "cache-control": "no-store",
    });
    setResponseHeader(headers, "subscription-userinfo", result.metadata.subscriptionUserinfo);
    setResponseHeader(headers, "profile-title", result.metadata.profileTitle);
    setResponseHeader(headers, "profile-web-page-url", result.metadata.profileWebPageUrl);
    setResponseHeader(headers, "content-disposition", result.metadata.contentDisposition);
    setResponseHeader(headers, "x-sub-store-cache", result.metadata.cacheStatus);
    // 「修改响应」: the downloaded resource's own response actions run last,
    // in order, over the final status/headers/body (after age encryption).
    const transformed = applyResponseTransforms(options.collection?.filters ?? source?.filters, {
      status: 200,
      headers,
      body,
    });
    // A response action may set its own ETag; respect it instead of
    // overwriting with the body hash.
    return downloadResponse(c, transformed.body, transformed.headers, {
      status: transformed.status,
      etag: !agePublicKey && !transformed.headers.has("etag"),
    });
  } catch (error) {
    if (error instanceof SubrequestBudgetError) return failed(c, error.message, 500);
    // Scoped share holders get a generic 500 (upstream URLs and internal
    // errors stay server-side); the main download token keeps detail.
    if (!options.allowOverrides) return outwardFailed(c, error, "share-download");
    return failed(c, error instanceof Error ? error.message : String(error), 500);
  }
}

const DOWNLOAD_OPTION_KEYS = ["includeUnsupportedProxy", "prettyYaml", "noFlow"] as const;

/**
 * Representation-only options: they never change which upstream is fetched,
 * so scoped share tokens may use them too. Unknown boolean spellings are an
 * explicit 400 instead of being silently treated as false.
 */
function parseDownloadRenderOptions(c: DownloadContext): DownloadRenderOptions | string {
  const options: DownloadRenderOptions = {};
  for (const key of DOWNLOAD_OPTION_KEYS) {
    const value = c.req.query(key);
    if (value === undefined || value === "false" || value === "0") continue;
    if (value === "true" || value === "1") {
      options[key] = true;
      continue;
    }
    return `Invalid boolean parameter: ${key} must be true or false`;
  }
  return options;
}

function agePublicKeyOf(options: {
  source?: SubscriptionSource;
  collection?: SubscriptionCollection;
}): string {
  const meta = options.collection?.meta || options.source?.meta || {};
  const value = meta["age-public-key"];
  return typeof value === "string" ? value.trim() : "";
}

function setResponseHeader(headers: Headers, name: string, value: string | undefined) {
  if (value && !/[\r\n]/.test(value)) headers.set(name, value);
}

type TemporarySourceOverride = {
  url?: string;
  content?: string;
  ua?: string;
};

function getTemporarySourceOverride(c: DownloadContext): TemporarySourceOverride | undefined {
  const url = stringQuery(c, "url");
  const content = stringQuery(c, "content");
  const ua = stringQuery(c, "ua") || stringQuery(c, "userAgent") || stringQuery(c, "user-agent");
  if (!url && !content && !ua) return undefined;
  return { url, content, ua };
}

function applyTemporarySourceOverride(
  sources: SubscriptionSource[],
  override: TemporarySourceOverride,
  collection?: SubscriptionCollection,
) {
  const selectedIds = collection?.sourceIds || [];
  const overrideIndex =
    selectedIds.length > 0
      ? sources.findIndex(
          (source) => selectedIds.includes(source.id) || selectedIds.includes(source.name),
        )
      : 0;
  const targetIndex = overrideIndex >= 0 ? overrideIndex : 0;

  return sources.map((source, index) => {
    if (index !== targetIndex) return source;
    const meta = { ...(source.meta || {}) };
    if (override.ua) meta.ua = override.ua;
    return {
      ...source,
      type: override.content ? "local" : override.url ? "remote" : source.type,
      url: override.url || source.url,
      content: override.content || (override.url ? "" : source.content),
      meta,
    };
  });
}

function stringQuery(c: DownloadContext, key: string) {
  const value = c.req.query(key);
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function getDownloadToken(c: DownloadContext) {
  return c.req.param("token") || c.req.query("token");
}

type DownloadTokenKind = "main" | "scoped";

/**
 * Official "invalid share returns fake node" semantics: when
 * appearanceSetting.invalidShareFakeNode is on (default off, as upstream),
 * an invalid scoped share link returns a subscription containing one fake
 * node instead of an error, so clients overwrite their cached nodes rather
 * than keeping the revoked ones. "Invalid" covers unknown/deleted,
 * expired, disabled, count-exhausted, wrong-resource and
 * wrong-target tokens. A request with no token at all is not a share link
 * and keeps the explicit 403; `shareNotFoundMessage` marks the case where a
 * scoped token was valid but its resource is gone/disabled.
 */
async function invalidShareResponse(
  c: DownloadContext,
  target: SubscriptionTarget,
  shareNotFoundMessage?: string,
  prefetchedSettings?: AppSettings,
) {
  if (!shareNotFoundMessage && !getDownloadToken(c)) {
    return failed(c, "Download token is invalid", 403);
  }
  const settings = prefetchedSettings ?? (await getSettings(c.env));
  const appearance = settings.appearanceSetting;
  const enabled = Boolean(
    appearance &&
    typeof appearance === "object" &&
    !Array.isArray(appearance) &&
    (appearance as Record<string, unknown>).invalidShareFakeNode === true,
  );
  if (!enabled) {
    return shareNotFoundMessage
      ? failed(c, shareNotFoundMessage, 404)
      : failed(c, "Download token is invalid", 403);
  }
  const fake = await convertSubscriptionContent({
    content: fakeNodeContent(),
    target,
    settings,
    envSubrequestLimit: c.env.SUB_STORE_SUBREQUEST_LIMIT,
  });
  return new Response(fake.content, {
    headers: {
      "content-type": getTargetContentType(target),
      "cache-control": "no-store",
      "x-sub-store-fake-node": "invalid-share",
    },
  });
}

function fakeNodeContent() {
  const credentials = btoa("aes-128-gcm:invalid-share");
  return `ss://${credentials}@127.0.0.1:1#${encodeURIComponent("分享已失效")}`;
}

/**
 * Spends one use of a scoped share after its resource was confirmed to
 * exist. Returns the consumed grant, undefined for the main token
 * (nothing to spend), or null when the share became invalid between
 * peek and consume (disabled/expired/exhausted by a parallel request).
 */
async function consumeScopedGrant(
  env: SubStoreEnv,
  auth: { kind: DownloadTokenKind; grant?: DownloadGrantRecord },
): Promise<DownloadGrantRecord | undefined | null> {
  if (auth.kind !== "scoped" || !auth.grant) return undefined;
  return (await consumeShareDownload(env, auth.grant)) ?? null;
}

async function authenticateDownloadToken(
  c: DownloadContext,
  env: SubStoreEnv,
  resourceType: "source" | "collection",
  resourceId: string,
  target: SubscriptionTarget,
): Promise<{ kind: DownloadTokenKind; grant?: DownloadGrantRecord } | undefined> {
  const token = getDownloadToken(c);
  if (await isTokenValid(c.env.DOWNLOAD_TOKEN, token)) return { kind: "main" };
  const grant = await peekShareDownload(env, token, resourceType, resourceId, target);
  if (grant) return { kind: "scoped", grant };
  return undefined;
}

function getDownloadTarget(c: DownloadContext, defaultTarget?: string) {
  const explicit = c.req.param("target") || c.req.query("target");
  if (explicit) return normalizeTargetAlias(explicit);
  return normalizeTarget(defaultTarget, c.req.header("user-agent") || "");
}
