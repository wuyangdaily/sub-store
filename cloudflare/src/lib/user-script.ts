// B13: arbitrary user Script Filter / Script Operator execution.
//
// Cloudflare Workers (and Pages Functions) forbid code generation from
// strings: eval() and new Function() throw EvalError at runtime, and there
// is no Dynamic Workers / Worker Loader binding in this deployment. The
// only genuine way to run user-supplied script text inside the Worker is
// to interpret it. This module is a small, sandboxed tree-walking
// JavaScript interpreter covering the subset official Sub-Store scripts
// use. Values are real JS primitives / arrays / plain objects, so native
// String/Array/Object methods (map/filter/replace/sort/...) work for real
// with interpreter closures wrapped as host callbacks.
//
// Anything outside the subset fails loudly with UnsupportedScriptError
// naming the construct; scripts are never silently skipped or faked.

export class UnsupportedScriptError extends Error {}

const BLOCKED_PROPS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);
const SHORT_CIRCUIT = Symbol("short-circuit");
const MAX_STEPS = 1_000_000;
const MAX_DEPTH = 400;

type Node = { t?: string; [key: string]: any };

function unsupported(what: string): never {
  throw new UnsupportedScriptError(
    `Unsupported script feature: ${what}. Cloudflare Workers cannot eval() arbitrary JavaScript, ` +
      `so user scripts run in a sandboxed interpreter subset (see docs/script-plugins.md).`,
  );
}

// ---------------------------------------------------------------- lexer

type Token = { t: string; v?: any; line: number; col: number };

const PUNCT = [
  ">>>= ", "===", "!==", "...", "**=", "<<=", ">>=", ">>>", "&&=", "||=", "??=",
  "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=",
  "*=", "/=", "%=", "**", "<<", ">>", "&=", "|=", "^=",
].map((s) => s.trim()).toSorted((a, b) => b.length - a.length);
const SINGLE = new Set("(){}[];,.:?+-*/%<>=!~&|^#".split(""));

function lex(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  let lineStart = 0;
  const push = (t: string, v?: any) => tokens.push({ t, v, line, col: i - lineStart + 1 });
  const regexAllowed = () => {
    const prev = tokens[tokens.length - 1];
    if (!prev) return true;
    if (prev.t === "num" || prev.t === "str" || prev.t === "regex" || prev.t === "template") return false;
    if (prev.t === "ident") return ["return", "typeof", "case", "in", "of", "instanceof", "new", "delete", "void", "throw", "else", "do", "await", "yield"].includes(prev.v);
    return !(prev.v === ")" || prev.v === "]" || prev.v === "}" || prev.v === "++" || prev.v === "--");
  };
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\n") { line++; i++; lineStart = i; continue; }
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\f" || ch === "\v" || ch === " ") { i++; continue; }
    if (ch === "/" && source[i + 1] === "/") { while (i < source.length && source[i] !== "\n") i++; continue; }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end < 0) throw new UnsupportedScriptError(`Script parse error at line ${line}: unterminated comment`);
      for (let j = i; j < end; j++) if (source[j] === "\n") { line++; lineStart = j + 1; }
      i = end + 2; continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(source[i + 1] || ""))) {
      const m = /^(0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:[0-9][0-9_]*)?(?:\.[0-9_]*)?(?:[eE][+-]?[0-9]+)?|\.[0-9_]+(?:[eE][+-]?[0-9]+)?)n?/.exec(source.slice(i));
      if (!m) throw new UnsupportedScriptError(`Script parse error at line ${line}: bad number`);
      if (m[0].endsWith("n")) unsupported("BigInt literals");
      push("num", Number(m[0].replace(/_/g, "")));
      i += m[0].length; continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1; let out = "";
      while (j < source.length && source[j] !== ch) {
        if (source[j] === "\n") throw new UnsupportedScriptError(`Script parse error at line ${line}: unterminated string`);
        if (source[j] === "\\") { const [decoded, len] = decodeEscape(source, j); out += decoded; j += len; }
        else { out += source[j]; j++; }
      }
      if (j >= source.length) throw new UnsupportedScriptError(`Script parse error at line ${line}: unterminated string`);
      push("str", out); i = j + 1; continue;
    }
    if (ch === "`") {
      const [parts, len] = lexTemplate(source, i, line);
      push("template", parts);
      for (let j = i; j < i + len; j++) if (source[j] === "\n") { line++; lineStart = j + 1; }
      i += len; continue;
    }
    if (ch === "/" && regexAllowed()) {
      let j = i + 1; let inClass = false;
      while (j < source.length && source[j] !== "\n") {
        const c = source[j];
        if (c === "\\") { j += 2; continue; }
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) break;
        j++;
      }
      if (j >= source.length || source[j] !== "/") throw new UnsupportedScriptError(`Script parse error at line ${line}: unterminated regex`);
      const pattern = source.slice(i + 1, j);
      let k = j + 1;
      while (k < source.length && /[a-z]/i.test(source[k])) k++;
      push("regex", { pattern, flags: source.slice(j + 1, k) });
      i = k; continue;
    }
    if (/[A-Za-z_$]/.test(ch) || ch.charCodeAt(0) > 127) {
      let j = i + 1;
      while (j < source.length && (/[A-Za-z0-9_$]/.test(source[j]) || source.charCodeAt(j) > 127)) j++;
      push("ident", source.slice(i, j)); i = j; continue;
    }
    const punct = PUNCT.find((p) => source.startsWith(p, i));
    if (punct) { push("punct", punct); i += punct.length; continue; }
    if (SINGLE.has(ch)) { push("punct", ch); i++; continue; }
    throw new UnsupportedScriptError(`Script parse error at line ${line}: unexpected character ${JSON.stringify(ch)}`);
  }
  tokens.push({ t: "eof", line, col: 1 });
  return tokens;
}

function decodeEscape(source: string, i: number): [string, number] {
  const c = source[i + 1];
  const simple: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", "0": "\0", "\\": "\\", "'": "'", '"': '"', "`": "`", "/": "/", $: "$" };
  if (c === "x") return [String.fromCharCode(parseInt(source.slice(i + 2, i + 4), 16) || 0), 4];
  if (c === "u") {
    if (source[i + 2] === "{") {
      const end = source.indexOf("}", i + 3);
      return [String.fromCodePoint(parseInt(source.slice(i + 3, end), 16) || 0), end - i + 1];
    }
    return [String.fromCharCode(parseInt(source.slice(i + 2, i + 6), 16) || 0), 6];
  }
  if (c === "\n") return ["", 2];
  return [simple[c] ?? c ?? "", 2];
}

// Returns template parts: strings and {expr: source} substitutions.
function lexTemplate(source: string, start: number, line: number): [any[], number] {
  const parts: any[] = [];
  let i = start + 1; let buf = "";
  while (i < source.length) {
    const ch = source[i];
    if (ch === "`") { parts.push(buf); return [parts, i - start + 1]; }
    if (ch === "\\") { const [decoded, len] = decodeEscape(source, i); buf += decoded; i += len; continue; }
    if (ch === "$" && source[i + 1] === "{") {
      parts.push(buf); buf = "";
      let depth = 1; let j = i + 2;
      while (j < source.length && depth > 0) {
        const c = source[j];
        if (c === '"' || c === "'") { j++; while (j < source.length && source[j] !== c) { if (source[j] === "\\") j++; j++; } }
        else if (c === "`") { const [, len] = lexTemplate(source, j, line); j += len - 1; }
        else if (c === "{") depth++;
        else if (c === "}") { depth--; if (depth === 0) break; }
        j++;
      }
      if (depth !== 0) throw new UnsupportedScriptError(`Script parse error at line ${line}: unterminated template substitution`);
      parts.push({ expr: source.slice(i + 2, j) });
      i = j + 1; continue;
    }
    buf += ch; i++;
  }
  throw new UnsupportedScriptError(`Script parse error at line ${line}: unterminated template literal`);
}

// ---------------------------------------------------------------- parser

class Parser {
  private pos = 0;
  constructor(private tokens: Token[]) {}
  peek(offset = 0): Token { return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)]; }
  next(): Token { return this.tokens[this.pos++]; }
  at(value: string): boolean { const t = this.peek(); return t.t === "punct" && t.v === value; }
  atIdent(value: string): boolean { const t = this.peek(); return t.t === "ident" && t.v === value; }
  eat(value: string): boolean { if (this.at(value)) { this.pos++; return true; } return false; }
  eatIdent(value: string): boolean { if (this.atIdent(value)) { this.pos++; return true; } return false; }
  expect(value: string) {
    if (!this.eat(value)) this.fail(`expected '${value}' but found ${this.describe(this.peek())}`);
  }
  describe(t: Token): string { return t.t === "eof" ? "end of script" : JSON.stringify(t.v ?? t.t); }
  fail(message: string): never {
    throw new UnsupportedScriptError(`Script parse error at line ${this.peek().line}: ${message}`);
  }
  semi() { this.eat(";"); }

  parseProgram(): Node[] {
    const body: Node[] = [];
    while (this.peek().t !== "eof") body.push(this.parseStatement());
    return body;
  }

  parseBlock(): Node[] {
    this.expect("{");
    const body: Node[] = [];
    while (!this.at("}")) {
      if (this.peek().t === "eof") this.fail("unterminated block");
      body.push(this.parseStatement());
    }
    this.expect("}");
    return body;
  }

  parseStatement(): Node {
    const t = this.peek();
    if (this.at("{")) return { t: "block", body: this.parseBlock() };
    if (this.eat(";")) return { t: "empty" };
    if (t.t === "ident") {
      switch (t.v) {
        case "const": case "let": case "var": {
          const decl = this.parseVarDecl();
          this.semi();
          return decl;
        }
        case "function": return this.parseFunctionDecl(false);
        case "async":
          if (this.peek(1).t === "ident" && this.peek(1).v === "function") { this.next(); return this.parseFunctionDecl(true); }
          break;
        case "class": unsupported("class declarations");
        case "if": {
          this.next(); this.expect("(");
          const test = this.parseExpression(); this.expect(")");
          const consequent = this.parseStatement();
          const alternate = this.eatIdent("else") ? this.parseStatement() : undefined;
          return { t: "if", test, consequent, alternate };
        }
        case "for": return this.parseFor();
        case "while": {
          this.next(); this.expect("(");
          const test = this.parseExpression(); this.expect(")");
          return { t: "while", test, body: this.parseStatement() };
        }
        case "do": {
          this.next();
          const body = this.parseStatement();
          if (!this.eatIdent("while")) this.fail("expected 'while' after do block");
          this.expect("("); const test = this.parseExpression(); this.expect(")"); this.semi();
          return { t: "do", test, body };
        }
        case "switch": return this.parseSwitch();
        case "return": {
          this.next();
          const value = this.at(";") || this.at("}") || this.peek().t === "eof" ? undefined : this.parseExpression();
          this.semi();
          return { t: "return", value };
        }
        case "throw": {
          this.next();
          const value = this.parseExpression(); this.semi();
          return { t: "throw", value };
        }
        case "break": case "continue": {
          const kind = this.next().v;
          if (this.peek().t === "ident") unsupported("labelled break/continue");
          this.semi();
          return { t: kind };
        }
        case "try": {
          this.next();
          const block = this.parseBlock();
          let handler: Node | undefined; let finalizer: Node[] | undefined;
          if (this.eatIdent("catch")) {
            let param: Node | undefined;
            if (this.eat("(")) { param = this.parsePattern(); this.expect(")"); }
            handler = { param, body: this.parseBlock() };
          }
          if (this.eatIdent("finally")) finalizer = this.parseBlock();
          if (!handler && !finalizer) this.fail("try requires catch or finally");
          return { t: "try", block, handler, finalizer };
        }
        case "debugger": this.next(); this.semi(); return { t: "empty" };
        case "import": case "export": unsupported("import/export in user scripts");
        case "with": unsupported("with statements");
      }
      // labelled statement
      if (this.peek(1).t === "punct" && this.peek(1).v === ":") unsupported("labels");
    }
    const expr = this.parseExpression();
    this.semi();
    return { t: "expr", expr };
  }

  parseSwitch(): Node {
    this.next(); this.expect("(");
    const discriminant = this.parseExpression(); this.expect(")"); this.expect("{");
    const cases: Node[] = [];
    while (!this.at("}")) {
      let test: Node | undefined;
      if (this.eatIdent("case")) { test = this.parseExpression(); this.expect(":"); }
      else if (this.eatIdent("default")) { this.expect(":"); }
      else this.fail("expected case/default in switch");
      const body: Node[] = [];
      while (!this.at("}") && !this.atIdent("case") && !this.atIdent("default")) body.push(this.parseStatement());
      cases.push({ test, body });
    }
    this.expect("}");
    return { t: "switch", discriminant, cases };
  }

  parseFor(): Node {
    this.next();
    this.eatIdent("await"); // for await...of behaves as for...of over arrays
    this.expect("(");
    let init: Node | undefined;
    const isDecl = this.atIdent("const") || this.atIdent("let") || this.atIdent("var");
    if (!this.at(";")) {
      init = isDecl ? this.parseVarDecl(true) : this.parseExpression();
      if (this.atIdent("of") || this.atIdent("in")) {
        const kind = this.next().v;
        const right = this.parseExpression();
        this.expect(")");
        return { t: kind === "of" ? "forof" : "forin", left: init, right, body: this.parseStatement() };
      }
    }
    this.expect(";");
    const test = this.at(";") ? undefined : this.parseExpression();
    this.expect(";");
    const update = this.at(")") ? undefined : this.parseExpression();
    this.expect(")");
    return { t: "for", init, test, update, body: this.parseStatement() };
  }

  parseVarDecl(inFor = false): Node {
    const kind = this.next().v;
    const declarations: Node[] = [];
    for (;;) {
      const id = this.parsePattern();
      let init: Node | undefined;
      if (this.eat("=")) init = this.parseAssignment();
      else if (kind === "const" && !inFor) this.fail("const declaration requires an initializer");
      declarations.push({ id, init });
      if (!this.eat(",")) break;
    }
    return { t: "var", kind, declarations };
  }

  parsePattern(): Node {
    if (this.at("{")) {
      this.next();
      const props: Node[] = [];
      while (!this.at("}")) {
        if (this.eat("...")) {
          props.push({ rest: true, value: this.parsePattern() });
        } else {
          let key: Node; let computed = false;
          if (this.eat("[")) { key = this.parseExpression(); this.expect("]"); computed = true; }
          else {
            const kt = this.next();
            if (kt.t !== "ident" && kt.t !== "str" && kt.t !== "num") this.fail("bad destructuring key");
            key = { t: "lit", value: String(kt.v) };
          }
          let value: Node;
          if (this.eat(":")) value = this.parsePattern();
          else {
            if (computed) this.fail("computed destructuring key requires a target");
            value = { t: "ident", name: key.value };
          }
          let def: Node | undefined;
          if (this.eat("=")) def = this.parseAssignment();
          props.push({ key, computed, value, def });
        }
        if (!this.eat(",")) break;
      }
      this.expect("}");
      return { t: "objpat", props };
    }
    if (this.at("[")) {
      this.next();
      const elements: (Node | undefined)[] = [];
      while (!this.at("]")) {
        if (this.eat(",")) { elements.push(undefined); continue; }
        if (this.eat("...")) elements.push({ t: "restpat", value: this.parsePattern() });
        else {
          const el = this.parsePattern();
          let def: Node | undefined;
          if (this.eat("=")) def = this.parseAssignment();
          elements.push(def ? { t: "defpat", value: el, def } : el);
        }
        if (!this.eat(",")) break;
      }
      this.expect("]");
      return { t: "arrpat", elements };
    }
    const t = this.next();
    if (t.t !== "ident") this.fail(`expected identifier but found ${this.describe(t)}`);
    return { t: "ident", name: t.v };
  }

  parseParams(): Node[] {
    this.expect("(");
    const params: Node[] = [];
    while (!this.at(")")) {
      if (this.eat("...")) params.push({ t: "restpat", value: this.parsePattern() });
      else {
        const param = this.parsePattern();
        let def: Node | undefined;
        if (this.eat("=")) def = this.parseAssignment();
        params.push(def ? { t: "defpat", value: param, def } : param);
      }
      if (!this.eat(",")) break;
    }
    this.expect(")");
    return params;
  }

  parseFunctionDecl(isAsync: boolean): Node {
    this.expectIdent("function");
    if (this.at("*")) unsupported("generator functions");
    const nameTok = this.next();
    if (nameTok.t !== "ident") this.fail("function declaration requires a name");
    const params = this.parseParams();
    const body = this.parseBlock();
    return { t: "funcdecl", name: nameTok.v, params, body, async: isAsync };
  }
  expectIdent(value: string) {
    if (!this.eatIdent(value)) this.fail(`expected '${value}'`);
  }

  parseExpression(): Node {
    let expr = this.parseAssignment();
    while (this.eat(",")) expr = { t: "seq", left: expr, right: this.parseAssignment() };
    return expr;
  }

  parseAssignment(): Node {
    // arrow functions
    const t = this.peek();
    if (t.t === "ident" && this.peek(1).t === "punct" && this.peek(1).v === "=>") {
      this.next();
      return this.finishArrow([{ t: "ident", name: t.v }], false);
    }
    if (t.t === "ident" && t.v === "async") {
      const n1 = this.peek(1);
      if (n1.t === "ident" && this.peek(2).t === "punct" && this.peek(2).v === "=>") {
        this.next(); this.next();
        return this.finishArrow([{ t: "ident", name: n1.v }], true);
      }
      if (n1.t === "punct" && n1.v === "(" && this.arrowAhead(1)) {
        this.next();
        return this.finishArrow(this.parseParams(), true);
      }
    }
    if (this.at("(") && this.arrowAhead(0)) return this.finishArrow(this.parseParams(), false);

    const left = this.parseConditional();
    const op = this.peek();
    if (op.t === "punct" && ["=", "+=", "-=", "*=", "/=", "%=", "**=", "<<=", ">>=", ">>>=", "&=", "|=", "^=", "&&=", "||=", "??="].includes(op.v)) {
      this.next();
      const right = this.parseAssignment();
      if (op.v === "=" && (left.t === "objpat" || left.t === "arrpat" || left.t === "object" || left.t === "array")) {
        return { t: "assign", op: "=", left: this.toPattern(left), right };
      }
      return { t: "assign", op: op.v, left, right };
    }
    return left;
  }

  // Is the parenthesised group starting at peek(offset) followed by => ?
  arrowAhead(offset: number): boolean {
    let depth = 0;
    for (let i = this.pos + offset; i < this.tokens.length; i++) {
      const tok = this.tokens[i];
      if (tok.t === "punct" && (tok.v === "(" || tok.v === "[" || tok.v === "{")) depth++;
      else if (tok.t === "punct" && (tok.v === ")" || tok.v === "]" || tok.v === "}")) {
        depth--;
        if (depth === 0) {
          const after = this.tokens[i + 1];
          return !!after && after.t === "punct" && after.v === "=>";
        }
      } else if (tok.t === "eof") return false;
    }
    return false;
  }

  finishArrow(params: Node[], isAsync: boolean): Node {
    this.expect("=>");
    if (this.at("{")) return { t: "arrow", params, body: this.parseBlock(), exprBody: false, async: isAsync };
    return { t: "arrow", params, body: this.parseAssignment(), exprBody: true, async: isAsync };
  }

  toPattern(node: Node): Node {
    if (node.t === "object") {
      return {
        t: "objpat",
        props: node.props.map((p: Node) => {
          if (p.spread) return { rest: true, value: this.toPattern(p.value) };
          const value = p.shorthand ? { t: "ident", name: p.key.value } : this.toPattern(p.value);
          return { key: p.key, computed: p.computed, value, def: p.def };
        }),
      };
    }
    if (node.t === "array") {
      return {
        t: "arrpat",
        elements: node.elements.map((el: Node | undefined) => {
          if (!el) return undefined;
          if (el.t === "spread") return { t: "restpat", value: this.toPattern(el.value) };
          if (el.t === "assign" && el.op === "=") return { t: "defpat", value: this.toPattern(el.left), def: el.right };
          return this.toPattern(el);
        }),
      };
    }
    return node;
  }

  parseConditional(): Node {
    const test = this.parseBinary(1);
    if (this.eat("?")) {
      const consequent = this.parseAssignment();
      this.expect(":");
      const alternate = this.parseAssignment();
      return { t: "cond", test, consequent, alternate };
    }
    return test;
  }

  parseBinary(minPrec: number): Node {
    let left = this.parseUnary();
    for (;;) {
      const tok = this.peek();
      let op: string | undefined;
      if (tok.t === "punct") op = tok.v;
      else if (tok.t === "ident" && (tok.v === "in" || tok.v === "instanceof")) op = tok.v;
      if (!op) break;
      const prec = PRECEDENCE[op];
      if (prec === undefined || prec < minPrec) break;
      this.next();
      const right = this.parseBinary(op === "**" ? prec : prec + 1);
      left = { t: "binary", op, left, right };
    }
    return left;
  }

  parseUnary(): Node {
    const t = this.peek();
    if (t.t === "punct" && ["!", "-", "+", "~", "++", "--"].includes(t.v)) {
      this.next();
      return { t: "unary", op: t.v, value: this.parseUnary(), prefix: true };
    }
    if (t.t === "ident" && ["typeof", "void", "delete", "await"].includes(t.v)) {
      this.next();
      return { t: "unary", op: t.v, value: this.parseUnary(), prefix: true };
    }
    if (t.t === "ident" && t.v === "yield") unsupported("generator yield");
    let expr = this.parseCallMember();
    const post = this.peek();
    if (post.t === "punct" && (post.v === "++" || post.v === "--")) {
      this.next();
      expr = { t: "unary", op: post.v, value: expr, prefix: false };
    }
    return expr;
  }

  parseCallMember(): Node {
    let expr: Node;
    if (this.atIdent("new")) {
      this.next();
      if (this.at(".")) unsupported("new.target");
      const callee = this.parseMemberOnly();
      const args = this.at("(") ? this.parseArgs() : [];
      expr = { t: "new", callee, args };
    } else {
      expr = this.parsePrimary();
    }
    for (;;) {
      if (this.eat(".")) {
        const name = this.next();
        if (name.t !== "ident") this.fail("expected property name after '.'");
        expr = { t: "member", object: expr, prop: name.v, computed: false };
      } else if (this.at("?.")) {
        this.next();
        if (this.at("(")) expr = { t: "call", callee: expr, args: this.parseArgs(), optional: true };
        else if (this.eat("[")) {
          const prop = this.parseExpression(); this.expect("]");
          expr = { t: "member", object: expr, prop, computed: true, optional: true };
        } else {
          const name = this.next();
          if (name.t !== "ident") this.fail("expected property name after '?.'");
          expr = { t: "member", object: expr, prop: name.v, computed: false, optional: true };
        }
      } else if (this.eat("[")) {
        const prop = this.parseExpression(); this.expect("]");
        expr = { t: "member", object: expr, prop, computed: true };
      } else if (this.at("(")) {
        expr = { t: "call", callee: expr, args: this.parseArgs() };
      } else if (this.peek().t === "template") {
        unsupported("tagged template literals");
      } else break;
    }
    return expr;
  }

  parseMemberOnly(): Node {
    let expr: Node;
    if (this.atIdent("new")) {
      this.next();
      const callee = this.parseMemberOnly();
      const args = this.at("(") ? this.parseArgs() : [];
      expr = { t: "new", callee, args };
    } else {
      expr = this.parsePrimary();
    }
    for (;;) {
      if (this.eat(".")) {
        const name = this.next();
        if (name.t !== "ident") this.fail("expected property name after '.'");
        expr = { t: "member", object: expr, prop: name.v, computed: false };
      } else if (this.eat("[")) {
        const prop = this.parseExpression(); this.expect("]");
        expr = { t: "member", object: expr, prop, computed: true };
      } else break;
    }
    return expr;
  }

  parseArgs(): Node[] {
    this.expect("(");
    const args: Node[] = [];
    while (!this.at(")")) {
      if (this.eat("...")) args.push({ t: "spread", value: this.parseAssignment() });
      else args.push(this.parseAssignment());
      if (!this.eat(",")) break;
    }
    this.expect(")");
    return args;
  }

  parsePrimary(): Node {
    const t = this.next();
    if (t.t === "num" || t.t === "str") return { t: "lit", value: t.v };
    if (t.t === "regex") return { t: "regex", pattern: t.v.pattern, flags: t.v.flags };
    if (t.t === "template") {
      return {
        t: "template",
        parts: t.v.map((part: any) =>
          typeof part === "string" ? part : new Parser(lex(part.expr)).parseExpression(),
        ),
      };
    }
    if (t.t === "punct" && t.v === "(") {
      const expr = this.parseExpression();
      this.expect(")");
      return expr;
    }
    if (t.t === "punct" && t.v === "[") {
      const elements: (Node | undefined)[] = [];
      while (!this.at("]")) {
        if (this.eat(",")) { elements.push(undefined); continue; }
        if (this.eat("...")) elements.push({ t: "spread", value: this.parseAssignment() });
        else elements.push(this.parseAssignment());
        if (!this.eat(",")) break;
      }
      this.expect("]");
      return { t: "array", elements };
    }
    if (t.t === "punct" && t.v === "{") return this.parseObjectLiteral();
    if (t.t === "ident") {
      switch (t.v) {
        case "true": return { t: "lit", value: true };
        case "false": return { t: "lit", value: false };
        case "null": return { t: "lit", value: null };
        case "undefined": return { t: "lit", value: undefined };
        case "this": return { t: "this" };
        case "function": {
          if (this.at("*")) unsupported("generator functions");
          let name: string | undefined;
          if (this.peek().t === "ident") name = this.next().v;
          const params = this.parseParams();
          const body = this.parseBlock();
          return { t: "funcexpr", name, params, body, async: false };
        }
        case "async": {
          if (this.atIdent("function")) {
            this.next();
            if (this.at("*")) unsupported("generator functions");
            let name: string | undefined;
            if (this.peek().t === "ident") name = this.next().v;
            const params = this.parseParams();
            const body = this.parseBlock();
            return { t: "funcexpr", name, params, body, async: true };
          }
          return { t: "ident", name: "async" };
        }
        case "class": unsupported("class expressions");
        default: return { t: "ident", name: t.v };
      }
    }
    this.fail(`unexpected ${this.describe(t)}`);
  }

  parseObjectLiteral(): Node {
    const props: Node[] = [];
    while (!this.at("}")) {
      if (this.eat("...")) {
        props.push({ spread: true, value: this.parseAssignment() });
      } else {
        let isAsync = false;
        if (this.atIdent("async") && this.peek(1).t !== "punct") { this.next(); isAsync = true; }
        else if (this.atIdent("async") && this.peek(1).v === "(") { /* shorthand/method named async */ }
        if (this.at("*")) unsupported("generator methods");
        let key: Node; let computed = false;
        if (this.eat("[")) { key = this.parseExpression(); this.expect("]"); computed = true; }
        else {
          const kt = this.next();
          if (kt.t === "ident" && (kt.v === "get" || kt.v === "set") && this.peek().t !== "punct") {
            unsupported("getter/setter properties");
          }
          if (kt.t !== "ident" && kt.t !== "str" && kt.t !== "num") this.fail("bad object key");
          key = { t: "lit", value: String(kt.v) };
        }
        if (this.at("(")) {
          const params = this.parseParams();
          const body = this.parseBlock();
          props.push({ key, computed, value: { t: "funcexpr", params, body, async: isAsync } });
        } else if (this.eat(":")) {
          props.push({ key, computed, value: this.parseAssignment() });
        } else {
          if (computed) this.fail("computed object key requires a value");
          let def: Node | undefined;
          if (this.eat("=")) def = this.parseAssignment();
          props.push({ key, computed, shorthand: true, value: { t: "ident", name: key.value }, def });
        }
      }
      if (!this.eat(",")) break;
    }
    this.expect("}");
    return { t: "object", props };
  }
}

const PRECEDENCE: Record<string, number> = {
  "??": 3, "||": 4, "&&": 5, "|": 6, "^": 7, "&": 8,
  "==": 9, "!=": 9, "===": 9, "!==": 9,
  "<": 10, "<=": 10, ">": 10, ">=": 10, "in": 10, "instanceof": 10,
  "<<": 11, ">>": 11, ">>>": 11, "+": 12, "-": 12,
  "*": 13, "/": 13, "%": 13, "**": 14,
};

// ---------------------------------------------------------------- evaluator

class ReturnSignal { constructor(public value: any) {} }
class BreakSignal {}
class ContinueSignal {}

class Env {
  vars = new Map<string, any>();
  constructor(public parent?: Env) {}
  lookup(name: string): Env | undefined {
    if (this.vars.has(name)) return this;
    return this.parent?.lookup(name);
  }
  get(name: string): any {
    const env = this.lookup(name);
    if (!env) throw new ReferenceError(`${name} is not defined in the user-script sandbox`);
    return env.vars.get(name);
  }
  set(name: string, value: any) {
    const env = this.lookup(name);
    if (!env) throw new ReferenceError(`${name} is not defined in the user-script sandbox (declare it with const/let)`);
    env.vars.set(name, value);
  }
  declare(name: string, value: any) { this.vars.set(name, value); }
}

type Ctx = { steps: number; depth: number };

function step(ctx: Ctx) {
  if (++ctx.steps > MAX_STEPS) {
    throw new UnsupportedScriptError(
      `User script exceeded the ${MAX_STEPS}-step execution budget (possible infinite loop) and was stopped`,
    );
  }
}

function unwrap(value: any): any { return value === SHORT_CIRCUIT ? undefined : value; }

function checkProp(prop: any): string {
  const key = String(prop);
  if (BLOCKED_PROPS.has(key)) unsupported(`access to '${key}'`);
  return key;
}

function getMember(object: any, prop: any): any {
  const key = checkProp(prop);
  if (object === null || object === undefined) {
    throw new TypeError(`Cannot read properties of ${object} (reading '${key}')`);
  }
  return object[key];
}

function setMember(object: any, prop: any, value: any) {
  const key = checkProp(prop);
  if (object === null || object === undefined) {
    throw new TypeError(`Cannot set properties of ${object} (setting '${key}')`);
  }
  object[key] = value;
}

function bindPattern(ctx: Ctx, pattern: Node, value: any, env: Env, declare: boolean, thisValue: any) {
  switch (pattern.t) {
    case "ident":
      if (declare) env.declare(pattern.name, value);
      else env.set(pattern.name, value);
      return;
    case "member": {
      const object = unwrap(evalExpr(ctx, pattern.object, env, thisValue));
      const prop = pattern.computed ? unwrap(evalExpr(ctx, pattern.prop, env, thisValue)) : pattern.prop;
      setMember(object, prop, value);
      return;
    }
    case "defpat":
      bindPattern(ctx, pattern.value, value === undefined ? unwrap(evalExpr(ctx, pattern.def, env, thisValue)) : value, env, declare, thisValue);
      return;
    case "restpat":
      bindPattern(ctx, pattern.value, value, env, declare, thisValue);
      return;
    case "objpat": {
      if (value === null || value === undefined) throw new TypeError("Cannot destructure null/undefined");
      const used = new Set<string>();
      for (const prop of pattern.props) {
        if (prop.rest) {
          const rest: Record<string, any> = {};
          for (const key of Object.keys(value)) if (!used.has(key)) rest[key] = value[key];
          bindPattern(ctx, prop.value, rest, env, declare, thisValue);
          continue;
        }
        const key = prop.computed ? String(unwrap(evalExpr(ctx, prop.key, env, thisValue))) : prop.key.value;
        used.add(key);
        let v = getMember(value, key);
        if (v === undefined && prop.def) v = unwrap(evalExpr(ctx, prop.def, env, thisValue));
        bindPattern(ctx, prop.value, v, env, declare, thisValue);
      }
      return;
    }
    case "arrpat": {
      const items = value == null ? [] : Array.from(value as Iterable<any>);
      pattern.elements.forEach((el: Node | undefined, index: number) => {
        if (!el) return;
        if (el.t === "restpat") bindPattern(ctx, el.value, items.slice(index), env, declare, thisValue);
        else bindPattern(ctx, el, items[index], env, declare, thisValue);
      });
      return;
    }
    default:
      unsupported(`assignment target '${pattern.t}'`);
  }
}

function makeFunction(ctx: Ctx, node: Node, env: Env, thisValue: any, isArrow: boolean): any {
  const fn = function (this: any, ...args: any[]) {
    if (++ctx.depth > MAX_DEPTH) { ctx.depth--; throw new UnsupportedScriptError("User script exceeded the maximum call depth (possible infinite recursion)"); }
    try {
      const local = new Env(env);
      if (node.name) local.declare(node.name, fn);
      local.declare("arguments", args);
      node.params.forEach((param: Node, index: number) => {
        if (param.t === "restpat") bindPattern(ctx, param.value, args.slice(index), local, true, thisValue);
        else bindPattern(ctx, param, args[index], local, true, thisValue);
      });
      const self = isArrow ? thisValue : this;
      if (node.exprBody) return unwrap(evalExpr(ctx, node.body, local, self));
      try {
        execBlock(ctx, node.body, local, self);
      } catch (signal) {
        if (signal instanceof ReturnSignal) return signal.value;
        throw signal;
      }
      return undefined;
    } finally {
      ctx.depth--;
    }
  };
  Object.defineProperty(fn, "name", { value: node.name || "" });
  return fn;
}

function execBlock(ctx: Ctx, body: Node[], env: Env, thisValue: any) {
  // Hoist function declarations within the block.
  for (const stmt of body) {
    if (stmt.t === "funcdecl") env.declare(stmt.name, makeFunction(ctx, stmt, env, thisValue, false));
  }
  for (const stmt of body) execStmt(ctx, stmt, env, thisValue);
}

function execStmt(ctx: Ctx, node: Node, env: Env, thisValue: any) {
  step(ctx);
  switch (node.t) {
    case "empty": case "funcdecl": return;
    case "block": execBlock(ctx, node.body, new Env(env), thisValue); return;
    case "expr": unwrap(evalExpr(ctx, node.expr, env, thisValue)); return;
    case "var":
      for (const decl of node.declarations) {
        const value = decl.init ? unwrap(evalExpr(ctx, decl.init, env, thisValue)) : undefined;
        bindPattern(ctx, decl.id, value, env, true, thisValue);
      }
      return;
    case "if":
      if (unwrap(evalExpr(ctx, node.test, env, thisValue))) execStmt(ctx, node.consequent, env, thisValue);
      else if (node.alternate) execStmt(ctx, node.alternate, env, thisValue);
      return;
    case "while":
      while (unwrap(evalExpr(ctx, node.test, env, thisValue))) {
        step(ctx);
        try { execStmt(ctx, node.body, env, thisValue); }
        catch (s) { if (s instanceof BreakSignal) break; if (!(s instanceof ContinueSignal)) throw s; }
      }
      return;
    case "do":
      do {
        step(ctx);
        try { execStmt(ctx, node.body, env, thisValue); }
        catch (s) { if (s instanceof BreakSignal) break; if (!(s instanceof ContinueSignal)) throw s; }
      } while (unwrap(evalExpr(ctx, node.test, env, thisValue)));
      return;
    case "for": {
      const loopEnv = new Env(env);
      if (node.init) {
        if (node.init.t === "var") execStmt(ctx, node.init, loopEnv, thisValue);
        else unwrap(evalExpr(ctx, node.init, loopEnv, thisValue));
      }
      while (!node.test || unwrap(evalExpr(ctx, node.test, loopEnv, thisValue))) {
        step(ctx);
        try { execStmt(ctx, node.body, loopEnv, thisValue); }
        catch (s) { if (s instanceof BreakSignal) break; if (!(s instanceof ContinueSignal)) throw s; }
        if (node.update) unwrap(evalExpr(ctx, node.update, loopEnv, thisValue));
      }
      return;
    }
    case "forof": case "forin": {
      const right = unwrap(evalExpr(ctx, node.right, env, thisValue));
      const items: any[] = node.t === "forin"
        ? (right == null ? [] : Object.keys(Object(right)))
        : (right == null ? [] : Array.from(right as Iterable<any>));
      for (const item of items) {
        step(ctx);
        const loopEnv = new Env(env);
        if (node.left.t === "var") bindPattern(ctx, node.left.declarations[0].id, item, loopEnv, true, thisValue);
        else bindPattern(ctx, node.left, item, loopEnv, false, thisValue);
        try { execStmt(ctx, node.body, loopEnv, thisValue); }
        catch (s) { if (s instanceof BreakSignal) break; if (!(s instanceof ContinueSignal)) throw s; }
      }
      return;
    }
    case "switch": {
      const discriminant = unwrap(evalExpr(ctx, node.discriminant, env, thisValue));
      let start = node.cases.findIndex((c: Node) => c.test && unwrap(evalExpr(ctx, c.test, env, thisValue)) === discriminant);
      if (start < 0) start = node.cases.findIndex((c: Node) => !c.test);
      if (start < 0) return;
      const switchEnv = new Env(env);
      try {
        for (let i = start; i < node.cases.length; i++) {
          for (const stmt of node.cases[i].body) execStmt(ctx, stmt, switchEnv, thisValue);
        }
      } catch (s) { if (!(s instanceof BreakSignal)) throw s; }
      return;
    }
    case "return":
      throw new ReturnSignal(node.value ? unwrap(evalExpr(ctx, node.value, env, thisValue)) : undefined);
    case "throw":
      throw unwrap(evalExpr(ctx, node.value, env, thisValue));
    case "break": throw new BreakSignal();
    case "continue": throw new ContinueSignal();
    case "try": {
      try {
        execBlock(ctx, node.block, new Env(env), thisValue);
      } catch (error) {
        if (error instanceof ReturnSignal || error instanceof BreakSignal || error instanceof ContinueSignal) throw error;
        if (!node.handler) throw error;
        const catchEnv = new Env(env);
        if (node.handler.param) bindPattern(ctx, node.handler.param, error, catchEnv, true, thisValue);
        execBlock(ctx, node.handler.body, catchEnv, thisValue);
      } finally {
        if (node.finalizer) execBlock(ctx, node.finalizer, new Env(env), thisValue);
      }
      return;
    }
    default:
      unsupported(`statement '${node.t}'`);
  }
}

function evalArgs(ctx: Ctx, args: Node[], env: Env, thisValue: any): any[] {
  const out: any[] = [];
  for (const arg of args) {
    if (arg.t === "spread") out.push(...Array.from(unwrap(evalExpr(ctx, arg.value, env, thisValue)) ?? []));
    else out.push(unwrap(evalExpr(ctx, arg, env, thisValue)));
  }
  return out;
}

function evalExpr(ctx: Ctx, node: Node, env: Env, thisValue: any): any {
  step(ctx);
  switch (node.t) {
    case "lit": return node.value;
    case "regex": return new RegExp(node.pattern, node.flags);
    case "template": {
      let out = "";
      for (const part of node.parts) out += typeof part === "string" ? part : String(unwrap(evalExpr(ctx, part, env, thisValue)) ?? "");
      return out;
    }
    case "ident": return env.get(node.name);
    case "this": return thisValue;
    case "array": {
      const out: any[] = [];
      for (const el of node.elements) {
        if (!el) { out.push(undefined); continue; }
        if (el.t === "spread") out.push(...Array.from(unwrap(evalExpr(ctx, el.value, env, thisValue)) ?? []));
        else out.push(unwrap(evalExpr(ctx, el, env, thisValue)));
      }
      return out;
    }
    case "object": {
      const out: Record<string, any> = {};
      for (const prop of node.props) {
        if (prop.spread) {
          const source = unwrap(evalExpr(ctx, prop.value, env, thisValue));
          if (source != null) for (const key of Object.keys(source)) { checkProp(key); out[key] = source[key]; }
          continue;
        }
        const key = prop.computed ? String(unwrap(evalExpr(ctx, prop.key, env, thisValue))) : prop.key.value;
        checkProp(key);
        let value = unwrap(evalExpr(ctx, prop.value, env, thisValue));
        if (value === undefined && prop.def) value = unwrap(evalExpr(ctx, prop.def, env, thisValue));
        out[key] = value;
      }
      return out;
    }
    case "funcexpr": return makeFunction(ctx, node, env, thisValue, false);
    case "arrow": return makeFunction(ctx, node, env, thisValue, true);
    case "member": {
      const object = evalExpr(ctx, node.object, env, thisValue);
      if (object === SHORT_CIRCUIT) return SHORT_CIRCUIT;
      if ((object === null || object === undefined) && node.optional) return SHORT_CIRCUIT;
      const prop = node.computed ? unwrap(evalExpr(ctx, node.prop, env, thisValue)) : node.prop;
      return getMember(object, prop);
    }
    case "call": {
      let fn: any; let receiver: any;
      if (node.callee.t === "member") {
        receiver = evalExpr(ctx, node.callee.object, env, thisValue);
        if (receiver === SHORT_CIRCUIT) return SHORT_CIRCUIT;
        if ((receiver === null || receiver === undefined) && node.callee.optional) return SHORT_CIRCUIT;
        const prop = node.callee.computed ? unwrap(evalExpr(ctx, node.callee.prop, env, thisValue)) : node.callee.prop;
        fn = getMember(receiver, prop);
      } else {
        fn = evalExpr(ctx, node.callee, env, thisValue);
        if (fn === SHORT_CIRCUIT) return SHORT_CIRCUIT;
        receiver = undefined;
      }
      if ((fn === null || fn === undefined) && node.optional) return SHORT_CIRCUIT;
      if (typeof fn !== "function") {
        const name = node.callee.t === "ident" ? node.callee.name : node.callee.prop || "value";
        throw new TypeError(`${name} is not a function in the user-script sandbox`);
      }
      return fn.apply(receiver, evalArgs(ctx, node.args, env, thisValue));
    }
    case "new": {
      const ctor = unwrap(evalExpr(ctx, node.callee, env, thisValue));
      if (typeof ctor !== "function") throw new TypeError("Constructor is not a function in the user-script sandbox");
      return Reflect.construct(ctor, evalArgs(ctx, node.args, env, thisValue));
    }
    case "unary": return evalUnary(ctx, node, env, thisValue);
    case "binary": return evalBinary(ctx, node, env, thisValue);
    case "cond":
      return unwrap(evalExpr(ctx, node.test, env, thisValue))
        ? evalExpr(ctx, node.consequent, env, thisValue)
        : evalExpr(ctx, node.alternate, env, thisValue);
    case "seq":
      unwrap(evalExpr(ctx, node.left, env, thisValue));
      return evalExpr(ctx, node.right, env, thisValue);
    case "assign": return evalAssign(ctx, node, env, thisValue);
    default:
      unsupported(`expression '${node.t}'`);
  }
}

function evalUnary(ctx: Ctx, node: Node, env: Env, thisValue: any): any {
  const { op } = node;
  if (op === "typeof") {
    if (node.value.t === "ident" && !env.lookup(node.value.name)) return "undefined";
    return typeof unwrap(evalExpr(ctx, node.value, env, thisValue));
  }
  if (op === "await") {
    // Async user functions run synchronously in this interpreter; awaiting a
    // plain value is identity. Awaiting a real host Promise cannot block.
    const value = unwrap(evalExpr(ctx, node.value, env, thisValue));
    if (value && typeof value.then === "function") {
      unsupported("awaiting host Promises (fetch/timers/produceArtifact are unavailable)");
    }
    return value;
  }
  if (op === "++" || op === "--") {
    const delta = op === "++" ? 1 : -1;
    const current = Number(unwrap(evalExpr(ctx, node.value, env, thisValue)));
    const next = current + delta;
    assignTarget(ctx, node.value, next, env, thisValue);
    return node.prefix ? next : current;
  }
  if (op === "delete") {
    if (node.value.t !== "member") return true;
    const object = unwrap(evalExpr(ctx, node.value.object, env, thisValue));
    const prop = node.value.computed ? unwrap(evalExpr(ctx, node.value.prop, env, thisValue)) : node.value.prop;
    if (object != null) delete object[checkProp(prop)];
    return true;
  }
  const value = unwrap(evalExpr(ctx, node.value, env, thisValue));
  switch (op) {
    case "!": return !value;
    case "-": return -value;
    case "+": return +value;
    case "~": return ~value;
    case "void": return undefined;
    default: unsupported(`operator '${op}'`);
  }
}

function evalBinary(ctx: Ctx, node: Node, env: Env, thisValue: any): any {
  const { op } = node;
  if (op === "&&") {
    const left = unwrap(evalExpr(ctx, node.left, env, thisValue));
    return left ? evalExpr(ctx, node.right, env, thisValue) : left;
  }
  if (op === "||") {
    const left = unwrap(evalExpr(ctx, node.left, env, thisValue));
    return left ? left : evalExpr(ctx, node.right, env, thisValue);
  }
  if (op === "??") {
    const left = unwrap(evalExpr(ctx, node.left, env, thisValue));
    return left ?? evalExpr(ctx, node.right, env, thisValue);
  }
  const left = unwrap(evalExpr(ctx, node.left, env, thisValue));
  const right = unwrap(evalExpr(ctx, node.right, env, thisValue));
  switch (op) {
    case "+": return left + right;
    case "-": return left - right;
    case "*": return left * right;
    case "/": return left / right;
    case "%": return left % right;
    case "**": return left ** right;
    case "==": return left == right;
    case "!=": return left != right;
    case "===": return left === right;
    case "!==": return left !== right;
    case "<": return left < right;
    case "<=": return left <= right;
    case ">": return left > right;
    case ">=": return left >= right;
    case "<<": return left << right;
    case ">>": return left >> right;
    case ">>>": return left >>> right;
    case "&": return left & right;
    case "|": return left | right;
    case "^": return left ^ right;
    case "in": return checkProp(left) in Object(right);
    case "instanceof":
      if (typeof right !== "function") throw new TypeError("Right-hand side of instanceof is not callable");
      try { return left instanceof right; } catch { return false; }
    default: unsupported(`operator '${op}'`);
  }
}

function assignTarget(ctx: Ctx, target: Node, value: any, env: Env, thisValue: any) {
  if (target.t === "ident") { env.set(target.name, value); return; }
  if (target.t === "member") {
    const object = unwrap(evalExpr(ctx, target.object, env, thisValue));
    const prop = target.computed ? unwrap(evalExpr(ctx, target.prop, env, thisValue)) : target.prop;
    setMember(object, prop, value);
    return;
  }
  bindPattern(ctx, target, value, env, false, thisValue);
}

function evalAssign(ctx: Ctx, node: Node, env: Env, thisValue: any): any {
  if (node.op === "=") {
    const value = unwrap(evalExpr(ctx, node.right, env, thisValue));
    assignTarget(ctx, node.left, value, env, thisValue);
    return value;
  }
  const current = unwrap(evalExpr(ctx, node.left, env, thisValue));
  if (node.op === "&&=" && !current) return current;
  if (node.op === "||=" && current) return current;
  if (node.op === "??=" && current != null) return current;
  const right = unwrap(evalExpr(ctx, node.right, env, thisValue));
  let value: any;
  switch (node.op) {
    case "+=": value = current + right; break;
    case "-=": value = current - right; break;
    case "*=": value = current * right; break;
    case "/=": value = current / right; break;
    case "%=": value = current % right; break;
    case "**=": value = current ** right; break;
    case "<<=": value = current << right; break;
    case ">>=": value = current >> right; break;
    case ">>>=": value = current >>> right; break;
    case "&=": value = current & right; break;
    case "|=": value = current | right; break;
    case "^=": value = current ^ right; break;
    case "&&=": case "||=": case "??=": value = right; break;
    default: unsupported(`assignment operator '${node.op}'`);
  }
  assignTarget(ctx, node.left, value, env, thisValue);
  return value;
}

// ---------------------------------------------------------------- public API

export type UserScriptGlobals = {
  arguments: Record<string, unknown>;
  options: Record<string, unknown>;
  targetPlatform: string;
  context: Record<string, unknown>;
  proxyUtils: unknown;
};

function sandboxGlobals(globals: UserScriptGlobals): Record<string, any> {
  const objectUtils = Object.freeze({
    keys: Object.keys, values: Object.values, entries: Object.entries,
    assign: Object.assign, fromEntries: Object.fromEntries,
    freeze: Object.freeze, isFrozen: Object.isFrozen,
    hasOwn: (obj: any, key: any) => Object.hasOwn(obj, key),
  });
  const arrayUtils = Object.assign(
    function (...args: any[]) { return Array(...args); },
    { isArray: Array.isArray, from: Array.from, of: Array.of },
  );
  const numberUtils = Object.assign(
    function (value: any) { return Number(value); },
    {
      isFinite: Number.isFinite, isNaN: Number.isNaN, isInteger: Number.isInteger,
      parseInt: Number.parseInt, parseFloat: Number.parseFloat,
      MAX_SAFE_INTEGER: Number.MAX_SAFE_INTEGER, MIN_SAFE_INTEGER: Number.MIN_SAFE_INTEGER,
      MAX_VALUE: Number.MAX_VALUE, MIN_VALUE: Number.MIN_VALUE,
      POSITIVE_INFINITY: Number.POSITIVE_INFINITY, NEGATIVE_INFINITY: Number.NEGATIVE_INFINITY,
      EPSILON: Number.EPSILON, NaN: Number.NaN,
    },
  );
  const stringUtils = Object.assign(
    function (value: any) { return String(value); },
    { fromCharCode: String.fromCharCode, fromCodePoint: String.fromCodePoint, raw: String.raw },
  );
  return {
    $arguments: globals.arguments,
    $options: globals.options,
    $substore: Object.freeze({ env: "Cloudflare" }),
    ProxyUtils: globals.proxyUtils,
    targetPlatform: globals.targetPlatform,
    produceArtifact: () => unsupported("produceArtifact() (no artifact store in this deployment; use the proxies argument)"),
    console: Object.freeze({ log() {}, info() {}, warn() {}, error() {}, debug() {} }),
    Math, JSON, RegExp, Date, Map, Set, URL, URLSearchParams,
    Error, TypeError, RangeError, SyntaxError, ReferenceError,
    Object: objectUtils, Array: arrayUtils, Number: numberUtils, String: stringUtils,
    Boolean: (value: any) => Boolean(value),
    parseInt, parseFloat, isNaN, isFinite,
    encodeURIComponent, decodeURIComponent, encodeURI, decodeURI,
    atob, btoa, Infinity, NaN,
    eval: () => unsupported("eval()"),
    Function: () => unsupported("the Function constructor"),
    fetch: () => unsupported("fetch() inside user scripts"),
    setTimeout: () => unsupported("setTimeout() inside user scripts"),
    setInterval: () => unsupported("setInterval() inside user scripts"),
    require: () => unsupported("require() inside user scripts"),
  };
}

/**
 * Run an official-style Script Filter / Script Operator.
 * - Function form: top-level `filter(proxies, targetPlatform, context)`
 *   returning boolean[], or `operator(...)` returning the node array.
 * - Shortcut form: statements run once per node with `$server` bound;
 *   filters `return` a boolean, operators mutate `$server`.
 * `proxies` must already be clones owned by the caller.
 */
export function runUserScript(
  kind: "filter" | "operator",
  source: string,
  proxies: Record<string, unknown>[],
  globals: UserScriptGlobals,
): unknown {
  const program = new Parser(lex(source)).parseProgram();
  const ctx: Ctx = { steps: 0, depth: 0 };
  const root = new Env();
  for (const [name, value] of Object.entries(sandboxGlobals(globals))) root.declare(name, value);

  const hasEntryFunction = program.some(
    (stmt) =>
      (stmt.t === "funcdecl" && stmt.name === kind) ||
      (stmt.t === "var" && stmt.declarations.some((d: Node) => d.id.t === "ident" && d.id.name === kind)),
  );

  if (hasEntryFunction) {
    const env = new Env(root);
    try {
      execBlock(ctx, program, env, undefined);
    } catch (signal) {
      if (!(signal instanceof ReturnSignal)) throw signal;
    }
    const entry = env.lookup(kind)?.vars.get(kind);
    if (typeof entry !== "function") {
      throw new UnsupportedScriptError(`Script ${kind} must define a ${kind}(proxies, targetPlatform, context) function or use the $server shortcut form`);
    }
    return entry(proxies, globals.targetPlatform, globals.context);
  }

  // Shortcut form, once per node.
  if (kind === "filter") {
    return proxies.map((proxy) => {
      const env = new Env(root);
      env.declare("$server", proxy);
      try {
        execBlock(ctx, program, env, undefined);
      } catch (signal) {
        if (signal instanceof ReturnSignal) return Boolean(signal.value);
        throw signal;
      }
      throw new UnsupportedScriptError("Shortcut Script Filter must return a boolean for each node (e.g. `return $server.name.includes('HK')`)");
    });
  }
  return proxies.map((proxy) => {
    const env = new Env(root);
    env.declare("$server", proxy);
    try {
      execBlock(ctx, program, env, undefined);
    } catch (signal) {
      if (!(signal instanceof ReturnSignal)) throw signal;
      if (signal.value && typeof signal.value === "object") return signal.value;
    }
    return proxy;
  });
}
