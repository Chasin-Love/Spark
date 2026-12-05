/**
 * Hole sites (docs/dynamic-workflow/authoring.md "Holes: `hole<T>()`", docs/analysis.md "Sites"):
 * the site construction (argument dispatch of the three overloads, tail judgment) and the compile-time rule 9012.
 *
 * Every rule of 9012 is of the class "better teach the rewrite now than blow up at runtime" (sitting with 9003 / 9004):
 *  - The type argument must be written explicitly: T is the contract the completion is checked against, and an inferred `unknown` is no contract;
 *  - The name is a non-empty literal, <=128 chars, and **unique** among the holes and phase markers of the script (nested completions included): the name
 *    is the phase name of the hole and its identity on every display - two markers with one name are one phase, but two holes with one name are two gaps;
 *  - The call must be awaited: an un-awaited hole would let the script step over a gap that has no value yet;
 *  - It must not land inside a fan-out **callback** (the callback of an array method, lifted or not): elements run concurrently, and a completion would have to
 *    be written while they are already running. A `for...of` body is **allowed**: a for...of with await is sequential - round one stops at the hole,
 *    the completion arrives, every later round runs the function body: exactly "a hole in a loop is completed once, run every round";
 *  - The function body must not reference bindings declared after the hole: the body is a closure the compiler does not check "use before declare" for; referencing
 *    a later `const` would throw TDZ only at runtime;
 *  - The function body must be an inline function literal: lowering prints it verbatim as the completion text, and an identifier has no text to print.
 */

import ts from "typescript";
import type { CompileDiagnostic, ScriptLoc, WorkflowProgram } from "../compiler/compile.js";
import type { HoleSite, SiteTable } from "./sites.js";
import { literalText } from "./sites-labels.js";

/** The diagnostic code of the hole rules (9001 = facade-siting, ..., 9010 = model name, and so on). */
export const HOLE_CODE = 9012;

/** The length cap of a hole name: the same rule as phase names (docs/dynamic-workflow/authoring.md "Holes"). */
export const HOLE_NAME_MAX_CHARS = 128;

const TYPE_MESSAGE =
  "hole() needs an explicit type argument (hole<Plan>(...)): the type is the contract the " +
  "fill is compiled against, and an inferred unknown is no contract. Write what the rest of " +
  "the script needs from the hole.";

const NAME_LITERAL_MESSAGE =
  "hole()'s name must be a compile-time string literal: it is the hole's phase name and the " +
  "identity every surface shows (the station, the notification, the fill file). Write it inline.";

const NAME_EMPTY_MESSAGE =
  'hole("") has no name to show. Give the gap a word in the user\'s language ("决定分组", ' +
  '"choose the plan"); it labels the station and the notification.';

const NAME_LONG_MESSAGE = `hole()'s name is longer than ${HOLE_NAME_MAX_CHARS} characters; a phase name is a label, not a paragraph.`;

const AWAIT_MESSAGE =
  "hole() must be awaited where it is called (await hole<T>(...) or return await hole<T>(...)): " +
  "the script must not run past a gap that has no value yet.";

const FANOUT_MESSAGE =
  "hole() cannot stand inside a fan-out callback (xs.map(...), Promise.all(xs.map(...)) and the " +
  "other per-element array methods): the elements run concurrently, so its fill would have to " +
  "be written while they are already running. Hoist the decision out of the callback, or use a " +
  "loop (for, for...of, while), where one round waits and the fill runs in every later round.";

const BODY_INLINE_MESSAGE =
  "hole()'s body must be an inline async arrow (async () => { ... }): a fill is spliced into the " +
  "script as text, so a function held in a variable has nothing to splice.";

/** The wording of a name collision: states clearly whether it collides with a marker or with another hole. */
function duplicateMessage(name: string, other: "hole" | "marker"): string {
  return other === "hole"
    ? `two holes are named "${name}"; a hole's name is its identity and must be unique among the script's holes and phase markers.`
    : `hole "${name}" shares its name with a phase("${name}") marker; a hole is a phase of its own, so the name must be unique among holes and markers.`;
}

/** A hash collision of two different names (hole-id.ts): extremely rare, but never guessed - renaming one passes. */
function idCollisionMessage(name: string, other: string): string {
  return (
    `hole "${name}" and hole "${other}" hash to the same site id; rename one of them ` +
    "(any change to the name gives it a new id)."
  );
}

function lateBindingMessage(name: string): string {
  return (
    `the hole's body reads "${name}", which is declared after the hole. The body runs at the ` +
    "hole, before that declaration executes, so the read would throw at run time. Declare it " +
    "before the hole, or compute it inside the body."
  );
}

function isFunctionLiteral(
  expr: ts.Expression | undefined,
): expr is ts.ArrowFunction | ts.FunctionExpression {
  return expr !== undefined && (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr));
}

/** Whether the call is the operand of a top-level `return` (`return await hole(...)` or `return hole(...)`). */
function isTailPosition(call: ts.CallExpression): boolean {
  const parent = call.parent;
  if (ts.isReturnStatement(parent)) return true;
  return ts.isAwaitExpression(parent) && ts.isReturnStatement(parent.parent);
}

/**
 * Builds a site from a call already judged by declaration to be the facade `hole`. The three-overload dispatch looks only at argument shapes: a
 * function literal as the second argument is the function body, otherwise the hint; the third argument (if any) is the function body. A non-literal body counts as neither hint nor
 * body - left for 9012 to report "must be inline".
 */
export function holeSiteOf(
  call: ts.CallExpression,
  id: string,
  order: number,
  loc: ScriptLoc,
  funcDepth: number,
  fill: string | undefined,
): HoleSite {
  const [first, second, third] = call.arguments;
  const body = isFunctionLiteral(second) ? second : isFunctionLiteral(third) ? third : undefined;
  const prompt = second !== undefined && body !== second ? second : undefined;
  const typeArg = call.typeArguments?.[0];
  const name = literalText(first);
  return {
    call,
    ...(fill === undefined ? {} : { fill }),
    id,
    loc,
    ...(name === undefined ? {} : { name }),
    nameExpr: first,
    order,
    ...(prompt === undefined ? {} : { prompt }),
    ...(body === undefined ? {} : { body }),
    tail: funcDepth === 0 && isTailPosition(call),
    ...(typeArg === undefined ? {} : { typeArg, typeText: typeArg.getText() }),
  };
}

/** Whether `node` wholly lands within the source range of the `span` node. */
function within(node: ts.Node, span: ts.Node, scriptFile: ts.SourceFile): boolean {
  return span.getStart(scriptFile) <= node.getStart(scriptFile) && node.getEnd() <= span.getEnd();
}

/**
 * Whether a declaration is hoisted to the scope top, making "use before declare" harmless at runtime: `function` and `var`.
 * `let` / `const` / `class` / `enum` are not (TDZ or empty objects); referencing them is a runtime error.
 */
function isHoisted(declaration: ts.Declaration): boolean {
  if (ts.isFunctionDeclaration(declaration)) return true;
  if (!ts.isVariableDeclaration(declaration)) return false;
  const list = declaration.parent;
  return ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.BlockScoped) === 0;
}

/** Validates the collected hole sites. Non-empty means the script cannot be submitted (sitting with `analyzeWorkflowScript` and misuse). */
export function collectHoleDiagnostics(
  workflow: WorkflowProgram,
  table: SiteTable,
): CompileDiagnostic[] {
  const { program, scriptFile, toScriptLoc } = workflow;
  const checker = program.getTypeChecker();
  const diagnostics: CompileDiagnostic[] = [];
  const push = (loc: ScriptLoc, message: string): void => {
    diagnostics.push({ code: HOLE_CODE, column: loc.column, line: loc.line, message });
  };
  const at = (node: ts.Node | undefined, fallback: ScriptLoc): ScriptLoc =>
    node === undefined ? fallback : toScriptLoc(node.getStart(scriptFile));

  // Name uniqueness spans holes and markers: markers register first, so any hole sharing a name with a marker is reported regardless of order; two
  // same-named holes report on the later one (source order). Holes and markers of nested completions are in the table too, naturally counted in.
  const seen = new Map<string, "hole" | "marker">();
  for (const marker of table.phases) {
    const name = marker.name?.trim();
    if (name !== undefined && name !== "") seen.set(name, "marker");
  }
  // A hash collision of name keys: one id can belong to only one name (same-name duplicates were already reported by the rule above).
  const idOwner = new Map<string, string>();

  for (const site of [...table.holes].sort((a, b) => a.order - b.order)) {
    const nameLoc = at(site.nameExpr, site.loc);
    if (site.typeArg === undefined) push(site.loc, TYPE_MESSAGE);

    if (site.name === undefined) push(nameLoc, NAME_LITERAL_MESSAGE);
    else if (site.name.trim() === "") push(nameLoc, NAME_EMPTY_MESSAGE);
    else if (site.name.length > HOLE_NAME_MAX_CHARS) push(nameLoc, NAME_LONG_MESSAGE);
    else {
      const name = site.name.trim();
      const other = seen.get(name);
      if (other !== undefined) push(nameLoc, duplicateMessage(name, other));
      else {
        seen.set(name, "hole");
        const owner = idOwner.get(site.id);
        if (owner !== undefined && owner !== name) push(nameLoc, idCollisionMessage(name, owner));
        else idOwner.set(site.id, name);
      }
    }

    if (!ts.isAwaitExpression(site.call.parent)) push(site.loc, AWAIT_MESSAGE);

    // Only array-method callbacks (lifted or not); the statement body of for...of is sequential, and a hole may stand inside it.
    const inCallback = table.iterations.some(
      (cand) => cand.form === "array-method" && within(site.call, cand.body, scriptFile),
    );
    if (inCallback) push(site.loc, FANOUT_MESSAGE);

    // A non-inline function body: the second argument is neither a hint (not a string) nor a literal, or the third argument is not a literal.
    const [, second, third] = site.call.arguments;
    const heldBody =
      (third !== undefined && site.body !== third ? third : undefined) ??
      (second !== undefined && site.prompt === second && isCallable(second, checker)
        ? second
        : undefined);
    if (heldBody !== undefined) push(at(heldBody, site.loc), BODY_INLINE_MESSAGE);

    if (site.body !== undefined) {
      collectLateBindings(site.call, site.body, checker, scriptFile, (node, name) =>
        push(at(node, site.loc), lateBindingMessage(name)),
      );
    }
  }
  return diagnostics;
}

function isCallable(expr: ts.Expression, checker: ts.TypeChecker): boolean {
  return checker.getTypeAtLocation(expr).getCallSignatures().length > 0;
}

/**
 * Every identifier reference inside the function body resolving to a script declaration that is "after the hole, outside the body, not hoisted" is reported
 * once per binding (at the first reference). Property names and declaration positions are not references, skipped.
 */
function collectLateBindings(
  call: ts.CallExpression,
  body: ts.ArrowFunction | ts.FunctionExpression,
  checker: ts.TypeChecker,
  scriptFile: ts.SourceFile,
  report: (node: ts.Node, name: string) => void,
): void {
  const holeStart = call.getStart(scriptFile);
  const reported = new Set<ts.Symbol>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isValueReference(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      if (symbol !== undefined && !reported.has(symbol)) {
        const late = symbol.declarations?.some(
          (decl) =>
            decl.getSourceFile() === scriptFile &&
            !within(decl, body, scriptFile) &&
            decl.getStart(scriptFile) > holeStart &&
            !isHoisted(decl),
        );
        if (late === true) {
          reported.add(symbol);
          report(node, node.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(body.body);
}

/** Whether the identifier is a value reference (not a member name of `x.NAME`, not a name declaring itself, not a property key). */
function isValueReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if ((ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent)) && parent.name === node)
    return false;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return false;
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isClassDeclaration(parent)) &&
    parent.name === node
  ) {
    return false;
  }
  return true;
}
