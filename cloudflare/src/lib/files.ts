import { stringify as stringifyYaml } from "yaml";
import { parseYamlBounded } from "./yaml-guard";
import {
  assertOutputSize,
  assertTotalNodeCount,
  MAX_REMOTE_FILE_TOTAL_BYTES,
  MAX_REMOTE_FILE_URLS,
  MAX_REMOTE_SOURCE_RESPONSE_BYTES,
} from "./limits";
import { readResponseText, utf8ByteLength } from "./read";
import { logUpstreamFailure } from "./http";
import {
  assertFetchDeadline,
  deadlineFromPerRequestTimeout,
  effectiveTimeoutMs,
  guardedFetch,
  isRemoteFetchGuardError,
  type FetchDeadline,
} from "./remote-fetch";
import {
  deleteNegativeCachedText,
  negativeTextCacheKey,
  readCachedText,
  readNegativeCachedText,
  remoteTextCacheKey,
  scheduleCacheWrite,
  writeCachedText,
  writeNegativeCachedText,
  type CacheKeyEntry,
  type WaitUntil,
} from "./remote-cache";
import {
  getCollection,
  getFile,
  getRoutingTemplate,
  getSource,
  getSubscriptionSources,
  sourceToSubscription,
} from "./store";
import {
  buildSubscriptionResult,
  consumeSubrequestBudget,
  convertSubscriptionContent,
  createSubrequestBudget,
  subrequestBudgetError,
  SubrequestBudgetError,
  type SubrequestBudget,
} from "./subscription";
import type { AppSettings, CollectionRecord, FileRecord } from "../types";

type JsonMap = Record<string, unknown>;

export type GeneratedFile = {
  body: string;
  contentType: string;
};

const MAX_INTERNAL_FILE_DEPTH = 5;
const ADD_PROXIES_ACTION = "Add Proxies From Subscription Operator";

/**
 * Renders a managed file to its downloadable content.
 *
 * Plain files return their local/remote content verbatim. Mihomo files
 * return a YAML config: built from a subscription/collection, parsed from
 * local/remote config text, converted from proxy content, or empty
 * (sourceType "none"), then transformed by the file's process actions.
 * Only "Add Proxies From Subscription Operator" runs here; script actions
 * need a JS runtime this backend deliberately does not have, so they fail
 * loudly instead of being silently skipped.
 */
export type GenerateFileOptions = {
  requestUrl: URL;
  settings?: AppSettings;
  visited?: Set<string>;
  /** Shared per-request budget; null = explicitly disabled, absent = create from settings/env. */
  budget?: SubrequestBudget | null;
  /** Non-blocking cache writes (ExecutionContext waitUntil) when available. */
  waitUntil?: WaitUntil;
  /** Shared total remote-fetch deadline; created here when absent. */
  deadline?: FetchDeadline;
};

type ResolvedGenerateFileOptions = Omit<GenerateFileOptions, "budget"> & {
  budget?: SubrequestBudget;
};

export async function generateFileContent(
  env: SubStoreEnv,
  file: FileRecord,
  input: GenerateFileOptions,
): Promise<GeneratedFile> {
  const options: ResolvedGenerateFileOptions = {
    ...input,
    budget:
      input.budget === undefined
        ? createSubrequestBudget(input.settings, env.SUB_STORE_SUBREQUEST_LIMIT)
        : (input.budget ?? undefined),
    deadline:
      input.deadline ??
      deadlineFromPerRequestTimeout(
        numberValue(input.settings?.defaultTimeout, 30000, 1000, 120000),
      ),
  };
  const visited = options.visited || new Set<string>();
  if (visited.has(file.name)) throw new Error(`File reference cycle detected: ${file.name}`);
  if (visited.size >= MAX_INTERNAL_FILE_DEPTH)
    throw new Error("File reference nesting is too deep");
  visited.add(file.name);
  try {
    const generated =
      file.type === "mihomoConfig"
        ? await generateMihomoFile(env, file, options, visited)
        : await generatePlainFile(env, file, options, visited);
    assertOutputSize(generated.body, `File ${file.name} output`);
    return generated;
  } finally {
    visited.delete(file.name);
  }
}

async function generatePlainFile(
  env: SubStoreEnv,
  file: FileRecord,
  options: ResolvedGenerateFileOptions,
  visited: Set<string>,
): Promise<GeneratedFile> {
  assertSupportedActions(file);
  const body = await loadFileText(env, file, options, visited);
  return { body, contentType: "text/plain; charset=utf-8" };
}

async function generateMihomoFile(
  env: SubStoreEnv,
  file: FileRecord,
  options: ResolvedGenerateFileOptions,
  visited: Set<string>,
): Promise<GeneratedFile> {
  const actions = enabledActions(file);
  assertSupportedActions(file);
  let config: JsonMap;
  let rawConfig: string | undefined;

  if (file.sourceType === "subscription" || file.sourceType === "collection") {
    config = await buildMihomoConfigFromSubscription(env, file, options);
  } else if (file.sourceType === "none") {
    config = {};
  } else {
    const text = await loadFileText(env, file, options, visited);
    if (file.mode === "proxy") {
      config = { proxies: await proxiesFromContent(text, file, options) };
    } else if (actions.length === 0) {
      // No transformation requested: keep the author's formatting/comments.
      rawConfig = text;
      config = {};
    } else {
      config = parseMihomoConfig(text, file.name);
    }
  }

  if (rawConfig !== undefined) {
    return { body: rawConfig, contentType: "text/yaml; charset=utf-8" };
  }

  for (const action of actions) {
    if (action.type !== ADD_PROXIES_ACTION) continue;
    const args = objectValue(action.args);
    const proxies = await proxiesFromSubscription(env, args, options);
    const existing = Array.isArray(config.proxies) ? (config.proxies as JsonMap[]) : [];
    const position =
      args.position === "front" || args.position === "back" ? args.position : "replace";
    const merged =
      position === "replace"
        ? proxies
        : position === "front"
          ? [...proxies, ...existing]
          : [...existing, ...proxies];
    const deduped = dedupeProxiesByName(merged);
    assertTotalNodeCount(deduped.length, `File ${file.name}`);
    config.proxies = deduped;
  }

  return { body: stringifyYaml(config), contentType: "text/yaml; charset=utf-8" };
}

function enabledActions(file: FileRecord) {
  return (file.process || []).filter((action) => action && action.disabled !== true);
}

function assertSupportedActions(file: FileRecord) {
  for (const action of enabledActions(file)) {
    if (action.type === ADD_PROXIES_ACTION) {
      if (file.type !== "mihomoConfig") {
        throw new Error(`"${ADD_PROXIES_ACTION}" is only supported for mihomo config files`);
      }
      continue;
    }
    throw new Error(`File action is not supported by this backend: ${action.type}`);
  }
}

/** Local content, remote content, or the mergeSources combination of both. */
async function loadFileText(
  env: SubStoreEnv,
  file: FileRecord,
  options: ResolvedGenerateFileOptions,
  visited: Set<string>,
): Promise<string> {
  const isRemote =
    file.type === "mihomoConfig" ? file.sourceType === "remote" : file.source === "remote";
  if (!isRemote) return file.content || "";

  const remote = await fetchRemoteFileText(env, file, options, visited);
  const merge = stringValue(file.meta.mergeSources);
  if (merge === "localFirst") return [file.content, remote].filter(Boolean).join("\n");
  if (merge === "remoteFirst") return [remote, file.content].filter(Boolean).join("\n");
  return remote;
}

async function fetchRemoteFileText(
  env: SubStoreEnv,
  file: FileRecord,
  options: ResolvedGenerateFileOptions,
  visited: Set<string>,
): Promise<string> {
  const lines = (file.url || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) throw new Error(`Remote file ${file.name} has no URL`);
  if (lines.length > MAX_REMOTE_FILE_URLS) {
    throw new Error(`Remote file ${file.name} exceeds the ${MAX_REMOTE_FILE_URLS} URL limit`);
  }
  const ignoreFailed =
    file.meta.ignoreFailedRemoteFile === true ||
    file.meta.ignoreFailedRemoteFile === "enabled" ||
    file.meta.ignoreFailedRemoteFile === "quiet";

  // Lines fetch concurrently (bounded like subscription sources) but
  // join in line order. Each line gets its own copy of the visited
  // set: parallel references to the same internal file are not a
  // cycle, while a reference back to an ancestor still is.
  const concurrency = numberValue(options.settings?.backendRequestConcurrency, 3, 1, 6);
  const results = new Array<PromiseSettledResult<string>>(lines.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < lines.length) {
      const index = cursor;
      cursor += 1;
      try {
        results[index] = {
          status: "fulfilled",
          value: await fetchRemoteFileLine(env, file, lines[index], options, new Set(visited)),
        };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, lines.length) }, worker));
  const parts: string[] = [];
  for (const [index, result] of results.entries()) {
    if (result.status === "fulfilled") {
      parts.push(result.value);
    } else if (ignoreFailed && !(result.reason instanceof SubrequestBudgetError)) {
      logUpstreamFailure("remote-file-ignore-failed", result.reason, lines[index]);
    } else if (!ignoreFailed || result.reason instanceof SubrequestBudgetError) {
      // Budget exhaustion is a configuration problem, not an upstream
      // failure ignoreFailed should hide as a silently partial file.
      throw result.reason;
    }
  }
  if (parts.length === 0) throw new Error(`Remote file ${file.name} could not be loaded`);
  const totalBytes = parts.reduce((total, part) => total + utf8ByteLength(part), 0);
  if (totalBytes > MAX_REMOTE_FILE_TOTAL_BYTES) {
    throw new Error(
      `Remote file ${file.name} exceeds the ${MAX_REMOTE_FILE_TOTAL_BYTES / (1024 * 1024)} MiB combined limit`,
    );
  }
  return parts.join("\n");
}

async function fetchRemoteFileLine(
  env: SubStoreEnv,
  file: FileRecord,
  line: string,
  options: ResolvedGenerateFileOptions,
  visited: Set<string>,
): Promise<string> {
  const [target, fragment] = splitFragment(line);
  const params = new URLSearchParams(fragment || "");

  const internal = target.match(/^\/api\/(?:file|module)\/(.+)$/);
  if (internal) {
    const name = decodeURIComponent(internal[1]);
    const referenced = await getFile(env, name);
    if (!referenced) throw new Error(`Referenced file not found: ${name}`);
    return (await generateFileContent(env, referenced, { ...options, visited })).body;
  }
  if (!/^https?:\/\//i.test(target)) {
    throw new Error(`Unsupported file URL (only http(s) and /api/file/ paths): ${target}`);
  }

  const headers: Record<string, string> = {
    "user-agent":
      stringValue(file.meta.ua) ||
      stringValue(options.settings?.defaultUserAgent) ||
      "clash.meta/v1.19.24",
  };
  const customHeaders = parseJsonHeaders(params.get("headers"));
  Object.assign(headers, customHeaders);

  // Remote file cache: #cacheTtl=<seconds> per line, else the
  // remoteCacheTtl setting (default 300); #noCache bypasses the read
  // (and stale fallback) but still stores the fresh body.
  const noCache =
    params.has("noCache") && !["0", "false"].includes((params.get("noCache") || "").toLowerCase());
  const cacheTtl = numberValue(
    params.get("cacheTtl") ?? options.settings?.remoteCacheTtl,
    300,
    0,
    3600,
  );
  const cacheKey =
    cacheTtl > 0
      ? await remoteTextCacheKey(
          "file",
          JSON.stringify([
            target,
            headers["user-agent"],
            Object.entries(customHeaders).toSorted(([a], [b]) => a.localeCompare(b)),
          ]),
        )
      : undefined;
  let cached: Awaited<ReturnType<typeof readCachedText>>;
  if (cacheKey && !noCache && consumeSubrequestBudget(options.budget, 1)) {
    cached = await readCachedText(
      cacheKey,
      cacheTtl,
      MAX_REMOTE_SOURCE_RESPONSE_BYTES,
      "Cached remote file response",
    );
    if (cached?.fresh) return cached.text;
  }
  const negativeKey = cacheKey ? negativeTextCacheKey(cacheKey) : undefined;
  let negativeObserved = false;
  if (negativeKey && !noCache && consumeSubrequestBudget(options.budget, 1)) {
    const negative = await readNegativeCachedText(negativeKey);
    if (negative !== undefined) {
      negativeObserved = true;
      // Stale content still wins over a remembered failure, without
      // waiting out another upstream timeout.
      if (cached && options.settings?.remoteCacheStaleOnError !== false) {
        logUpstreamFailure(
          "remote-file-stale-negative-cache",
          new Error(negative || "serving stale content after a cached upstream failure"),
          target,
        );
        return cached.text;
      }
      throw new Error(negative || `Remote file ${file.name} failed (cached failure)`);
    }
  }

  assertFetchDeadline(options.deadline);
  if (!consumeSubrequestBudget(options.budget)) throw subrequestBudgetError(options.budget);
  const timeout = numberValue(options.settings?.defaultTimeout, 30000, 1000, 120000);
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    effectiveTimeoutMs(timeout, options.deadline),
  );
  try {
    const response = await guardedFetch(
      target,
      {
        headers: { ...headers, ...(noCache ? { "cache-control": "no-cache" } : {}) },
        signal: controller.signal,
      },
      {
        selfHost: options.requestUrl.host,
        deadline: options.deadline,
        sensitiveHeaders: Object.keys(customHeaders),
        onRedirect: () => {
          if (!consumeSubrequestBudget(options.budget)) throw subrequestBudgetError(options.budget);
        },
      },
    );
    if (!response.ok) throw new Error(`Remote file fetch failed: ${response.status} ${target}`);
    const text = await readResponseText(
      response,
      MAX_REMOTE_SOURCE_RESPONSE_BYTES,
      "Remote file response",
    );
    if (cacheKey && consumeSubrequestBudget(options.budget)) {
      await scheduleCacheWrite(options.waitUntil, writeCachedText(cacheKey, text));
    }
    if (negativeKey && (negativeObserved || noCache) && consumeSubrequestBudget(options.budget)) {
      await scheduleCacheWrite(options.waitUntil, deleteNegativeCachedText(negativeKey));
    }
    return text;
  } catch (error) {
    // Remember the failure briefly, including when stale content is
    // served, so the next download does not wait out the timeout again.
    if (negativeKey && !isRemoteFetchGuardError(error) && consumeSubrequestBudget(options.budget)) {
      await scheduleCacheWrite(options.waitUntil, writeNegativeCachedText(negativeKey, error));
    }
    if (cached && options.settings?.remoteCacheStaleOnError !== false) return cached.text;
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

/** Sources and routing template are independent D1 reads. */
async function collectionBuildInputs(env: SubStoreEnv, collection: CollectionRecord) {
  const [sources, template] = await Promise.all([
    getSubscriptionSources(env, collection.sourceIds),
    getRoutingTemplate(env, collection.templateId),
  ]);
  return { sources, template };
}

async function buildMihomoConfigFromSubscription(
  env: SubStoreEnv,
  file: FileRecord,
  options: ResolvedGenerateFileOptions,
): Promise<JsonMap> {
  const includeUnsupportedProxy = file.meta.includeUnsupportedProxy === true;
  if (file.sourceType === "collection") {
    const collection = await getCollection(env, file.sourceName);
    if (!collection) throw new Error(`Collection not found: ${file.sourceName}`);
    const result = await buildSubscriptionResult({
      collection: {
        id: collection.id,
        name: collection.name,
        sourceIds: collection.sourceIds,
        filters: collection.filters,
        templateId: collection.templateId,
        ignoreFailed: collection.ignoreFailed,
        enabled: true,
        meta: collection.meta,
      },
      ...(await collectionBuildInputs(env, collection)),
      requestUrl: options.requestUrl,
      target: "mihomo",
      settings: options.settings,
      budget: options.budget,
      deadline: options.deadline,
      waitUntil: options.waitUntil,
      includeUnsupportedProxy,
    });
    return parseMihomoConfig(result.body, file.name);
  }

  const source = await getSource(env, file.sourceName);
  if (!source) throw new Error(`Subscription not found: ${file.sourceName}`);
  const subscriptionSource = { ...sourceToSubscription(source), enabled: true };
  const result = await buildSubscriptionResult({
    source: subscriptionSource,
    sources: [subscriptionSource],
    requestUrl: options.requestUrl,
    target: "mihomo",
    template: await getRoutingTemplate(env, undefined),
    settings: options.settings,
    budget: options.budget,
    deadline: options.deadline,
    waitUntil: options.waitUntil,
    includeUnsupportedProxy,
  });
  return parseMihomoConfig(result.body, file.name);
}

async function proxiesFromSubscription(
  env: SubStoreEnv,
  args: JsonMap,
  options: ResolvedGenerateFileOptions,
): Promise<JsonMap[]> {
  const sourceName = stringValue(args.sourceName);
  if (!sourceName)
    throw new Error(`"${ADD_PROXIES_ACTION}" requires a subscription or collection name`);
  const includeUnsupportedProxy = args.includeUnsupportedProxy === true;

  let body: string;
  if (args.sourceType === "collection") {
    const collection = await getCollection(env, sourceName);
    if (!collection) throw new Error(`Collection not found: ${sourceName}`);
    body = (
      await buildSubscriptionResult({
        collection: {
          id: collection.id,
          name: collection.name,
          sourceIds: collection.sourceIds,
          filters: collection.filters,
          templateId: collection.templateId,
          ignoreFailed: collection.ignoreFailed,
          enabled: true,
          meta: collection.meta,
        },
        ...(await collectionBuildInputs(env, collection)),
        requestUrl: options.requestUrl,
        target: "mihomo",
        settings: options.settings,
        budget: options.budget,
        deadline: options.deadline,
        waitUntil: options.waitUntil,
        includeUnsupportedProxy,
      })
    ).body;
  } else {
    const source = await getSource(env, sourceName);
    if (!source) throw new Error(`Subscription not found: ${sourceName}`);
    const subscriptionSource = { ...sourceToSubscription(source), enabled: true };
    body = (
      await buildSubscriptionResult({
        source: subscriptionSource,
        sources: [subscriptionSource],
        requestUrl: options.requestUrl,
        target: "mihomo",
        template: await getRoutingTemplate(env, undefined),
        settings: options.settings,
        budget: options.budget,
        deadline: options.deadline,
        waitUntil: options.waitUntil,
        includeUnsupportedProxy,
      })
    ).body;
  }

  const config = parseMihomoConfig(body, sourceName);
  return Array.isArray(config.proxies) ? (config.proxies as JsonMap[]) : [];
}

async function proxiesFromContent(
  text: string,
  file: FileRecord,
  options: ResolvedGenerateFileOptions,
): Promise<JsonMap[]> {
  if (!text.trim()) return [];
  const result = await convertSubscriptionContent({
    content: text,
    target: "mihomo",
    settings: options.settings,
    budget: options.budget,
    deadline: options.deadline,
    selfHost: options.requestUrl.host,
    waitUntil: options.waitUntil,
    includeUnsupportedProxy: file.meta.includeUnsupportedProxy === true,
  });
  const config = parseMihomoConfig(result.content, file.name);
  return Array.isArray(config.proxies) ? (config.proxies as JsonMap[]) : [];
}

function parseMihomoConfig(text: string, label: string): JsonMap {
  if (!text.trim()) return {};
  let parsed: unknown;
  try {
    parsed = parseYamlBounded(text, `File ${label}`);
  } catch (error) {
    throw new Error(
      `File ${label} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`File ${label} must contain a YAML object`);
  }
  const config = parsed as JsonMap;
  if (Array.isArray(config.proxies)) assertTotalNodeCount(config.proxies.length, `File ${label}`);
  return config;
}

function dedupeProxiesByName(proxies: JsonMap[]): JsonMap[] {
  const seen = new Set<string>();
  return proxies.filter((proxy) => {
    const name = stringValue(proxy?.name);
    if (!name) return true;
    if (seen.has(name)) return false;
    seen.add(name);
    return true;
  });
}

function splitFragment(line: string): [string, string] {
  const index = line.indexOf("#");
  if (index === -1) return [line, ""];
  // A fragment that looks like key=value params is options; anything else
  // (e.g. a node name in a pasted URI) stays part of the target.
  const fragment = line.slice(index + 1);
  return /(^|&)(noCache|cacheTtl|insecure|headers|age-secret-key)(=|&|$)/.test(fragment)
    ? [line.slice(0, index), fragment]
    : [line, ""];
}

function parseJsonHeaders(value: string | null): Record<string, string> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as JsonMap;
    return Object.fromEntries(Object.entries(parsed).map(([key, item]) => [key, String(item)]));
  } catch {
    return {};
  }
}

function objectValue(input: unknown): JsonMap {
  return input && typeof input === "object" && !Array.isArray(input) ? (input as JsonMap) : {};
}

function stringValue(input: unknown): string {
  return typeof input === "string" ? input : "";
}

function numberValue(input: unknown, fallback: number, min: number, max: number) {
  const number = Number(input);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(Math.max(Math.trunc(number), min), max);
}

/**
 * Cache keys (positive + negative) for every remote file line, mirroring
 * fetchRemoteFileLine's key material: target URL, the user agent that
 * generation would use (file meta UA, else the settings default / the
 * built-in fallback — both tried, since the setting may have changed
 * since the entry was stored), and the sorted custom headers. Internal
 * /api/file/ references are skipped: the referenced file is itself in
 * the file list and contributes its own remote lines.
 */
export async function remoteFileCacheKeys(
  files: FileRecord[],
  settings?: AppSettings,
): Promise<{ entries: CacheKeyEntry[]; remoteFiles: number }> {
  const materials = new Set<string>();
  let remoteFiles = 0;
  for (const file of files) {
    const isRemote =
      file.type === "mihomoConfig" ? file.sourceType === "remote" : file.source === "remote";
    if (!isRemote) continue;
    const lines = (file.url || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    let counted = false;
    for (const line of lines) {
      const [target, fragment] = splitFragment(line);
      if (!/^https?:\/\//i.test(target)) continue;
      if (!counted) {
        remoteFiles += 1;
        counted = true;
      }
      const params = new URLSearchParams(fragment || "");
      const customHeaders = parseJsonHeaders(params.get("headers"));
      const headerEntries = Object.entries(customHeaders).toSorted(([a], [b]) =>
        a.localeCompare(b),
      );
      const metaUa = stringValue(file.meta.ua);
      const userAgents = metaUa
        ? [metaUa]
        : [
            ...new Set(
              [stringValue(settings?.defaultUserAgent), "clash.meta/v1.19.24"].filter(Boolean),
            ),
          ];
      for (const userAgent of userAgents) {
        materials.add(JSON.stringify([target, userAgent, headerEntries]));
      }
    }
  }
  const entries: CacheKeyEntry[] = [];
  for (const material of materials) {
    const key = await remoteTextCacheKey("file", material);
    if (key)
      entries.push(
        { namespace: "file", key },
        { namespace: "file", key: negativeTextCacheKey(key) },
      );
  }
  return { entries, remoteFiles };
}
