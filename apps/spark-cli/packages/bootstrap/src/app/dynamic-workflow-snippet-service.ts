// ============================================================
// Dynamic Workflow Snippet Service (the production implementation of DynamicWorkflowSnippetPort)
// ============================================================
// The execution side of EvalWorkflowSnippet: against the scratch facade,
// compile once -> the same lowering / sandbox / world-read execution face -> an in-memory journal -> synchronous settlement.
//
// Three invariants:
//   1. **The same execution face**. Compilation goes through createWorkflowProgram (the scratch facade is injected under the same
//      FACADE_FILE_NAME - facade identity is judged by the declared file name, and renaming it would silently empty the site collection);
//      world reads go through the production executeWorldRead (real filesystem / real git, production caps). A snippet
//      exists for fidelity; any "close enough" second implementation is exactly what it exists to eliminate.
//   2. **Fully transient**. InMemoryJournalStore, a random runId, no dwf_* rows, no background-task tracker.
//      Vanishing on process exit is the contract, not a flaw.
//   3. **asks are excluded at compile time**. The scratch facade has no agent(), so the driver ask family
//      is unreachable; their throwing DriverError is only defense in depth - reaching them at runtime is a wiring bug, failed loudly.

import { randomUUID } from "node:crypto";
import type {
  DynamicWorkflowSnippetEvalOptions,
  DynamicWorkflowSnippetEvalRequest,
  DynamicWorkflowSnippetEvalResult,
  DynamicWorkflowSnippetPort,
  ExecutionPort,
  FileSystemPort,
  Logger,
} from "@spark/contracts";
import {
  buildAskSpecs,
  collectDiagnostics,
  collectSites,
  collectWorldRunCommands,
  createWorkflowProgram,
  InMemoryJournalStore,
  lowerWorkflow,
  SNIPPET_FACADE_DTS,
  validate,
  WorkflowError,
  type Caps,
  type JsonSchema,
  type RunEvent,
  type ValidateFn,
  type WorkflowDriver,
} from "@spark/dynamic-workflow";
import { runWorkflowScript } from "@spark/dynamic-workflow-runtime";
import { dynamicWorkflowChildSpawn } from "./dynamic-workflow-run-launch.js";
import { resolveWorkflowDefaultConcurrency } from "./workflow-default-concurrency.js";
import { executeWorldRead, type WorldReadDeps } from "./workflow-world-read.js";

/** The logs bound (the contract constant is in eval-workflow-snippet.ts of @spark/contracts; kept here to avoid a reverse dependency on the tool layer). */
const MAX_LOGS = 100;
const MAX_LOG_CHARS = 2_048;
/** The serialization cap of the top-level return value. The harness does not measure artifact size (RunSettlement is handed out as-is); this bound lives here. */
const MAX_ARTIFACT_BYTES = 256 * 1024;

const validateFn: ValidateFn = (schema, value) => validate(schema as JsonSchema, value);

interface DynamicWorkflowSnippetServiceDeps {
  /** The filesystem port files.glob / files.read / files.grep land on. */
  fileSystemPort: FileSystemPort;
  /** The subprocess-execution port the git.* world-read lands on. */
  executionPort: ExecutionPort;
  logger?: Logger;
  /** Inject the concurrency probe for tests to pin (the floor must be 1: parallelism-2 == 0 on a dual-core machine). */
  availableParallelism?: () => number;
}

/** Build the snippet service. Returns an implementation of {@link DynamicWorkflowSnippetPort}. */
export function createDynamicWorkflowSnippetService(
  deps: DynamicWorkflowSnippetServiceDeps,
): DynamicWorkflowSnippetPort {
  const caps = (): Caps => {
    return {
      // The concurrency ceiling shares one implementation with the run service / governor (decision 30). A snippet has no ask and does not touch the governor.
      maxConcurrency: resolveWorkflowDefaultConcurrency(deps.availableParallelism),
    };
  };

  return {
    async evalSnippet(
      request: DynamicWorkflowSnippetEvalRequest,
      options?: DynamicWorkflowSnippetEvalOptions,
    ): Promise<DynamicWorkflowSnippetEvalResult> {
      // Compile once: one ts.Program feeds diagnostics, the site table, and lowering (the
      // snippet version of run-service invariant 2). Diagnostics carry the TS1184 / index-access rewrite - the self-repair-loop readability shares a source with CreateWorkflow.
      const workflow = createWorkflowProgram(request.code, { facadeDts: SNIPPET_FACADE_DTS });
      const diagnostics = collectDiagnostics(workflow.program);
      if (diagnostics.length > 0) {
        return { kind: "diagnostics", diagnostics };
      }

      const table = collectSites(workflow);
      // world.run: a snippet is the workbench for these calls (run the gate logic against the real command before submitting).
      // A non-literal cmd gets the same diagnostic as production (the authorization face closes at compile time; the driver holds no list of its own).
      const worldRun = collectWorldRunCommands(workflow, table);
      if (worldRun.diagnostics.length > 0) {
        return { kind: "diagnostics", diagnostics: worldRun.diagnostics };
      }
      const lowered = lowerWorkflow(workflow, table);
      // The scratch facade has no agent(), so the site table cannot contain ask sites; an empty schema record has
      // buildAskSpecs hand out empty askSpecs (the engine hard-failure guard against a missing spec is naturally true for a snippet).
      const askSpecs = buildAskSpecs(table, {});

      const logs: string[] = [];
      let logsTruncated = false;
      const captureLog = (event: RunEvent): void => {
        if (event.type !== "log") return;
        if (logs.length >= MAX_LOGS) {
          logsTruncated = true;
          return;
        }
        const message = event.message;
        if (message.length > MAX_LOG_CHARS) {
          logs.push(message.slice(0, MAX_LOG_CHARS));
          logsTruncated = true;
          return;
        }
        logs.push(message);
      };

      const worldReadDeps: WorldReadDeps = {
        fileSystemPort: deps.fileSystemPort,
        executionPort: deps.executionPort,
        cwd: request.cwd,
      };
      const runId = `dwfeval-${randomUUID()}`;
      const childSpawn = dynamicWorkflowChildSpawn();

      const settlement = await runWorkflowScript({
        askSpecs,
        caps: caps(),
        ...(childSpawn === undefined ? {} : { childSpawn }),
        cwd: request.cwd,
        lowered: lowered.code,
        makeDriver: () => createSnippetDriver(worldReadDeps, captureLog),
        // Same pattern as run-launch: leave a warn when the entry file falls back to the OS temp directory.
        onWarning: (warning) => {
          deps.logger?.warn?.("Dynamic workflow entry file fell back to the OS temp dir", {
            event: "dynamic_workflow.entry_file.fallback",
            module: "bootstrap.app",
            runId,
            ...warning,
          });
        },
        runId,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
        timeoutMs: request.timeoutMs,
        validate: validateFn,
      });

      deps.logger?.debug?.("Dynamic workflow snippet settled", {
        event: "dynamic_workflow.snippet.settled",
        module: "bootstrap.app",
        runId,
        // The `status` key of the log context is generic task vocabulary; the run three terminal states get a key of their own.
        runStatus: settlement.status,
        traceId: request.trace.traceId,
      });

      if (settlement.status === "completed") {
        const oversize = artifactOversize(settlement.artifact);
        if (oversize !== undefined) {
          return {
            kind: "failed",
            error: {
              code: "ArtifactTooLarge",
              message:
                `The snippet's return value serializes to ${oversize} bytes, over the cap of ` +
                `${MAX_ARTIFACT_BYTES} bytes. Return a summary (a count, the first few items) and ` +
                `leave the full data to log() or to the real run.`,
            },
            logs,
            logsTruncated,
          };
        }
        return {
          kind: "completed",
          ...(settlement.artifact === undefined ? {} : { artifact: settlement.artifact }),
          logs,
          logsTruncated,
        };
      }

      if (settlement.status === "errored") {
        return {
          kind: "failed",
          error: { code: settlement.error.code, message: settlement.error.message },
          logs,
          logsTruncated,
        };
      }

      // stopped: the tool call was canceled (abort signal) or the sandbox failed. Normalized for the caller into a structured failure - a snippet
      // has no resume semantics, and "a stopped experiment" and "a failed experiment" call for the same next action (fix it and run again).
      // A stop with a failure (a sandbox crash / a timeout) surfaces its code; otherwise give Cancelled.
      return {
        kind: "failed",
        error:
          settlement.error === undefined
            ? { code: "Cancelled", message: "snippet evaluation was cancelled" }
            : { code: settlement.error.code, message: settlement.error.message },
        logs,
        logsTruncated,
      };
    },
  };
}

/** Give the byte count when return-value serialization overflows, otherwise undefined. The value already crossed the NDJSON boundary and is necessarily JSON-safe. */
function artifactOversize(artifact: unknown): number | undefined {
  if (artifact === undefined) return undefined;
  const bytes = Buffer.byteLength(JSON.stringify(artifact), "utf8");
  return bytes > MAX_ARTIFACT_BYTES ? bytes : undefined;
}

/**
 * The sessionless driver of a snippet: world reads walk the production execution face, the journal is the in-memory implementation, the ask family is unreachable
 * (the scratch facade has no agent()) - reaching it is a wiring bug, failed loudly with a structured DriverError.
 */
function createSnippetDriver(
  worldReadDeps: WorldReadDeps,
  onEvent: (event: RunEvent) => void,
): WorkflowDriver {
  const askUnreachable = (member: string): WorkflowError =>
    new WorkflowError(
      "DriverError",
      `Snippet driver received ${member}, but the scratch facade has no agent(), so the ask ` +
        `path must be unreachable. This is a wiring bug.`,
    );
  return {
    createActorSession: () => Promise.reject(askUnreachable("createActorSession")),
    startAsk: () => {
      throw askUnreachable("startAsk");
    },
    respondToSubmit: () => {
      throw askUnreachable("respondToSubmit");
    },
    cancelAsk: () => {
      // Idempotent sweep on the cancel wind-down path (the engine broadcasts cancellation to in-flight asks); a snippet has no in-flight ask, nothing to do.
    },
    executeWorldRead: (op, args) => executeWorldRead(worldReadDeps, op, args),
    journal: new InMemoryJournalStore(),
    emit: onEvent,
  };
}
