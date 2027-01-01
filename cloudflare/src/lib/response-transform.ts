import type { FilterRule } from "../types";

/**
 * 「修改响应」(Response Transformer) support.
 *
 * Official Sub-Store runs a JavaScript script before sending the download
 * response: the shortcut form assigns `$res.status`, `$res.header[...]`
 * (undefined removes a header) and `$res.body`, or a
 * `transformFunction(res, context)` returns the mutated response.
 *
 * Cloudflare Workers cannot eval/new Function, and this project never
 * executes script source stored in D1 or fetched from a remote URL. So the
 * shortcut form is supported as a strict declarative subset: literal
 * assignments only, parsed (never executed) here. Anything else —
 * transformFunction, remote link scripts, $arguments, arbitrary JS — is an
 * explicit validation error instead of being silently dropped. A structured
 * form ({ status, headers, body, bodyPrefix, bodySuffix }) is accepted too
 * for API/import callers.
 *
 * Instant preview does not execute response transforms (official semantics);
 * it only validates them so errors surface before download.
 */

export type ResponseTransformState = {
  status: number;
  headers: Headers;
  body: string;
};

type ResponseOp =
  | { kind: "status"; status: number }
  | { kind: "header"; name: string; value: string | null }
  | { kind: "body"; body: string }
  | { kind: "bodyPrefix"; text: string }
  | { kind: "bodySuffix"; text: string };

const MAX_RESPONSE_ACTIONS = 8;
const MAX_SCRIPT_CHARS = 32 * 1024;
const MAX_BODY_CHARS = 1024 * 1024;
const MAX_HEADER_VALUE_CHARS = 8 * 1024;
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

export function responseFiltersOf(filters: FilterRule[] | undefined): FilterRule[] {
  return (Array.isArray(filters) ? filters : []).filter(
    (filter) => filter && typeof filter === "object" && filter.type === "response",
  );
}

/** Returns an explicit error message, or undefined when all actions are valid. */
export function validateResponseActions(filters: FilterRule[] | undefined): string | undefined {
  const actions = responseFiltersOf(filters);
  if (actions.length > MAX_RESPONSE_ACTIONS) {
    return `At most ${MAX_RESPONSE_ACTIONS} response actions are allowed per source or collection`;
  }
  for (const action of actions) {
    try {
      compileResponseAction(action);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }
  return undefined;
}

/**
 * Apply every response action in order to the download response.
 * Throws with an explicit message on invalid actions or an impossible
 * final response (e.g. a body with a null-body status).
 */
export function applyResponseTransforms(
  filters: FilterRule[] | undefined,
  state: ResponseTransformState,
): ResponseTransformState {
  const actions = responseFiltersOf(filters);
  if (actions.length === 0) return state;
  if (actions.length > MAX_RESPONSE_ACTIONS) {
    throw new Error(
      `At most ${MAX_RESPONSE_ACTIONS} response actions are allowed per source or collection`,
    );
  }
  let { status, body } = state;
  const headers = new Headers(state.headers);
  // Cache-Control is server-owned on token responses: a transform
  // must not turn a no-store download into a shared-cacheable one
  // (the URL carries the token), nor delete the protection.
  const serverCacheControl = headers.get("cache-control");
  for (const action of actions) {
    for (const op of compileResponseAction(action)) {
      if (op.kind === "status") status = op.status;
      else if (op.kind === "header") {
        if (op.value === null) headers.delete(op.name);
        else headers.set(op.name, op.value);
      } else if (op.kind === "body") body = op.body;
      else if (op.kind === "bodyPrefix") body = op.text + body;
      else body = body + op.text;
    }
  }
  // The runtime recomputes framing; a stale value from before the transform
  // (or set by the action itself) would corrupt the response.
  headers.delete("content-length");
  headers.delete("transfer-encoding");
  if (serverCacheControl !== null) headers.set("cache-control", serverCacheControl);
  else headers.delete("cache-control");
  if (NULL_BODY_STATUSES.has(status) && body !== "") {
    throw new Error(
      `Response Transformer: status ${status} cannot carry a body; also set $res.body = '' or choose another status`,
    );
  }
  return { status, headers, body };
}

function compileResponseAction(action: FilterRule): ResponseOp[] {
  const args = action.arguments;
  if (args && typeof args === "object" && Object.keys(args).length > 0) {
    throw new Error(
      "Response Transformer: script arguments ($arguments) are not supported on Cloudflare",
    );
  }
  if (action.mode === "link") {
    if (typeof action.content === "string" && action.content.trim()) {
      throw new Error(
        "Response Transformer: remote link scripts are not executed on Cloudflare; use local content with $res.status / $res.header[...] / $res.body assignments",
      );
    }
    return [];
  }

  const ops: ResponseOp[] = [];
  if (action.status !== undefined)
    ops.push({ kind: "status", status: validateStatus(action.status) });
  if (action.headers !== undefined) {
    if (!action.headers || typeof action.headers !== "object" || Array.isArray(action.headers)) {
      throw new Error(
        "Response Transformer: headers must be an object of name to value (null removes a header)",
      );
    }
    for (const [name, value] of Object.entries(action.headers)) {
      ops.push({
        kind: "header",
        name: validateHeaderName(name),
        value: validateHeaderValue(name, value),
      });
    }
  }
  if (action.body !== undefined)
    ops.push({ kind: "body", body: validateBodyText("body", action.body) });
  if (action.bodyPrefix !== undefined)
    ops.push({ kind: "bodyPrefix", text: validateBodyText("bodyPrefix", action.bodyPrefix) });
  if (action.bodySuffix !== undefined)
    ops.push({ kind: "bodySuffix", text: validateBodyText("bodySuffix", action.bodySuffix) });

  if (action.script !== undefined) {
    if (typeof action.script !== "string") {
      throw new Error("Response Transformer: script must be a string");
    }
    if (action.script.length > MAX_SCRIPT_CHARS) {
      throw new Error(`Response Transformer: script exceeds ${MAX_SCRIPT_CHARS} characters`);
    }
    ops.push(...parseResponseShortcutScript(action.script));
  }
  return ops;
}

function validateStatus(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 200 || value > 599) {
    throw new Error(
      `Response Transformer: status must be an integer between 200 and 599, got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

function validateHeaderName(name: string): string {
  if (!HEADER_NAME_PATTERN.test(name)) {
    throw new Error(`Response Transformer: invalid header name ${JSON.stringify(name)}`);
  }
  return name;
}

function validateHeaderValue(name: string, value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" && typeof value !== "number") {
    throw new Error(
      `Response Transformer: header ${name} value must be a string, number, or null (remove)`,
    );
  }
  const text = String(value);
  if (/[\r\n\0]/.test(text)) {
    throw new Error(`Response Transformer: header ${name} value must not contain line breaks`);
  }
  if (text.length > MAX_HEADER_VALUE_CHARS) {
    throw new Error(
      `Response Transformer: header ${name} value exceeds ${MAX_HEADER_VALUE_CHARS} characters`,
    );
  }
  return text;
}

function validateBodyText(field: string, value: unknown): string {
  if (typeof value !== "string") {
    throw new Error(`Response Transformer: ${field} must be a string`);
  }
  if (value.length > MAX_BODY_CHARS) {
    throw new Error(`Response Transformer: ${field} exceeds ${MAX_BODY_CHARS} characters`);
  }
  return value;
}

/**
 * Parse the official shortcut form. Supported statements (semicolons and
 * comments optional, later statements win):
 *   $res.status = 200
 *   $res.header['X-Custom'] = 'new'        (also $res.headers, dot form)
 *   $res.header['X-Powered-By'] = undefined (null also removes)
 *   $res.body = 'literal' | $res.body | 'pre' + $res.body + 'post'
 */
export function parseResponseShortcutScript(script: string): ResponseOp[] {
  const ops: ResponseOp[] = [];
  for (const { text, line } of splitStatements(script)) {
    const statement = text.trim();
    if (!statement) continue;
    ops.push(...parseStatement(statement, line));
  }
  return ops;
}

const STRING_TOKEN = String.raw`'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|\`(?:\\.|[^\`\\])*\``;
const STATUS_PATTERN = /^\$res\.status\s*=\s*(\d+)$/;
const HEADER_PATTERN = new RegExp(
  String.raw`^\$res\.(?:header|headers)(?:\[\s*(${STRING_TOKEN})\s*\]|\.([A-Za-z0-9-]+))\s*=\s*(.+)$`,
  "s",
);
const BODY_PATTERN = /^\$res\.body\s*=\s*(.+)$/s;

function parseStatement(statement: string, line: number): ResponseOp[] {
  const fail = (detail: string): never => {
    throw new Error(`Response Transformer line ${line}: ${detail}`);
  };

  const statusMatch = STATUS_PATTERN.exec(statement);
  if (statusMatch) return [{ kind: "status", status: validateStatus(Number(statusMatch[1])) }];

  const headerMatch = HEADER_PATTERN.exec(statement);
  if (headerMatch) {
    const name = validateHeaderName(
      headerMatch[1] ? parseStringLiteral(headerMatch[1], line) : headerMatch[2],
    );
    const rawValue = headerMatch[3].trim();
    if (rawValue === "undefined" || rawValue === "null")
      return [{ kind: "header", name, value: null }];
    if (new RegExp(`^(?:${STRING_TOKEN})$`, "s").test(rawValue)) {
      return [
        {
          kind: "header",
          name,
          value: validateHeaderValue(name, parseStringLiteral(rawValue, line)),
        },
      ];
    }
    if (/^-?\d+(?:\.\d+)?$/.test(rawValue)) {
      return [{ kind: "header", name, value: validateHeaderValue(name, rawValue) }];
    }
    return fail(`header value must be a string/number literal, or undefined to remove the header`);
  }

  const bodyMatch = BODY_PATTERN.exec(statement);
  if (bodyMatch) return parseBodyAssignment(bodyMatch[1].trim(), line);

  if (/transformFunction/.test(statement)) {
    return fail(
      "transformFunction is not executed on Cloudflare; use $res.status / $res.header[...] / $res.body literal assignments",
    );
  }
  return fail(
    `unsupported statement ${JSON.stringify(statement.slice(0, 80))}; only $res.status / $res.header[...] / $res.body literal assignments are supported on Cloudflare`,
  );
}

function parseBodyAssignment(rhs: string, line: number): ResponseOp[] {
  const terms = splitConcatenation(rhs, line);
  let bodyTerms = 0;
  const parts: Array<{ text: string } | { body: true }> = [];
  for (const term of terms) {
    const trimmed = term.trim();
    if (trimmed === "$res.body") {
      bodyTerms += 1;
      parts.push({ body: true });
    } else if (new RegExp(`^(?:${STRING_TOKEN})$`, "s").test(trimmed)) {
      parts.push({ text: parseStringLiteral(trimmed, line) });
    } else {
      throw new Error(
        `Response Transformer line ${line}: $res.body must be assigned a string literal and/or $res.body joined with +`,
      );
    }
  }
  if (bodyTerms > 1) {
    throw new Error(
      `Response Transformer line ${line}: $res.body may appear at most once on the right-hand side`,
    );
  }
  const bodyIndex = parts.findIndex((part) => "body" in part);
  const textOf = (list: typeof parts) =>
    list.map((part) => ("text" in part ? part.text : "")).join("");
  if (bodyIndex === -1) {
    return [{ kind: "body", body: validateBodyText("body", textOf(parts)) }];
  }
  const ops: ResponseOp[] = [];
  const prefix = textOf(parts.slice(0, bodyIndex));
  const suffix = textOf(parts.slice(bodyIndex + 1));
  if (prefix) ops.push({ kind: "bodyPrefix", text: validateBodyText("bodyPrefix", prefix) });
  if (suffix) ops.push({ kind: "bodySuffix", text: validateBodyText("bodySuffix", suffix) });
  return ops;
}

/** Split on top-level `+`, respecting string literals. */
function splitConcatenation(rhs: string, line: number): string[] {
  const terms: string[] = [];
  let current = "";
  let quote = "";
  for (let index = 0; index < rhs.length; index += 1) {
    const char = rhs[index];
    if (quote) {
      current += char;
      if (char === "\\") {
        current += rhs[index + 1] || "";
        index += 1;
      } else if (char === quote) quote = "";
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      current += char;
    } else if (char === "+") {
      terms.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (quote) throw new Error(`Response Transformer line ${line}: unterminated string literal`);
  terms.push(current);
  return terms;
}

/** Split into statements on `;`/newlines outside strings; strip comments. */
function splitStatements(script: string): Array<{ text: string; line: number }> {
  const statements: Array<{ text: string; line: number }> = [];
  let current = "";
  let quote = "";
  let line = 1;
  let statementLine = 1;
  const push = () => {
    if (current.trim()) statements.push({ text: current, line: statementLine });
    current = "";
    statementLine = line;
  };
  for (let index = 0; index < script.length; index += 1) {
    const char = script[index];
    const next = script[index + 1] || "";
    if (char === "\n") line += 1;
    if (quote) {
      current += char;
      if (char === "\\") {
        current += next;
        if (next === "\n") line += 1;
        index += 1;
      } else if (char === quote) quote = "";
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      if (!current.trim()) statementLine = line;
      quote = char;
      current += char;
      continue;
    }
    if (char === "/" && next === "/") {
      while (index < script.length && script[index] !== "\n") index += 1;
      index -= 1;
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (index < script.length && !(script[index] === "*" && script[index + 1] === "/")) {
        if (script[index] === "\n") line += 1;
        index += 1;
      }
      index += 1;
      continue;
    }
    if (char === ";" || char === "\n") {
      push();
      statementLine = line;
      continue;
    }
    if (!current.trim() && !/\s/.test(char)) statementLine = line;
    current += char;
  }
  if (quote)
    throw new Error(`Response Transformer line ${statementLine}: unterminated string literal`);
  push();
  return statements;
}

function parseStringLiteral(token: string, line: number): string {
  const quote = token[0];
  const inner = token.slice(1, -1);
  if (quote === "`" && inner.includes("${")) {
    throw new Error(
      `Response Transformer line ${line}: template interpolation \${...} is not supported; use a plain string literal`,
    );
  }
  let output = "";
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index];
    if (char !== "\\") {
      output += char;
      continue;
    }
    const escaped = inner[index + 1] || "";
    index += 1;
    switch (escaped) {
      case "n":
        output += "\n";
        break;
      case "r":
        output += "\r";
        break;
      case "t":
        output += "\t";
        break;
      case "b":
        output += "\b";
        break;
      case "f":
        output += "\f";
        break;
      case "v":
        output += "\v";
        break;
      case "0":
        output += "\0";
        break;
      case "\n":
        break;
      case "x": {
        const hex = inner.slice(index + 1, index + 3);
        if (!/^[0-9a-fA-F]{2}$/.test(hex))
          throw new Error(`Response Transformer line ${line}: invalid \\x escape`);
        output += String.fromCharCode(Number.parseInt(hex, 16));
        index += 2;
        break;
      }
      case "u": {
        if (inner[index + 1] === "{") {
          const end = inner.indexOf("}", index + 2);
          const hex = end === -1 ? "" : inner.slice(index + 2, end);
          if (!/^[0-9a-fA-F]+$/.test(hex))
            throw new Error(`Response Transformer line ${line}: invalid \\u escape`);
          output += String.fromCodePoint(Number.parseInt(hex, 16));
          index = end;
        } else {
          const hex = inner.slice(index + 1, index + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex))
            throw new Error(`Response Transformer line ${line}: invalid \\u escape`);
          output += String.fromCharCode(Number.parseInt(hex, 16));
          index += 4;
        }
        break;
      }
      default:
        output += escaped;
    }
  }
  return output;
}
