import ts from "typescript";
import { FACADE_FILE_NAME } from "../facade/dts.js";
import type { WorldReadOp } from "../facade/registry.js";
import type { ScriptLoc } from "../compiler/compile.js";
import type { NamePattern } from "./types.js";
import type { CallbackSemantics } from "./callbacks.js";
import type { IterationCandidate } from "./sites.js";

// sites.ts hit the oxlint max-lines limit (400 lines); the name / label helpers (ask labels and template
// shapes, actor names and template shapes, world-read labels, literal text, iteration-candidate construction, counters) and the symbol
// resolution they depend on (resolveSymbol / isFacadeDeclared) are split into this file; the public surface is still exported from sites.ts (the latter two
// re-exported verbatim there, the rest never public). The site types stay in sites.ts; this file only type-imports them.

/** Resolve a node's symbol, following one alias hop (imports never occur here). */
export function resolveSymbol(node: ts.Node, checker: ts.TypeChecker): ts.Symbol | undefined {
  const symbol = checker.getSymbolAtLocation(node);
  if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0) {
    return checker.getAliasedSymbol(symbol);
  }
  return symbol;
}

/** True iff any of the symbol's declarations lives in the facade `.d.ts`. */
export function isFacadeDeclared(symbol: ts.Symbol | undefined): boolean {
  return (
    symbol?.declarations?.some(
      (declaration) => declaration.getSourceFile().fileName === FACADE_FILE_NAME,
    ) ?? false
  );
}

/**
 * The text of an argument that is a **hole-less string literal**; everything else (identifiers, holed templates, arbitrary expressions) is undefined.
 *
 * Three places share one judgment: the name of a phase, the id of an artifact, the label of a report. All three follow the same rule - only a literal
 * closed at compile time counts; anything unseeable through is left to the respective diagnostic pass to locate by the original expression, **never guessing a value
 * here** (a guessed name would let a call that should have been rewrite-taught silently pass). `ts.isStringLiteralLike` covers
 * interpolation-free backtick strings.
 */
export function literalText(expr: ts.Expression | undefined): string | undefined {
  return expr !== undefined && ts.isStringLiteralLike(expr) ? expr.text : undefined;
}

/**
 * One set of per-kind site counters (`ask#N` / `actor#N` / …), plus id prefixes.
 *
 * Prefixes are the business of holes (the Hole sites section of docs/analysis.md "Sites"): when the walk enters the function body of a hole,
 * **a brand-new set of counters opens**, and every id minted inside the body carries `<holeId>/` (`hole#a91f3c07/ask#1`); the outer
 * counters never see the in-body sites. So completing a hole (inserting code mid-script) changes no existing `ask#N` /
 * `actor#N` / … - this extends the site id stability rule from "adding a marker" to "adding a function body"; the journal
 * keys, ask specs, and site phase table of a live run all survive completion because of it. A prefix has exactly **one layer**: the id of the hole itself is a name key
 * (hole-id.ts), carrying no outer prefix, so a hole left inside a body never grows the id with depth; `holeId` records
 * which hole this counter set belongs to, letting an in-body hole site write its enclosing hole into `fill`.
 * The global `order` is not here: it is the merge key of the text output, counting continuously through function bodies.
 */
export class SiteCounters {
  private readonly counts = new Map<string, number>();

  constructor(
    private readonly prefix = "",
    /** The hole function body this counter set lives in (absent at top level). */
    readonly holeId?: string,
  ) {}

  /** Mints the next `<prefix><kind>#<n>`. */
  next(kind: string): string {
    const n = (this.counts.get(kind) ?? 0) + 1;
    this.counts.set(kind, n);
    return `${this.prefix}${kind}#${n}`;
  }

  /** Enters the function body of hole `holeId`: a brand-new counter set, prefixed by exactly this hole id (not stacked on the outer one). */
  child(holeId: string): SiteCounters {
    return new SiteCounters(`${holeId}/`, holeId);
  }
}

/**
 * ask label: an inline `agent("name", …)` receiver contributes its literal name;
 * a plain identifier receiver contributes its text; otherwise `"ask"`.
 */
export function askLabel(receiver: ts.Expression, checker: ts.TypeChecker): string {
  if (ts.isCallExpression(receiver) && isActorCall(receiver, checker)) {
    const first = receiver.arguments[0];
    if (first !== undefined && ts.isStringLiteralLike(first)) return first.text;
  }
  if (ts.isIdentifier(receiver)) return receiver.text;
  return "ask";
}

/**
 * ask label pattern: only for an inline `` agent(`researcher${i}`) `` receiver, the one shape
 * `askLabel` answers `"ask"` for despite the script having said something. A named or
 * identifier receiver already produced a real label, so there is nothing to reconstruct.
 */
export function askLabelPattern(
  receiver: ts.Expression,
  checker: ts.TypeChecker,
): NamePattern | undefined {
  if (!ts.isCallExpression(receiver) || !isActorCall(receiver, checker)) return undefined;
  return templateAffixes(receiver.arguments[0]);
}

function isActorCall(call: ts.CallExpression, checker: ts.TypeChecker): boolean {
  if (ts.isPropertyAccessExpression(call.expression)) return false;
  const symbol = resolveSymbol(call.expression, checker);
  return isFacadeDeclared(symbol) && symbol?.name === "agent";
}

/**
 * actor name: a string-literal first argument, else the binding name when the call
 * directly initializes a variable declaration, else undefined.
 */
export function actorName(call: ts.CallExpression): string | undefined {
  const first = call.arguments[0];
  if (first !== undefined && ts.isStringLiteralLike(first)) return first.text;
  const parent = call.parent;
  if (
    ts.isVariableDeclaration(parent) &&
    parent.initializer === call &&
    ts.isIdentifier(parent.name)
  ) {
    return parent.name.text;
  }
  return undefined;
}

/**
 * actor name pattern: the static shape of a first argument that is a template literal
 * with holes. Only consulted when `actorName` came back undefined — a literal name and a
 * binding name are both real names, and a pattern must never displace one.
 */
export function actorNamePattern(call: ts.CallExpression): NamePattern | undefined {
  return templateAffixes(call.arguments[0]);
}

/**
 * The literals at the two ends of a template string: before the first hole (`head`) and after the last hole (`tail`).
 *
 * `ts.isStringLiteralLike` already covers interpolation-free backtick strings (those are literals, going the `name` path),
 * so here only genuinely holed `ts.TemplateExpression`s are handled.
 *
 * **The middle literals are deliberately dropped**: `` `a${x}b${y}c` `` gives `a` and `c`, not `a…b…c`. A name is a label
 * on a line, not a rendering of the expression that produced it.
 */
function templateAffixes(arg: ts.Expression | undefined): NamePattern | undefined {
  if (arg === undefined || !ts.isTemplateExpression(arg)) return undefined;
  const head = meaningfulAffix(arg.head.text);
  const tail = meaningfulAffix(arg.templateSpans.at(-1)?.literal.text);
  if (head === undefined && tail === undefined) return undefined;
  return {
    ...(head === undefined ? {} : { head }),
    ...(tail === undefined ? {} : { tail }),
  };
}

/**
 * Whether an affix is worth showing: trimmed, it must contain at least one letter or digit.
 *
 * Why this gate: the tail of `` agent(`${x}-`) `` is `-`, rendering as `…-` - worse than
 * "unnamed agent", giving the reader no name and a string of punctuation on top. `\p{L}` covers CJK, so a CJK name passes as usual.
 */
function meaningfulAffix(text: string | undefined): string | undefined {
  const trimmed = text?.trim();
  if (trimmed === undefined || trimmed === "") return undefined;
  return /[\p{L}\p{N}]/u.test(trimmed) ? trimmed : undefined;
}

/** world-read label: the op name, plus a string-literal first argument when present. */
export function worldReadLabel(op: WorldReadOp, arg: ts.Expression | undefined): string {
  if (arg !== undefined && ts.isStringLiteralLike(arg)) return `${op} ${arg.text}`;
  return op;
}

export function eachCandidate(
  call: ts.CallExpression,
  semantics: CallbackSemantics,
  order: number,
  loc: ScriptLoc,
): IterationCandidate | undefined {
  const index = semantics.callbacks[0];
  const argument = index === undefined ? undefined : call.arguments[index];
  const iterated = semantics.iterated;
  if (argument === undefined || iterated === undefined) return undefined;
  const literal = ts.isArrowFunction(argument) || ts.isFunctionExpression(argument);
  return {
    body: literal ? argument.body : argument,
    ...(literal ? { callback: argument } : { callbackExpr: argument }),
    call,
    element: literal ? argument.parameters[semantics.elementParams?.[0] ?? 0]?.name : undefined,
    form: "array-method",
    iterated,
    loc,
    method: semantics.label,
    order,
    semantics,
  };
}

export function forOfCandidate(
  statement: ts.ForOfStatement,
  order: number,
  loc: ScriptLoc,
): IterationCandidate {
  let element: ts.BindingName | undefined;
  if (ts.isVariableDeclarationList(statement.initializer)) {
    element = statement.initializer.declarations[0]?.name;
  }
  return {
    body: statement.statement,
    element,
    form: "for-of",
    iterated: statement.expression,
    loc,
    order,
  };
}
