import { Hono } from "hono";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { assertYamlExpansionBounded, parseYamlBounded } from "../lib/yaml-guard";
import {
  downloadResponse,
  etagForBody,
  failed,
  getBearerToken,
  ifNoneMatchMatches,
  isTokenValid,
  InvalidJsonError,
  logAdminAudit,
  logUpstreamFailure,
  mainTokenWarnings,
  outwardFailed,
  requireAdmin,
  success,
  waitUntilOf,
} from "../lib/http";
import { generateFileContent, remoteFileCacheKeys } from "../lib/files";
import { clearCacheKeys, type CacheKeyEntry } from "../lib/remote-cache";
import { BUILTIN_TEMPLATE_IDS } from "../lib/defaults";
import {
  MAX_API_BODY_BYTES,
  MAX_COLLECTION_SOURCES,
  MAX_DOH_RESPONSE_BYTES,
  MAX_FLOW_RESPONSE_BYTES,
  MAX_LIST_ITEMS,
  MAX_WHOLE_FILE_LIST_ITEMS,
  PayloadTooLargeError,
} from "../lib/limits";
import { readResponseText } from "../lib/read";
import {
  createFetchDeadline,
  effectiveTimeoutMs,
  guardedFetch,
  type FetchDeadline,
} from "../lib/remote-fetch";
import { convertRules, type RuleTarget } from "../lib/rules";
import {
  AgeError,
  deriveAgePublicKey,
  encryptAgeArmored,
  generateAgeKeyPair,
  parseAgeRecipient,
} from "../lib/age";
import { listScriptMetadata, remoteScriptCacheKeys, validateScriptActions } from "../lib/scripts";
import { validateResponseActions } from "../lib/response-transform";
import {
  consumeShareDownload,
  peekShareDownload,
  deleteResource,
  createDownloadGrant,
  findShareByIdentity,
  isLegacyShareToken,
  MIN_SHARE_TOKEN_LENGTH,
  listShares,
  sortShares,
  deleteLegacyShareTokenStatement,
  deleteLegacyShareTokensForResourceStatement,
  deleteRecycleBinEntry,
  deleteResourceGrantsStatement,
  getDownloadGrant,
  getDownloadGrantSnapshot,
  getRecycleBinEntry,
  listDownloadGrants,
  listRecycleBin,
  pruneLegacyShareTokensForResource,
  recycleBinDeleteStatement,
  recycleEntryToArchiveEntry,
  restoreDownloadGrantStatement,
  sortRecycleBin,
  updateDownloadGrant,
} from "../lib/compatibility-resources";
import {
  exportStorage,
  getCollection,
  getFile,
  listFiles,
  normalizeFileType,
  prepareFileUpsert,
  sortFiles,
  upsertFile,
  getSettings,
  getSource,
  getSubscriptionSources,
  getTemplate,
  importStorage,
  listCollections,
  listSourceNames,
  listSources,
  listTemplates,
  normalizeMihomoTemplateConfig,
  sourceToSubscription,
  prepareCollectionUpsert,
  prepareSourceUpsert,
  prepareTemplateUpsert,
  sortCollections,
  sortSources,
  ConflictError,
  StorageImportError,
  updateSettings,
  upsertCollection,
  upsertSource,
  upsertTemplate,
} from "../lib/store";
import {
  applySubrequestSettings,
  convertSubscriptionContent,
  createProvisionalSubrequestBudget,
  normalizeTargetAlias,
  previewSourceContent,
  previewSubscription,
  remoteSubscriptionCacheKeys,
  resolveSubrequestLimit,
  SubrequestBudgetError,
  withCountedD1,
} from "../lib/subscription";
import {
  createTag,
  listTags,
  mutateTags,
  parseTagMutation,
  previewTagMutation,
  TagError,
  updateTagOrder,
} from "../lib/tags";
import type {
  CollectionRecord,
  DownloadGrantRecord,
  ShareExpirationMode,
  ShareResourceType,
  FileRecord,
  FilterRule,
  SourceRecord,
  SubscriptionCollection,
  SubscriptionSource,
  SubscriptionTarget,
  TemplateRecord,
} from "../types";

export const apiRoutes = new Hono<{ Bindings: SubStoreEnv }>();

type JsonMap = Record<string, unknown>;
type ApiContext = Context<{ Bindings: SubStoreEnv }>;

// Official frontend version this backend is compatible with; the UI
// string-compares it (> "2.14.48") to pick the sort endpoint.
const FRONTEND_VERSION = "2.35.1";
const MAX_REQUEST_CONCURRENCY = 6;
const MAX_SHARE_LIFETIME_MS = 365 * 24 * 60 * 60 * 1000;
// A Sub-Store frontend served from another origin may select this
// deployment as its backend （后端管理）. Auth is a bearer token, never
// cookies, so a wildcard origin does not weaken it; preflights carry no
// token and must be answered before requireAdmin.
//
// One exception: GET /api/file/:name is the token-bearing generated-file
// download, not an admin call. It gets no CORS grant at all, so a random
// web page that somehow learns a file link cannot read the body
// cross-origin; non-browser clients and same-origin fetches are
// unaffected. The admin PATCH/DELETE on the same path keep the wildcard
// so a cross-origin frontend can still manage files.
const isFileDownloadPath = (path: string) => /^\/api\/file\/[^/]+$/.test(path);
const isFileDownload = (c: ApiContext) => c.req.method === "GET" && isFileDownloadPath(c.req.path);
apiRoutes.use("*", async (c, next) => {
  if (c.req.method === "OPTIONS") {
    const requestedMethod = (c.req.header("access-control-request-method") || "").toUpperCase();
    if (isFileDownloadPath(c.req.path) && (requestedMethod === "GET" || requestedMethod === "")) {
      return new Response(null, { status: 204, headers: { Vary: "Origin" } });
    }
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Sub-Store-Token",
        "Access-Control-Max-Age": "86400",
      },
    });
  }
  await next();
  if (isFileDownload(c)) c.res.headers.delete("Access-Control-Allow-Origin");
  else c.res.headers.set("Access-Control-Allow-Origin", "*");
});
apiRoutes.use("*", async (c, next) => {
  // GET /api/file/:name is the generated-file download: like subscription
  // downloads it authenticates with the download token (or the admin
  // token), so the admin-only middleware must not block it first.
  if (isFileDownload(c)) return next();
  const startedAt = Date.now();
  const invalid = await requireAdmin(c);
  if (invalid) {
    logAdminAudit(c, 401, startedAt);
    return invalid;
  }
  // Audit authenticated mutations plus the sensitive GETs that hand out
  // credentials (backup export, token-bearing download links). Plain
  // reads are not logged; logAdminAudit never sees bodies or tokens.
  const audited =
    ["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method) ||
    c.req.path === "/api/storage" ||
    c.req.path.startsWith("/api/link/");
  try {
    await next();
  } catch (error) {
    if (audited) logAdminAudit(c, 500, startedAt);
    throw error;
  }
  if (audited) logAdminAudit(c, c.res.status, startedAt);
});
// ETag/304 for safe admin JSON GETs. Cache-Control stays no-store: the
// tag only lets an explicit client revalidate with If-None-Match and skip
// the body transfer; nothing is stored by browsers or shared caches.
// Excluded: the file download (already ETagged, and share-counted), the
// backup export and token links (credential-bearing attachments/links),
// flow lookups (upstream-dynamic) and cache refresh (a GET with a side
// effect must never look like a no-op revalidation).
apiRoutes.use("*", async (c, next) => {
  await next();
  if (c.req.method !== "GET" || c.res.status !== 200) return;
  if (/^\/api\/(?:file\/|storage$|link\/|source\/flow\/|utils\/refresh$)/.test(c.req.path)) return;
  if (c.res.headers.has("etag") || c.res.headers.has("content-disposition")) return;
  if (!(c.res.headers.get("content-type") || "").includes("application/json")) return;
  const body = await c.res.clone().text();
  // Hashing a multi-MiB list body costs more than re-sending it saves.
  if (body.length > 4 * 1024 * 1024) return;
  const etag = await etagForBody(body);
  c.res.headers.set("etag", etag);
  c.res.headers.set("cache-control", "no-store");
  if (ifNoneMatchMatches(c.req.header("if-none-match"), etag)) {
    const headers = new Headers({ etag, "cache-control": "no-store" });
    const truncated = c.res.headers.get("x-sub-store-list-truncated");
    if (truncated) headers.set("x-sub-store-list-truncated", truncated);
    c.res = new Response(null, { status: 304, headers });
  }
});
apiRoutes.use(
  "*",
  bodyLimit({
    maxSize: MAX_API_BODY_BYTES,
    onError: (c) => failed(c, "Request body is too large", 413),
  }),
);

/**
 * Cap one admin list response. Callers fetch cap+1 rows so truncation is
 * detected and reported (x-sub-store-list-truncated) instead of silently
 * dropping the tail; internal full reads never go through here.
 */
function cappedList<T>(c: ApiContext, items: T[], cap = MAX_LIST_ITEMS): T[] {
  if (items.length <= cap) return items;
  c.header("x-sub-store-list-truncated", "true");
  return items.slice(0, cap);
}

apiRoutes.get("/env", async (c) => success(c, envPayload(c.env)));
// Official frontend probes /api/utils/env
apiRoutes.get("/utils/env", async (c) => success(c, envPayload(c.env)));
apiRoutes.get("/scripts", async (c) => success(c, listScriptMetadata()));
// Official frontend refreshCache probes GET /api/utils/refresh; the POST
// alias names the same operation explicitly. Both clear every cached
// upstream response — remote subscriptions, remote files, remote user
// scripts and source flow info (positive and negative entries) — so the
// next download/flow query refetches upstream instead of serving a
// cached body or a remembered failure.
// Cache deletes count as subrequests, so attempted deletes are capped
// by the configured subrequest limit minus the D1 reads below (a
// disabled limit still caps at a generous bound); namespaces are
// interleaved so truncation cannot starve one cache type entirely, and
// a truncated refresh says so (truncated/skipped) instead of pretending
// everything was cleared.
const MAX_CACHE_CLEAR_DELETES = 500;
const refreshCacheHandler = async (c: ApiContext) => {
  try {
    const [sources, collections, files, settings] = await Promise.all([
      listSources(c.env),
      listCollections(c.env),
      listFiles(c.env),
      getSettings(c.env),
    ]);
    const [sourceKeys, fileKeys, scriptKeys, flowKeys] = await Promise.all([
      remoteSubscriptionCacheKeys(
        sources.map(sourceToSubscription),
        settings,
        c.req.header("user-agent") || "",
      ),
      remoteFileCacheKeys(files, settings),
      remoteScriptCacheKeys([
        ...sources.map((source) => source.filters),
        ...collections.map((collection) => collection.filters),
      ]),
      flowCacheKeys(sources, settings),
    ]);
    const limit = resolveSubrequestLimit(settings, c.env.SUB_STORE_SUBREQUEST_LIMIT);
    const maxDeletes =
      limit === undefined
        ? MAX_CACHE_CLEAR_DELETES
        : Math.max(0, Math.min(MAX_CACHE_CLEAR_DELETES, limit - 4));
    const result = await clearCacheKeys(
      interleaveCacheEntries([
        sourceKeys.entries,
        fileKeys.entries,
        scriptKeys.entries,
        flowKeys.entries,
      ]),
      maxDeletes,
    );
    return success(c, {
      ...result,
      sources: sourceKeys.remoteSources,
      files: fileKeys.remoteFiles,
      scripts: scriptKeys.scriptUrls,
      flow: flowKeys.flowSources,
    });
  } catch (error) {
    return failed(
      c,
      `Failed to clear cache: ${error instanceof Error ? error.message : String(error)}`,
      500,
    );
  }
};

function interleaveCacheEntries(groups: CacheKeyEntry[][]): CacheKeyEntry[] {
  const output: CacheKeyEntry[] = [];
  const longest = Math.max(0, ...groups.map((group) => group.length));
  for (let index = 0; index < longest; index += 1) {
    for (const group of groups) {
      if (index < group.length) output.push(group[index]);
    }
  }
  return output;
}

/**
 * Flow cache keys for every source with a flow URL. The user agent is
 * part of the key material; sources without an explicit flowUserAgent
 * are tried with each default generation (flow default, general
 * default, built-in fallback), mirroring the subscription cache.
 */
async function flowCacheKeys(sources: SourceRecord[], settings: JsonMap) {
  const entries: CacheKeyEntry[] = [];
  let flowSources = 0;
  for (const sub of sources) {
    const parsed = parseFlowRequest(toApiSource(sub), settings);
    if (!parsed) continue;
    flowSources += 1;
    const explicitUa = stringValue(parseUrlArguments(sub.url).flowUserAgent);
    const userAgents = explicitUa
      ? [parsed.userAgent]
      : [
          ...new Set(
            [
              stringValue(settings.defaultFlowUserAgent),
              stringValue(settings.defaultUserAgent),
              "clash.meta/v1.19.24",
            ].filter(Boolean),
          ),
        ];
    for (const userAgent of userAgents) {
      const key = await flowCacheKey(sub, { ...parsed, userAgent });
      if (key) entries.push({ namespace: "flow", key });
    }
  }
  return { entries, flowSources };
}
apiRoutes.get("/utils/refresh", refreshCacheHandler);
apiRoutes.post("/utils/refresh-cache", refreshCacheHandler);
apiRoutes.post("/utils/age/key-pair", async (c) => {
  const input = await jsonObjectBody(c);
  const type = stringValue(input.type) || "x25519";
  if (type !== "x25519" && type !== "mlkem768-x25519") {
    return failed(c, "Unsupported age key type", 400);
  }
  return success(c, { type, ...generateAgeKeyPair(type) });
});
apiRoutes.post("/utils/age/public-key", async (c) => {
  const input = await jsonObjectBody(c);
  try {
    return success(c, {
      "age-public-key": deriveAgePublicKey(stringValue(input["age-secret-key"])),
    });
  } catch (error) {
    return failed(c, error instanceof AgeError ? error.message : "Invalid age secret key", 400);
  }
});
apiRoutes.post("/proxy/parse", async (c) => {
  const input = await jsonObjectBody(c);
  const target = normalizeTargetAlias(input.client || input.platform || input.target);
  if (!target) return failed(c, "Unsupported target", 400);
  const content = stringValue(input.data ?? input.content);
  if (!content) return failed(c, "Proxy content is required", 400);
  try {
    const budget = createProvisionalSubrequestBudget(c.env.SUB_STORE_SUBREQUEST_LIMIT);
    const settings = await getSettings(withCountedD1(c.env, budget));
    const result = await convertSubscriptionContent({
      content,
      target,
      filters: filterList(input.filters, input.process),
      settings,
      budget: applySubrequestSettings(budget, settings, c.env.SUB_STORE_SUBREQUEST_LIMIT),
      envSubrequestLimit: c.env.SUB_STORE_SUBREQUEST_LIMIT,
      waitUntil: waitUntilOf(c),
      selfHost: new URL(c.req.url).host,
    });
    return success(c, { par_res: result.content, ...result });
  } catch (error) {
    return failed(c, error instanceof Error ? error.message : String(error), 400);
  }
});
apiRoutes.post("/rule/parse", async (c) => {
  const input = await jsonObjectBody(c);
  const target = normalizeRuleTarget(input.client || input.platform || input.target);
  if (!target) return failed(c, "Unsupported rule target", 400);
  const content = stringValue(input.data ?? input.content);
  if (!content) return failed(c, "Rule content is required", 400);
  const result = convertRules(content, target);
  return success(c, { par_res: result.content, ...result });
});
apiRoutes.get("/settings", async (c) =>
  success(c, mergeSettings(defaultSettings(c.env), await getSettings(c.env))),
);
apiRoutes.patch("/settings", async (c) => {
  const input = await jsonObjectBody(c);
  const concurrency = normalizeRequestConcurrency(input.backendRequestConcurrency);
  if (concurrency === null)
    return failed(
      c,
      `Setting backendRequestConcurrency must be a number between 1 and ${MAX_REQUEST_CONCURRENCY}`,
      400,
    );
  if (concurrency !== undefined) input.backendRequestConcurrency = concurrency;
  const subrequestLimit = normalizeSubrequestLimit(input.subrequestLimit);
  if (subrequestLimit === null)
    return failed(
      c,
      "Setting subrequestLimit must be a number between 10 and 1000, or 0/off to disable",
      400,
    );
  if (subrequestLimit !== undefined) input.subrequestLimit = subrequestLimit;
  const settings = await updateSettings(c.env, input);
  return success(c, mergeSettings(defaultSettings(c.env), settings));
});
apiRoutes.get("/storage", async (c) => {
  const payload = await exportStorage(c.env);
  return new Response(JSON.stringify(payload, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="sub-store-cloudflare-backup-${new Date().toISOString().slice(0, 10)}.json"`,
    },
  });
});
apiRoutes.post("/storage", async (c) => {
  const input = await parseJsonOrText(c);
  try {
    return success(c, await importStorage(c.env, input));
  } catch (error) {
    if (error instanceof StorageImportError) return failed(c, error.message, 400);
    throw error;
  }
});

apiRoutes.get("/sources", async (c) =>
  success(
    c,
    cappedList(c, (await listSources(c.env, { limit: MAX_LIST_ITEMS + 1 })).map(toApiSource)),
  ),
);
apiRoutes.post("/sources", async (c) => {
  const input = await jsonObjectBody(c);
  if (input.contentOmitted === true)
    return failed(
      c,
      "Source content was omitted in the list response; fetch the source detail before copying it",
      400,
    );
  const payloadError = validateSourcePayload(input);
  if (payloadError) return failed(c, payloadError);
  const idError = validateRecordId(input.id || input.name, "Source");
  if (idError) return failed(c, idError);
  const source = fromApiSource(input);
  if (await getSource(c.env, source.id || "")) return failed(c, "Source id already exists", 409);
  const validationError = validateSource(source);
  if (validationError) return failed(c, validationError);
  return success(c, toApiSource(await upsertSource(c.env, source, { insertOnly: true })));
});
apiRoutes.put("/sources", async (c) => {
  const input = await jsonArrayBody(c);
  return success(
    c,
    cappedList(
      c,
      (
        await sortSources(
          c.env,
          input
            .map((item) => stringValue(objectValue(item).id || objectValue(item).name || item))
            .filter(Boolean),
        )
      ).map(toApiSource),
    ),
  );
});
apiRoutes.post("/sort/sources", async (c) =>
  success(c, cappedList(c, (await sortSources(c.env, await stringListBody(c))).map(toApiSource))),
);

apiRoutes.get("/sources/:name", async (c) => {
  const sub = await getSource(c.env, c.req.param("name"));
  if (!sub) return failed(c, "Source not found", 404);
  return success(c, toApiSource(sub));
});
apiRoutes.patch("/sources/:name", async (c) => {
  const existing = await getSource(c.env, c.req.param("name"));
  if (!existing) return failed(c, "Source not found", 404);
  const input = await jsonObjectBody(c);
  const payloadError = validateSourcePayload(input, true);
  if (payloadError) return failed(c, payloadError);
  const source = mergeSource(existing, fromApiSource(input, true));
  // A PATCH carrying a different id renames the record (references follow).
  const validationError = validateSource(source);
  if (validationError) return failed(c, validationError);
  const renamed = source.id !== existing.id;
  if (renamed && (await getSource(c.env, source.id || "")))
    return failed(c, "Source id already exists", 409);
  return success(
    c,
    toApiSource(
      await upsertSource(c.env, source, {
        expectedUpdatedAt: existing.updatedAt,
        ...(renamed ? { renameFrom: existing.id } : {}),
      }),
    ),
  );
});
apiRoutes.delete("/sources/:name", async (c) => {
  const existing = await getSource(c.env, c.req.param("name"));
  if (!existing) return failed(c, "Source not found", 404);
  const mode = parseDeleteMode(c);
  if (!mode) return failed(c, "Delete mode must be archive or permanent", 400);
  const references = (await listCollections(c.env))
    .filter((collection) => collection.sourceIds.includes(existing.id))
    .map((collection) => collection.id);
  const fileReferences = await fileReferencesTo(c.env, "source", existing.id, existing.name);
  if (references.length > 0 || fileReferences.length > 0) {
    const parts = [
      ...(references.length > 0 ? [`collections: ${references.join(", ")}`] : []),
      ...(fileReferences.length > 0 ? [`files: ${fileReferences.join(", ")}`] : []),
    ];
    return failed(c, `Source is used by ${parts.join("; ")}`, 409);
  }
  await deleteResource(
    c.env,
    "source",
    existing.id,
    existing,
    [
      c.env.DB.prepare("DELETE FROM sources WHERE id = ?").bind(existing.id),
      deleteResourceGrantsStatement(c.env, "source", existing.id),
      // Permanent delete also drops legacy short-token grandfather
      // records; archiving keeps them for a later restore.
      ...(mode === "permanent"
        ? [deleteLegacyShareTokensForResourceStatement(c.env, "source", existing.id)]
        : []),
    ],
    mode,
  );
  return success(c, { deleted: true, mode, references: [] });
});

apiRoutes.get("/collections", async (c) =>
  success(
    c,
    cappedList(
      c,
      (await listCollections(c.env, { limit: MAX_LIST_ITEMS + 1 })).map(toApiCollection),
    ),
  ),
);
apiRoutes.post("/collections", async (c) => {
  const input = await jsonObjectBody(c);
  const payloadError = validateCollectionPayload(input);
  if (payloadError) return failed(c, payloadError);
  const idError = validateRecordId(input.id || input.name, "Collection");
  if (idError) return failed(c, idError);
  const collection = fromApiCollection(input);
  if (await getCollection(c.env, collection.id || ""))
    return failed(c, "Collection id already exists", 409);
  const validationError = await validateCollection(c.env, collection);
  if (validationError) return failed(c, validationError);
  return success(
    c,
    toApiCollection(await upsertCollection(c.env, collection, { insertOnly: true })),
  );
});
apiRoutes.put("/collections", async (c) => {
  const input = await jsonArrayBody(c);
  return success(
    c,
    cappedList(
      c,
      (
        await sortCollections(
          c.env,
          input
            .map((item) => stringValue(objectValue(item).id || objectValue(item).name || item))
            .filter(Boolean),
        )
      ).map(toApiCollection),
    ),
  );
});
apiRoutes.post("/sort/collections", async (c) =>
  success(
    c,
    cappedList(c, (await sortCollections(c.env, await stringListBody(c))).map(toApiCollection)),
  ),
);

apiRoutes.get("/collections/:name", async (c) => {
  const collection = await getCollection(c.env, c.req.param("name"));
  if (!collection) return failed(c, "Collection not found", 404);
  return success(c, toApiCollection(collection));
});
apiRoutes.patch("/collections/:name", async (c) => {
  const existing = await getCollection(c.env, c.req.param("name"));
  if (!existing) return failed(c, "Collection not found", 404);
  const input = await jsonObjectBody(c);
  const payloadError = validateCollectionPayload(input, true);
  if (payloadError) return failed(c, payloadError);
  const collection = mergeCollection(existing, fromApiCollection(input, true));
  // A PATCH carrying a different id renames the record (references follow).
  const validationError = await validateCollection(c.env, collection);
  if (validationError) return failed(c, validationError);
  const renamed = collection.id !== existing.id;
  if (renamed && (await getCollection(c.env, collection.id || "")))
    return failed(c, "Collection id already exists", 409);
  return success(
    c,
    toApiCollection(
      await upsertCollection(c.env, collection, {
        expectedUpdatedAt: existing.updatedAt,
        ...(renamed ? { renameFrom: existing.id } : {}),
      }),
    ),
  );
});
apiRoutes.delete("/collections/:name", async (c) => {
  const existing = await getCollection(c.env, c.req.param("name"));
  if (!existing) return failed(c, "Collection not found", 404);
  const mode = parseDeleteMode(c);
  if (!mode) return failed(c, "Delete mode must be archive or permanent", 400);
  const fileReferences = await fileReferencesTo(c.env, "collection", existing.id, existing.name);
  if (fileReferences.length > 0) {
    return failed(c, `Collection is used by files: ${fileReferences.join(", ")}`, 409);
  }
  await deleteResource(
    c.env,
    "collection",
    existing.id,
    existing,
    [
      c.env.DB.prepare("DELETE FROM collections WHERE id = ?").bind(existing.id),
      deleteResourceGrantsStatement(c.env, "collection", existing.id),
      // Permanent delete also drops legacy short-token grandfather
      // records; archiving keeps them for a later restore.
      ...(mode === "permanent"
        ? [deleteLegacyShareTokensForResourceStatement(c.env, "collection", existing.id)]
        : []),
    ],
    mode,
  );
  return success(c, { deleted: true, mode, references: [] });
});

apiRoutes.get("/templates", async (c) =>
  success(
    c,
    cappedList(c, (await listTemplates(c.env, { limit: MAX_LIST_ITEMS + 1 })).map(toApiTemplate)),
  ),
);
apiRoutes.post("/templates", async (c) => {
  try {
    const input = await parseJsonOrText(c);
    if (!stringValue(input.name || input.id)) return failed(c, "Template name is required");
    return success(
      c,
      toApiTemplate(await upsertTemplate(c.env, fromApiTemplate(input), { insertOnly: true })),
    );
  } catch (error) {
    return failed(
      c,
      error instanceof Error ? error.message : String(error),
      errorStatus(error, 400),
    );
  }
});
apiRoutes.get("/templates/:name", async (c) => {
  const template = await getTemplate(c.env, c.req.param("name"));
  if (!template) return failed(c, "Template not found", 404);
  return success(c, toApiTemplate(template));
});
apiRoutes.patch("/templates/:name", async (c) => {
  try {
    const existing = await getTemplate(c.env, c.req.param("name"));
    if (!existing) return failed(c, "Template not found", 404);
    const input = await parseJsonOrText(c);
    const next =
      input.configOmitted === true
        ? {
            id: existing.id,
            name: stringValue(input.name) || existing.name,
            target: normalizeTargetValue(input.target || existing.target),
            config: existing.config,
          }
        : { ...fromApiTemplate(input), id: existing.id };
    return success(
      c,
      toApiTemplate(await upsertTemplate(c.env, next, { expectedUpdatedAt: existing.updatedAt })),
    );
  } catch (error) {
    return failed(
      c,
      error instanceof Error ? error.message : String(error),
      errorStatus(error, 400),
    );
  }
});
apiRoutes.delete("/templates/:name", async (c) => {
  try {
    const existing = await getTemplate(c.env, c.req.param("name"));
    if (!existing) return failed(c, "Template not found", 404);
    if (BUILTIN_TEMPLATE_IDS.has(existing.id))
      return failed(c, "Built-in templates cannot be deleted", 400);
    const mode = parseDeleteMode(c);
    if (!mode) return failed(c, "Delete mode must be archive or permanent", 400);
    const references = (await listCollections(c.env))
      .filter((collection) => collection.templateId === existing.id)
      .map((collection) => collection.id);
    if (references.length > 0) {
      return failed(c, `Template is used by collections: ${references.join(", ")}`, 409);
    }
    await deleteResource(
      c.env,
      "template",
      existing.id,
      existing,
      c.env.DB.prepare("DELETE FROM templates WHERE id = ?").bind(existing.id),
      mode,
    );
    return success(c, { deleted: true, mode, references: [] });
  } catch (error) {
    return failed(
      c,
      error instanceof Error ? error.message : String(error),
      errorStatus(error, 400),
    );
  }
});

// Managed files. /files is the summary list (content omitted, see
// contentOmitted) the panel loads at init; wholeFiles keeps the official
// whole-record semantics for callers that really need every body, and
// /wholeFile/:name is the lazy detail.
apiRoutes.get("/files", async (c) =>
  success(c, cappedList(c, (await listFiles(c.env, { limit: MAX_LIST_ITEMS + 1 })).map(toApiFile))),
);
apiRoutes.get("/wholeFiles", async (c) =>
  success(
    c,
    cappedList(
      c,
      (await listFiles(c.env, { includeContent: true, limit: MAX_WHOLE_FILE_LIST_ITEMS + 1 })).map(
        toApiFile,
      ),
      MAX_WHOLE_FILE_LIST_ITEMS,
    ),
  ),
);
apiRoutes.post("/files", async (c) => {
  const input = await jsonObjectBody(c);
  if (input.contentOmitted === true)
    return failed(
      c,
      "File content was omitted in the list response; fetch the file detail before copying it",
      400,
    );
  const file = fromApiFile(input);
  const validationError = validateFile(file);
  if (validationError) return failed(c, validationError);
  if (await getFile(c.env, file.name || "")) return failed(c, "File name already exists", 409);
  try {
    return success(c, toApiFile(await upsertFile(c.env, file, { insertOnly: true })));
  } catch (error) {
    return failed(
      c,
      error instanceof Error ? error.message : String(error),
      errorStatus(error, 400),
    );
  }
});
apiRoutes.put("/files", async (c) => {
  const input = await jsonArrayBody(c);
  return success(
    c,
    cappedList(
      c,
      (
        await sortFiles(
          c.env,
          input.map((item) => stringValue(objectValue(item).name || item)).filter(Boolean),
        )
      ).map(toApiFile),
    ),
  );
});
apiRoutes.post("/sort/files", async (c) =>
  success(c, cappedList(c, (await sortFiles(c.env, await stringListBody(c))).map(toApiFile))),
);

apiRoutes.get("/wholeFile/:name", async (c) => {
  const file = await getFile(c.env, c.req.param("name"));
  if (!file) return failed(c, "File not found", 404);
  if (c.req.query("raw")) {
    // Config export: the whole record as a downloadable JSON document.
    return new Response(JSON.stringify(toApiFile(file), null, 2), {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="sub-store_file_${encodeURIComponent(file.name)}.json"`,
      },
    });
  }
  return success(c, toApiFile(file));
});

// Generated-file download. Token auth like subscription downloads: the main
// download token via ?token=, or the admin token as a bearer header.
apiRoutes.get("/file/:name", async (c) => {
  const token = c.req.query("token");
  const budget = createProvisionalSubrequestBudget(c.env.SUB_STORE_SUBREQUEST_LIMIT);
  const env = withCountedD1(c.env, budget);
  // File and settings load while the main-token check runs; the share
  // peek only happens for non-main tokens, so main downloads do not
  // pay for a grant query they would ignore.
  const [mainAuthorized, file, settings] = await Promise.all([
    (async () =>
      (await isTokenValid(c.env.DOWNLOAD_TOKEN, token)) ||
      (await isTokenValid(c.env.ADMIN_TOKEN, getBearerToken(c))))(),
    getFile(env, c.req.param("name")),
    getSettings(env),
  ]);
  const effectiveBudget = applySubrequestSettings(
    budget,
    settings,
    c.env.SUB_STORE_SUBREQUEST_LIMIT,
  );
  // A file share token also works here and spends one use, like /share/file.
  const peekedGrant = mainAuthorized
    ? undefined
    : await peekShareDownload(env, token, "file", c.req.param("name"));
  if (!mainAuthorized && !peekedGrant) return failed(c, "Download token is invalid", 403);
  // A missing file must not spend a counted share.
  if (!file) return failed(c, "File not found", 404);
  const shareGrant = peekedGrant ? await consumeShareDownload(env, peekedGrant) : undefined;
  if (peekedGrant && !shareGrant) return failed(c, "Download token is invalid", 403);
  try {
    const generated = await generateFileContent(env, file, {
      requestUrl: new URL(c.req.url),
      settings,
      budget: effectiveBudget ?? null,
      waitUntil: waitUntilOf(c),
    });
    const agePublicKey =
      shareGrant?.agePublicKey?.trim() || stringValue(file.meta["age-public-key"]).trim();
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
    if (error instanceof SubrequestBudgetError) return failed(c, error.message, 500);
    // A file share token is outward-facing like /share/file; the main
    // download/admin tokens keep the detailed error.
    if (shareGrant) return outwardFailed(c, error, "share-file");
    return failed(c, error instanceof Error ? error.message : String(error), 500);
  }
});

apiRoutes.patch("/file/:name", async (c) => {
  const existing = await getFile(c.env, c.req.param("name"));
  if (!existing) return failed(c, "File not found", 404);
  const input = await jsonObjectBody(c);
  const next = { ...existing, ...fromApiFile(input, existing) };
  const validationError = validateFile(next);
  if (validationError) return failed(c, validationError);
  try {
    if (next.name !== existing.name) {
      if (await getFile(c.env, next.name)) return failed(c, "File name already exists", 409);
      // Rename keeps the original creation order; the old row goes in
      // the same batch. The insert is insert-only and the delete/grant
      // rename only run when that exact new row landed, so a rename
      // racing a create of the target name cannot delete the old file
      // or move its shares onto someone else's file.
      const { file, statement } = await prepareFileUpsert(c.env, next, {
        createdAt: existing.createdAt,
        insertOnly: true,
      });
      const landed =
        "EXISTS (SELECT 1 FROM files WHERE id = ? AND created_at = ? AND updated_at = ?)";
      const results = await c.env.DB.batch([
        statement,
        c.env.DB.prepare(`DELETE FROM files WHERE id = ? AND ${landed}`).bind(
          existing.name,
          file.name,
          file.createdAt,
          file.updatedAt,
        ),
        c.env.DB.prepare(
          `UPDATE download_grants SET resource_id = ?, updated_at = ?
           WHERE resource_type = 'file' AND resource_id = ? AND ${landed}`,
        ).bind(next.name, Date.now(), existing.name, file.name, file.createdAt, file.updatedAt),
        // Legacy short-token records follow the file, or the old name
        // would keep the grandfather permission and the new name lose it.
        c.env.DB.prepare(
          `UPDATE legacy_share_tokens SET resource_id = ?
           WHERE resource_type = 'file' AND resource_id = ? AND ${landed}`,
        ).bind(next.name, existing.name, file.name, file.createdAt, file.updatedAt),
      ]);
      if (results[0].meta.changes === 0) return failed(c, "File name already exists", 409);
      return success(c, toApiFile(file));
    }
    return success(
      c,
      toApiFile(await upsertFile(c.env, next, { expectedUpdatedAt: existing.updatedAt })),
    );
  } catch (error) {
    return failed(
      c,
      error instanceof Error ? error.message : String(error),
      errorStatus(error, 400),
    );
  }
});

apiRoutes.delete("/file/:name", async (c) => {
  const existing = await getFile(c.env, c.req.param("name"));
  if (!existing) return failed(c, "File not found", 404);
  const mode = parseDeleteMode(c);
  if (!mode) return failed(c, "Delete mode must be archive or permanent", 400);
  const references = (await listFiles(c.env))
    .filter((file) => file.name !== existing.name && fileReferencesFile(file, existing.name))
    .map((file) => file.name);
  if (references.length > 0) {
    return failed(c, `File is used by files: ${references.join(", ")}`, 409);
  }
  await deleteResource(
    c.env,
    "file",
    existing.name,
    toApiFile(existing),
    [
      c.env.DB.prepare("DELETE FROM files WHERE id = ?").bind(existing.name),
      deleteResourceGrantsStatement(c.env, "file", existing.name),
      // Permanent delete also drops legacy short-token grandfather
      // records; archiving keeps them for a later restore.
      ...(mode === "permanent"
        ? [deleteLegacyShareTokensForResourceStatement(c.env, "file", existing.name)]
        : []),
    ],
    mode,
  );
  return success(c, { deleted: true, mode, references: [] });
});

apiRoutes.post("/preview/file", async (c) => {
  const input = await jsonObjectBody(c);
  const file = { ...fromApiFile(input), createdAt: 0, updatedAt: 0 } as FileRecord;
  const validationError = validateFile(file, true);
  if (validationError) return failed(c, validationError);
  try {
    const budget = createProvisionalSubrequestBudget(c.env.SUB_STORE_SUBREQUEST_LIMIT);
    const env = withCountedD1(c.env, budget);
    const settings = await getSettings(env);
    const generated = await generateFileContent(env, file, {
      requestUrl: new URL(c.req.url),
      settings,
      budget: applySubrequestSettings(budget, settings, c.env.SUB_STORE_SUBREQUEST_LIMIT) ?? null,
      waitUntil: waitUntilOf(c),
    });
    return success(c, { original: file.content || "", processed: generated.body });
  } catch (error) {
    return failed(c, error instanceof Error ? error.message : String(error), 400);
  }
});

apiRoutes.get("/link/file/:name", async (c) => {
  const file = await getFile(c.env, c.req.param("name"));
  if (!file) return failed(c, "File not found", 404);
  // File downloads live on the admin origin: the public download host only
  // serves /download/* paths.
  const url = new URL(`/api/file/${encodeURIComponent(file.name)}`, new URL(c.req.url).origin);
  if (c.env.DOWNLOAD_TOKEN) url.searchParams.set("token", c.env.DOWNLOAD_TOKEN);
  const link = url.toString();
  return success(c, {
    url: link,
    subscriptionUrl: link,
    path: `/api/file/${encodeURIComponent(file.name)}`,
    tokenIncluded: Boolean(c.env.DOWNLOAD_TOKEN),
  });
});

apiRoutes.get("/shares", async (c) =>
  success(
    c,
    cappedList(
      c,
      await listDownloadGrants(c.env, {
        limit: MAX_LIST_ITEMS + 1,
        excludeFile: true,
      }),
    ),
  ),
);
apiRoutes.post("/shares", async (c) => {
  const input = await jsonObjectBody(c);
  const resourceType =
    input.resourceType === "collection"
      ? "collection"
      : input.resourceType === "source"
        ? "source"
        : undefined;
  const resourceId = stringValue(input.resourceId);
  if (!resourceType || !resourceId)
    return failed(c, "Share resourceType and resourceId are required", 400);
  const resourceExists =
    resourceType === "source"
      ? Boolean(await getSource(c.env, resourceId))
      : Boolean(await getCollection(c.env, resourceId));
  if (!resourceExists) return failed(c, "Share resource does not exist", 404);
  const target = input.target ? normalizeTargetAlias(input.target) : undefined;
  if (input.target && !target) return failed(c, "Unsupported target", 400);
  const expiresIn = numberValue(input.expiresIn, 0, 0, 365 * 24 * 60 * 60);
  const expiresAt = input.expiresAt
    ? numberValue(input.expiresAt, 0, Date.now() + 60_000, Date.now() + MAX_SHARE_LIFETIME_MS)
    : expiresIn > 0
      ? Date.now() + expiresIn * 1000
      : undefined;
  const created = await createDownloadGrant(c.env, { resourceType, resourceId, target, expiresAt });
  await pruneLegacyShareTokensForResource(c.env, resourceType, resourceId);
  const path = ["/download", resourceType, encodeURIComponent(resourceId), target]
    .filter(Boolean)
    .join("/");
  const url = new URL(path, getPublicBaseUrl(c));
  url.searchParams.set("token", created.token);
  return success(c, { ...created.grant, token: created.token, url: url.toString() });
});
apiRoutes.patch("/shares/:id", async (c) => {
  const input = await jsonObjectBody(c);
  // null clears the expiry; anything else must be a future timestamp within the same limit POST allows.
  let expiresAt: number | null | undefined;
  if (input.expiresAt === null) {
    expiresAt = null;
  } else if (input.expiresAt !== undefined) {
    expiresAt = parseShareExpiry(input.expiresAt);
    if (expiresAt === undefined)
      return failed(c, "Share expiresAt must be null or a future timestamp within 365 days", 400);
  }
  const updated = await updateDownloadGrant(c.env, c.req.param("id"), {
    enabled: typeof input.enabled === "boolean" ? input.enabled : undefined,
    expiresAt,
  });
  return updated ? success(c, updated) : failed(c, "Share not found", 404);
});
apiRoutes.delete("/shares/:id", async (c) => {
  const snapshot = await getDownloadGrantSnapshot(c.env, c.req.param("id"));
  if (!snapshot) return failed(c, "Share not found", 404);
  const mode = parseDeleteMode(c);
  if (!mode) return failed(c, "Delete mode must be archive or permanent", 400);
  await deleteResource(
    c.env,
    "share",
    snapshot.id,
    snapshot,
    [
      c.env.DB.prepare("DELETE FROM download_grants WHERE id = ?").bind(snapshot.id),
      ...(mode === "permanent"
        ? [
            deleteLegacyShareTokenStatement(
              c.env,
              snapshot.resourceType,
              snapshot.resourceId,
              snapshot.tokenHash,
            ),
          ]
        : []),
    ],
    mode,
  );
  return success(c, { deleted: true, mode });
});

// Official share management (/shares page). Same download_grants rows
// as the toolbox scoped shares above: a grant created in either place
// is listed, edited, toggled and deleted in the other. Legacy toolbox
// grants have no plain token, so they are addressed by grant id here
// (and that id also works as their /share token; the original toolbox
// link keeps working via its hash until the share is edited, which
// recreates it with the id as its custom token).
apiRoutes.get("/tokens", async (c) => {
  const type = shareResourceType(c.req.query("type"));
  const name = c.req.query("name");
  const shares = (await listShares(c.env)).filter(
    (share) => (!type || share.resourceType === type) && (!name || share.resourceId === name),
  );
  return success(c, cappedList(c, shares.map(toApiShare)));
});
apiRoutes.post("/token", async (c) => {
  const input = await jsonObjectBody(c);
  const payload = objectValue(input.payload);
  const options = objectValue(input.options);
  const resourceType = shareResourceType(payload.type);
  const resourceId = stringValue(payload.name).trim();
  if (!resourceType || !resourceId) return failed(c, "Share type and name are required", 400);
  const resourceExists =
    resourceType === "source"
      ? Boolean(await getSource(c.env, resourceId))
      : resourceType === "collection"
        ? Boolean(await getCollection(c.env, resourceId))
        : Boolean(await getFile(c.env, resourceId));
  if (!resourceExists) return failed(c, "Share resource does not exist", 404);

  const customToken = stringValue(payload.token).trim();
  if (customToken) {
    if (customToken.length > 256 || /[\s/?#]/.test(customToken)) {
      return failed(c, "Share token must be at most 256 characters without whitespace or /?#", 400);
    }
    // New custom tokens need a minimum length; pre-existing short
    // tokens (recorded by migration 0007) may keep theirs on edit.
    if (
      customToken.length < MIN_SHARE_TOKEN_LENGTH &&
      !(await isLegacyShareToken(c.env, resourceType, resourceId, customToken))
    ) {
      return failed(c, `Share token must be at least ${MIN_SHARE_TOKEN_LENGTH} characters`, 400);
    }
    // A share token equal to a main token would be shadowed by it and
    // never spend its count/expiry, so refuse it outright.
    if (customToken === c.env.DOWNLOAD_TOKEN || customToken === c.env.ADMIN_TOKEN) {
      return failed(c, "Share token must differ from the main tokens", 400);
    }
    if (await findShareByIdentity(c.env, resourceType, resourceId, customToken)) {
      return failed(c, "Share token already exists for this resource", 409);
    }
  }

  const agePublicKey = stringValue(payload["age-public-key"]).trim();
  if (agePublicKey) {
    try {
      parseAgeRecipient(agePublicKey);
    } catch {
      return failed(c, "Invalid age public key", 400);
    }
  }

  const expiration = parseShareExpiration(options);
  if ("error" in expiration) return failed(c, expiration.error, 400);

  const target = payload.target ? normalizeTargetAlias(payload.target) : undefined;
  if (payload.target && !target) return failed(c, "Unsupported target", 400);

  let created: Awaited<ReturnType<typeof createDownloadGrant>>;
  try {
    created = await createDownloadGrant(c.env, {
      resourceType,
      resourceId,
      token: customToken || undefined,
      target,
      enabled: typeof payload.enabled === "boolean" ? payload.enabled : undefined,
      displayName: stringValue(payload.displayName),
      remark: stringValue(payload.remark),
      tag: stringArray(payload.tag),
      icon: stringValue(payload.icon) || undefined,
      isIconColor: typeof payload.isIconColor === "boolean" ? payload.isIconColor : undefined,
      iconFit: stringValue(payload.iconFit) || undefined,
      agePublicKey: agePublicKey || undefined,
      sortOrder: Number.isSafeInteger(payload.sortOrder) ? Number(payload.sortOrder) : undefined,
      ...expiration,
    });
  } catch (error) {
    // The identity unique index (migration 0007) is the backstop for
    // concurrent creates that both passed the pre-check above.
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      return failed(c, "Share token already exists for this resource", 409);
    }
    throw error;
  }
  // A replacement share (e.g. editing a legacy short token to a long
  // one) leaves the grandfather record grant-less; prune it so the weak
  // token cannot be recreated later. A recreated short token's own
  // record is protected by the live-grant guard.
  await pruneLegacyShareTokensForResource(c.env, resourceType, resourceId);
  return success(c, toApiShare(created.grant!));
});
apiRoutes.patch("/token/:token", async (c) => {
  const input = await jsonObjectBody(c);
  const resourceType = shareResourceType(input.type);
  const resourceId = stringValue(input.name);
  if (!resourceType || !resourceId || typeof input.enabled !== "boolean") {
    return failed(c, "Share type, name and enabled are required", 400);
  }
  const existing = await findShareByIdentity(c.env, resourceType, resourceId, c.req.param("token"));
  if (!existing) return failed(c, "Share not found", 404);
  const updated = await updateDownloadGrant(c.env, existing.id, { enabled: input.enabled });
  return success(c, toApiShare(updated!));
});
apiRoutes.delete("/token/:token", async (c) => {
  const resourceType = shareResourceType(c.req.query("type"));
  const resourceId = c.req.query("name") || "";
  if (!resourceType || !resourceId) return failed(c, "Share type and name are required", 400);
  const existing = await findShareByIdentity(c.env, resourceType, resourceId, c.req.param("token"));
  if (!existing) return failed(c, "Share not found", 404);
  // No mode is the editor's delete-half of delete+create edit: it must
  // not archive. The delete dialog passes archive/permanent explicitly.
  const rawMode = c.req.query("mode");
  if (rawMode !== undefined && rawMode !== "archive" && rawMode !== "permanent") {
    return failed(c, "Delete mode must be archive or permanent", 400);
  }
  const mode = rawMode === "archive" ? "archive" : "permanent";
  await deleteResource(
    c.env,
    "share",
    existing.id,
    existing,
    [
      c.env.DB.prepare("DELETE FROM download_grants WHERE id = ?").bind(existing.id),
      // Only an explicit permanent delete drops the legacy short-token
      // record: no-mode is the editor's delete+create edit half, and
      // archive must keep it for restore.
      ...(rawMode === "permanent"
        ? [deleteLegacyShareTokenStatement(c.env, resourceType, resourceId, existing.tokenHash)]
        : []),
    ],
    mode,
  );
  return success(c, { deleted: true, mode });
});
apiRoutes.post("/sort/tokens", async (c) => {
  const sorted = await sortShares(c.env, await stringListBody(c));
  return success(c, cappedList(c, sorted.map(toApiShare)));
});

function shareResourceType(value: unknown): ShareResourceType | undefined {
  if (value === "sub" || value === "source") return "source";
  if (value === "col" || value === "collection") return "collection";
  if (value === "file") return "file";
  return undefined;
}

function toApiShare(share: DownloadGrantRecord) {
  // Legacy toolbox grants carry no mode: a set expiry reads as a
  // duration ending then, no expiry as lifetime.
  const legacyLifetime = !share.mode && !share.expiresAt && !share.count;
  return {
    id: share.id,
    type:
      share.resourceType === "source"
        ? "sub"
        : share.resourceType === "collection"
          ? "col"
          : "file",
    name: share.resourceId,
    displayName: share.displayName || null,
    remark: share.remark || null,
    tag: share.tag,
    icon: share.icon || null,
    isIconColor: share.isIconColor ?? null,
    iconFit: share.iconFit || null,
    token: share.token || share.id,
    "age-public-key": share.agePublicKey || null,
    mode: share.mode || (legacyLifetime ? "duration" : null),
    expiresIn: share.expiresIn || null,
    expiresValue: share.expiresValue || null,
    expiresUnit: share.expiresUnit || (legacyLifetime ? "lifetime" : null),
    expiresAt: share.expiresAt || null,
    exp: share.mode === "count" ? null : share.expiresAt || null,
    count: share.count || null,
    usedCount: share.usedCount,
    enabled: share.enabled,
    target: share.target || null,
    sortOrder: share.sortOrder,
    createdAt: share.createdAt,
  };
}

const SHARE_DURATION_UNITS: Record<string, number> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
  y: 31_536_000_000,
};
const MAX_OFFICIAL_SHARE_LIFETIME_MS = 100 * SHARE_DURATION_UNITS.y;

function parseShareExpiration(options: JsonMap):
  | { error: string }
  | {
      mode?: ShareExpirationMode;
      expiresAt?: number;
      expiresIn?: string;
      expiresValue?: string;
      expiresUnit?: string;
      count?: number;
      usedCount?: number;
    } {
  const mode = options.mode;
  if (mode !== undefined && mode !== "duration" && mode !== "datetime" && mode !== "count") {
    return { error: "Share expiration mode must be duration, datetime or count" };
  }
  if (mode === "count" || (mode === undefined && options.count !== undefined)) {
    const count = Number(options.count);
    const usedCount = options.usedCount === undefined ? 0 : Number(options.usedCount);
    if (!Number.isSafeInteger(count) || count <= 0) {
      return { error: "Share count must be a positive integer" };
    }
    if (!Number.isSafeInteger(usedCount) || usedCount < 0 || usedCount > count) {
      return { error: "Share usedCount must be an integer between 0 and count" };
    }
    return { mode: "count", count, usedCount };
  }
  if (
    mode === "datetime" ||
    (mode === undefined && options.exp !== undefined && options.exp !== null)
  ) {
    const exp = Number(options.exp);
    if (!Number.isFinite(exp) || exp <= 0 || exp > Date.now() + MAX_OFFICIAL_SHARE_LIFETIME_MS) {
      return { error: "Share exp must be a valid timestamp" };
    }
    return { mode: "datetime", expiresAt: Math.trunc(exp) };
  }
  const expiresUnit = stringValue(options.expiresUnit) || undefined;
  if (expiresUnit && !["day", "month", "season", "year", "lifetime"].includes(expiresUnit)) {
    return { error: "Share expiresUnit is invalid" };
  }
  const expiresValue =
    options.expiresValue === undefined || options.expiresValue === ""
      ? undefined
      : String(options.expiresValue);
  if (expiresUnit === "lifetime") {
    return { mode: "duration", expiresUnit, expiresValue };
  }
  const expiresIn = options.expiresIn === undefined ? undefined : String(options.expiresIn).trim();
  if (expiresIn) {
    const match = expiresIn.match(/^([\d.]+)(ms|s|m|h|d|w|y)$/i);
    const durationMs = match
      ? Number(match[1]) * SHARE_DURATION_UNITS[match[2].toLowerCase()]
      : Number.NaN;
    if (
      !Number.isFinite(durationMs) ||
      durationMs <= 0 ||
      durationMs > MAX_OFFICIAL_SHARE_LIFETIME_MS
    ) {
      return { error: "Share expiresIn is invalid" };
    }
    return {
      mode: "duration",
      expiresAt: Date.now() + Math.trunc(durationMs),
      expiresIn,
      expiresValue,
      expiresUnit,
    };
  }
  if (options.expiresAt !== undefined && options.expiresAt !== null) {
    const expiresAt = Number(options.expiresAt);
    if (
      !Number.isFinite(expiresAt) ||
      expiresAt <= 0 ||
      expiresAt > Date.now() + MAX_OFFICIAL_SHARE_LIFETIME_MS
    ) {
      return { error: "Share expiresAt is invalid" };
    }
    return { mode: "duration", expiresAt: Math.trunc(expiresAt), expiresValue, expiresUnit };
  }
  // No expiration options at all: lifetime, as the official backend.
  return { mode: "duration", expiresUnit: "lifetime", expiresValue };
}

// Batch tag management for the official TagManagerPopup. Mutations require
// the previewed expectedImpact so a concurrent edit surfaces as
// TAG_IMPACT_CHANGED instead of silently renaming more than was reviewed.
async function tagHandler(c: ApiContext, run: () => Promise<unknown>) {
  try {
    return success(c, await run());
  } catch (error) {
    if (error instanceof TagError) return failed(c, error.message, error.status, error.code);
    throw error;
  }
}

apiRoutes.get("/tags", async (c) => tagHandler(c, () => listTags(c.env)));
apiRoutes.post("/tags", async (c) => {
  const input = await jsonObjectBody(c);
  return tagHandler(c, () => createTag(c.env, input));
});
apiRoutes.post("/tags/preview", async (c) => {
  const input = await jsonObjectBody(c);
  return tagHandler(c, () => previewTagMutation(c.env, parseTagMutation(input)));
});
apiRoutes.post("/tags/order", async (c) => {
  const input = await jsonObjectBody(c);
  return tagHandler(c, () => updateTagOrder(c.env, input));
});
for (const action of ["rename", "merge", "delete"] as const) {
  apiRoutes.post(`/tags/${action}`, async (c) => {
    const input = await jsonObjectBody(c);
    return tagHandler(c, () =>
      mutateTags(c.env, parseTagMutation(input, action), input.expectedImpact),
    );
  });
}

// The toolbox recycle bin and the official archive page (/archives) are
// two views over the same recycle_bin rows: restoring or permanently
// deleting through either one is visible in the other.
apiRoutes.get("/recycle-bin", async (c) =>
  success(
    c,
    (await listRecycleBin(c.env)).map((entry) => {
      // The share snapshot carries its token hash for restore; the list
      // response must not hand it back to the browser.
      const { tokenHash: _tokenHash, ...snapshot } = entry.snapshot;
      return { ...entry, snapshot };
    }),
  ),
);
apiRoutes.get("/archives", async (c) =>
  success(c, (await listRecycleBin(c.env)).map(recycleEntryToArchiveEntry)),
);
apiRoutes.post("/sort/archives", async (c) =>
  success(
    c,
    (await sortRecycleBin(c.env, await stringListBody(c))).map(recycleEntryToArchiveEntry),
  ),
);

async function deleteRecycleEntryHandler(c: ApiContext) {
  const existing = await getRecycleBinEntry(c.env, c.req.param("id") || "");
  if (!existing) return failed(c, "Recycle entry not found", 404);
  await deleteRecycleBinEntry(c.env, existing.id);
  // Permanently discarding an archive also discards its legacy
  // short-token grandfather records (live grants are guard-protected).
  if (existing.resourceType === "share") {
    const snapshotType = shareResourceType(existing.snapshot.resourceType);
    const snapshotId = stringValue(existing.snapshot.resourceId);
    const tokenHash = stringValue(existing.snapshot.tokenHash);
    if (snapshotType && snapshotId && tokenHash) {
      await deleteLegacyShareTokenStatement(c.env, snapshotType, snapshotId, tokenHash).run();
    }
  } else if (
    existing.resourceType === "source" ||
    existing.resourceType === "collection" ||
    existing.resourceType === "file"
  ) {
    await pruneLegacyShareTokensForResource(c.env, existing.resourceType, existing.resourceId);
  }
  return success(c, { deleted: true });
}
// Hono handlers, not Express: async is required and supported.
apiRoutes.delete("/recycle-bin/:id", deleteRecycleEntryHandler); // oxlint-disable-line oxc/no-async-endpoint-handlers
apiRoutes.delete("/archives/:id", deleteRecycleEntryHandler); // oxlint-disable-line oxc/no-async-endpoint-handlers

async function restoreRecycleEntryHandler(c: ApiContext) {
  const entry = await getRecycleBinEntry(c.env, c.req.param("id") || "");
  if (!entry) return failed(c, "Recycle entry not found", 404);
  try {
    // The upsert and the recycle entry removal run in one D1 batch so a failure cannot lose or duplicate the entry.
    const createdAt = Number(entry.snapshot.createdAt) || undefined;
    let restore: D1PreparedStatement;
    // Insert-only restore plus a recycle delete conditioned on that
    // exact row landing: a restore racing a create of the same id
    // keeps the archive entry instead of deleting it unrestored.
    let landedDelete: D1PreparedStatement | undefined;
    const conditionalRecycleDelete = (
      table: string,
      record: { createdAt: number; updatedAt: number },
    ) =>
      c.env.DB.prepare(
        `DELETE FROM recycle_bin WHERE id = ? AND EXISTS (
           SELECT 1 FROM ${table} WHERE id = ? AND created_at = ? AND updated_at = ?
         )`,
      ).bind(entry.id, entry.resourceId, record.createdAt, record.updatedAt);
    if (entry.resourceType === "source") {
      if (await getSource(c.env, entry.resourceId))
        return failed(c, "Source id already exists", 409);
      const prepared = await prepareSourceUpsert(c.env, entry.snapshot, {
        createdAt,
        insertOnly: true,
      });
      restore = prepared.statement;
      landedDelete = conditionalRecycleDelete("sources", prepared.source);
    } else if (entry.resourceType === "collection") {
      if (await getCollection(c.env, entry.resourceId))
        return failed(c, "Collection id already exists", 409);
      const validationError = await validateCollection(c.env, entry.snapshot);
      if (validationError) return failed(c, validationError, 409);
      const prepared = await prepareCollectionUpsert(c.env, entry.snapshot, {
        createdAt,
        insertOnly: true,
      });
      restore = prepared.statement;
      landedDelete = conditionalRecycleDelete("collections", prepared.collection);
    } else if (entry.resourceType === "template") {
      if (await getTemplate(c.env, entry.resourceId))
        return failed(c, "Template id already exists", 409);
      const prepared = await prepareTemplateUpsert(c.env, entry.snapshot, {
        createdAt,
        insertOnly: true,
      });
      restore = prepared.statement;
      landedDelete = conditionalRecycleDelete("templates", prepared.template);
    } else if (entry.resourceType === "file") {
      if (await getFile(c.env, entry.resourceId)) return failed(c, "File name already exists", 409);
      const prepared = await prepareFileUpsert(c.env, fromApiFile(entry.snapshot), {
        createdAt,
        insertOnly: true,
      });
      restore = prepared.statement;
      landedDelete = conditionalRecycleDelete("files", prepared.file);
    } else {
      if (await getDownloadGrant(c.env, entry.resourceId))
        return failed(c, "Share id already exists", 409);
      restore = restoreDownloadGrantStatement(c.env, entry.snapshot);
    }
    const results = await c.env.DB.batch([
      restore,
      landedDelete ?? recycleBinDeleteStatement(c.env, entry.id),
    ]);
    if (landedDelete && results[0].meta.changes === 0) {
      return failed(c, "A record with this id already exists", 409);
    }
    return success(c, {
      restored: true,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId,
    });
  } catch (error) {
    return failed(
      c,
      error instanceof Error ? error.message : String(error),
      errorStatus(error, 409),
    );
  }
}
apiRoutes.post("/recycle-bin/:id/restore", restoreRecycleEntryHandler); // oxlint-disable-line oxc/no-async-endpoint-handlers
apiRoutes.post("/archives/:id/restore", restoreRecycleEntryHandler); // oxlint-disable-line oxc/no-async-endpoint-handlers

const DEFAULT_NODE_INFO_API_URL = "https://ipwho.is/{ip}";
/**
 * Fallback IP-info providers used when the configured URL is the
 * default: ipwho.is rate-limits shared Worker egress IPs, so a single
 * provider made the IP API tab fail outright. A custom configured URL
 * is used alone, exactly as set.
 */
const NODE_INFO_FALLBACK_URLS = [
  "https://api.ip.sb/geoip/{ip}",
  "https://ipinfo.io/{ip}/json",
  "https://ipapi.co/{ip}/json/",
];
const NODE_INFO_CACHE_TTL_MS = 10 * 60 * 1000;
const nodeInfoCache = new Map<string, { at: number; data: JsonMap }>();

apiRoutes.post("/utils/node-info", async (c) => {
  const input = await jsonObjectBody(c);
  const server = normalizeNodeServer(stringValue(input.server));
  if (!server) return failed(c, "Node server is required", 400);
  const settings = await getSettings(c.env);
  const configured = stringValue(settings.nodeInfoApiUrl) || DEFAULT_NODE_INFO_API_URL;
  if (!configured.startsWith("https://") || !configured.includes("{ip}"))
    return failed(c, "Node info API must be an HTTPS URL containing {ip}", 400);
  // Bounded like every other upstream call: a hung provider or DoH
  // endpoint must not pin the request, and bodies are size-capped.
  const timeout = Math.min(numberValue(settings.defaultTimeout, 10000, 1000, 120000), 10000);
  // DoH and provider calls are serial under one total deadline;
  // each attempt is capped so a hung first provider still leaves
  // budget for the fallbacks.
  const deadline = createFetchDeadline(timeout);
  const attemptTimeout = Math.min(timeout, 4000);
  const selfHost = new URL(c.req.url).host;
  try {
    const ip = await resolveServerIp(server, attemptTimeout, deadline, selfHost);
    const cached = nodeInfoCache.get(ip);
    if (cached && Date.now() - cached.at < NODE_INFO_CACHE_TTL_MS) return success(c, cached.data);
    const urls =
      configured === DEFAULT_NODE_INFO_API_URL
        ? [configured, ...NODE_INFO_FALLBACK_URLS]
        : [configured];
    let lastError: Error | undefined;
    for (const url of urls) {
      try {
        const body = await fetchTextWithTimeout(
          url.replace("{ip}", encodeURIComponent(ip)),
          {
            headers: { accept: "application/json", "user-agent": "Sub-Store-Cloudflare/1.0" },
          },
          attemptTimeout,
          MAX_FLOW_RESPONSE_BYTES,
          "Node info response",
          (status) => `Node info provider failed: ${status}`,
          deadline,
          selfHost,
        );
        const data = normalizeNodeInfo(JSON.parse(body) as JsonMap, ip);
        if (!data) throw new Error("Node info lookup failed");
        if (nodeInfoCache.size >= 256) nodeInfoCache.clear();
        nodeInfoCache.set(ip, { at: Date.now(), data });
        return success(c, data);
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        logUpstreamFailure("node-info", lastError, url);
        if (deadline.deadlineAt - Date.now() <= 0) break;
      }
    }
    throw lastError ?? new Error("Node info lookup failed");
  } catch (error) {
    return failed(c, error instanceof Error ? error.message : String(error), 502);
  }
});

/** Strip brackets/port some node parsers leave on the server field. */
function normalizeNodeServer(raw: string): string {
  const value = raw.trim();
  const bracketed = value.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracketed) return bracketed[1];
  const hostPort = value.match(/^([^:]+):\d+$/);
  if (hostPort) return hostPort[1];
  return value.replace(/^\[|\]$/g, "");
}

/**
 * Normalize ipwho.is / ip.sb / ipinfo.io / ipapi.co shapes into one.
 * Returns undefined for provider error payloads (success:false,
 * error:true, rate-limit bodies) so the next fallback is tried.
 */
function normalizeNodeInfo(data: JsonMap, ip: string): JsonMap | undefined {
  if (!data || typeof data !== "object") return undefined;
  if (data.success === false || data.error === true || data.error === "true") return undefined;
  const country =
    stringValue(data.country) || stringValue(data.country_name) || stringValue(data.countryName);
  const city = stringValue(data.city) || stringValue(data.cityName);
  if (!country && !city) return undefined;
  const connection = { ...objectValue(data.connection) };
  if (!Object.keys(connection).length) {
    const org =
      stringValue(data.asn_organization) ||
      stringValue(data.organization) ||
      stringValue(data.org) ||
      stringValue(data.isp);
    const asnRaw = data.asn;
    const asn =
      typeof asnRaw === "number"
        ? asnRaw
        : Number.parseInt(stringValue(asnRaw).replace(/^AS/i, ""), 10) ||
          Number.parseInt(org.match(/^AS(\d+)\s/)?.[1] ?? "", 10) ||
          undefined;
    if (asn) connection.asn = asn;
    const orgName = org.replace(/^AS\d+\s+/, "");
    if (orgName) connection.org = orgName;
    const isp = stringValue(data.isp);
    if (isp && isp !== orgName) connection.isp = isp;
  }
  return {
    ip: stringValue(data.ip) || stringValue(data.ipAddress) || ip,
    country,
    region: stringValue(data.region) || stringValue(data.regionName),
    city,
    connection,
  };
}

/** Fetch + bounded body read under one timeout (headers and body). */
async function fetchTextWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  maxBytes: number,
  label: string,
  statusError?: (status: number) => string,
  deadline?: FetchDeadline,
  selfHost?: string,
): Promise<string> {
  const controller = new AbortController();
  const effective = effectiveTimeoutMs(timeoutMs, deadline);
  const timeoutId = setTimeout(() => controller.abort(), effective);
  try {
    const response = await guardedFetch(
      url,
      { ...init, signal: controller.signal },
      { deadline, selfHost },
    );
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(
        statusError ? statusError(response.status) : `${label} failed: ${response.status}`,
      );
    }
    return await readResponseText(response, maxBytes, label);
  } catch (error) {
    if (controller.signal.aborted)
      throw new Error(`Request timed out after ${effective}ms`, { cause: error });
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * The node-info providers only accept IP literals; resolve hostnames
 * via DoH first (Cloudflare, then Google as fallback).
 */
async function resolveServerIp(
  server: string,
  timeoutMs: number,
  deadline?: FetchDeadline,
  selfHost?: string,
): Promise<string> {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(server) || server.includes(":")) return server;
  const endpoints = [
    (type: string) =>
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(server)}&type=${type}`,
    (type: string) => `https://dns.google/resolve?name=${encodeURIComponent(server)}&type=${type}`,
  ];
  for (const endpoint of endpoints) {
    for (const [type, recordType] of [
      ["A", 1],
      ["AAAA", 28],
    ] as const) {
      let body: string;
      try {
        body = await fetchTextWithTimeout(
          endpoint(type),
          { headers: { accept: "application/dns-json" } },
          timeoutMs,
          MAX_DOH_RESPONSE_BYTES,
          "Node info DNS response",
          undefined,
          deadline,
          selfHost,
        );
      } catch (error) {
        logUpstreamFailure("node-info-dns", error, server);
        continue;
      }
      let data: JsonMap;
      try {
        data = JSON.parse(body) as JsonMap;
      } catch {
        continue;
      }
      const answers = Array.isArray(data.Answer) ? (data.Answer as JsonMap[]) : [];
      const record = answers.find(
        (answer) => answer.type === recordType && stringValue(answer.data),
      );
      if (record) return stringValue(record.data);
    }
    if (deadline && deadline.deadlineAt - Date.now() <= 0) break;
  }
  throw new Error(`Cannot resolve node server: ${server}`);
}

apiRoutes.post("/preview/source", async (c) => {
  const input = await jsonObjectBody(c);
  try {
    const budget = createProvisionalSubrequestBudget(c.env.SUB_STORE_SUBREQUEST_LIMIT);
    const settings = await getSettings(withCountedD1(c.env, budget));
    const effectiveBudget = applySubrequestSettings(
      budget,
      settings,
      c.env.SUB_STORE_SUBREQUEST_LIMIT,
    );
    if (input.source === "local" || input.content) {
      return success(
        c,
        await previewSourceContent(
          toSubscriptionSource(input),
          settings,
          effectiveBudget,
          waitUntilOf(c),
          { selfHost: new URL(c.req.url).host },
        ),
      );
    }
    const source = toSubscriptionSource(input);
    return success(
      c,
      await previewSubscription({
        source,
        sources: [source],
        settings,
        budget: effectiveBudget,
        envSubrequestLimit: c.env.SUB_STORE_SUBREQUEST_LIMIT,
        waitUntil: waitUntilOf(c),
        selfHost: new URL(c.req.url).host,
      }),
    );
  } catch (error) {
    return failed(c, error instanceof Error ? error.message : String(error), 400);
  }
});

apiRoutes.post("/preview/collection", async (c) => {
  const input = await jsonObjectBody(c);
  try {
    const collection = toSubscriptionCollection(input);
    const budget = createProvisionalSubrequestBudget(c.env.SUB_STORE_SUBREQUEST_LIMIT);
    const env = withCountedD1(c.env, budget);
    const [sources, settings] = await Promise.all([
      getSubscriptionSources(env, collection.sourceIds),
      getSettings(env),
    ]);
    const effectiveBudget = applySubrequestSettings(
      budget,
      settings,
      c.env.SUB_STORE_SUBREQUEST_LIMIT,
    );
    return success(
      c,
      await previewSubscription({
        collection,
        sources,
        settings,
        budget: effectiveBudget,
        envSubrequestLimit: c.env.SUB_STORE_SUBREQUEST_LIMIT,
        waitUntil: waitUntilOf(c),
        selfHost: new URL(c.req.url).host,
      }),
    );
  } catch (error) {
    return failed(c, error instanceof Error ? error.message : String(error), 400);
  }
});

apiRoutes.get("/link/source/:name", async (c) => {
  const sub = await getSource(c.env, c.req.param("name"));
  if (!sub) return failed(c, "Source not found", 404);
  const link = buildDownloadLink(c, "source", sub.id, sub.name);
  if ("error" in link) return failed(c, link.error, 400);
  return success(c, link);
});
apiRoutes.get("/link/collection/:name", async (c) => {
  const collection = await getCollection(c.env, c.req.param("name"));
  if (!collection) return failed(c, "Collection not found", 404);
  const link = buildDownloadLink(c, "collection", collection.id, collection.name);
  if ("error" in link) return failed(c, link.error, 400);
  return success(c, link);
});

apiRoutes.get("/source/flow/:name", async (c) => {
  const sub = await getSource(c.env, c.req.param("name"));
  if (!sub) return flowFailed(c, "Source not found", 404);
  const parsed = parseFlowRequest(toApiSource(sub), await getSettings(c.env));
  if (!parsed) return flowFailed(c, "No flow info");

  const cacheKey = await flowCacheKey(sub, parsed);
  try {
    const cached = cacheKey ? await readFlowCache(cacheKey) : undefined;
    if (cached?.flow) return success(c, cached.flow);
    if (cached?.failure) return flowFailed(c, cached.failure.message, cached.failure.status);
    const headers = await fetchFlowHeaders(parsed, new URL(c.req.url).host);
    const flow = parseFlowHeaders(
      [stringValue(sub.meta.subUserinfo), headers].filter(Boolean).join("; "),
    );
    if (!flow) {
      // Negative-cache failures briefly (30s, not the 2-minute success
      // TTL) so a down panel is not hammered on every refresh. Editing
      // the URL/user agent/headers changes the key and retries at once.
      logUpstreamFailure("source-flow", new Error("upstream returned no flow info"), parsed.url);
      if (cacheKey) await writeFlowFailureCache(cacheKey, "No flow info", 400);
      return flowFailed(c, "No flow info");
    }
    if (cacheKey) await writeFlowCache(cacheKey, flow);
    return success(c, flow);
  } catch (error) {
    logUpstreamFailure("source-flow", error, parsed.url);
    const message = error instanceof Error ? error.message : String(error);
    if (cacheKey) await writeFlowFailureCache(cacheKey, message, 500);
    return flowFailed(c, message, 500);
  }
});

/**
 * Managed files that build from a source/collection: a mihomo file's
 * sourceType/sourceName, or an "Add Proxies From Subscription Operator"
 * process action. Deleting the referenced source/collection would
 * leave the file broken, so deletes check this like the existing
 * source -> collection check. (Share grants are not references here:
 * they are deleted with their resource by design.)
 */
async function fileReferencesTo(
  env: SubStoreEnv,
  kind: "source" | "collection",
  id: string,
  name: string,
): Promise<string[]> {
  const wantedType = kind === "source" ? "subscription" : "collection";
  const matches = (sourceType: unknown, sourceName: unknown) =>
    (kind === "collection" ? sourceType === "collection" : sourceType !== "collection") &&
    (sourceName === id || sourceName === name);
  return (await listFiles(env))
    .filter(
      (file) =>
        (file.sourceType === wantedType && (file.sourceName === id || file.sourceName === name)) ||
        (file.process || []).some((action) => {
          if (action.type !== "Add Proxies From Subscription Operator" || action.disabled === true)
            return false;
          const args = objectValue(action.args);
          return matches(args.sourceType, args.sourceName);
        }),
    )
    .map((file) => file.name);
}

/** True when a remote file line references /api/file/<name> (or /api/module/). */
function fileReferencesFile(file: FileRecord, name: string): boolean {
  return (file.url || "").split(/\r?\n/).some((line) => {
    const target = line.trim().split("#")[0];
    const match = target.match(/^\/api\/(?:file|module)\/(.+)$/);
    if (!match) return false;
    try {
      return decodeURIComponent(match[1]) === name;
    } catch {
      return match[1] === name;
    }
  });
}

// No mode keeps the historical behavior: the item goes to the recycle bin.
// "permanent" skips the recycle bin entirely; anything else is an error so a
// typo can never silently turn a permanent delete into an archived one.
function parseDeleteMode(c: ApiContext): "archive" | "permanent" | undefined {
  const mode = c.req.query("mode");
  if (mode === undefined || mode === "archive") return "archive";
  if (mode === "permanent") return "permanent";
  return undefined;
}

function envPayload(env: SubStoreEnv) {
  return {
    app: env.SUB_STORE_APP_NAME || "Sub-Store Cloudflare",
    backend: "Cloudflare",
    version: FRONTEND_VERSION,
    runtime: "Cloudflare Workers",
    storage: "D1",
    // Admin-only endpoint: surface weak/equal main-token warnings
    // (codes/messages only, never values) so the operator sees them
    // without reading Worker logs. Warnings never block requests.
    security: {
      mainTokenWarnings: mainTokenWarnings(env),
    },
    feature: {
      buildTimeScripts: true,
      proxyConversion: true,
      ruleConversion: true,
      scopedShares: true,
      // Official share management page (/shares): same grants as the
      // toolbox scoped shares, plus count/age/file shares.
      share: true,
      // Batch tag rename/merge/delete/reorder over source/collection meta
      // tags plus settings tagOrder/customTags (see lib/tags).
      tags: true,
      recycleBin: true,
      // Enables the archive/permanent delete dialog and the /archives page;
      // archived items are the toolbox recycle-bin rows (see deleteResource).
      archive: true,
      files: true,
      nodeInfo: true,
      surgeMac: true,
    },
    meta: {
      cloudflare: {
        env: {
          SUB_STORE_BACKEND_CUSTOM_NAME: env.SUB_STORE_APP_NAME || "Sub-Store Cloudflare",
          SUB_STORE_DOCKER: "false",
        },
      },
      // Official frontend reads meta.node.env for the custom backend name.
      node: {
        env: {
          SUB_STORE_BACKEND_CUSTOM_NAME: env.SUB_STORE_APP_NAME || "Sub-Store Cloudflare",
        },
      },
    },
  };
}

function defaultSettings(env: SubStoreEnv) {
  return {
    defaultUserAgent: "clash.meta/v1.19.24",
    defaultFlowUserAgent: "clash.meta/v1.19.24",
    defaultTimeout: "30000",
    backendRequestConcurrency: "3",
    backendRequestConcurrencyWaitTime: "0",
    remoteCacheTtl: "300",
    // Free-plan-safe default; env may raise it, stored setting wins.
    subrequestLimit: resolveSubrequestLimit(undefined, env.SUB_STORE_SUBREQUEST_LIMIT) ?? 0,
    remoteCacheStaleOnError: true,
    nodeInfoApiUrl: "https://ipwho.is/{ip}",
    theme: { auto: true, name: "light", dark: "dark", light: "light" },
    appearanceSetting: {
      isSimpleMode: true,
      isLeftRight: false,
      isDefaultIcon: false,
      isIconColor: false,
      isShowIcon: true,
      isSimpleShowRemark: false,
      isEditorCommon: true,
      editorCommonDisplayMode: "expanded",
      manualSubscriptionsDisplayMode: "collapsed",
      editorGroupingMode: "disabled",
      isSimpleReicon: false,
      isSubItemMenuFold: true,
      showFloatingRefreshButton: false,
      showFloatingAddButton: false,
      // Official default is off; download route reads this for invalid shares.
      invalidShareFakeNode: false,
      createItemPosition: "bottom",
      displayPreviewInWebPage: true,
      subProgressStyle: "hidden",
      listPageViewMode: "single-column",
      listPageViewModeInWideScreenNarrowMode: "single-column",
      useNarrowModeOnWideScreen: false,
    },
    appName: env.SUB_STORE_APP_NAME || "Sub-Store Cloudflare",
    tagOrder: [],
    customTags: [],
  };
}

function mergeSettings(base: JsonMap, input: JsonMap) {
  return {
    ...base,
    ...input,
    theme: { ...objectValue(base.theme), ...objectValue(input.theme) },
    appearanceSetting: {
      ...objectValue(base.appearanceSetting),
      ...objectValue(input.appearanceSetting),
    },
  };
}

function toApiSource(source: SourceRecord) {
  return {
    id: source.id,
    name: source.name,
    type: source.type,
    url: source.url,
    content: source.content,
    // List summaries omit the body; detail responses never set this.
    ...(source.contentOmitted ? { contentOmitted: true } : {}),
    filters: source.filters,
    enabled: source.enabled,
    meta: source.meta,
  };
}

function fromApiSource(input: JsonMap, partial = false): Partial<SourceRecord> {
  const id = stringValue(input.id || input.name);
  const name = partial ? stringValue(input.name) : stringValue(input.name || input.id);
  const output: Partial<SourceRecord> = {};
  if (!partial || id) output.id = id;
  if (!partial || name) output.name = name;
  if (!partial || "type" in input) output.type = input.type === "local" ? "local" : "remote";
  if (!partial || "url" in input) output.url = stringValue(input.url);
  // A summary record echoed back (e.g. the list eye toggle) carries
  // contentOmitted with an empty body; that must not wipe stored content.
  if (!partial || ("content" in input && input.contentOmitted !== true))
    output.content = stringValue(input.content);
  if (!partial || "enabled" in input) output.enabled = input.enabled !== false;
  if (!partial || "filters" in input || "process" in input)
    output.filters = filterList(input.filters, input.process);
  if (!partial || "meta" in input) output.meta = objectValue(input.meta);
  return output;
}

function mergeSource(existing: SourceRecord, next: Partial<SourceRecord>) {
  return {
    ...existing,
    ...next,
    id: next.id || existing.id,
    meta: { ...existing.meta, ...next.meta },
  };
}

function toApiCollection(collection: CollectionRecord) {
  return {
    id: collection.id,
    name: collection.name,
    sourceIds: collection.sourceIds,
    filters: collection.filters,
    templateId: collection.templateId,
    ignoreFailed: collection.ignoreFailed,
    enabled: collection.enabled,
    meta: collection.meta,
  };
}

function fromApiCollection(input: JsonMap, partial = false): Partial<CollectionRecord> {
  const id = stringValue(input.id || input.name);
  const name = partial ? stringValue(input.name) : stringValue(input.name || input.id);
  const output: Partial<CollectionRecord> = {};
  if (!partial || id) output.id = id;
  if (!partial || name) output.name = name;
  if (!partial || "sourceIds" in input) output.sourceIds = stringArray(input.sourceIds);
  if (!partial || "filters" in input || "process" in input)
    output.filters = filterList(input.filters, input.process);
  if (!partial || "templateId" in input)
    output.templateId = stringValue(input.templateId) || undefined;
  if (!partial || "ignoreFailed" in input) output.ignoreFailed = input.ignoreFailed !== false;
  if (!partial || "enabled" in input) output.enabled = input.enabled !== false;
  if (!partial || "meta" in input) output.meta = objectValue(input.meta);
  return output;
}

function mergeCollection(existing: CollectionRecord, next: Partial<CollectionRecord>) {
  return {
    ...existing,
    ...next,
    id: next.id || existing.id,
    meta: { ...existing.meta, ...next.meta },
  };
}

function toApiTemplate(template: TemplateRecord) {
  return {
    id: template.id,
    name: template.name,
    target: template.target,
    config: template.config,
    ...(template.configOmitted ? { configOmitted: true } : {}),
    readonly: BUILTIN_TEMPLATE_IDS.has(template.id),
  };
}

function fromApiTemplate(input: JsonMap): Partial<TemplateRecord> {
  return {
    id: stringValue(input.id || input.name),
    name: stringValue(input.name || input.id),
    target: normalizeTargetValue(input.target),
    config: parseTemplateConfig(input.config ?? input.content),
  };
}

const FILE_CORE_KEYS = [
  "name",
  "displayName",
  "display-name",
  "type",
  "source",
  "sourceType",
  "sourceName",
  "mode",
  "url",
  "content",
  "contentOmitted",
  "process",
  "meta",
  "createdAt",
  "updatedAt",
];

function toApiFile(file: FileRecord) {
  return {
    ...file.meta,
    name: file.name,
    displayName: file.displayName,
    "display-name": file.displayName,
    type: file.type,
    source: file.source,
    sourceType: file.sourceType,
    sourceName: file.sourceName,
    mode: file.mode,
    url: file.url,
    content: file.content,
    ...(file.contentOmitted ? { contentOmitted: true } : {}),
    process: file.process,
  };
}

function fromApiFile(input: JsonMap, existing?: FileRecord): Partial<FileRecord> {
  const meta: JsonMap = { ...(existing?.meta || {}), ...objectValue(input.meta) };
  for (const [key, value] of Object.entries(input)) {
    if (!FILE_CORE_KEYS.includes(key) && value !== undefined) meta[key] = value;
  }
  // Null clears an optional meta value (the editor sends null for emptied
  // iconFit / age-public-key on edit).
  for (const key of Object.keys(meta)) {
    if (meta[key] === null) delete meta[key];
  }
  const name = stringValue(input.name) || existing?.name || "";
  return {
    name,
    displayName:
      stringValue(input.displayName || input["display-name"]) || existing?.displayName || name,
    type: normalizeFileType(input.type || existing?.type),
    source:
      input.source === "remote"
        ? "remote"
        : input.source === "local"
          ? "local"
          : existing?.source || "local",
    sourceType: "sourceType" in input ? stringValue(input.sourceType) : existing?.sourceType || "",
    sourceName: "sourceName" in input ? stringValue(input.sourceName) : existing?.sourceName || "",
    mode:
      input.mode === "proxy"
        ? "proxy"
        : input.mode === "config"
          ? "config"
          : existing?.mode || "config",
    url: "url" in input ? stringValue(input.url) : existing?.url || "",
    content:
      "content" in input && input.contentOmitted !== true
        ? stringValue(input.content)
        : existing?.content || "",
    process: Array.isArray(input.process) ? input.process : existing?.process || [],
    meta,
  };
}

const UNTITLED_FILE_NAMES = new Set([
  "UNTITLED",
  "UNTITLED-mihomoConfig",
  "UNTITLED-mihomoProfile",
]);

function validateFile(input: Partial<FileRecord>, preview = false) {
  const name = stringValue(input.name).trim();
  if (!name) return "File name is required";
  if (name.length > 128 || name.includes("/") || /[\u0000-\u001f\u007f]/.test(name)) {
    return "File name must be at most 128 characters and contain no slash or control characters";
  }
  if (!preview && UNTITLED_FILE_NAMES.has(name)) return "File name is reserved";
  if (input.type !== "file" && input.type !== "mihomoConfig")
    return "File type must be file or mihomoConfig";
  if (input.type === "mihomoConfig") {
    if (
      !["subscription", "collection", "remote", "local", "none"].includes(input.sourceType || "")
    ) {
      return "Mihomo file sourceType must be subscription, collection, remote, local, or none";
    }
    if (
      (input.sourceType === "subscription" || input.sourceType === "collection") &&
      !stringValue(input.sourceName)
    ) {
      return "Mihomo file sourceName is required";
    }
    if (input.sourceType === "remote" && !stringValue(input.url).trim())
      return "Remote file URL is required";
  } else if (input.source === "remote" && !stringValue(input.url).trim()) {
    return "Remote file URL is required";
  }
  return undefined;
}

function toSubscriptionSource(input: JsonMap): SubscriptionSource {
  const sub = fromApiSource(input);
  return {
    id: sub.id || "preview",
    name: sub.name || stringValue(input.name) || "Preview",
    type: sub.type || "remote",
    url: sub.url || "",
    content: sub.content || "",
    filters: sub.filters || [],
    enabled: sub.enabled !== false,
    meta: sub.meta || {},
  };
}

function toSubscriptionCollection(input: JsonMap): SubscriptionCollection {
  const collection = fromApiCollection(input);
  return {
    id: collection.id || "preview",
    name: collection.name || stringValue(input.name) || "Preview",
    sourceIds: collection.sourceIds || [],
    filters: collection.filters || [],
    templateId: collection.templateId || "",
    ignoreFailed: collection.ignoreFailed !== false,
    enabled: collection.enabled !== false,
    meta: collection.meta || {},
  };
}

type DownloadLinkResult =
  | { error: string }
  | {
      url: string;
      subscriptionUrl: string;
      importUrl?: string;
      target: string;
      tokenIncluded: boolean;
    };

function buildDownloadLink(
  c: ApiContext,
  kind: "source" | "collection",
  id: string,
  name: string,
): DownloadLinkResult {
  const rawTarget = c.req.query("target");
  const target = normalizeDownloadTarget(rawTarget);
  if (rawTarget && !target) return { error: "Unsupported target" };
  const path = ["/download", kind, encodeURIComponent(id), target].filter(Boolean).join("/");
  const url = new URL(path, getPublicBaseUrl(c));
  if (c.env.DOWNLOAD_TOKEN) url.searchParams.set("token", c.env.DOWNLOAD_TOKEN);
  for (const key of ["url", "content", "ua", "userAgent"]) {
    const value = c.req.query(key);
    if (value) url.searchParams.set(key, value);
  }
  // Preview/copy options travel in the copied link itself so the client
  // that later fetches it gets the same representation.
  for (const key of ["includeUnsupportedProxy", "prettyYaml", "noFlow"]) {
    const value = c.req.query(key);
    if (value === undefined || value === "false" || value === "0") continue;
    if (value !== "true" && value !== "1") {
      return { error: `Invalid boolean parameter: ${key} must be true or false` };
    }
    url.searchParams.set(key, "true");
  }
  const subscriptionUrl = url.toString();
  return {
    url: subscriptionUrl,
    subscriptionUrl,
    ...(target === "shadowrocket"
      ? { importUrl: buildShadowrocketLink(subscriptionUrl, name) }
      : {}),
    target: target || "auto",
    tokenIncluded: Boolean(c.env.DOWNLOAD_TOKEN),
  };
}

function buildShadowrocketLink(subscriptionUrl: string, remark: string) {
  const bytes = new TextEncoder().encode(subscriptionUrl);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `sub://${btoa(binary)}#${encodeURIComponent(remark.trim() || "订阅")}`;
}

function getPublicBaseUrl(c: ApiContext) {
  const publicHost = (c.env.SUB_STORE_PUBLIC_DOWNLOAD_HOSTS || "")
    .split(",")
    .map((host) => host.trim())
    .find(Boolean);
  return publicHost ? `https://${publicHost}` : new URL(c.req.url).origin;
}

function validateSource(input: Partial<SourceRecord>) {
  const idError = validateRecordId(input.id, "Source");
  if (idError) return idError;
  const scriptError = validateScriptActions(input.filters || []);
  if (scriptError) return scriptError;
  const responseError = validateResponseActions(input.filters || []);
  if (responseError) return responseError;
  if (input.type === "local") {
    return stringValue(input.content) ? undefined : "Local source content is required";
  }
  const urls = stringValue(input.url)
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
  if (urls.length === 0) return "Remote source URL is required";
  if (urls.some((url) => !/^https?:\/\//i.test(url)))
    return "Remote source URLs must use http or https";
  return undefined;
}

function validateSourcePayload(input: JsonMap, partial = false) {
  if ((!partial || "type" in input) && input.type !== "remote" && input.type !== "local") {
    return "Source type must be remote or local";
  }
  return undefined;
}

async function validateCollection(env: SubStoreEnv, input: Partial<CollectionRecord>) {
  const idError = validateRecordId(input.id, "Collection");
  if (idError) return idError;
  const scriptError = validateScriptActions(input.filters || []);
  if (scriptError) return scriptError;
  const responseError = validateResponseActions(input.filters || []);
  if (responseError) return responseError;
  const sourceIds = input.sourceIds || [];
  if (sourceIds.length > MAX_COLLECTION_SOURCES) {
    return `Collection references ${sourceIds.length} sources, exceeding the limit of ${MAX_COLLECTION_SOURCES} sources per collection`;
  }
  const sourceIdSet = new Set((await listSourceNames(env)).map((source) => source.id));
  const missingSources = sourceIds.filter((id) => !sourceIdSet.has(id));
  if (missingSources.length > 0)
    return `Collection references missing sources: ${missingSources.join(", ")}`;

  const templateId = stringValue(input.templateId);
  if (templateId && !(await getTemplate(env, templateId)))
    return `Collection references missing template: ${templateId}`;
  return undefined;
}

function validateCollectionPayload(input: JsonMap, partial = false) {
  if (
    (!partial || "sourceIds" in input) &&
    input.sourceIds !== undefined &&
    !Array.isArray(input.sourceIds)
  ) {
    return "Collection sourceIds must be an array";
  }
  return undefined;
}

function validateRecordId(input: unknown, label: string) {
  const id = stringValue(input);
  if (!id) return `${label} id is required`;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    return `${label} id must use 1-64 letters, numbers, underscores, or hyphens`;
  }
  return undefined;
}

function normalizeDownloadTarget(input: unknown): SubscriptionTarget | undefined {
  if (input === undefined || input === null || String(input) === "") return undefined;
  return normalizeTargetAlias(input);
}

function normalizeTargetValue(input: unknown): SubscriptionTarget {
  return normalizeTargetAlias(input) || "mihomo";
}

function normalizeRuleTarget(input: unknown): RuleTarget | undefined {
  const value = String(input || "").toLowerCase();
  if (["mihomo", "clash", "clashmeta", "clash-meta"].includes(value)) return "mihomo";
  if (value === "surge") return "surge";
  if (value === "loon") return "loon";
  if (["qx", "quanx", "quantumultx", "quantumult-x"].includes(value)) return "qx";
  return undefined;
}

/**
 * Unified JSON body handling: an empty body reads as {} (several
 * endpoints take optional input), malformed JSON is a 400 instead of
 * being silently treated as empty input, and a non-object body is a
 * 400 instead of failing later with a confusing validation message.
 */
async function jsonObjectBody(c: ApiContext): Promise<JsonMap> {
  const parsed = await parseJsonBody(c);
  if (parsed === undefined) return {};
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new InvalidJsonError("Request body must be a JSON object");
  }
  return parsed as JsonMap;
}

async function jsonArrayBody(c: ApiContext): Promise<unknown[]> {
  const parsed = await parseJsonBody(c);
  if (parsed === undefined) return [];
  if (!Array.isArray(parsed)) {
    throw new InvalidJsonError("Request body must be a JSON array");
  }
  return parsed;
}

async function parseJsonBody(c: ApiContext): Promise<unknown> {
  const text = await c.req.text();
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new InvalidJsonError("Request body must be valid JSON");
  }
}

async function stringListBody(c: ApiContext) {
  return (await jsonArrayBody(c)).map(String).filter(Boolean);
}

async function parseJsonOrText(c: ApiContext) {
  const contentType = c.req.header("content-type") || "";
  if (contentType.includes("application/json")) {
    return jsonObjectBody(c);
  }
  const text = await c.req.text();
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new InvalidJsonError("Request body must be a JSON object");
    }
    return parsed as JsonMap;
  } catch (error) {
    if (error instanceof InvalidJsonError) throw error;
    return { content: text };
  }
}

function parseTemplateConfig(input: unknown) {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    assertYamlExpansionBounded(input, "Template config");
    return normalizeMihomoTemplateConfig(input as JsonMap);
  }
  if (typeof input !== "string" || !input.trim()) throw new Error("Template config is required");
  try {
    const parsed = input.trim().startsWith("{")
      ? JSON.parse(input)
      : parseYamlBounded(input, "Template config");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return normalizeMihomoTemplateConfig(parsed as JsonMap);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) throw error;
    throw new Error("Template config must be valid JSON or YAML", { cause: error });
  }
  throw new Error("Template config must be an object");
}

type FlowRequest = {
  url: string;
  userAgent: string;
  headers: Record<string, string>;
  timeout: number;
};

type FlowInfo = NonNullable<ReturnType<typeof parseFlowHeaders>>;

// Flow refreshes otherwise hit the airport panel on every click. Cache
// successful flow for 2 minutes in the Cache API (per colo, like the
// remote-subscription cache); the entry may be up to that stale, which
// is fine for usage numbers. The key is a SHA-256 hash of the source
// id/name plus everything the result depends on (flow URL, user agent,
// flow headers, meta subUserinfo), so the subscription URL never
// appears in a cache key or log line, and editing any of those inputs
// misses the old entry instead of serving it.
const FLOW_CACHE_TTL_MS = 2 * 60 * 1000;
const FLOW_FAILURE_CACHE_TTL_MS = 30 * 1000;
const FLOW_CACHED_AT_HEADER = "x-sub-store-cached-at";

async function flowCacheKey(sub: SourceRecord, input: FlowRequest): Promise<Request | undefined> {
  try {
    const headers = Object.entries(input.headers).toSorted(([a], [b]) => a.localeCompare(b));
    const material = JSON.stringify([
      sub.id,
      sub.name,
      input.url,
      input.userAgent,
      headers,
      stringValue(sub.meta.subUserinfo),
    ]);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
    const hash = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    return new Request(`https://sub-store-cache.invalid/flow/${hash}`);
  } catch {
    return undefined;
  }
}

type FlowCacheEntry = {
  flow?: FlowInfo;
  failure?: { message: string; status: number };
};

async function readFlowCache(key: Request): Promise<FlowCacheEntry | undefined> {
  try {
    const cached = await caches.default.match(key);
    if (!cached) return undefined;
    const cachedAt = Number(cached.headers.get(FLOW_CACHED_AT_HEADER));
    const age = Date.now() - cachedAt;
    if (!Number.isFinite(cachedAt) || cachedAt <= 0 || age < 0) return undefined;
    const entry = JSON.parse(await cached.text()) as FlowCacheEntry & FlowInfo;
    if (entry.failure) {
      if (age >= FLOW_FAILURE_CACHE_TTL_MS) return undefined;
      const { message, status } = entry.failure;
      return typeof message === "string" && typeof status === "number"
        ? { failure: { message: message.slice(0, 200), status } }
        : undefined;
    }
    if (age >= FLOW_CACHE_TTL_MS) return undefined;
    // Entries written before failure caching are bare FlowInfo objects.
    const flow = entry.flow ?? entry;
    if (typeof flow?.total !== "number" || typeof flow?.usage?.download !== "number")
      return undefined;
    return { flow };
  } catch {
    // Cache API is optional and must not affect flow queries.
    return undefined;
  }
}

async function writeFlowFailureCache(key: Request, message: string, status: number) {
  try {
    await caches.default.put(
      key,
      new Response(
        JSON.stringify({
          failure: {
            message: message.replace(/https?:\/\/[^\s"')\]]+/gi, "[url]").slice(0, 200),
            status,
          },
        }),
        {
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": `public, s-maxage=${FLOW_FAILURE_CACHE_TTL_MS / 1000}`,
            [FLOW_CACHED_AT_HEADER]: String(Date.now()),
          },
        },
      ),
    );
  } catch {
    // Cache API is optional and must not affect flow queries.
  }
}

async function writeFlowCache(key: Request, flow: FlowInfo) {
  try {
    await caches.default.put(
      key,
      new Response(JSON.stringify({ flow }), {
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": `public, s-maxage=${FLOW_CACHE_TTL_MS / 1000}`,
          [FLOW_CACHED_AT_HEADER]: String(Date.now()),
        },
      }),
    );
  } catch {
    // Cache API is optional and must not affect flow queries.
  }
}

function flowFailed(c: ApiContext, message: string, status = 400) {
  return c.json(
    { status: "failed", error: { code: "NO_FLOW_INFO", type: "NO_FLOW_INFO", message } },
    status as 400,
  );
}

function parseFlowRequest(sub: JsonMap, settings: JsonMap = {}): FlowRequest | undefined {
  const rawUrl = stringValue(sub.url);
  const args = parseUrlArguments(rawUrl);
  const flowUrl = stringValue(args.flowUrl) || rawUrl.split("#")[0];
  if (args.noFlow || !/^https?:\/\//i.test(flowUrl)) return undefined;
  return {
    url: flowUrl,
    userAgent:
      stringValue(args.flowUserAgent) ||
      stringValue(settings.defaultFlowUserAgent) ||
      stringValue(settings.defaultUserAgent) ||
      "clash.meta/v1.19.24",
    headers: parseJsonHeaders(args.flowHeaders),
    timeout: numberValue(settings.defaultTimeout, 30000, 1000, 120000),
  };
}

function parseUrlArguments(rawUrl: string) {
  const hash = rawUrl.split("#").slice(1).join("#");
  if (!hash) return {} as JsonMap;
  try {
    return JSON.parse(decodeURIComponent(hash)) as JsonMap;
  } catch {
    return Object.fromEntries(
      hash
        .split("&")
        .filter(Boolean)
        .map((pair) => {
          const [key, value] = pair.split("=");
          return [key, value === undefined || value === "" ? true : decodeURIComponent(value)];
        }),
    );
  }
}

function parseJsonHeaders(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value) as JsonMap;
    return Object.fromEntries(Object.entries(parsed).map(([key, item]) => [key, String(item)]));
  } catch {
    return {};
  }
}

async function fetchFlowHeaders(input: FlowRequest, selfHost?: string) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), input.timeout);
  try {
    const response = await guardedFetch(
      input.url,
      {
        headers: { "user-agent": input.userAgent, ...input.headers },
        signal: controller.signal,
      },
      { selfHost, sensitiveHeaders: Object.keys(input.headers) },
    );
    const headerFlow = response.headers.get("subscription-userinfo");
    const appUrl = response.headers.get("profile-web-page-url");
    const planName = response.headers.get("profile-title") || response.headers.get("plan-name");
    const body = await readResponseText(response, MAX_FLOW_RESPONSE_BYTES, "Flow response");
    return [
      headerFlow,
      /(?:^|[;\n\r ])upload=/.test(body) ? body : undefined,
      appUrl ? `app_url=${encodeURIComponent(appUrl)}` : undefined,
      planName ? `plan_name=${encodeURIComponent(planName)}` : undefined,
    ]
      .filter(Boolean)
      .join("; ");
  } finally {
    clearTimeout(timeoutId);
  }
}

function parseFlowHeaders(flowHeaders: string) {
  const upload = numberField(flowHeaders, "upload") ?? 0;
  const download = numberField(flowHeaders, "download");
  const total = numberField(flowHeaders, "total");
  if (download === undefined || total === undefined) return undefined;
  return {
    expires: numberField(flowHeaders, "expire"),
    total,
    usage: { upload, download },
    remainingDays: numberField(flowHeaders, "reset_day"),
    appUrl: textField(flowHeaders, "app_url"),
    planName: textField(flowHeaders, "plan_name"),
  };
}

function numberField(input: string, key: string) {
  const match = input.match(new RegExp(`${key}=([-+]?)([0-9]*\\.?[0-9]+(?:[eE][-+]?[0-9]+)?)`));
  return match ? Number(match[1] + match[2]) : undefined;
}

function textField(input: string, key: string) {
  const match = input.match(new RegExp(`${key}=(.*?)\\s*?(;|$)`));
  return match ? decodeURIComponent(match[1]) : undefined;
}

function objectValue(input: unknown): JsonMap {
  return input && typeof input === "object" && !Array.isArray(input) ? (input as JsonMap) : {};
}

function filterList(input: unknown, process?: unknown): FilterRule[] {
  const direct = Array.isArray(input)
    ? (input.filter((item) => item && typeof item === "object") as FilterRule[])
    : [];
  if (direct.length > 0 || !Array.isArray(process)) return direct;
  return process.flatMap((item) => processToFilter(item)).filter(Boolean) as FilterRule[];
}

function processToFilter(input: unknown): FilterRule | FilterRule[] | undefined {
  const item = objectValue(input);
  if (!item.type || item.disabled === true) return undefined;
  const args = objectValue(item.args);
  if (
    [
      "include",
      "exclude",
      "rename",
      "delete-field",
      "dedupe",
      "sort",
      "regex-sort",
      "flag",
      "quick",
      "resolve",
      "script",
    ].includes(String(item.type))
  ) {
    const { id: _id, customName: _customName, disabled: _disabled, ...filter } = item;
    return filter as FilterRule;
  }
  if (item.type === "Script Filter" || item.type === "Script Operator") {
    const content = stringValue(args.content);
    if (!content.trim() && !stringValue(args.scriptId)) return undefined;
    return {
      type: "script",
      scriptKind: item.type === "Script Filter" ? "filter" : "operator",
      ...(content.trim()
        ? {
            mode:
              args.mode === "link" || args.mode === "script"
                ? args.mode
                : /^https?:\/\//i.test(content.trim())
                  ? "link"
                  : "script",
            content,
          }
        : { scriptId: stringValue(args.scriptId) }),
      arguments: objectValue(args.arguments),
    };
  }
  if (item.type === "Resolve Domain Operator") {
    return {
      type: "resolve",
      provider: normalizeResolveProvider(args.provider),
      recordType: args.type === "IPv6" ? "AAAA" : "A",
      filter: stringValue(args.filter) || "disabled",
      url: stringValue(args.url),
      edns: stringValue(args.edns),
      concurrency: args.concurrency === undefined ? "" : String(args.concurrency),
    };
  }
  return undefined;
}

function normalizeResolveProvider(input: unknown) {
  const provider = stringValue(input) || "Cloudflare";
  return ["Google", "Cloudflare", "Ali", "Tencent", "Custom"].includes(provider)
    ? provider
    : "Cloudflare";
}

function stringArray(input: unknown): string[] {
  return Array.isArray(input) ? input.map(String).filter(Boolean) : [];
}

function stringValue(input: unknown): string {
  return typeof input === "string" ? input : "";
}

function numberValue(input: unknown, fallback: number, min: number, max: number) {
  const number = Number(input);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(Math.max(Math.trunc(number), min), max);
}

// Accepts a numeric timestamp (or numeric string) that is still in the future and within the share lifetime limit.
function parseShareExpiry(input: unknown) {
  if (typeof input !== "number" && (typeof input !== "string" || !input.trim())) return undefined;
  const value = Number(input);
  const now = Date.now();
  if (!Number.isFinite(value) || value <= now || value > now + MAX_SHARE_LIFETIME_MS)
    return undefined;
  return Math.trunc(value);
}

// undefined: not provided (or blank, meaning "use the default"); null: invalid; otherwise a clamped integer string.
function normalizeRequestConcurrency(input: unknown) {
  if (input === undefined || input === "") return undefined;
  if (typeof input !== "number" && typeof input !== "string") return null;
  const value = Number(input);
  if (!Number.isFinite(value)) return null;
  return String(Math.min(Math.max(Math.trunc(value), 1), MAX_REQUEST_CONCURRENCY));
}

// undefined: not provided; null: invalid; 0 = disabled; otherwise clamped 10..1000.
function normalizeSubrequestLimit(input: unknown) {
  if (input === undefined || input === "") return undefined;
  if (
    input === false ||
    (typeof input === "string" && ["0", "off", "false", "no"].includes(input.trim().toLowerCase()))
  )
    return 0;
  if (typeof input !== "number" && typeof input !== "string") return null;
  const value = Number(input);
  if (!Number.isFinite(value) || value < 0) return null;
  if (value === 0) return 0;
  return Math.min(Math.max(Math.trunc(value), 10), 1000);
}

function errorStatus(error: unknown, fallback: number) {
  if (error instanceof ConflictError) return 409;
  return error instanceof PayloadTooLargeError ? 413 : fallback;
}
