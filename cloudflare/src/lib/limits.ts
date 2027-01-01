import { utf8ByteLength } from "./read";

export const MAX_API_BODY_BYTES = 4 * 1024 * 1024;
export const MAX_REMOTE_SOURCE_URLS = 8;
export const MAX_REMOTE_SOURCE_RESPONSE_BYTES = 2 * 1024 * 1024;
export const MAX_REMOTE_SOURCE_TOTAL_BYTES = 12 * 1024 * 1024;
export const MAX_REMOTE_FILE_URLS = 8;
export const MAX_REMOTE_FILE_TOTAL_BYTES = 8 * 1024 * 1024;
export const MAX_FLOW_RESPONSE_BYTES = 64 * 1024;
export const MAX_DOH_RESPONSE_BYTES = 64 * 1024;
// D1 rejects strings and rows larger than ~2,000,000 bytes, so stay below that.
export const MAX_D1_TEXT_BYTES = 1_900_000;
export const MAX_D1_ROW_BYTES = 1_950_000;

// Global aggregate caps for one subscription/file build. Per-source caps
// above bound a single upstream, but a collection multiplies them: many
// sources each near their own limit would otherwise aggregate into an
// unbounded node list / response body and exhaust Worker memory. The
// values are deliberately generous — far above normal personal use
// (a handful of sources, hundreds to a few thousand nodes, well under
// a MiB of output) — so they only trip on pathological aggregation.
export const MAX_COLLECTION_SOURCES = 100;
// Cap on items returned by one admin list response (sources, collections,
// templates, files, shares). Internal full reads (backup export, tag
// accounting, cache clearing) are not capped; the API list endpoints fetch
// one extra row and report truncation via x-sub-store-list-truncated.
// wholeFiles carries every file body, so its cap is lower.
export const MAX_LIST_ITEMS = 1000;
export const MAX_WHOLE_FILE_LIST_ITEMS = 200;
export const MAX_TOTAL_NODES = 20_000;
export const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export class PayloadTooLargeError extends Error {}

export function assertCollectionSourceCount(count: number, label: string) {
  if (count > MAX_COLLECTION_SOURCES) {
    throw new PayloadTooLargeError(
      `${label} references ${count} sources, exceeding the limit of ${MAX_COLLECTION_SOURCES} sources per collection`,
    );
  }
}

export function assertTotalNodeCount(count: number, label: string) {
  if (count > MAX_TOTAL_NODES) {
    throw new PayloadTooLargeError(
      `${label} contains ${count} nodes, exceeding the limit of ${MAX_TOTAL_NODES} nodes per build`,
    );
  }
}

export function assertOutputSize(body: string, label: string) {
  const bytes = utf8ByteLength(body);
  if (bytes > MAX_OUTPUT_BYTES) {
    throw new PayloadTooLargeError(
      `${label} is ${bytes} bytes, exceeding the ${MAX_OUTPUT_BYTES / (1024 * 1024)} MiB output limit`,
    );
  }
  return body;
}

export function assertD1TextSize(value: string, label: string) {
  if (utf8ByteLength(value) > MAX_D1_TEXT_BYTES) {
    throw new PayloadTooLargeError(`${label} exceeds the ${MAX_D1_TEXT_BYTES} byte storage limit`);
  }
}

/**
 * Whole-row counterpart of assertD1TextSize: several individually
 * legal columns (content + filters + meta) can still exceed D1's row
 * limit together, which would otherwise surface as a raw D1 error.
 */
export function assertD1RowSize(values: Array<string | null | undefined>, label: string) {
  const total = values.reduce((sum, value) => sum + (value ? utf8ByteLength(value) : 0), 0);
  if (total > MAX_D1_ROW_BYTES) {
    throw new PayloadTooLargeError(
      `${label} exceeds the ${MAX_D1_ROW_BYTES} byte row storage limit`,
    );
  }
}
