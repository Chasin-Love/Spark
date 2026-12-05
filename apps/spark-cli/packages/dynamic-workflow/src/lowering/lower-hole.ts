import ts from "typescript";
import type { HoleSite } from "../analysis/sites.js";

/**
 * The lowering of holes (the two hole rows of execution-engine.md "From script to sandbox input: lowering",
 * and "The vm cell"):
 *
 *   hole<T>(n, p?)                 -> __host.hole("hole#1", n, p ?? void 0, (__src) => eval(__src))
 *   hole<T>(n, p?, async () => …)  -> __host.hole("hole#1", n, p ?? void 0, (__src) => eval(__src),
 *                                                 async () => { …lowered body… })
 *
 * That final `(__src) => eval(__src)` is the evaluator emitted **at the site**: its `eval` is a direct call, so
 * the completed text evaluates in the hole lexical scope - able to read every binding before the hole, `__host` included; each arrival
 * mints a fresh evaluator, so a hole in a loop gets the bindings of every iteration. A completed hole passes its function body as the fifth argument
 * and the cell calls it directly, sending no message.
 *
 * Split out of lower.ts (the max-lines gate), and deliberately pure functions only: rewriting follows the node identities the site table gives,
 * in the same transform pass as the other sites, never recognized in a second pass.
 */

/** The evaluator parameter name: the cell feeds it the completion text. */
const EVALUATOR_PARAM = "__src";

/** The erase options shared by both lowering passes: the body and the hole function bodies must come from **the same** parameter set (execution-engine.md "The text that runs"). */
export const TRANSPILE_OPTIONS: ts.CompilerOptions = {
  isolatedModules: false,
  module: ts.ModuleKind.ESNext,
  newLine: ts.NewLineKind.LineFeed,
  removeComments: false,
  target: ts.ScriptTarget.ES2022,
};

/** The rewrite of one hole call; a completed hole records the rewritten function body into `bodies` for {@link printHoleBodies} to print. */
export function lowerHoleCall(
  call: ts.CallExpression,
  site: HoleSite,
  factory: ts.NodeFactory,
  hostMember: (name: string) => ts.Expression,
  siteArg: (id: string) => ts.Expression,
  visitExpr: (expr: ts.Expression) => ts.Expression,
  bodies: Map<string, ts.Expression>,
): ts.Expression {
  const [first] = call.arguments;
  const name = first === undefined ? factory.createVoidZero() : visitExpr(first);
  const prompt = site.prompt === undefined ? factory.createVoidZero() : visitExpr(site.prompt);
  const evaluator = factory.createArrowFunction(
    undefined,
    undefined,
    [factory.createParameterDeclaration(undefined, undefined, EVALUATOR_PARAM)],
    undefined,
    factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
    factory.createCallExpression(factory.createIdentifier("eval"), undefined, [
      factory.createIdentifier(EVALUATOR_PARAM),
    ]),
  );
  const args: ts.Expression[] = [siteArg(site.id), name, prompt, evaluator];
  if (site.body !== undefined) {
    const body = visitExpr(site.body);
    bodies.set(site.id, body);
    args.push(body);
  }
  return factory.createCallExpression(hostMember("hole"), undefined, args);
}

/**
 * The function body of each completed hole, as **printed, type-erased** text `(async () => {\n…\n})`: a live completion
 * has the cell `eval` it, while a later replay runs the same rewrite inlined in the body - both paths carry the same
 * `hole#<hash>/…` id at every site, because the text comes from the same transform pass (execution-engine.md "The text that runs").
 *
 * Printed as an expression statement, then erased; the trailing `;\n` is the statement terminator transpile added, removed - what remains is a parenthesized
 * expression that can be `eval`-ed directly into a function value.
 */
export function printHoleBodies(
  bodies: ReadonlyMap<string, ts.Expression>,
  printer: ts.Printer,
  sourceFile: ts.SourceFile,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [siteId, body] of bodies) {
    const printed = printer.printNode(ts.EmitHint.Expression, body, sourceFile);
    const erased = ts.transpileModule(`(${printed})`, {
      compilerOptions: TRANSPILE_OPTIONS,
      reportDiagnostics: false,
    }).outputText;
    out[siteId] = erased.replace(/;\n?$/, "");
  }
  return out;
}
