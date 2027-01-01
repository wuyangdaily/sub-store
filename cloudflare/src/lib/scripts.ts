import { stringify as stringifyYaml } from "yaml";
import { parseYamlBounded } from "./yaml-guard";
import { SCRIPT_REGISTRY } from "../generated/script-registry";
import type { FilterRule, ProxyNode, SubscriptionTarget } from "../types";
import { MAX_SCRIPT_STRING_LENGTH, runUserScript } from "./user-script";
import { logUpstreamFailure } from "./http";
import {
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

export type ScriptKind = "filter" | "operator";
export type ScriptCompatibility = "free" | "personal";
export type ScriptParameter = {
  key: string;
  label: string;
  labelZh?: string;
  type: "string" | "number" | "boolean" | "string-list";
  required?: boolean;
  default?: unknown;
  placeholder?: string;
};
export type ScriptMetadata = {
  id: string;
  name: string;
  nameZh?: string;
  description: string;
  descriptionZh?: string;
  kind: ScriptKind;
  compatibility: ScriptCompatibility;
  parameters: ScriptParameter[];
};
export type ScriptRuntime = {
  arguments: Record<string, unknown>;
  options: Record<string, unknown>;
  targetPlatform: SubscriptionTarget;
  context: Record<string, unknown>;
  proxyUtils: typeof PROXY_UTILS;
  substore: { env: "Cloudflare" };
};
export type ScriptPlugin = {
  metadata: ScriptMetadata;
  run(proxies: ProxyNode[], runtime: ScriptRuntime): Promise<unknown>;
};

const MAX_SCRIPT_ACTIONS = 8;
export const MAX_USER_SCRIPT_BYTES = 512 * 1024;
const MAX_USER_SCRIPT_NODES = 10_000;
const USER_SCRIPT_FETCH_TIMEOUT_MS = 10_000;
const registry = new Map(SCRIPT_REGISTRY.map((script) => [script.metadata.id, script]));

export function listScriptMetadata() {
  return SCRIPT_REGISTRY.map((script) => script.metadata);
}

export function validateScriptActions(filters: FilterRule[]) {
  const scripts = filters.filter((filter) => filter.type === "script");
  if (scripts.length > MAX_SCRIPT_ACTIONS)
    return `At most ${MAX_SCRIPT_ACTIONS} script actions are allowed per source or collection`;
  for (const filter of scripts) {
    const userError = validateUserScriptAction(filter);
    if (userError !== null) {
      if (userError) return userError;
      continue;
    }
    const scriptId = text(filter.scriptId);
    if (!scriptId) return "Script action requires scriptId, or mode/content for a user script";
    const script = registry.get(scriptId);
    if (!script) return `Unknown script: ${scriptId}`;
    if (filter.scriptKind && filter.scriptKind !== script.metadata.kind)
      return `Script ${scriptId} kind must be ${script.metadata.kind}`;
    const args = object(filter.arguments);
    for (const parameter of script.metadata.parameters) {
      const value = args[parameter.key] ?? parameter.default;
      if (parameter.required && (value === undefined || value === null || value === "")) {
        return `Script ${scriptId} requires argument: ${parameter.key}`;
      }
      if (value !== undefined && !matchesParameterType(value, parameter.type)) {
        return `Script ${scriptId} argument ${parameter.key} must be ${parameter.type}`;
      }
    }
  }
  return undefined;
}

export async function applyScriptAction(
  proxies: ProxyNode[],
  filter: FilterRule,
  targetPlatform: SubscriptionTarget,
  context: Record<string, unknown>,
) {
  if (isUserScriptAction(filter))
    return applyUserScriptAction(proxies, filter, targetPlatform, context);
  const scriptId = text(filter.scriptId);
  const script = registry.get(scriptId);
  if (!script)
    throw new Error(`Script ${scriptId || "<missing>"} is not available in this deployment`);
  const input = proxies.map((proxy) => structuredClone(proxy));
  try {
    const output = await script.run(input, {
      arguments: withDefaults(object(filter.arguments), script.metadata.parameters),
      options: object(filter.options),
      targetPlatform,
      context: { ...context, scriptId },
      proxyUtils: PROXY_UTILS,
      substore: { env: "Cloudflare" },
    });
    if (script.metadata.kind === "filter") return applyFilterResult(proxies, output, scriptId);
    return validateOperatorResult(output, proxies.length, scriptId);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Script ${scriptId} failed: ${message}`, { cause: error });
  }
}

export function isIPv4(value: unknown) {
  const parts = String(value || "").split(".");
  return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

export function isIPv6(value: unknown) {
  return String(value || "").includes(":") && /^[0-9a-f:]+$/i.test(String(value || ""));
}

// ProxyUtils is reachable from user scripts, so its text inputs and
// serialized outputs share the sandbox string cap instead of
// allocating unboundedly inside a single native call.
function boundedScriptText(value: unknown, label: string): string {
  const textValue = String(value ?? "");
  if (textValue.length > MAX_SCRIPT_STRING_LENGTH) {
    throw new Error(
      `${label} input exceeds the ${MAX_SCRIPT_STRING_LENGTH}-character user-script sandbox limit`,
    );
  }
  return textValue;
}

function boundedYamlDump(value: unknown): string {
  let total = 0;
  JSON.stringify(value, (key, item: unknown) => {
    total += key.length + (typeof item === "string" ? item.length : 24);
    if (total > MAX_SCRIPT_STRING_LENGTH) {
      throw new Error(
        `ProxyUtils.yaml.dump output exceeds the ${MAX_SCRIPT_STRING_LENGTH}-character user-script sandbox limit`,
      );
    }
    return item;
  });
  const dumped = stringifyYaml(value);
  if (dumped.length > MAX_SCRIPT_STRING_LENGTH) {
    throw new Error(
      `ProxyUtils.yaml.dump output exceeds the ${MAX_SCRIPT_STRING_LENGTH}-character user-script sandbox limit`,
    );
  }
  return dumped;
}

const PROXY_UTILS = Object.freeze({
  isIPv4,
  isIPv6,
  isIP(value: unknown) {
    return isIPv4(value) || isIPv6(value);
  },
  removeFlag(value: unknown) {
    return String(value || "")
      .replace(/[\u{1F1E6}-\u{1F1FF}]{2}/gu, "")
      .trim();
  },
  yaml: Object.freeze({
    load: (value: unknown) =>
      parseYamlBounded(boundedScriptText(value, "ProxyUtils.yaml.load"), "Script YAML"),
    safeLoad: (value: unknown) =>
      parseYamlBounded(boundedScriptText(value, "ProxyUtils.yaml.load"), "Script YAML"),
    dump: (value: unknown) => boundedYamlDump(value),
    safeDump: (value: unknown) => boundedYamlDump(value),
  }),
  Base64: Object.freeze({
    encode(value: unknown) {
      const bytes = new TextEncoder().encode(boundedScriptText(value, "ProxyUtils.Base64.encode"));
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return btoa(binary);
    },
    decode(value: unknown) {
      const binary = atob(boundedScriptText(value, "ProxyUtils.Base64.decode"));
      const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    },
  }),
});

function applyFilterResult(proxies: ProxyNode[], output: unknown, scriptId: string) {
  if (
    !Array.isArray(output) ||
    output.length !== proxies.length ||
    output.some((value) => typeof value !== "boolean")
  ) {
    throw new Error(`Script ${scriptId} filter must return one boolean per input node`);
  }
  return proxies.filter((_, index) => output[index]);
}

// Output size caps: a script must not hand back nodes with giant
// fields (name/password/options) that blow up rendering, YAML
// output and every downstream download. Per-field/per-node caps
// apply to every operator; the total cap applies to user scripts
// (build-time operators may legitimately process large collections).
export const MAX_NODE_FIELD_LENGTH = 65_536;
export const MAX_NODE_SERIALIZED_LENGTH = 262_144;
export const MAX_USER_SCRIPT_OUTPUT_LENGTH = 8 * 1024 * 1024;
const MAX_NODE_DEPTH = 12;
const MAX_NODE_KEYS = 512;
const MAX_NODE_ARRAY_LENGTH = 10_000;

function validateOperatorResult(
  output: unknown,
  inputLength: number,
  scriptId: string,
  maxTotalLength?: number,
) {
  if (!Array.isArray(output))
    throw new Error(`Script ${scriptId} operator must return a node array`);
  if (output.length > inputLength)
    throw new Error(`Script ${scriptId} cannot increase the node count`);
  if (
    output.some(
      (item) =>
        !item ||
        typeof item !== "object" ||
        Array.isArray(item) ||
        !text((item as Record<string, unknown>).name) ||
        !text((item as Record<string, unknown>).type),
    )
  ) {
    throw new Error(`Script ${scriptId} returned an invalid node`);
  }
  let totalLength = 0;
  for (const item of output) {
    const nodeLength = measureNodeValue(item, scriptId, 0, new Set());
    if (nodeLength > MAX_NODE_SERIALIZED_LENGTH) {
      throw new Error(
        `Script ${scriptId} returned a node exceeding the ${MAX_NODE_SERIALIZED_LENGTH}-character serialized size limit`,
      );
    }
    totalLength += nodeLength;
    if (maxTotalLength !== undefined && totalLength > maxTotalLength) {
      throw new Error(
        `Script ${scriptId} returned nodes exceeding the ${maxTotalLength}-character total output size limit`,
      );
    }
  }
  return output as ProxyNode[];
}

/** Approximate serialized size; also rejects non-plain values (functions, class instances, cycles). */
function measureNodeValue(
  value: unknown,
  scriptId: string,
  depth: number,
  seen: Set<object>,
): number {
  if (value === null || value === undefined || typeof value === "boolean") return 5;
  if (typeof value === "number") return 24;
  if (typeof value === "string") {
    if (value.length > MAX_NODE_FIELD_LENGTH) {
      throw new Error(
        `Script ${scriptId} returned a node field exceeding the ${MAX_NODE_FIELD_LENGTH}-character field size limit`,
      );
    }
    return value.length + 2;
  }
  if (typeof value !== "object" || depth > MAX_NODE_DEPTH || seen.has(value)) {
    throw new Error(`Script ${scriptId} returned an invalid node`);
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length > MAX_NODE_ARRAY_LENGTH) {
        throw new Error(
          `Script ${scriptId} returned a node field exceeding the ${MAX_NODE_ARRAY_LENGTH}-element array size limit`,
        );
      }
      return (
        2 +
        value.reduce((sum, item) => sum + measureNodeValue(item, scriptId, depth + 1, seen) + 1, 0)
      );
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new Error(`Script ${scriptId} returned an invalid node`);
    }
    const keys = Object.keys(value);
    if (keys.length > MAX_NODE_KEYS) {
      throw new Error(
        `Script ${scriptId} returned a node exceeding the ${MAX_NODE_KEYS}-key limit`,
      );
    }
    let total = 2;
    for (const key of keys) {
      if (key.length > MAX_NODE_FIELD_LENGTH) {
        throw new Error(
          `Script ${scriptId} returned a node field exceeding the ${MAX_NODE_FIELD_LENGTH}-character field size limit`,
        );
      }
      total +=
        key.length +
        3 +
        measureNodeValue((value as Record<string, unknown>)[key], scriptId, depth + 1, seen);
    }
    return total;
  } finally {
    seen.delete(value);
  }
}

function withDefaults(input: Record<string, unknown>, parameters: ScriptParameter[]) {
  return Object.fromEntries(
    parameters
      .map((parameter) => [parameter.key, input[parameter.key] ?? parameter.default])
      .filter(([, value]) => value !== undefined),
  );
}

function matchesParameterType(value: unknown, type: ScriptParameter["type"]) {
  if (type === "string") return typeof value === "string";
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  if (type === "boolean") return typeof value === "boolean";
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

// ---------------------------------------------------------- user scripts (B13)
// Official Script Filter / Script Operator actions carry either a remote
// script URL (mode "link", content = URL with optional #key=value
// arguments and a trailing #noCache flag) or local JS source (mode
// "script", content = code). Workers cannot eval() that code, so it runs
// in the sandboxed interpreter in ./user-script; unsupported constructs
// throw an explicit error instead of being skipped.

export function isUserScriptAction(filter: FilterRule) {
  return (
    filter.type === "script" &&
    (filter.mode === "link" || filter.mode === "script" || typeof filter.content === "string")
  );
}

function userScriptKind(filter: FilterRule): "filter" | "operator" {
  return filter.scriptKind === "filter" ? "filter" : "operator";
}

function userScriptMode(filter: FilterRule): "link" | "script" {
  if (filter.mode === "link" || filter.mode === "script") return filter.mode;
  return /^https?:\/\//i.test(text(filter.content)) ? "link" : "script";
}

// Returns an error string, "" when valid, or null when not a user script.
function validateUserScriptAction(filter: FilterRule): string | null {
  if (!isUserScriptAction(filter)) return null;
  const content = typeof filter.content === "string" ? filter.content : "";
  if (!content.trim()) return "Script action requires script content or a script URL";
  if (new TextEncoder().encode(content).length > MAX_USER_SCRIPT_BYTES) {
    return `Script content exceeds the ${MAX_USER_SCRIPT_BYTES} byte limit`;
  }
  if (userScriptMode(filter) === "link") {
    const { url } = parseScriptLink(content);
    if (!/^https?:\/\//i.test(url)) return "Remote script URL must use http or https";
    try {
      void new URL(url);
    } catch {
      return "Remote script URL is invalid";
    }
  }
  return "";
}

function parseScriptLinkPairs(fragment: string, target: Record<string, unknown>): void {
  try {
    const parsed = JSON.parse(decodeURIComponent(fragment));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      Object.assign(target, parsed);
      return;
    }
  } catch {
    /* fall through to key=value pairs */
  }
  for (const pair of fragment.split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const key = eq < 0 ? pair : pair.slice(0, eq);
    const value = eq < 0 ? "" : pair.slice(eq + 1);
    target[key] = value === "" ? true : safeDecode(value);
  }
}

export function parseScriptLink(content: string) {
  const parts = content.trim().split("#");
  const url = parts[0].trim();
  const args: Record<string, unknown> = {};
  let noCache = false;
  if (parts.length > 1 && parts[1]) parseScriptLinkPairs(parts[1], args);
  if (parts.length > 2 && parts[2]) {
    const flags: Record<string, unknown> = {};
    parseScriptLinkPairs(parts[2], flags);
    noCache = Boolean(flags.noCache);
  } else if ("noCache" in args) {
    noCache = Boolean(args.noCache);
    delete args.noCache;
  }
  delete args.insecure; // TLS verification cannot be disabled on Workers fetch
  return { url, arguments: args, noCache };
}

function safeDecode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

type ConsumeSubrequest = (reserve?: number) => boolean;

type RemoteFetchGuard = { deadline?: FetchDeadline; selfHost?: string };

async function fetchUserScript(
  url: string,
  noCache: boolean,
  cacheTtlSeconds = 300,
  consume?: ConsumeSubrequest,
  waitUntil?: WaitUntil,
  guard?: RemoteFetchGuard,
): Promise<string> {
  // Remote script cache (default 300s, #cacheTtl=<seconds> in the link
  // arguments); #noCache bypasses the read and stale fallback but still
  // stores the fresh body. Cache operations count against the budget
  // when one is threaded through, with a reserve for the fetch itself.
  // Failures are negative-cached for 30s like remote subscriptions, so
  // a down script host is not re-hit (and its timeout not re-waited)
  // on every download; stale content wins over a remembered failure.
  const tryConsume = (reserve = 0) => {
    try {
      consume?.(reserve);
      return true;
    } catch {
      return false;
    }
  };
  const cacheKey = cacheTtlSeconds > 0 ? await remoteTextCacheKey("script", url) : undefined;
  let cached: Awaited<ReturnType<typeof readCachedText>>;
  if (cacheKey && !noCache && tryConsume(1)) {
    cached = await readCachedText(
      cacheKey,
      cacheTtlSeconds,
      MAX_USER_SCRIPT_BYTES,
      "Cached remote script",
    );
    if (cached?.fresh && cached.text.trim()) return cached.text;
  }
  const negativeKey = cacheKey ? negativeTextCacheKey(cacheKey) : undefined;
  let negativeObserved = false;
  if (negativeKey && !noCache && tryConsume(1)) {
    const negative = await readNegativeCachedText(negativeKey);
    if (negative !== undefined) {
      negativeObserved = true;
      if (cached && cached.text.trim()) {
        logUpstreamFailure(
          "remote-script-stale-negative-cache",
          new Error(negative || "serving stale content after a cached upstream failure"),
          url,
        );
        return cached.text;
      }
      throw new Error(negative || "Remote script fetch failed (cached failure)");
    }
  }
  consume?.();
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    effectiveTimeoutMs(USER_SCRIPT_FETCH_TIMEOUT_MS, guard?.deadline),
  );
  try {
    const response = await guardedFetch(
      url,
      {
        headers: {
          "user-agent": "Sub-Store",
          accept: "text/plain, application/javascript, */*",
          ...(noCache ? { "cache-control": "no-cache" } : {}),
        },
        signal: controller.signal,
      },
      {
        selfHost: guard?.selfHost,
        deadline: guard?.deadline,
        onRedirect: () => consume?.(),
      },
    );
    if (!response.ok) throw new Error(`Remote script fetch failed: ${response.status} ${url}`);
    const source = await readBoundedText(response, MAX_USER_SCRIPT_BYTES);
    if (!source.trim()) throw new Error(`Remote script is empty: ${url}`);
    if (cacheKey && tryConsume()) {
      await scheduleCacheWrite(waitUntil, writeCachedText(cacheKey, source));
    }
    if (negativeKey && (negativeObserved || noCache) && tryConsume()) {
      await scheduleCacheWrite(waitUntil, deleteNegativeCachedText(negativeKey));
    }
    return source;
  } catch (error) {
    if (negativeKey && !isRemoteFetchGuardError(error) && tryConsume()) {
      await scheduleCacheWrite(waitUntil, writeNegativeCachedText(negativeKey, error));
    }
    if (cached && cached.text.trim()) {
      logUpstreamFailure("remote-script-stale", error, url);
      return cached.text;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    const textBody = await response.text();
    if (new TextEncoder().encode(textBody).length > maxBytes)
      throw new Error(`Remote script exceeds the ${maxBytes} byte limit`);
    return textBody;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`Remote script exceeds the ${maxBytes} byte limit`);
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder().decode(merged);
}

async function applyUserScriptAction(
  proxies: ProxyNode[],
  filter: FilterRule,
  targetPlatform: SubscriptionTarget,
  context: Record<string, unknown>,
) {
  const kind = userScriptKind(filter);
  const mode = userScriptMode(filter);
  const content = typeof filter.content === "string" ? filter.content : "";
  let source = content;
  let linkArguments: Record<string, unknown> = {};
  const guard =
    context.remoteFetchGuard && typeof context.remoteFetchGuard === "object"
      ? (context.remoteFetchGuard as RemoteFetchGuard)
      : undefined;
  let label = kind === "filter" ? "Script Filter" : "Script Operator";
  try {
    if (mode === "link") {
      const link = parseScriptLink(content);
      linkArguments = link.arguments;
      label = `${label} ${link.url}`;
      const consume =
        typeof context.consumeSubrequest === "function"
          ? (context.consumeSubrequest as ConsumeSubrequest)
          : undefined;
      const cacheTtlRaw = Number(link.arguments.cacheTtl);
      const cacheTtl = Number.isFinite(cacheTtlRaw)
        ? Math.min(Math.max(Math.trunc(cacheTtlRaw), 0), 3600)
        : 300;
      const waitUntil =
        typeof context.waitUntil === "function" ? (context.waitUntil as WaitUntil) : undefined;
      source = await fetchUserScript(link.url, link.noCache, cacheTtl, consume, waitUntil, guard);
    }
    const input = proxies.map((proxy) => structuredClone(proxy)) as Record<string, unknown>[];
    // Sandbox context is documented API only (source/collection ids).
    // Host functions threaded through `context` for the remote-script
    // fetch above (waitUntil, consumeSubrequest) must never reach the
    // script itself: a remote script calling them could spend the
    // request's subrequest budget or schedule arbitrary work.
    const sandboxContext: Record<string, unknown> = {};
    for (const key of ["sourceId", "collectionId"] as const) {
      if (typeof context[key] === "string") sandboxContext[key] = context[key];
    }
    const output = runUserScript(kind, source, input, {
      arguments: { ...linkArguments, ...object(filter.arguments) },
      options: object(filter.options),
      targetPlatform,
      context: sandboxContext,
      proxyUtils: PROXY_UTILS,
    });
    if (kind === "filter") return applyFilterResult(proxies, output, label);
    if (!Array.isArray(output)) throw new Error(`${label} operator must return a node array`);
    if (output.length > MAX_USER_SCRIPT_NODES)
      throw new Error(`${label} returned more than ${MAX_USER_SCRIPT_NODES} nodes`);
    return validateOperatorResult(
      output,
      Number.MAX_SAFE_INTEGER,
      label,
      MAX_USER_SCRIPT_OUTPUT_LENGTH,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      message.startsWith(label) ||
      message.includes("Unsupported script") ||
      message.includes("user-script sandbox") ||
      message.includes("Script parse error") ||
      message.includes("Shortcut Script")
    ) {
      throw error instanceof Error ? error : new Error(message);
    }
    throw new Error(`${label} failed: ${message}`, { cause: error });
  }
}

/**
 * Cache keys (positive + negative) for every remote (link-mode) user
 * script referenced by the given filter lists, mirroring
 * fetchUserScript's key material (the script URL alone).
 */
export async function remoteScriptCacheKeys(
  filterLists: FilterRule[][],
): Promise<{ entries: CacheKeyEntry[]; scriptUrls: number }> {
  const urls = new Set<string>();
  for (const filters of filterLists) {
    for (const filter of filters || []) {
      if (!isUserScriptAction(filter) || userScriptMode(filter) !== "link") continue;
      const { url } = parseScriptLink(typeof filter.content === "string" ? filter.content : "");
      if (/^https?:\/\//i.test(url)) urls.add(url);
    }
  }
  const entries: CacheKeyEntry[] = [];
  for (const url of urls) {
    const key = await remoteTextCacheKey("script", url);
    if (key)
      entries.push(
        { namespace: "script", key },
        { namespace: "script", key: negativeTextCacheKey(key) },
      );
  }
  return { entries, scriptUrls: urls.size };
}
