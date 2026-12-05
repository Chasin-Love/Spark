import ts from "typescript";
import {
  collectDiagnostics,
  createWorkflowProgram,
  WORKFLOW_FUNCTION_NAME,
  type CompileDiagnostic,
  type WorkflowProgram,
} from "../compiler/compile.js";
import { FACADE_FILE_NAME } from "../facade/dts.js";
import { isArtifactPresetOp, type ArtifactOp, type WorldReadOp } from "../facade/registry.js";
import { collectFacadeMisuse } from "../analysis/facade-misuse.js";
import {
  collectSites,
  isFacadeDeclared,
  resolveSymbol,
  type HoleSite,
  type SiteTable,
} from "../analysis/sites.js";
import { collectHoleDiagnostics } from "../analysis/hole-sites.js";
import { lowerHoleCall, printHoleBodies, TRANSPILE_OPTIONS } from "./lower-hole.js";

/**
 * Lowering (the instrumentation emit step): lowers a typechecked + analyzed workflow script into a sandbox-runnable
 * **JavaScript**. Two things:
 *
 *   1. Strip types - the program is already typechecked; this is transpile-level type erasure over the same source.
 *   2. Stub every facade call with the **static site id** from the site table, rewriting it into Boundary A `__host.*`:
 *        agent(name, persona)        -> __host.createActor("actor#2", name, persona)
 *        planner.ask<Plan>(text)     -> __host.ask("ask#3", planner, text)
 *        maybe?.ask<Plan>(text)      -> maybe === null || maybe === undefined
 *                                         ? undefined : __host.ask("ask#3", maybe, text)
 *                                       (optional-chaining short-circuit preserved: a nullish receiver skips the ask,
 *                                        arguments unevaluated; a non-identifier receiver evaluated once via a temp variable)
 *        files.glob(p) / files.read(p)
 *                                    -> __host.worldRead("world-read#1", "glob", [p])
 *                                       __host.worldRead("world-read#2", "read", [p])
 *        report(x)                   -> __host.report("report#1", x)
 *        report(x, "perf")           -> __host.report("report#1", x, "perf")
 *        artifact.file(id, p, o)     -> __host.publishArtifact("artifact#1", "file", [id, p, o])
 *        artifact.chart(id, spec)    -> __host.declareArtifact("artifact#2", "chart", [id, spec])
 *        log(msg)                    -> __host.log(msg)
 *        phase("gate")               -> __host.enterPhase("gate") (no site; the engine only emits one event)
 *        model("GLM-5.3-Flash")      -> "GLM-5.3-Flash" (no site, no host call: a ModelRef at runtime is just the name)
 *        channel<T>("facts")         -> __host.channel("facts") (no site; the queue is built inside the cell)
 *        future(async () => {...})   -> __host.future(async () => {...}) (no site; the cell calls it immediately)
 *        hole<T>(n, p?, body?)       -> __host.hole("hole#1", n, p ?? void 0, (__src) => eval(__src), body?)
 *                                       (lower-hole.ts; a completed function body additionally enters holeBodies as text)
 *      Join (Promise.all) and fan-out are ordinary in-sandbox promise mechanics, not host calls, kept as-is.
 *
 * ————————————————————————————————————————————————————————————————
 * Output contract (the harness contract; the sandbox wraps):
 * ————————————————————————————————————————————————————————————————
 * {@link LoweredWorkflow.code} is the **async function body** of the lowered script: top-level `await` and a trailing
 * `return <artifact>` are both legal, because the harness wraps it into an async function to execute, in the shape of
 *
 *     const __run = async (__host) => { <code> };
 *
 * the wrapper. The only free identifier in code is `__host` (see {@link HOST_BINDING}) - the facade
 * `agent` / `log` / `files` / `phase` are all rewritten away, and the sandbox vm globals
 * only need to provide the ES intrinsics plus one `__host`.
 * schema never crosses the sandbox boundary: the engine looks it up from compile artifacts by site id; code carries no schema.
 *
 * {@link LoweredWorkflow.siteIds} is every stubbed facade site id, in source order (asks /
 * actors / world-reads / reports / artifacts; `log`/`phase` take no site id and are absent) - for
 * the harness and tests to assert "every site id appears exactly once".
 *
 * Determinism: printer + transpile are both pure functions; the same input -> byte-identical output.
 */

/** The free identifier the harness must bind for lowered code (the Boundary A host handle). */
export const HOST_BINDING = "__host";

/**
 * The site-less top-level facade functions passed verbatim by name to `__host.<name>(...)`: `log` (progress narrative),
 * `channel` / `future` (in-sandbox pipeline primitives, docs/dynamic-workflow/authoring.md "Streams").
 * None of them has a journal key, so none enters the site table; identity is still judged by checker resolution to the facade declaration.
 */
const HOST_PASSTHROUGH_FUNCTIONS: ReadonlySet<string> = new Set(["log", "channel", "future"]);

/** The product of lowering: the JS body fed to the sandbox + the list of stubbed site ids. */
export interface LoweredWorkflow {
  /** The async function body of the lowered script (top-level await / trailing return legal; the only free identifier is `__host`). */
  code: string;
  /** The stubbed facade site ids, in source order (log excluded, having no site id; holes and sites inside their function bodies included). */
  siteIds: string[];
  /**
   * The function-body text `(async () => {\n…\n})` of each **completed** hole, keyed by site id: printed in the same transform pass
   * as the body, erased with the same parameter set (execution-engine.md "The text that runs"). Open holes are absent.
   */
  holeBodies: Record<string, string>;
}

/** The result of {@link lowerWorkflowScript}: isomorphic to analyze - a dirty script is never lowered, `lowered` given only on `ok`. */
export interface LowerResult {
  diagnostics: CompileDiagnostic[];
  ok: boolean;
  lowered?: LoweredWorkflow;
}

/** Which `__host.*` each site-table-registered facade call is rewritten into (`phase` has no site id, only a name). */
type SiteEmit =
  | { kind: "actor"; siteId: string }
  | { kind: "artifact"; siteId: string; op: ArtifactOp }
  | { kind: "ask"; siteId: string }
  /** Holes: the rewrite reads three arguments - name / hint / function body - so it carries the whole site (lower-hole.ts). */
  | { kind: "hole"; site: HoleSite }
  /** Phase markers: no site id, only the edge-trimmed name carried (a nameless marker falls back to `void 0`). */
  | { kind: "phase"; name: string | undefined }
  | { kind: "report"; siteId: string }
  | { kind: "world-read"; siteId: string; op: WorldReadOp };

/**
 * The convenience entry: compile + facade-siting validation + site-table collection + lowering, isomorphic to `analyzeWorkflowScript`.
 * A dirty script (typecheck or facade-siting errors) is never lowered - lowering runs only on a clean program.
 */
export function lowerWorkflowScript(scriptText: string): LowerResult {
  const workflow = createWorkflowProgram(scriptText);
  const diagnostics = collectDiagnostics(workflow.program);
  if (diagnostics.length > 0) return { diagnostics, ok: false };

  const table = collectSites(workflow);
  // The hole rule (9012) sits with facade-siting: an un-awaited hole, or one landing in fan-out, lowered out would be
  // a runtime error, gated together with analyzeWorkflowScript.
  const misuse = [
    ...collectFacadeMisuse(workflow, table),
    ...collectHoleDiagnostics(workflow, table),
  ];
  if (misuse.length > 0) return { diagnostics: misuse, ok: false };

  return { diagnostics, lowered: lowerWorkflow(workflow, table), ok: true };
}

/**
 * The core: lowers a cleanly analyzed workflow into a {@link LoweredWorkflow}.
 * Site calls (ask/actor/world-read) are matched by **ts.Node identity** (the raw call references the site table holds),
 * never re-recognized by name/shape - that would mint a second truth. `log` does not enter the site table and is recognized
 * by checker signature resolution (resolving into the facade .d.ts, the same mechanism as sites.ts) - identity judgment, not name heuristics.
 */
export function lowerWorkflow(workflow: WorkflowProgram, table: SiteTable): LoweredWorkflow {
  const checker = workflow.program.getTypeChecker();
  const siteMap = buildSiteMap(table);
  // Function bodies of completed holes (the rewritten nodes), printed into holeBodies after the transform ends.
  const holeBodyNodes = new Map<string, ts.Expression>();

  // Pass one: instrumentation. The transform runs on the same scriptFile (the site table references exactly its nodes),
  // so site-table hits work by node identity; types are not yet erased at this point.
  const transformer: ts.TransformerFactory<ts.SourceFile> = (context) => {
    const { factory } = context;
    const hostMember = (name: string): ts.Expression =>
      factory.createPropertyAccessExpression(factory.createIdentifier(HOST_BINDING), name);
    const siteArg = (id: string): ts.Expression => factory.createStringLiteral(id);

    const visit: ts.Visitor = (node) => {
      // `args` and `run` are the only **values** in the facade rather than callables, so only they get identifier-level rewriting:
      // reading them is not an await point, has no site, and enters no causal graph. Judged by checker resolution (the same mechanism as site
      // identity), so a script-declared local `args` / `run` resolving to a script-file symbol is kept as-is.
      //
      // Deliberately **not** switched to "inject `const args = ...` inside the wrapper body": re-declaring an
      // `args` in a user script would become a duplicate-declaration runtime SyntaxError, completely invisible at compile time.
      if (
        ts.isIdentifier(node) &&
        FACADE_VALUE_NAMES.has(node.text) &&
        isFacadeValueRead(node, checker)
      ) {
        return hostMember(node.text);
      }
      if (ts.isCallExpression(node)) {
        const emit = siteMap.get(node);
        if (emit !== undefined) return lowerSited(node, emit);
        // Non-site facade calls: log, channel, future (agent/ask/glob/read are necessarily sites, already in siteMap).
        // All three by one rule: recognized by checker resolution to the facade-declared name, rewritten to the same-named `__host.*`, type
        // arguments dropped (`channel<Fact>(...)`), arguments passed through verbatim. channel / future are pure in-sandbox promise mechanics
        // (docs/dynamic-workflow/authoring.md "Streams"), crossing no wire and writing no journal row, so they need no site id.
        const name = facadeCalleeName(node, checker);
        // model("x") -> "x": a `ModelRef` lives only in the type system; at runtime it is the name string itself
        // (docs/dynamic-workflow/authoring.md "Choosing a model per subagent"), and the host looks up the binding table
        // resolved at launch by that string. No site, no host crossing; an absent argument (9010 blocks it first) falls back to `void 0`.
        if (name === "model") {
          const arg = node.arguments[0];
          return arg === undefined ? factory.createVoidZero() : visitExpr(arg);
        }
        if (name !== undefined && HOST_PASSTHROUGH_FUNCTIONS.has(name)) {
          return factory.createCallExpression(
            hostMember(name),
            undefined,
            node.arguments.map(visitExpr),
          );
        }
      }
      return ts.visitEachChild(node, visit, context);
    };

    const visitExpr = (expr: ts.Expression): ts.Expression =>
      ts.visitNode(expr, visit) as ts.Expression;

    const lowerSited = (call: ts.CallExpression, emit: SiteEmit): ts.Expression => {
      if (emit.kind === "phase") {
        // phase("gate") -> __host.enterPhase("gate"). The marker stays **site-less, journal-less** - it is not a step of work; but control flow passing
        // through it must be visible to the engine (one `phase-entered` event), otherwise a node-less phase stays an empty circle on the timeline
        // forever. The name is edge-trimmed, the same key the analyzer mints phase ids with; an absent name (a non-literal,
        // which the 9004 diagnostic should have blocked) falls back to `void 0` - the sandbox must never keep a free identifier `phase`.
        const name = emit.name?.trim();
        if (name === undefined || name.length === 0) return factory.createVoidZero();
        return factory.createCallExpression(hostMember("enterPhase"), undefined, [
          factory.createStringLiteral(name),
        ]);
      }
      if (emit.kind === "hole") {
        return lowerHoleCall(
          call,
          emit.site,
          factory,
          hostMember,
          siteArg,
          visitExpr,
          holeBodyNodes,
        );
      }
      if (emit.kind === "actor") {
        // agent(name?, persona?) -> __host.createActor(siteId, name?, persona?)
        return factory.createCallExpression(hostMember("createActor"), undefined, [
          siteArg(emit.siteId),
          ...call.arguments.map(visitExpr),
        ]);
      }
      if (emit.kind === "ask") {
        // receiver.ask<T>(instr) -> __host.ask(siteId, receiver, instr) (the type argument <T> dropped).
        // facade-siting guarantees an ask is always a direct `receiver.ask(...)` call, so the callee is necessarily a property access.
        const access = call.expression as ts.PropertyAccessExpression;
        const receiver = visitExpr(access.expression);
        const loweredAsk = (recv: ts.Expression): ts.Expression =>
          factory.createCallExpression(hostMember("ask"), undefined, [
            siteArg(emit.siteId),
            recv,
            ...call.arguments.map(visitExpr),
          ]);
        if (!ts.isOptionalChain(call)) return loweredAsk(receiver);
        // An ask on an optional chain (`p?.ask(x)`, `wrap?.p.ask(x)`) must not be unconditionally rewritten into
        // `__host.ask(siteId, <receiver>, x)` - the `?.` short-circuit would be dropped. With a nullish receiver,
        // the author-program semantics are "skip this ask, the whole chain results undefined", while the lowered artifact would call into the engine with undefined,
        // judged UnknownActor and **failing the whole run** - surfacing only when the optional branch is truly empty,
        // possibly after burning a whole long stretch. Rewritten into a nullish-guard ternary: on guard hit the arguments are not evaluated,
        // consistent with the optional-chain original semantics; an identifier receiver is re-read directly (no side effects), any other expression evaluated
        // exactly once via a hoisted temp variable - isomorphic to how tsc itself lowers optional chains.
        const once = ts.isIdentifier(receiver)
          ? receiver
          : factory.createTempVariable(context.hoistVariableDeclaration);
        const evaluated = once === receiver ? receiver : factory.createAssignment(once, receiver);
        const isNullish = factory.createBinaryExpression(
          factory.createBinaryExpression(
            evaluated,
            factory.createToken(ts.SyntaxKind.EqualsEqualsEqualsToken),
            factory.createNull(),
          ),
          factory.createToken(ts.SyntaxKind.BarBarToken),
          factory.createBinaryExpression(
            once,
            factory.createToken(ts.SyntaxKind.EqualsEqualsEqualsToken),
            factory.createIdentifier("undefined"),
          ),
        );
        return factory.createConditionalExpression(
          isNullish,
          factory.createToken(ts.SyntaxKind.QuestionToken),
          factory.createIdentifier("undefined"),
          factory.createToken(ts.SyntaxKind.ColonToken),
          loweredAsk(once),
        );
      }
      if (emit.kind === "artifact") {
        // artifact.file(id, path, opts)  -> __host.publishArtifact(siteId, "file", [id, path, opts])
        // artifact.chart(id, spec)       -> __host.declareArtifact(siteId, "chart", [id, spec])
        // The two families are **same shape, different names**: the names differ because the two paths return different types (promise vs void), and
        // the engine dispatches by method name, not by op - a script awaiting a declaration as if it were an effect should be blocked
        // at the type layer, not handed an undefined at runtime. Arguments follow the world-read rule: packed positionally
        // into an array verbatim; lowering neither looks at op nor validates arity (validation belongs to the engine and driver).
        const member = isArtifactPresetOp(emit.op) ? "declareArtifact" : "publishArtifact";
        return factory.createCallExpression(hostMember(member), undefined, [
          siteArg(emit.siteId),
          factory.createStringLiteral(emit.op),
          factory.createArrayLiteralExpression(call.arguments.map(visitExpr)),
        ]);
      }
      if (emit.kind === "report") {
        // report(item, artifactId?) -> __host.report(siteId, item, artifactId?)
        // report goes through the **site mapping**, not the checker-name log path below: it
        // has a site (the journal dedupes replay by site x ordinal), and site identity lives only in the site table.
        return factory.createCallExpression(hostMember("report"), undefined, [
          siteArg(emit.siteId),
          ...call.arguments.map(visitExpr),
        ]);
      }
      // files.glob(arg)/files.read(arg) -> __host.worldRead(siteId, op, [arg])
      // Arguments packed **verbatim, positionally** into an array literal: lowering looks at neither op nor arity and validates nothing. Per-op arity and argument validation belong to the driver,
      // so adding a world-read primitive is a zero-change in this pass.
      return factory.createCallExpression(hostMember("worldRead"), undefined, [
        siteArg(emit.siteId),
        factory.createStringLiteral(emit.op),
        factory.createArrayLiteralExpression(call.arguments.map(visitExpr)),
      ]);
    };

    return (sourceFile) => ts.visitNode(sourceFile, visit) as ts.SourceFile;
  };

  const result = ts.transform(workflow.scriptFile, [transformer]);
  const transformed = result.transformed[0];
  if (transformed === undefined) throw new Error("lowering: transform produced no source file");

  // Only the function-body statements of __workflowScript__ are taken (wrapper/facade/export never enter lowered code).
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed, removeComments: false });
  const instrumented = workflowBody(transformed)
    .map((statement) => printer.printNode(ts.EmitHint.Unspecified, statement, transformed))
    .join("\n");
  const holeBodies = printHoleBodies(holeBodyNodes, printer, transformed);
  result.dispose();

  // Pass two: type erasure. Stubbing is done and node identity no longer needed, so a transpile-level erasure over text suffices.
  const code = ts.transpileModule(instrumented, {
    compilerOptions: TRANSPILE_OPTIONS,
    reportDiagnostics: false,
  }).outputText;

  return { code, holeBodies, siteIds: sourceOrderSiteIds(table) };
}

/**
 * The four site-call kinds of the site table + phase markers, built into a `ts.CallExpression -> SiteEmit` mapping
 * (matched by node identity). phase walks this table to carry node identity and name - it has no site id, so
 * it also stays out of {@link sourceOrderSiteIds}.
 */
function buildSiteMap(table: SiteTable): Map<ts.CallExpression, SiteEmit> {
  const map = new Map<ts.CallExpression, SiteEmit>();
  for (const site of table.actors) map.set(site.call, { kind: "actor", siteId: site.id });
  for (const site of table.artifacts) {
    map.set(site.call, { kind: "artifact", op: site.op, siteId: site.id });
  }
  for (const site of table.asks) map.set(site.call, { kind: "ask", siteId: site.id });
  for (const site of table.holes) map.set(site.call, { kind: "hole", site });
  for (const marker of table.phases) map.set(marker.call, { kind: "phase", name: marker.name });
  for (const site of table.reports) map.set(site.call, { kind: "report", siteId: site.id });
  for (const site of table.worldReads) {
    map.set(site.call, { kind: "world-read", op: site.op, siteId: site.id });
  }
  return map;
}

/** The stubbed site ids, in source order (the site-table global `order` discovery order). */
function sourceOrderSiteIds(table: SiteTable): string[] {
  const sited = [
    ...table.actors,
    ...table.artifacts,
    ...table.asks,
    ...table.holes,
    ...table.reports,
    ...table.worldReads,
  ];
  return sited.sort((a, b) => a.order - b.order).map((site) => site.id);
}

/** Locates the post-transform __workflowScript__ function-body statements (same shape as findWorkflowBody of sites.ts). */
function workflowBody(sourceFile: ts.SourceFile): ts.NodeArray<ts.Statement> {
  for (const statement of sourceFile.statements) {
    if (
      ts.isFunctionDeclaration(statement) &&
      statement.name?.text === WORKFLOW_FUNCTION_NAME &&
      statement.body !== undefined
    ) {
      return statement.body.statements;
    }
  }
  throw new Error(`lowering: ${WORKFLOW_FUNCTION_NAME} not found in transformed source`);
}

/**
 * The facade callable name a call resolves to (via the resolved signature declaration, landing inside the facade .d.ts),
 * otherwise undefined. The same idea as the private facadeCalleeName of sites.ts - identity judged by signature declaration,
 * not by the spelling of the callee expression, so even computed member access (`files["read"](x)`) resolves to the facade method.
 * This module uses it only to recognize log: site-class facade calls already hit siteMap and returned, never reaching here.
 */

/** The values (non-callables) in the facade: the sandbox hangs them on same-named members of `__host`. */
const FACADE_VALUE_NAMES: ReadonlySet<string> = new Set(["args", "run"]);

/**
 * True iff this `args` / `run` identifier is a READ of the facade global (not a shadowing
 * local, not a property name, not a declaration site).
 *
 * Identity comes from the checker, exactly as facade call sites do: a script that writes
 * its own `const args = ...` resolves to a symbol declared in the script file, so it is
 * left alone and keeps shadowing benignly. The syntactic guards below are for positions
 * where an identifier is not a value read at all — `x.args`, `{ args: 1 }`, the `run` in
 * `world.run`, and the name in `const args = ...` — where rewriting would produce nonsense
 * like `{ __host.args: 1 }`.
 */
function isFacadeValueRead(node: ts.Identifier, checker: ts.TypeChecker): boolean {
  const parent = node.parent as ts.Node | undefined;
  if (parent !== undefined) {
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
    if (ts.isQualifiedName(parent) && parent.right === node) return false;
    if (
      (ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent)) &&
      parent.name === node
    ) {
      return false;
    }
    if (ts.isShorthandPropertyAssignment(parent) && parent.name === node) return false;
    if (ts.isBindingElement(parent) && parent.propertyName === node) return false;
    // Declaration positions (`const args = ...`, parameter names, import names): that is **building** a binding, not reading the facade.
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
  }
  return isFacadeDeclared(resolveSymbol(node, checker));
}

function facadeCalleeName(call: ts.CallExpression, checker: ts.TypeChecker): string | undefined {
  const declaration = checker.getResolvedSignature(call)?.declaration;
  if (declaration === undefined || declaration.getSourceFile().fileName !== FACADE_FILE_NAME) {
    return undefined;
  }
  const name = (declaration as ts.FunctionDeclaration | ts.MethodSignature).name;
  return name !== undefined && ts.isIdentifier(name) ? name.text : undefined;
}
