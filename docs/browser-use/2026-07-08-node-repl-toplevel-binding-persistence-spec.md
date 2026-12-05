# node_repl top-level binding persistence across calls (route B, A-ready seams) design

Date: 2026-07-08  Status: implemented (route B, commit 9c5472724 T1 / ae5742031 T2 / 69336b1b1 T3; core tests pass. The doc status header previously lagged behind; corrected here)

## 1. Background and goal

Real-device trace (sess_91161ac5) reproduced: the model writes `const tab = await agent.browsers.open(...)`, and the next `js` call referencing `tab` → `ReferenceError: tab is not defined`. Root cause: to support top-level await, `NodeReplSession.run` wraps code in `(async () => { ... })()`, so top-level `const/let/var/function` are captured by the IIFE's local scope and never land in the persistent vm context; only `globalThis.x =` survives across calls.

The complete way to persist top-level bindings across calls (route A below) is: **parse with meriyah.parseModule → instrument top-level declarations → run `vm.SourceTextModule` in a persistent `vm.createContext` (native ESM TLA, needs `--experimental-vm-modules`) → harvest bindings from `module.namespace`**.

Goal: let the model write `const tab = ...` and reuse it across `js` calls (eliminating this class of not-defined). We take **route B (no `--experimental-vm-modules` flag)**: keep the async-IIFE for TLA, but use a parser to instrument top-level declarations into "copy to the persistent context". Seams are left in place so a future flag allowance can upgrade cheaply to **route A (SourceTextModule)**.

Why A did not ship first: `vm.SourceTextModule` hard-depends on `--experimental-vm-modules`, and spark's packaged agent runs under `ELECTRON_RUN_AS_NODE`, where adding the flag is unverified; B is zero-flag, low-risk, and a stable landing point if A proves infeasible.

## 2. Route B mechanics

For each `js` code submission:
1. **Parse**: `meriyah` (ESTree; `ecmaVersion:"latest"`, `allowAwaitOutsideFunction:true`, `allowReturnOutsideFunction:true`) parses the raw code into an AST. Parse failure → fall back to "wrap in async-IIFE as-is and execute" (current behavior preserved; instrument must not crash it).
2. **Collect top-level binding names**: walk `ast.body`, collecting binding names from `VariableDeclaration`/`FunctionDeclaration`/`ClassDeclaration`, including **destructuring** (ObjectPattern/ArrayPattern/RestElement/AssignmentPattern). (This stage skips `for`/`for-of` init/left — those declarations are loop-local anyway and models rarely need them across calls; route A can fill the gap.)
3. **Instrument**: inject `globalThis.<name> = <name>;` **after** each top-level declaration statement (copying the just-declared binding into the persistent context). Assign name by name with a collision-resistant style.
4. **Wrap and execute**: `(async () => {\n<instrumented code>\n})()`, `runInContext` on the persistent context (unchanged from today). On the next call, a bare `tab` resolves through the scope chain to `globalThis.tab` — persistence achieved.

### Semantic notes (acceptable differences from route A)
- Route A (SourceTextModule) preserves a real `const`'s TDZ and "redeclaration across calls errors"; in B, a same-named `const` in a new call's IIFE is a fresh local that **shadows** the globalThis one without erroring (looser). Harmless for model use; route A naturally gains the stricter semantics.
- Only top-level declarations persist; block/function-scoped declarations do not (as expected).

## 3. A-ready seams (key: B→A swaps only the executor, no rewrite)

Add `packages/core/src/repl/instrument.ts`, pure functions, independently unit-testable:
- `parseReplCode(code): { ast } | { parseError }` — wraps meriyah.parseModule (a parser swap touches only here).
- `collectTopLevelBindingNames(ast): string[]` — walks top-level declarations + destructuring to collect binding names. **Route A reuses it directly**.
- `instrumentForContextPersistence(code, ast): string` — route B's rewrite (injects globalThis assignments). Route A writes a separate `instrumentForModuleHarvest` reusing `collectTopLevelBindingNames`.

`NodeReplSession` hides "execute + persist" behind an internal strategy:
- `interface ReplExecutor { run(code, context, signal?): Promise<{ result?, error? }> }`
- B implements `IifeContextExecutor`: instrument → async-IIFE → runInContext.
- A will implement `SourceTextModuleExecutor`: instrument (harvest version) → SourceTextModule.evaluate → harvest the namespace.
- `NodeReplSession.run()` only calls `this.executor.run(...)`; swapping the executor swaps the route with the body untouched.

## 4. Dependencies
- Add `meriyah` to `apps/spark-cli/packages/core` (zero dependencies, ESTree-compatible, bundled by tsup).

## 5. Implementation tasks (TDD)
- **T1**: `instrument.ts`'s three pure functions + unit tests: `collectTopLevelBindingNames` covers `const a`, `let a,b`, `var`, destructuring `const {x,y}=o` / `const [p,[q]]=arr` / rest, `function f(){}`, `class C{}`; ignores block/function-scoped declarations. `instrumentForContextPersistence` asserts `globalThis.a=a` etc. were injected; the parse-failure path.
- **T2**: `ReplExecutor` interface + `IifeContextExecutor`; `NodeReplSession.run` switches to the executor. Unit tests (existing node-repl-session tests + new): `const tab=1` (call1) → next call's `tab` (call2) reads 1; destructuring persists; top-level await still works; block-scoped `const` does not persist; parse-failure fallback still runs; reset clears.
- **T3**: documentation rollback — `documentation()` and the `js` tool description go back to demonstrating `const tab = await agent.browsers.open(url)` (usable across calls), removing the transitional "use globalThis" note (with B landed, const persists).

## 6. Affected files
- Add `apps/spark-cli/packages/core/src/repl/instrument.ts` + tests
- Modify `apps/spark-cli/packages/core/src/repl/node-repl-session.ts` (executor seam + run goes through instrument)
- Modify `apps/spark-cli/packages/core/src/browser-client/facade.ts` (documentation rolls back to the const demo)
- Modify `apps/spark-cli/packages/core/src/tool/handlers/node-repl.ts` (js description rollback)
- `apps/spark-cli/packages/core/package.json` (add meriyah)
