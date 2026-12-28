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

export class PayloadTooLargeError extends Error {}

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
    throw new PayloadTooLargeError(`${label} exceeds the ${MAX_D1_ROW_BYTES} byte row storage limit`);
  }
}
