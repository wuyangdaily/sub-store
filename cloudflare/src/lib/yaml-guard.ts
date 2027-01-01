import { parse as parseYaml } from "yaml";
import { PayloadTooLargeError } from "./limits";

/**
 * Bounded YAML parsing for untrusted documents (remote subscriptions,
 * remote/local mihomo files, template configs, script yaml.load).
 *
 * The yaml package's own maxAliasCount (default 100) only caps how many
 * times one anchor may be referenced. Nested anchors stay under that
 * per-anchor cap while their fully expanded form grows exponentially
 * (the classic billion-laughs shape: each level references the previous
 * level several times). The parser represents aliases as shared object
 * references, so the blow-up only materializes later — JSON.stringify
 * of a preview, a file render, a structuredClone — far from the parse.
 * Counting the expanded graph here, shared references counted once per
 * use, rejects such documents at parse time with a readable error
 * while ordinary anchor use (a handful of shared proxy/group blocks)
 * is far below the caps.
 */
export const MAX_YAML_ALIAS_COUNT = 100;
export const MAX_YAML_EXPANDED_NODES = 200_000;
export const MAX_YAML_DEPTH = 100;

export function parseYamlBounded(text: string, label = "YAML document"): unknown {
  let parsed: unknown;
  try {
    parsed = parseYaml(text, { maxAliasCount: MAX_YAML_ALIAS_COUNT });
  } catch (error) {
    // Normalize the parser's own alias cap into the same readable
    // too-large error as the expansion walk below.
    if (error instanceof Error && /excessive alias count/i.test(error.message)) {
      throw new PayloadTooLargeError(
        `${label} reuses YAML anchors/aliases excessively (limit ${MAX_YAML_ALIAS_COUNT}); reduce anchor reuse`,
      );
    }
    throw error;
  }
  assertYamlExpansionBounded(parsed, label);
  return parsed;
}

/** Throws PayloadTooLargeError when the alias-expanded graph is too large/deep. */
export function assertYamlExpansionBounded(value: unknown, label = "YAML document") {
  // Iterative walk with an explicit stack: a deeply nested document must
  // hit the depth cap, not the JS call stack. Shared references are
  // pushed once per use, which is exactly the expanded size.
  let expanded = 0;
  const stack: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop()!;
    expanded += 1;
    if (expanded > MAX_YAML_EXPANDED_NODES) {
      throw new PayloadTooLargeError(
        `${label} expands to more than ${MAX_YAML_EXPANDED_NODES} values through YAML anchors/aliases; reduce anchor reuse`,
      );
    }
    if (current.depth > MAX_YAML_DEPTH) {
      throw new PayloadTooLargeError(`${label} is nested more than ${MAX_YAML_DEPTH} levels deep`);
    }
    if (Array.isArray(current.value)) {
      for (const item of current.value) stack.push({ value: item, depth: current.depth + 1 });
    } else if (current.value && typeof current.value === "object") {
      for (const item of Object.values(current.value)) {
        stack.push({ value: item, depth: current.depth + 1 });
      }
    }
  }
}
