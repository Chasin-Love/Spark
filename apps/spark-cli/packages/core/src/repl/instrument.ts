import { parseModule, type ESTree } from "meriyah";

/**
 * The pure-function set for REPL code instrumentation (route B: top-level bindings persist across calls).
 *
 * Design motivation:
 * To support top-level await, NodeReplSession wraps user code in `(async () => {...})()`, so top-level
 * `const/let/var/function/class` get captured by the IIFE's local scope and never land in the persistent vm context. Here meriyah
 * parses out the top-level declarations and injects `globalThis.<name> = <name>;` after each declaration statement, copying the binding into the persistent context
 * so the next `js` call resolves bare names to globalThis through the scope chain.
 *
 * This module is the A-ready seam: if `--experimental-vm-modules` later allows upgrading to SourceTextModule (route A),
 * only the executor needs replacing plus a harvest-version instrument written; `parseReplCode`/`collectTopLevelBindingNames` are reusable as-is
 * (a parser swap touches only parseReplCode's internals).
 */

/** The parseReplCode result: success carries the AST, failure carries parseError (never throws; the caller falls back).*/
export type ParseReplCodeResult = { ast: ESTree.Program } | { parseError: Error };

/**
 * Parses REPL code into an ESTree AST. Wraps meriyah.parseModule (a parser swap touches only this = the A-ready seam).
 * Uses module mode + next for the latest syntax; ranges puts start/end on every node (needed for instrument slicing).
 * Returns { parseError } on parse failure, never throwing (the caller falls back to running the code as-is).
 */
export function parseReplCode(code: string): ParseReplCodeResult {
  try {
    const ast = parseModule(code, { next: true, ranges: true });
    return { ast };
  } catch (error) {
    return { parseError: error instanceof Error ? error : new Error(String(error)) };
  }
}

/**
 * Recursively collects every identifier name declared in one binding pattern.
 * Covers: Identifier / ObjectPattern (with shorthand and RestElement) / ArrayPattern (with holes and RestElement)
 * / AssignmentPattern (defaults) / RestElement.
 */
function collectPatternNames(node: ESTree.Node | null | undefined, out: string[]): void {
  if (!node) {
    // A hole (elision) in an ArrayPattern is null; skipped.
    return;
  }
  switch (node.type) {
    case "Identifier":
      out.push(node.name);
      return;
    case "ObjectPattern":
      for (const prop of node.properties) {
        // meriyah actually produces RestElement/Property in pattern context, but the type annotation is broader
        // (ObjectLiteralElementLike includes SpreadElement), so narrow by type one by one.
        const p = prop as ESTree.Node;
        if (p.type === "RestElement") {
          collectPatternNames(p.argument, out);
        } else if (p.type === "Property") {
          // The destructuring target is value (xx in `{x:xx}`; shorthand `{x}`'s value is also x).
          collectPatternNames(p.value as ESTree.Node, out);
        } else if (p.type === "SpreadElement") {
          // Defensive: on the rare case a pattern node is typed SpreadElement, its argument is collected too.
          collectPatternNames(p.argument as ESTree.Node, out);
        }
      }
      return;
    case "ArrayPattern":
      for (const el of node.elements) {
        collectPatternNames(el, out);
      }
      return;
    case "AssignmentPattern":
      // `const {x = 1} = o` / `const [a = 1] = arr`: the binding name is on the left.
      collectPatternNames(node.left, out);
      return;
    case "RestElement":
      collectPatternNames(node.argument, out);
      return;
    default:
      // Non-declaration targets like MemberExpression (destructuring assignment onto an existing property) create no new binding; ignored.
      return;
  }
}

/** Collects every binding name one top-level declaration statement declares (for instrument's per-statement injection).*/
function collectStatementBindingNames(node: ESTree.Node): string[] {
  const names: string[] = [];
  if (node.type === "VariableDeclaration") {
    for (const decl of node.declarations) {
      collectPatternNames(decl.id, names);
    }
  } else if (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") {
    if (node.id) {
      names.push(node.id.name);
    }
  }
  return names;
}

/**
 * Rewrites dynamic import() in a cell to the injected importModule().
 * vm.Script cannot run an import expression by default, so the executor uses the host loader and replaces only
 * genuine ImportExpressions in the AST; strings, comments and import.meta are unaffected.
 */
export function collectTopLevelBindingNames(ast: ESTree.Program): string[] {
  const names: string[] = [];
  for (const stmt of ast.body) {
    for (const name of collectStatementBindingNames(stmt)) {
      names.push(name);
    }
  }
  // Dedup (same name declared twice, or across statements, needs only one assignment).
  return [...new Set(names)];
}

/**
 * Rewrites dynamic `import(...)` in a cell to the injected `importModule(...)`.
 *
 * Node's vm.Script runs an import expression only with a vm module loader configured, and desktop/SEA
 * Agents cannot reliably carry `--experimental-vm-modules`. The old contract therefore required the model to write Spark's private
 * `importModule(...)`, inconsistent with the standard `await import(...)` form used generally in skills. AST targeting replaces only genuine
 * ImportExpressions; strings, comments and `import.meta` are all unaffected.
 */
export function rewriteDynamicImports(code: string, ast: ESTree.Program): string {
  const starts: number[] = [];
  const seen = new Set<object>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    if (seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    const node = value as { type?: unknown; start?: unknown; range?: unknown };
    if (node.type === "ImportExpression") {
      const start =
        typeof node.start === "number"
          ? node.start
          : Array.isArray(node.range) && typeof node.range[0] === "number"
            ? node.range[0]
            : undefined;
      if (start !== undefined) starts.push(start);
    }
    for (const child of Object.values(value as Record<string, unknown>)) visit(child);
  };
  visit(ast);
  let rewritten = code;
  for (const start of starts.sort((left, right) => right - left)) {
    rewritten = `${rewritten.slice(0, start)}importModule${rewritten.slice(start + "import".length)}`;
  }
  return rewritten;
}

/**
 * Rewrites dynamic import by REPL grammar. User code allows top-level return, which the module parser forbids; when direct parsing fails,
 * a temporary async-function wrap serves only to get a reliable AST range, then the wrapper is stripped. This avoids falling back to regex substitution
 * and never touches `import(` inside strings or comments.
 */
export function rewriteDynamicImportsForRepl(code: string): string {
  const direct = parseReplCode(code);
  if ("ast" in direct) return rewriteDynamicImports(code, direct.ast);

  const prefix = "(async () => {\n";
  const suffix = "\n})";
  const wrapped = `${prefix}${code}${suffix}`;
  const wrappedParsed = parseReplCode(wrapped);
  if (!("ast" in wrappedParsed)) return code;
  const rewritten = rewriteDynamicImports(wrapped, wrappedParsed.ast);
  return rewritten.slice(prefix.length, rewritten.length - suffix.length);
}

/** Takes a node's end offset; end always exists under ranges:true, and the default fallback avoids a type-narrowing issue.*/
function nodeEnd(node: ESTree.Node): number {
  const end = node.end ?? node.range?.[1];
  if (end === undefined) {
    throw new Error("instrument requires node end (parseReplCode must use ranges: true)");
  }
  return end;
}

/** Takes a node's start offset; same as nodeEnd, used for the final expression statement's completion-value slice.*/
function nodeStart(node: ESTree.Node): number {
  const start = node.start ?? node.range?.[0];
  if (start === undefined) {
    throw new Error("instrument requires node start (parseReplCode must use ranges: true)");
  }
  return start;
}

/**
 * Copies bindings into the persistent context after each top-level declaration, and converts the last expression statement into a return so the cell's
 * completion value can be returned. Per-statement injection guarantees that when a later statement throws, the declarations already executed still persist.
 */
export function instrumentForContextPersistence(code: string, ast: ESTree.Program): string {
  let cursor = 0;
  let out = "";
  const lastIndex = ast.body.length - 1;
  ast.body.forEach((stmt, index) => {
    // The last top-level expression statement: converted into a return so the async IIFE returns the completion value (REPL echo).
    // Declaration/control-flow statements are not converted (their completion value is undefined anyway - REPL semantics preserved).
    if (index === lastIndex && stmt.type === "ExpressionStatement") {
      const stmtStart = nodeStart(stmt);
      const stmtEnd = nodeEnd(stmt);
      // meriyah's expression range for `({ value: 1 })` excludes the outermost parentheses.
      // Inserting return at expression.start would produce the illegal `(return ({...});)`; the full
      // ExpressionStatement must be the boundary, with only the statement's trailing semicolon removed.
      const expressionSource = code.slice(stmtStart, stmtEnd).replace(/;\s*$/, "");
      // Keep the original trivia (whitespace/comments) before the statement, then wrap the complete expression as return (...).
      out += code.slice(cursor, stmtStart);
      out += `return (${expressionSource});`;
      cursor = nodeEnd(stmt);
      return;
    }
    const end = nodeEnd(stmt);
    // Keep the original slice up to that statement's end (leading whitespace/comments and the statement itself).
    out += code.slice(cursor, end);
    cursor = end;
    const names = collectStatementBindingNames(stmt);
    if (names.length > 0) {
      const assigns = names.map((name) => `globalThis.${name}=${name};`).join("");
      out += `;${assigns}`;
    }
  });
  // Keep the trailing original slice after the last statement.
  out += code.slice(cursor);
  return out;
}
