/**
 * The parent-process harness (the host side of Boundary A + sandbox process orchestration).
 *
 * Duty: run one workflow script (or an already-lowered function body) inside a controlled child process, bridge
 * the child process `__host.*` calls over NDJSON to one {@link WorkflowEngine} instance, and finally return the engine {@link RunSettlement}.
 * This package depends **only** on `@spark/dynamic-workflow` and node built-ins - proof the whole pipeline runs app-free -
 * and never imports `@spark/core`/`@spark/contracts`/`@spark/bootstrap`/`@spark/adapters`.
 *
 * Timeline (happy path):
 *
 *   parent                         child(vm)
 *     |  write <cwd>/.spark/workflow-runs/<runId>.mjs (payload: lowered+args inlined)
 *     │  spawn(node <entry>)
 *     │──────────────────────────▶│  build __host in context
 *     |<-- create-actor(local#1) --|  createActor returns local#1 synchronously
 *     │  map local#1 → ActorId     │
 *     │◀── request ask(local#1) ───│  await __host.ask(...)
 *     │  engine.ask → driver.startAsk … settle
 *     │── response(value) ────────▶│  resolve
 *     |<------ complete(ok,value) --|  the script returns
 *     │  engine.complete(value) → settled=completed
 *
 * Failure/cancel: the run verdict belongs to the engine. Terminal failures (script throw error-complete, child process crash/non-zero exit,
 * wall-clock timeout, child line JSON parse failure) all call `engine.fail(error)` (settle failed + journal failure_json);
 * the abort signal is the only "true cancel", calling `engine.stop(initiator)` (settle stopped; `signal.reason` of
 * `"model"` means the main agent TaskStop, `"interrupted"` means the host App stopping its own runs at close, anything else counts as the user). The engine own run-level failures
 * (reportCap/inputHash/unknownActor) likewise surface through engine.settled. The harness-side first-wins
 * finalize only handles child-process cleanup (clear timer, close stdin, kill child), never minting its own settlement.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { createInterface, type Interface } from "node:readline";
import {
  lowerWorkflowScript,
  WorkflowEngine,
  WorkflowError,
  type ActorId,
  type AskSpec,
  type Caps,
  type ImportedRunCache,
  type RunSettlement,
  type ValidateFn,
  type WorkflowDriver,
  type WorkflowReportSink,
} from "@spark/dynamic-workflow";
import { type ChildMessage, type ChildPayload, type ResponseMessage } from "./protocol.js";
import { renderChildEntry } from "./child-source.js";
import { writeChildEntryFile, type HarnessWarning } from "./child-entry-file.js";

/** The driver factory: the harness builds the sink first (the engine upward-reporting face), hands it to the factory for the driver, then builds the engine on that driver. */
export type DriverFactory = (sink: WorkflowReportSink) => WorkflowDriver;

/**
 * The run **live control face**: once the engine is constructed, the harness hands this incarnation of the engine to it, so the side holding the handle
 * (the run service) can reach the living engine. Two commands - retuning this run concurrency ceiling in place
 * (docs/dynamic-workflow/concurrency.md "Two bounds on a run") and filling one hole -
 * （docs/execution-engine.md「Holes」）。
 *
 * plus two read-only faces `openHoles` / `filledHoles`: a run snapshot `holes[].state === "waiting"` must be projected from the engine
 * parking table (docs/execution-engine.md "The run snapshot" - after a process death no promise is waiting, and reading
 * events alone would report an unasked hole as waiting), and this binding is the run service only seam to the living engine.
 *
 * Narrowed to a `Pick<...>` rather than the whole engine: the control face is a **command** channel, not a back door for the
 * host to drive the run lifecycle around the harness (settlement still goes only through the complete/stop/fail three).
 *
 * Same rule as `signal`: the harness only wires - no interpreting, no validating, no backstopping; the command liveness judgment and no-op semantics
 * live entirely in the engine (`setMaxConcurrency` returning false means nothing happened this time).
 */
export interface RunControlBinding {
  bind(
    engine: Pick<WorkflowEngine, "setMaxConcurrency" | "fillHole" | "openHoles" | "filledHoles">,
  ): void;
}

/**
 * The input of {@link runWorkflowScript}. The execution body comes from `scriptText` or `lowered` (the latter wins);
 * giving both is exactly the "compile once" shape - the caller compiled `lowered` itself and hands the author-written
 * `scriptText` down for persistence.
 *
 * **The harness never validates the pair for consistency**: it cannot (judging whether `lowered` truly derives from `scriptText`
 * means running the compile again - the very compile "compile once" exists to skip). Hand in a mismatched
 * pair and the persisted `script_text` disagrees with the code actually executed, and the resume comparison baseline skews with it -
 * that consistency belongs to the caller.
 */
export interface RunWorkflowOptions {
  /**
   * The author-written workflow script source, two uses:
   * 1. when `lowered` is absent, the harness lowers it for the execution body;
   * 2. **always** persisted as run metadata to `dwf_run.script_text` (the resume comparison baseline is the author source,
   *    not the lowered function body).
   */
  scriptText?: string;
  /**
   * An already-lowered async function body (the only free identifier is `__host`). Bypasses the compiler and feeds the sandbox directly -
   * security tests feed it handwritten lowered bodies (the vm contract itself being the tested object), and the compile-once path uses it
   * to hand over its own compile product. When given, it wins over `scriptText` as the execution body.
   */
  lowered?: string;
  runId?: string;
  /** The driver factory (see {@link DriverFactory}). The driver carries its own journal and emit. */
  makeDriver: DriverFactory;
  caps: Caps;
  /** The static spec of each ask site. **Must cover every ask site in the script** - the engine hard-fails an absence as a wiring error. */
  askSpecs: ReadonlyMap<string, AskSpec>;
  /**
   * Site -> lexical birth phase name (`collectSitePhases`); passed verbatim to `EngineConfig.sitePhases`.
   * Absent means an empty table: the engine falls back to the dynamic current phase for every site (old compile products, snippets, directly-fed lowered bodies).
   */
  sitePhases?: ReadonlyMap<string, string>;
  /** The injected schema validator (the engine imports no schema implementation). */
  validate: ValidateFn;
  /** The external cancel signal: aborts in-flight asks and kills the child process; the run settles cancelled. */
  signal?: AbortSignal;
  /**
   * The binding port of the live control face (see {@link RunControlBinding}). Handed in through the same seam as `signal`:
   * that one is the "stop this run" channel, this one the "change one setting of this run" channel. Absent means this launch
   * has no control face (integration tests, snippet execution).
   */
  control?: RunControlBinding;
  /** The wall-clock timeout (ms): kills the child process at the deadline; the run settles failed. Unbounded by default. */
  timeoutMs?: number;
  /** The child-process heap ceiling (MB), mapped to `--max-old-space-size`. Default 256. */
  maxOldSpaceSizeMb?: number;
  /**
   * The alternative spawn strategy for the child process: when given, spawn `process.execPath [...argsPrefix, <entry path>]`,
   * **with no Node CLI flags at all**.
   *
   * Reason to exist: the SEA single-file binary does not interpret Node CLI flags, and the default path `--max-old-space-size` would land
   * as an ordinary token into the CLI strict parseArgs and always fail out (every workflow run fails under SEA). Under SEA
   * bootstrap passes the hidden subcommand name as argsPrefix, and the child process re-execs this binary and, before parseArgs,
   * `import()`s the entry file and calls its `start`.
   *
   * The cost: the heap ceiling can only be set best-effort by the entry file itself via `v8.setFlagsFromString`.
   */
  childSpawn?: { argsPrefix: readonly string[] };
  /**
   * The reporting port for non-fatal conditions (only one today: the entry file could not be written into the project `.spark/` and fell back to the OS temp dir).
   * The harness is app-free and has no logger; bootstrap wires it to its own warn log.
   */
  onWarning?: (warning: HarnessWarning) => void;
  /** The child-process working directory, default process.cwd(); also persisted as run metadata to dwf_run.cwd. */
  cwd?: string;
  /**
   * Run metadata, handed **verbatim** to `EngineConfig` (createRun persists to dwf_run). All optional, the harness
   * neither processes nor infers: `scriptHash` is **computed by the caller**. If the harness hashed "the text it saw", the
   * lowered path would persist the hash of the lowered function body - and resume validation would get a silently wrong
   * comparison target. The script source goes through `scriptText` above.
   */
  scriptHash?: string;
  parentSessionId?: string;
  /** The run display name (the label source of the host enumeration face). Same path as `scriptText`, the harness only hands over. */
  name?: string;
  /**
   * The actual arguments of this run (a saved workflow declarative parameters, validated by the caller with defaults backfilled).
   *
   * **Two destinations**, unlike the rest of the metadata: both persisted with `EngineConfig` to `dwf_run.args_json`
   * (resume reads them back from there for replay), and injected into the spawn payload to become the frozen `args` global of the sandbox. The harness
   * neither validates nor processes - declaration and validation both live at the caller (the tool side). Absent means `{}`.
   */
  args?: Record<string, unknown>;
  /** The id of the CreateWorkflow tool call that launched the run (the join/notification anchor after restart); passed verbatim to EngineConfig. */
  toolCallId?: string;
  /**
   * The pair of amend-resume inputs, same rule as the rest of the metadata: **passed verbatim to EngineConfig**,
   * never read, processed or inferred by the harness. `resumedFrom` is the lineage pointer persisted to `dwf_run.resumed_from`,
   * and also enters the spawn payload as the script-visible `run.resumedFrom` (at resume the caller should pass the journal value;
   * when the engine hits an existing row it does not persist again, so passing it is harmless); `importedCache` is the pure data cache table injected into the engine.
   *
   * The same split of labor as the `scriptText`/`lowered` pair: **their consistency belongs to the caller**. The harness has no way to judge
   * whether this table was really built from that predecessor run (that would require reading the journal itself, and this package does not even know storage).
   * Hand in a mismatched table and you get a run treating other answers as its own cache. Building and gating both live in the run
   * service (bootstrap dynamic-workflow-import.ts).
   */
  resumedFrom?: string;
  /**
   * The anchor of the turn that launched the run; passed verbatim to EngineConfig.
   * `subagentModel` rides with the anchor and the phase table: the canonical picker string of this run subagents
   * (`providerId/modelId[$reasoningLevel]`), likewise never read, parsed or processed by the harness - it lives
   * zero-SQL in the `run-launched` event, and resolution and priority both live host-side (bootstrap workflow-actor-model.ts).
   * `phaseAlongside` aligns with `phaseNames` by position (indexes point at the same table), same ride, same rule.
   */
  launch?: {
    inputId: string;
    phaseNames?: string[];
    subagentModel?: string;
    /** Script-named models -> canonical strings (docs/dynamic-workflow/launch.md "Models the script names"), same ride, same rule. */
    modelBindings?: Record<string, string>;
    phaseAlongside?: number[][];
    /** The indexes of the unfilled holes inside `phaseNames` (docs/execution-engine.md "Holes"), same ride, same rule. */
    holes?: number[];
  };
  importedCache?: ImportedRunCache;
  /**
   * The usage baseline at run creation (the predecessor run `spentTokens`); same rule as the rest of the metadata: **passed verbatim to
   * EngineConfig**, never read or processed by the harness. Reading the predecessor rows happens in the run service.
   */
  inheritedTokens?: number;
}

const DEFAULT_MAX_OLD_SPACE_MB = 256;
const STDERR_LIMIT = 64 * 1024;

/**
 * Runs one workflow script to settlement. Returns the engine {@link RunSettlement}.
 * Failure is a first-class citizen, in two kinds: a script throw is the script fault,
 * normalized to `{status:"errored", error}`; a child process failing to start / crashing / wall-clock timeout / protocol corruption is a host-side fault,
 * likely fixed by a rerun, normalized to `{status:"stopped", reason:"interrupted", error}` (resumable).
 * Neither is ever silently swallowed.
 */
export async function runWorkflowScript(options: RunWorkflowOptions): Promise<RunSettlement> {
  const lowered = resolveLowered(options);
  const runId = options.runId ?? "run";

  // Late-bound sink: the engine is constructed after the driver, but the driver needs the sink for reporting - a forwarding proxy breaks the circular dependency.
  let engine!: WorkflowEngine;
  const sink: WorkflowReportSink = {
    askSubmitAttempted: (instance, payload) => engine.askSubmitAttempted(instance, payload),
    askTurnEnded: (instance, finalText) => engine.askTurnEnded(instance, finalText),
    askProgress: (instance, progress) => engine.askProgress(instance, progress),
    askStats: (instance, stats) => engine.askStats(instance, stats),
    askFailed: (instance, error) => engine.askFailed(instance, error),
    // A deterministic model-side error -> the whole run stops, likewise only forwarded.
    stopRun: (error) => engine.stopRun(error),
    // The three pure observations of adaptive concurrency and the run-level stall observation, likewise only forwarded.
    askWaiting: (instance, info) => engine.askWaiting(instance, info),
    askExecuting: (instance) => engine.askExecuting(instance),
    // The one observation that makes the engine decide (closing the import cache), likewise only forwarded.
    askMutating: (instance) => engine.askMutating(instance),
    concurrencyChanged: (change) => engine.concurrencyChanged(change),
    runStalled: (info) => engine.runStalled(info),
  };
  const driver = options.makeDriver(sink);
  engine = new WorkflowEngine({
    runId,
    driver,
    caps: options.caps,
    askSpecs: options.askSpecs,
    validate: options.validate,
    ...(options.sitePhases === undefined ? {} : { sitePhases: options.sitePhases }),
    // Metadata handed over verbatim, absent stays absent (never persisted as an undefined key). cwd and the child-process actual
    // value, so the process.cwd() fallback is recorded here too - the persisted cwd is the directory the run really ran in.
    ...(options.scriptText === undefined ? {} : { scriptText: options.scriptText }),
    ...(options.name === undefined ? {} : { name: options.name }),
    ...(options.args === undefined ? {} : { args: options.args }),
    ...(options.scriptHash === undefined ? {} : { scriptHash: options.scriptHash }),
    ...(options.parentSessionId === undefined ? {} : { parentSessionId: options.parentSessionId }),
    ...(options.toolCallId === undefined ? {} : { toolCallId: options.toolCallId }),
    ...(options.resumedFrom === undefined ? {} : { resumedFrom: options.resumedFrom }),
    ...(options.launch === undefined ? {} : { launch: options.launch }),
    ...(options.importedCache === undefined ? {} : { importedCache: options.importedCache }),
    ...(options.inheritedTokens === undefined ? {} : { inheritedTokens: options.inheritedTokens }),
    cwd: options.cwd ?? process.cwd(),
  });
  // The control face binds as soon as it is constructed: the run is settable from its first event, and **need not** wait for the child process - the spawn
  // failure path below also settles through the engine, and the handle stays safe after that (the command own settled judgment closes it out).
  options.control?.bind(engine);

  const maxOldSpaceSizeMb = options.maxOldSpaceSizeMb ?? DEFAULT_MAX_OLD_SPACE_MB;
  const cwd = options.cwd ?? process.cwd();
  const payload: ChildPayload = {
    lowered,
    // The arguments are bounded once at launch only (constant for the run lifetime).
    ...(options.args === undefined ? {} : { args: options.args }),
    // The run identity rides with the arguments. The predecessor id is the persisted lineage pointer itself (the caller reads it back from the journal at resume
    // and hands it in), so the script reads the same value across the run-creation and resume incarnations.
    run: {
      id: runId,
      ...(options.resumedFrom === undefined ? {} : { resumedFrom: options.resumedFrom }),
    },
    // The heap ceiling enters the entry file with the payload, serving only the argsPrefix path: that path has no Node flags to carry it,
    // so the entry file sets it best-effort itself. The default path works through the real flag, and the entry file skips when it sees the flag.
    maxOldSpaceSizeMb,
  };

  // The payload never travels the command line: the Windows command-line ceiling is 32,767 chars, and a whole lowered script over about 18 KB
  // is a `spawn ENAMETOOLONG`. Written as an entry file,
  // argv holds only one path, its length independent of the script size.
  let child: ChildProcess;
  try {
    const entry = writeChildEntryFile({
      cwd,
      runId,
      source: renderChildEntry(payload, { runId }),
      ...(options.onWarning === undefined ? {} : { onWarning: options.onWarning }),
    });
    child = spawn(
      process.execPath,
      options.childSpawn === undefined
        ? [`--max-old-space-size=${maxOldSpaceSizeMb}`, entry.path]
        : [...options.childSpawn.argsPrefix, entry.path],
      {
        cwd,
        stdio: ["pipe", "pipe", "pipe"],
        // The desktop agent runs under the Electron Helper (process.execPath points at the Helper), and the CLI
        // sanitizes ELECTRON_RUN_AS_NODE out of its own env at startup. Without passing it explicitly, the child process boots as a full
        // Electron/Chromium app and sticks at GPU initialization - silent forever, never exiting, the run stuck at run-started.
        // Under a pure-Node execPath the variable is inert, no side effects (same handling as official-plugin-runtime.ts).
        // Both spawn strategies must carry it: the desktop packaged build can take the argsPrefix path too.
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      },
    );
  } catch (cause) {
    // Node turns only EACCES/EAGAIN/EMFILE/ENFILE/ENOENT into an error
    // event; every other spawn failure (ENAMETOOLONG, E2BIG, etc.) **throws synchronously**. By then the engine is constructed and the journal row persisted as
    // running; letting the exception escape would bypass engine settlement - the registry records terminal while the journal row stays
    // running forever, and a later resume_from is refused as "has not settled yet". An unwritable entry file (both directories
    // failing) is the same. Uniformly settle through the engine as stopped(interrupted): a host-side fault, resumable.
    const message = cause instanceof Error ? cause.message : String(cause);
    engine.stop(
      "interrupted",
      new WorkflowError("Interrupted", `Could not start the workflow sandbox process: ${message}`, {
        cause,
      }),
    );
    return engine.settled;
  }

  return bridge({ child, engine, runId, signal: options.signal, timeoutMs: options.timeoutMs });
}

/** Resolves the lowered body: `lowered` first, otherwise lower `scriptText` (a dirty script throws, no child process started). */
function resolveLowered(options: RunWorkflowOptions): string {
  if (options.lowered !== undefined) return options.lowered;
  if (options.scriptText === undefined) {
    throw new Error("runWorkflowScript: pass either scriptText or lowered");
  }
  const result = lowerWorkflowScript(options.scriptText);
  if (!result.ok || result.lowered === undefined) {
    const detail = result.diagnostics.map((d) => `${d.line}:${d.column} ${d.message}`).join("; ");
    throw new Error(
      `runWorkflowScript: the script failed compilation/analysis and is not run degraded: ${detail}`,
    );
  }
  return result.lowered.code;
}

interface BridgeDeps {
  child: ChildProcess;
  engine: WorkflowEngine;
  /** Used only for the error text in abort normalization (the "interrupted" branch names which run was closed). */
  runId: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/**
 * NDJSON bridging + lifecycle convergence. single-writer finalize: whether reached from engine settlement, child exit, timeout or
 * abort, the first arrival wins, then kills the child process and fulfills the result.
 */
function bridge(deps: BridgeDeps): Promise<RunSettlement> {
  const { child, engine, runId, signal, timeoutMs } = deps;

  // The local#N (child-local handle) -> engine ActorId mapping; stdio FIFO + synchronous create-actor handling guarantee
  // the mapping is ready before any ask referencing that handle arrives.
  const actorMap = new Map<string, ActorId>();
  let stderr = "";
  let finalized = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reader: Interface | undefined;

  return new Promise<RunSettlement>((resolve) => {
    const finalize = (settlement: RunSettlement): void => {
      if (finalized) return;
      finalized = true;
      if (timer !== undefined) clearTimeout(timer);
      if (signal !== undefined) signal.removeEventListener("abort", onAbort);
      reader?.close();
      if (child.exitCode === null && child.signalCode === null) child.kill();
      resolve(settlement);
    };

    // Terminal failures (script throw / child crash / timeout / protocol corruption) are all run failures: handed to the engine public fail(),
    // which settles first-wins, cancels in-flight asks driver-side, and journals failed + failure_json - the run verdict belongs
    // to the engine, and journal and caller never fork. Child-process cleanup is finalize (via engine.settled).
    const failRun = (error: WorkflowError): void => {
      if (finalized) return;
      engine.fail(error);
    };
    // A host-side fault (sandbox crash / timeout / protocol corruption): stopped(interrupted), resumable.
    const interruptRun = (message: string, cause?: unknown): void => {
      if (finalized) return;
      engine.stop(
        "interrupted",
        new WorkflowError("Interrupted", message, cause === undefined ? undefined : { cause }),
      );
    };

    // abort is the only "true cancel": goes through engine.stop(initiator), settling stopped. initiator arrives via
    // `AbortController.abort(reason)`: the literal "model", the amend path
    // `{ superseded: newRunId }` (the successor id persisted in the same write as the reason), the literal "interrupted" (the host App
    // closing, see below), and everything else "user".
    function onAbort(): void {
      if (finalized) return;
      const reason: unknown = signal?.reason;
      const supersededBy = readSupersededBy(reason);
      if (supersededBy !== undefined) {
        engine.stop("superseded", undefined, supersededBy);
        return;
      }
      // The host actively stopping its own run (the run service close()). It is not a user cancel: persisted with the Interrupted failure code, same family as timeout /
      // sandbox crash - stopped(interrupted) is resumable, while stopped(user) reads on the UI as
      // "the user pressed stop". The error text names the run and the cause, and the detail page explains the row from it at next activation.
      if (reason === "interrupted") {
        engine.stop(
          "interrupted",
          new WorkflowError(
            "Interrupted",
            `dynamic workflow run ${runId} was interrupted: the owning session closed before the run settled`,
          ),
        );
        return;
      }
      engine.stop(reason === "model" ? "model" : "user");
    }

    // Every settlement (complete / fail / stop / an engine-internal cap failure) surfaces to finalize via engine.settled.
    void engine.settled.then(finalize);

    if (signal !== undefined) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        interruptRun(
          `The workflow sandbox process exceeded its wall-clock timeout of ${timeoutMs}ms`,
        );
      }, timeoutMs);
      timer.unref?.();
    }

    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = trimTail(stderr + chunk.toString("utf8"), STDERR_LIMIT);
    });
    // Responses may still be pending after the child exits: an error listener on stdin keeps EPIPE from surfacing as an uncaught exception.
    child.stdin?.on("error", () => undefined);

    reader = createInterface({ input: child.stdout! });
    reader.on("line", (line) => {
      if (line.trim().length === 0) return;
      let message: ChildMessage;
      try {
        message = JSON.parse(line) as ChildMessage;
      } catch (cause) {
        // A corrupted child line JSON: exposed, never swallowed.
        interruptRun(
          `The workflow sandbox process emitted a line that is not valid NDJSON: ${line}`,
          cause,
        );
        return;
      }
      handleChildMessage(message, { engine, actorMap, child, failRun });
    });

    child.on("error", (error) => {
      interruptRun(`Could not start the workflow sandbox process: ${error.message}`, error);
    });

    child.on("close", (code, sig) => {
      if (finalized) return;
      // The child exited but the engine never settled: crashed or killed without a complete. Attributed by stderr.
      const reason =
        stderr.trim().length > 0
          ? stderr.trim()
          : `The workflow sandbox process exited (code=${code}, signal=${sig}) before completing`;
      interruptRun(reason);
    });
  });
}

interface MessageDeps {
  engine: WorkflowEngine;
  actorMap: Map<string, ActorId>;
  child: ChildProcess;
  failRun: (error: WorkflowError) => void;
}

/** Dispatches one child->parent message. ask/world-read bridge asynchronously to the engine and answer a response (carrying the latest budget). */
function handleChildMessage(message: ChildMessage, deps: MessageDeps): void {
  const { engine, actorMap, child, failRun } = deps;

  switch (message.kind) {
    case "create-actor": {
      // Synchronous handling: the mapping is built before any ask referencing the handle (the stdio FIFO premise). createActor is purely synchronous,
      // and throws synchronously when the run is already settled - there is no response channel then, so it is caught and classed as run failure (mostly a harmless wrap-up race).
      try {
        const actorId = engine.createActor(
          message.siteId,
          message.name,
          message.persona as string | undefined,
        );
        actorMap.set(message.localId, actorId);
      } catch (cause) {
        failRun(
          cause instanceof WorkflowError
            ? cause
            : new WorkflowError("DriverError", `createActor failed at site ${message.siteId}`, {
                cause,
              }),
        );
      }
      return;
    }
    case "event":
      // Synchronous dispatch, same as log: the FIFO order of the event channel is load-bearing for both report and declare-artifact
      // (the parent journals what arrived, and a tagged report must persist later than its declaration),
      // and going async would decouple arrival order from journal order.
      if (message.type === "report") {
        engine.report(message.siteId, message.item, message.artifactId);
      } else if (message.type === "declare-artifact") {
        engine.declareArtifact(message.siteId, message.op, message.args);
      } else if (message.type === "phase-entered") {
        engine.enterPhase(message.name);
      } else {
        engine.log(message.message);
      }
      return;
    case "complete":
      if (message.ok) {
        engine.complete(message.value);
      } else {
        // A script throw: run failure (error detail from the sandbox).
        const err = message.error;
        failRun(
          new WorkflowError("DriverError", err?.message ?? "The workflow script threw an error", {
            cause: err?.stack ?? err?.name,
          }),
        );
      }
      return;
    case "request":
      handleRequest(message, { engine, actorMap, child, failRun });
      return;
    default: {
      const _exhaustive: never = message;
      void _exhaustive;
    }
  }
}

/** Bridges one answerable host call (ask / world-read / publish-artifact / hole) to the engine, answering a response after settle. */
function handleRequest(
  message: Extract<ChildMessage, { kind: "request" }>,
  deps: MessageDeps,
): void {
  const { engine, actorMap, child } = deps;

  const respond = (ok: boolean, value: unknown, error?: WorkflowError): void => {
    const response: ResponseMessage = {
      kind: "response",
      id: message.id,
      ok,
      ...(ok ? { value } : { error: toWireError(error) }),
    };
    // The child may already have exited (cancel/failure wrap-up): write only when writable; I/O races like EPIPE are swallowed at this boundary (the run is already settling).
    const stdin = child.stdin;
    if (stdin === null || !stdin.writable) return;
    stdin.write(`${JSON.stringify(response)}\n`, () => undefined);
  };

  let promise: Promise<unknown>;
  if (message.type === "ask") {
    const actorId = actorMap.get(message.actor ?? "");
    if (actorId === undefined) {
      // A missing mapping (should never happen: FIFO guarantees it) - normalized to an UnknownActor structured refusal, never silent.
      respond(
        false,
        undefined,
        new WorkflowError("UnknownActor", `Unknown subagent handle: ${message.actor}`),
      );
      return;
    }
    promise = engine.ask(message.siteId, actorId, message.instructions ?? "");
  } else if (message.type === "publish-artifact") {
    const op = message.artifactOp;
    if (op === undefined) {
      // A missing op is a wiring error (lowering always fills it). **Never invent a default**: a markdown publish treated as a file
      // would surface its error far from the fault. Normalized to a structured refusal the script can see.
      respond(
        false,
        undefined,
        new WorkflowError(
          "DriverError",
          `publish-artifact request is missing artifactOp (site ${message.siteId})`,
        ),
      );
      return;
    }
    promise = engine.publishArtifact(message.siteId, op, message.args ?? []);
  } else if (message.type === "hole") {
    // A hole: the engine parks the promise under the site, and only after the main agent lets it through via the control face fillHole is there `{code}` to answer;
    // before that it is one in-flight request (docs/execution-engine.md "The vm cell").
    promise = engine.hole(message.siteId, message.name ?? "", message.prompt);
  } else {
    // op/args handed to the engine verbatim: this layer neither reads op nor validates arity (that is driver work). Missing args normalize to an empty array,
    // letting the driver argument validation refuse loudly instead of a quietly invented default here.
    promise = engine.worldRead(message.siteId, message.op ?? "read", message.args ?? []);
  }

  promise.then(
    (value) => respond(true, value),
    (cause: unknown) => {
      const error =
        cause instanceof WorkflowError
          ? cause
          : new WorkflowError(
              "DriverError",
              cause instanceof Error ? cause.message : String(cause),
              { cause },
            );
      respond(false, undefined, error);
    },
  );
}

/** WorkflowError -> the wire shape (keeps code/violations/finalText, for the sandbox script try/catch to handle structurally). */
function toWireError(error: WorkflowError | undefined): ResponseMessage["error"] {
  if (error === undefined) return { name: "Error", message: "unknown error" };
  const wire: NonNullable<ResponseMessage["error"]> = {
    name: error.name,
    message: error.message,
    code: error.code,
  };
  if (error.violations !== undefined) wire.violations = error.violations;
  if (error.finalText !== undefined) wire.finalText = error.finalText;
  return wire;
}

/** Keeps the content within the last limit bytes of the string (stderr truncation). */
function trimTail(value: string, limit: number): string {
  if (Buffer.byteLength(value, "utf8") <= limit) return value;
  return value.slice(-limit);
}

/** Extracts the successor id when the abort reason is `{ superseded: <runId> }`; every other shape returns undefined. */
function readSupersededBy(reason: unknown): string | undefined {
  if (typeof reason !== "object" || reason === null) return undefined;
  const value = (reason as { superseded?: unknown }).superseded;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
