/**
 * The sandbox child-process logic. **One implementation, one entry file, two launch ways**:
 *   - {@link renderChildEntry} renders {@link childMain} via `toString()` together with the payload into a
 *     self-contained ESM, which the harness writes to `<cwd>/.spark/workflow-runs/<runId>.mjs` (child-entry-file.ts);
 *   - plain Node: `node --max-old-space-size=N <entry>`, and the entry file self-starts when it finds itself the process entry;
 *   - the SEA single-file binary: the CLI hidden subcommand `__forge-dwf-child <entry>` `import()`s this file and calls
 *     its exported `start(deps)`, injecting the CLI process vm/readline/stdio (the SEA main program does not interpret Node CLI
 *     flags, so the `--eval` path is closed).
 *
 * The Windows command-line ceiling is 32,767 chars,
 * and `--eval CHILD_SOURCE -- <base64url payload>` puts the whole lowered script on the command line: past about 18 KB
 * it is `spawn ENAMETOOLONG`, and every longer run fails to start on Windows.
 *
 * Structure:
 *   - the outer realm ({@link childMain} itself) is ordinary Node code: holding stdio, readline, vm, in charge of transport.
 *   - the evaluation unit is the **separate realm** built by `vm.createContext(...)`: only ES intrinsics + the injected `__host`.
 *     A bare vm context naturally has no `process`/`require`/`Buffer`/`fetch`, and no timers; we only add `__host`
 *     and the runtime prohibitions. channel / future and stall detection (docs/dynamic-workflow/authoring.md "Streams")
 *     are both implemented inside the cell: the former is a pure promise mechanism, and the latter holds exactly because "the cell has no other wake source".
 *
 * Cross-realm convergence (against prototype leakage / prototype pollution): everything the script touches (Promise, JSON-parsed
 * host results, Error) is constructed **inside the context**; only strings cross between the outer realm and the context: outbound lines via `__send`,
 * inbound lines via `__deliver` (a string is a primitive, realmless). So `Array.isArray`/`instanceof`/
 * the prototype chain are all context-native from the script view, never mixed with outer-realm intrinsics.
 *
 * This convergence is also the boundary against vm escape: the moment the script touches one outer-realm function or object, it can reach the
 * host process via `.constructor.constructor("return process")()`. The concrete rules are in the {@link childMain}
 * sandbox-construction comment, and the regression tests are the two "realm boundary" groups in tests/security.test.ts.
 *
 * Dynamic import: runFn is compiled via `vm.runInContext` (Script, no importModuleDynamically callback),
 * and a runtime `import()` throws `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING`. `eval`/`Function` bind the same set of
 * context globals.
 *
 * Note: this file is the **handwritten mirror** of the protocol.ts wire protocol: childMain in the entry file runs as an inlined string and cannot import
 * protocol.ts. Changing either side requires syncing the other. So {@link childMain} may import **types** only (erased at compile time),
 * never a runtime package dependency; this module sole value import (the bootstrap string of child-cell-streams.ts) is read only by
 * {@link renderChildEntry} and inlined into the entry file, and childMain itself receives it through deps.
 */

import { CELL_STREAMS_BOOTSTRAP } from "./child-cell-streams.js";
import type { ChildPayload } from "./protocol.js";

/** The whole `node:vm` surface {@link childMain} uses (narrowed to two functions - this is the child-process vm contract). */
export interface ChildVmModule {
  createContext(sandbox: object, options?: { name?: string }): object;
  runInContext(code: string, sandbox: object, options?: { filename?: string }): unknown;
}

/** The `readline.Interface` surface {@link childMain} uses. */
export interface ChildReadlineInterface {
  on(event: "line", listener: (line: string) => void): unknown;
  close(): void;
}

/**
 * The host capabilities injected into {@link childMain}. **Each of the two launch ways provides the real implementation**: a self-started entry file takes
 * them live from `node:vm` / `node:readline` / `process`, and the SEA subcommand takes them live from the CLI process.
 */
export interface ChildMainDeps {
  vm: ChildVmModule;
  createInterface(options: { input: NodeJS.ReadableStream }): ChildReadlineInterface;
  /** The source of inbound responses (the parent stdin pipe). Holding it also keeps the event loop alive. */
  stdin: NodeJS.ReadableStream;
  /** The destination of outbound NDJSON; {@link childMain} appends the newline itself. */
  stdout: { write(chunk: string): unknown };
  /**
   * The payload of this run ({@link import("./protocol.js").ChildPayload}). The entry file inlines it as a JSON
   * literal and hands it in verbatim - no argv, no base64 anymore.
   */
  payload: ChildPayload;
  /**
   * The second bootstrap script segment of the cell: channel / future and stall detection (the
   * {@link import("./child-cell-streams.js").CELL_STREAMS_BOOTSTRAP} of child-cell-streams.ts). Same path as the payload -
   * the entry file inlines it as a string literal and `start` hands it in verbatim - because the childMain self-containment constraint forbids it
   * from referencing module-scope bindings, and keeping it in this file would burst the single-file line cap. It runs inside the same context after BOOTSTRAP,
   * before the lowered body, reading and writing the context globals BOOTSTRAP built with `var`.
   */
  streamsBootstrap: string;
}

/**
 * The **sole** exit of the sandbox child process. The returned promise fulfills after the script execution terminal (complete sent, stdin closed).
 *
 * Why it must be awaitable: the SEA subcommand runs inside the CLI process, and the CLI entry hangs a 1s
 * exit watchdog after `run()` returns (`scheduleCliExitWatchdog` of shutdown.ts). If the child-process logic merely "set up readline
 * and returned synchronously", the watchdog would force-quit the whole child process right as the run starts. A self-started entry file does not need this promise
 * (an empty event loop exits naturally), but the two entries share one implementation, so childMain uniformly gives the terminal signal.
 *
 * Note: the self-containment constraint (load-bearing, not style). {@link renderChildEntry} inlines this function as
 * **source** via `childMain.toString()`, so the function body must be a self-standing program, under two rules:
 *   1. Reference only parameters, language intrinsics and Node globals like `Buffer`; **never any module-scope binding**
 *      (constants, helpers, imports). The sandbox bootstrap is therefore inlined in the function body, not a module-level constant.
 *   2. **Inner functions must never be named** - the reason and the pit stepped on are in that comment inside the function body (esbuild
 *      `minify + keepNames` wraps them in the module-scope `__name` helper).
 * Both constraints need verifying under the real packed/minified product; source-level tests alone cannot catch this class of regression.
 */
export function childMain(deps: ChildMainDeps): Promise<void> {
  /**
   * The bootstrap script running inside the vm context (pure JS, no backtick / ${}, safe to inline).
   * Defines `__host` (the Boundary A shims), `__deliver` (consuming inbound responses), `__execute` (running the lowered fn),
   * and imposes the runtime prohibitions (Date.now / argless new Date() / Math.random) - belt; compile-time diagnostics are the suspenders.
   */
  const BOOTSTRAP = String.raw`
"use strict";

// -- Transport (the sole exit across realms) --
// The two host functions __send / __finish the outer realm put on the global must be taken into the closure and deleted from
// the global before any other code runs. Reason: the moment the script gets one outer function, fn.constructor is the outer realm Function,
// and Function("return process")() hands over the host process (a vm escape, running arbitrary commands with zero approval).
// The wrapper must also swallow everything the host function throws: a host exception also belongs to the outer realm (e.g. the RangeError
// overflowing when entering a host function near the stack limit), and its .constructor.constructor is the outer Function too. Only strings cross.
var __emitLine;
var __finishExecution;
(function (send, finish) {
  __emitLine = function (line) {
    try {
      send(line);
    } catch (hostError) {
      throw new Error("workflow transport failed");
    }
  };
  __finishExecution = function () {
    try {
      finish();
    } catch (hostError) {}
  };
})(__send, __finish);
delete globalThis.__send;
delete globalThis.__finish;

var __nextLocal = 0;
var __nextReq = 0;
var __pending = new Map();
// The holes filled in this incarnation: site id -> body text. Reaching the same site again (a loop) evaluates directly, never crossing the wire.
var __fills = new Map();

function __emit(obj) {
  __emitLine(JSON.stringify(obj));
}

function __createActor(siteId, name, persona) {
  // Synchronously mints a child-local handle and fires-and-forgets create-actor; the parent finishes the mapping before later asks by stdio FIFO.
  var localId = "local#" + (++__nextLocal);
  __emit({ kind: "create-actor", localId: localId, siteId: siteId, name: name, persona: persona });
  return localId;
}

function __ask(siteId, actor, instructions) {
  var id = "r" + (++__nextReq);
  return new Promise(function (resolve, reject) {
    __pending.set(id, { resolve: resolve, reject: reject });
    __emit({ kind: "request", id: id, type: "ask", siteId: siteId, actor: actor, instructions: instructions });
  });
}

function __worldRead(siteId, op, args) {
  // args is the positional argument array lowering packed; this shim passes it verbatim, never reading op or validating arity (driver work).
  var id = "r" + (++__nextReq);
  return new Promise(function (resolve, reject) {
    __pending.set(id, { resolve: resolve, reject: reject });
    __emit({ kind: "request", id: id, type: "world-read", siteId: siteId, op: op, args: args });
  });
}

function __evaluateFill(evaluate, code) {
  // evaluate is the (__src) => eval(__src) lowering emits at the site: a direct eval, closing over every binding of the author code at
  // that point (__host included), producing the function (async () => { ... }); calling it yields the hole value.
  // Every arrival mints a fresh evaluate, so a hole inside a loop sees the bindings of its own iteration. An evaluation failure (a syntax error) and a body
  // rejection both surface on this promise, landing at the site, catchable by the script.
  return Promise.resolve().then(function () {
    return evaluate(code)();
  });
}

function __hole(siteId, name, prompt, evaluate, body) {
  // Already filled (the body is right in the script): call the body directly, never crossing the wire. A synchronous throw becomes a rejection, same rule as future.
  if (body !== undefined) {
    try {
      return Promise.resolve(body());
    } catch (e) {
      return Promise.reject(e);
    }
  }
  var remembered = __fills.get(siteId);
  if (remembered !== undefined) return __evaluateFill(evaluate, remembered);
  var id = "r" + (++__nextReq);
  return new Promise(function (resolve, reject) {
    __pending.set(id, { resolve: resolve, reject: reject });
    __emit({ kind: "request", id: id, type: "hole", siteId: siteId, name: name, prompt: prompt });
  }).then(function (answer) {
    __fills.set(siteId, answer.code);
    return __evaluateFill(evaluate, answer.code);
  });
}

function __log(message) {
  __emit({ kind: "event", type: "log", message: String(message) });
}

function __enterPhase(name) {
  // A phase marker: no site, no journal, only one engine event - so it shares the event channel with log.
  __emit({ kind: "event", type: "phase-entered", name: String(name) });
}

function __publishArtifact(siteId, op, args) {
  // A content product is an effect: the script awaits it and must be able to catch its refusal, so it shares
  // request/response with ask / world-read. args is the positional arguments lowering packed ([id, path|content, opts]), passed verbatim.
  var id = "r" + (++__nextReq);
  return new Promise(function (resolve, reject) {
    __pending.set(id, { resolve: resolve, reject: reject });
    __emit({ kind: "request", id: id, type: "publish-artifact", siteId: siteId, artifactOp: op, args: args });
  });
}

function __declareArtifact(siteId, op, args) {
  // A preset product is a declaration: returning void synchronously, with nothing to await, so it goes through the event channel. It shares the same
  // FIFO with report - a tagged report must reach the parent later than its declaration, and the order is guaranteed exactly by this.
  __emit({ kind: "event", type: "declare-artifact", siteId: siteId, op: op, args: args });
}

function __report(siteId, item, artifactId) {
  // Fire-and-forget: the script never awaits it, so it goes through the event channel rather than request/response. The parent persists one journal row by siteId x
  // ordinal, so the **arrival order** of this message is load-bearing (stdio FIFO guarantees it).
  // If item has a cycle, this JSON.stringify throws - right at the report() call site, and the script either catches
  // or lets the run fail. Both beat silently sending a broken item; the parent has the same guardrail.
  // With artifactId absent, JSON.stringify drops the key outright, so on the wire it is "untagged".
  __emit({ kind: "event", type: "report", siteId: siteId, item: item, artifactId: artifactId });
}

// -- Run arguments (the Boundary A args) --
// Constructed with JSON.parse **inside** the context like the budget, so the script gets a context-native object,
// with not a bit of outer-realm intrinsics mixed in (the cross-realm convergence constraint at the top of this file).
// Note: Object.freeze is a **shallow** freeze: nested objects stay unfrozen, and the script can still change args.foo.bar. v1 accepts this
// limit - it blocks "accidentally reassigning args", and is not a security boundary (the caller gave the arguments anyway).
var __args = Object.freeze(JSON.parse(__argsJson));
// The run identity (the facade run global) is constructed the same way: JSON.parse inside the context, shallow-frozen (it is flat anyway).
var __run = Object.freeze(JSON.parse(__runJson));

globalThis.__host = {
  args: __args,
  run: __run,
  createActor: __createActor,
  ask: __ask,
  worldRead: __worldRead,
  publishArtifact: __publishArtifact,
  declareArtifact: __declareArtifact,
  report: __report,
  log: __log,
  enterPhase: __enterPhase,
  hole: __hole,
};

// -- Inbound response consumption (called by the outer realm with line strings) --
globalThis.__deliver = function (line) {
  var msg = JSON.parse(line);
  if (msg.kind !== "response") return;
  var waiter = __pending.get(msg.id);
  if (!waiter) return;
  __pending.delete(msg.id);
  if (msg.ok) {
    waiter.resolve(msg.value);
    return;
  }
  // Refusals cross as context-native Errors, carrying code/violations/finalText for the script try/catch to handle structurally.
  var e = msg.error || {};
  var err = new Error(e.message || "workflow host error");
  if (e.name) err.name = e.name;
  if (e.code !== undefined) err.code = e.code;
  if (e.violations !== undefined) err.violations = e.violations;
  if (e.finalText !== undefined) err.finalText = e.finalText;
  waiter.reject(err);
};

// Whether the run has sent complete. Stall detection (__checkStalled in deps.streamsBootstrap) reads and writes it too.
var __settled = false;

function __complete(ok, payload) {
  // Idempotent: after stall detection has ended the run with error-complete, the script (in theory) completing again sends no second one.
  if (__settled) return;
  __settled = true;
  if (ok) {
    __emit({ kind: "complete", ok: true, value: payload });
    return;
  }
  var wire;
  if (payload instanceof Error) {
    wire = {
      name: payload.name,
      message: payload.message,
      stack: payload.stack,
      code: payload.code,
      violations: payload.violations,
      finalText: payload.finalText,
    };
  } else {
    wire = { name: "Error", message: String(payload) };
  }
  __emit({ kind: "complete", ok: false, error: wire });
}

// The outer realm calls it to run the script, and wrap-up notifies the outer via __finishExecution (closing stdin). The outer never calls then on the promise
// returned here: the script can rewrite Promise.prototype.then and thereby receive the callback the outer passed in (one more escape path).
// So this function must swallow everything itself and reach __finishExecution unconditionally.
globalThis.__execute = async function (runFn) {
  try {
    try {
      var value = await runFn(globalThis.__host);
      __complete(true, value);
    } catch (e) {
      __complete(false, e);
    }
  } catch (completeError) {
    // __complete throws only when the script broke the cell intrinsics; the run still wraps up, and the parent judges it
    // interrupted from "exited without completing".
  }
  __finishExecution();
};

// -- Runtime prohibitions (belt; compile diagnostics are the suspenders): Date.now / argless new Date() / Math.random --
var __NativeDate = Date;
class __WorkflowDate extends __NativeDate {
  constructor() {
    if (arguments.length === 0) throw new Error("argless new Date() is disabled in workflows");
    super(...arguments);
  }
  static now() {
    throw new Error("Date.now() is disabled in workflows");
  }
  static parse(value) {
    return __NativeDate.parse(value);
  }
  static UTC() {
    return __NativeDate.UTC.apply(__NativeDate, arguments);
  }
}
globalThis.Date = __WorkflowDate;
Math.random = function () {
  throw new Error("Math.random() is disabled in workflows");
};
`;

  // The second clause of the self-containment constraint (see the comment above the function), easier to step on than "do not import": **inner functions must never be named**.
  // Root cause (really stepped on before this test was written): the CLI desktop-agent build uses `minify + keepNames`,
  // and under that combination esbuild rewrites every inner function **whose name it can derive** (variable declarations `const send = ...`, function declarations,
  // object literal properties) into `__name(fn, "send")`, where `__name` is a helper injected at module scope.
  // Once it appears in the `toString()` text, the inlined child-process program hits ReferenceError - **broken only in the minified
  // release product**, with every source test green. Member assignments (`sandbox.__send = ...`) and anonymous functions in argument positions are not rewritten,
  // so only those two forms are used below. Verifying requires running the real packed, minified product.

  const payload = deps.payload;

  // A separate realm: the bare context has only ES intrinsics; inject the two transport functions __send / __finish + the arguments JSON.
  // Absent arguments (inline runs, old journal rows) encode as "{}": `args` being always defined is a script-side invariant,
  // and the sandbox side is where it holds.
  //
  // The cross-realm boundary (execution-engine.md "The vm cell"). Each item below maps to one vm escape verified usable in testing -
  // the moment the script gets any outer-realm function or object, `.constructor.constructor` is the outer Function,
  // and `Function("return process")()` is the host process:
  //   1. The sandbox object must be null-prototype. An outer `{}` would let context-global property lookup land on the outer
  //      Object.prototype, and `globalThis.constructor.constructor` would be the outer Function directly.
  //   2. __send / __finish are taken into the closure by the first BOOTSTRAP statement and the globals deleted; they accept only strings and never coerce
  //      other values (`${symbol}` would throw an outer-realm TypeError here), and the cell-side wrapper swallows every host exception.
  //   3. The three entries (__deliver / __execute / __checkStalled) are taken before the script runs and called bare afterwards: fetched fresh at call time,
  //      the script could swap them out, and `sandbox.__deliver(line)` would also hand the outer sandbox object in as `this`.
  //   4. Never call then on a cell promise: the script can rewrite Promise.prototype.then and receive the outer callback. Wrap-up instead has the
  //      cell call __finish to notify.
  const sandbox = Object.create(null) as {
    __send: (line: unknown) => void;
    __finish: () => void;
    __argsJson: string;
    __runJson: string;
    __deliver: (line: string) => void;
    __execute: (runFn: unknown) => Promise<void>;
    __checkStalled: () => boolean;
  };
  sandbox.__argsJson = JSON.stringify(payload.args ?? {});
  sandbox.__runJson = JSON.stringify(payload.run);
  sandbox.__send = (line) => {
    if (typeof line === "string") deps.stdout.write(line + "\n");
  };
  // At the script execution terminal (complete sent), the cell calls __finish: close stdin, fulfill the childMain return value.
  let settleExecution: (() => void) | undefined;
  const execution = new Promise<void>((resolve) => {
    settleExecution = resolve;
  });
  sandbox.__finish = () => {
    reader.close();
    settleExecution?.();
  };
  deps.vm.createContext(sandbox, { name: "workflow-sandbox" });
  deps.vm.runInContext(BOOTSTRAP, sandbox, { filename: "workflow-bootstrap.js" });
  deps.vm.runInContext(deps.streamsBootstrap, sandbox, { filename: "workflow-streams.js" });
  // Bootstrap done, the script not yet compiled: the three entries taken now are bootstrap own functions (item 3 above).
  const deliver = sandbox.__deliver;
  const execute = sandbox.__execute;
  const checkStalled = sandbox.__checkStalled;

  // Compiles the lowered function body (a context-native async fn; its awaits produce context Promises, and import() without a callback throws).
  let runFn: unknown;
  try {
    runFn = deps.vm.runInContext(`(async (__host) => {\n${payload.lowered}\n})`, sandbox, {
      filename: "workflow-script.js",
    });
  } catch (error) {
    // A lowered-body compile failure: sends error-complete, then terminates directly. Deliberately **not** calling process.exit - the stdout
    // writes to the pipe are async, and an immediate exit would truncate the just-sent complete (the parent would only see "exited without completing",
    // losing the SyntaxError detail). With no reader in the event loop now, the child flushes and exits naturally.
    const err = error as { name?: string; message?: string; stack?: string } | undefined;
    deps.stdout.write(
      `${JSON.stringify({
        kind: "complete",
        ok: false,
        error: {
          name: err?.name ?? "SyntaxError",
          message: err?.message ?? String(error),
          stack: err?.stack,
        },
      })}\n`,
    );
    return Promise.resolve();
  }

  // stdin keeps the event loop alive; each line is fed to the context deliver.
  const reader = deps.createInterface({ input: deps.stdin });
  // Stall detection (execution-engine.md "The vm cell"): after each response delivery, and after the script starts,
  // ask the cell once on **setImmediate** "anything left to do". setImmediate queues after all of this turn’s microtasks
  // - every continuation a response can trigger has already run - and the cell has no timers or I/O, so
  // "no in-flight requests and not finished" holding at this moment holds forever. On a hit the cell has already sent error-complete; here we only
  // close the reader (execute never reaches __finish, so the wrap-up has to happen on this path). setImmediate is a Node global,
  // and both startup paths (entry-file self-start / SEA subcommand) run in Node, satisfying this function’s self-containment constraint.
  // Warning: two places inline setImmediate directly instead of extracting `const scheduleStallCheck = ...`: an inner function
  // whose name can be derived gets wrapped in the module-scope __name helper by minify + keepNames (see the comment above the function);
  // tests/child-source-bundled.test.ts caught this one.
  reader.on("line", (line: string) => {
    if (!line.trim()) return;
    deliver(line);
    setImmediate(() => {
      if (checkStalled()) reader.close();
    });
  });

  // Run the script; the returned cell promise is deliberately dropped (see item 4 above), the wrap-up goes through __finish. The process exits
  // naturally with the idle event loop (the parent also kills it after receiving complete).
  void execute(runFn);
  setImmediate(() => {
    if (checkStalled()) reader.close();
  });
  return execution;
}

/** Every character outside the safe runId set in the entry filename is replaced with `_` (the filename and the header comment share the same sanitization).*/
function safeRunId(runId: string): string {
  return runId.replace(/[^A-Za-z0-9._-]/g, "_");
}

/**
 * Render the sandbox entry file: a self-contained ESM the harness writes to disk and then starts with `node <entry>`.
 *
 * Contents: the payload as a JSON literal (`JSON.stringify` output is a legal JS expression), the `toString()`-
 * inlined {@link childMain}, the exported `start(deps)`, and two pieces of top-level logic:
 *   - Heap-limit best-effort: the default path takes the real flag `--max-old-space-size`; the SEA self re-exec cannot pass
 *     flags, so only when it is absent from `execArgv` do we `v8.setFlagsFromString` (effect not guaranteed, same as the atomic-command side);
 *   - Self-start test: when `realpath(argv[1])` is the same path as this file (`node <entry>`), self-start with the process’s own
 *     vm/readline/stdio; when `import()`ed by the SEA subcommand the test is false and the subcommand calls `start`.
 *     Compare realpath, not the raw path: the macOS tmpdir goes through the `/var -> /private/var` symlink,
 *     `import.meta.url` is the resolved real path, and a raw comparison would leave the child silently unstarted.
 *
 * The only interpolations are childMain’s source text and the payload JSON. childMain carrying its own template literals is no problem - the interpolation is
 * **runtime string concatenation**, and the spliced text is never parsed again; the real risk is on childMain’s self-containment constraint
 * side (see its comment). The generated top-level code deliberately avoids template literals so it cannot clash with the outer `${}`.
 */
export function renderChildEntry(payload: ChildPayload, meta: { runId: string }): string {
  const runId = safeRunId(meta.runId);
  return `// forge dynamic workflow run ${runId}
// Generated by @spark/dynamic-workflow-runtime before every launch; safe to delete once the run has settled.
import { realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import vm from "node:vm";

export const payload = ${JSON.stringify(payload)};

// The cell second-stage bootstrap script (channel / future / stall detection), embedded as a literal just like the payload.
export const streamsBootstrap = ${JSON.stringify(CELL_STREAMS_BOOTSTRAP)};

const main = ${childMain.toString()};

export const start = (deps) => main({ ...deps, payload, streamsBootstrap });

if (
  typeof payload.maxOldSpaceSizeMb === "number" &&
  Number.isFinite(payload.maxOldSpaceSizeMb) &&
  payload.maxOldSpaceSizeMb > 0 &&
  !process.execArgv.some((arg) => arg.startsWith("--max-old-space-size"))
) {
  try {
    setFlagsFromString("--max-old-space-size=" + Math.trunc(payload.maxOldSpaceSizeMb));
  } catch {
    // best-effort: V8 may ignore flags already consumed at startup, and a failure must not affect the run.
  }
}

let isProcessEntry = false;
try {
  isProcessEntry =
    process.argv[1] !== undefined &&
    realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
} catch {
  isProcessEntry = false;
}
if (isProcessEntry) {
  void start({ vm, createInterface, stdin: process.stdin, stdout: process.stdout });
}
`;
}
