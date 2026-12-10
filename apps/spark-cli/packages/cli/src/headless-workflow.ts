import {
  AMEND_WORKFLOW_TOOL_NAME,
  CREATE_WORKFLOW_TOOL_NAME,
  SessionEventType,
  type DynamicWorkflowRunProgressPayload,
  type SessionEvent,
} from "@spark/contracts";
import { createDenyPermissionBroker } from "@spark/core";
import type { GlobalOptions } from "@spark/shared-types";
import type { SparkAppOptions } from "@spark/bootstrap";
import { formatWorkflowCommandsWarning, listWorkflowCommands } from "./workflow-commands-warning.js";
import { readRuntimeFunction } from "./runtime-event-subscriber.js";

/**
 * CreateWorkflow approval bypass under headless (`-p`).
 *
 * Why it is needed: headless never constructs a permissionBroker, so core falls back to
 * `createDenyPermissionBroker()`（`core/src/runtime/agent-runtime.ts`、
 * `core/src/tool/executor/impl.ts`), while the `alwaysAsk` gate of CreateWorkflow
 * passes through the broker in any mode (even `yolo` cannot skip it; the alwaysAsk branch of `core/src/permission/service.ts`
 * comes before the mode branch). The combined result is that dwf is **necessarily rejected at once** under `-p`,
 * The error copy is "Spark requested permissions to use CreateWorkflow, but you haven't granted it yet." - not a hang, not a timeout.
 *
 * The bypass passes only CreateWorkflow by tool name; all other tools are **delegated to the same deny broker**:
 * reusing rather than rewriting its rejection semantics makes other-tools-keep-today-semantics a structural fact, not a coincidence
 * (copy drift cannot happen, because there is only one copy).
 *
 * This is not a permission bypass, only a gate bypass:
 * core has zero changes, the PermissionRequest hook still answers before the broker (the `??` short-circuit of `permission-flow.ts`),
 * permission events fire as usual, and actors inside a run still inherit the session permission profile.
 */
export const createHeadlessPermissionBroker = (): NonNullable<
  SparkAppOptions["permissionBroker"]
> => {
  const denyBroker = createDenyPermissionBroker();
  return {
    requestPermission: async (request, options) => {
      // AmendWorkflow goes through the same gate and the same exception as CreateWorkflow.
      if (
        request.toolName !== CREATE_WORKFLOW_TOOL_NAME &&
        request.toolName !== AMEND_WORKFLOW_TOOL_NAME
      ) {
        return await denyBroker.requestPermission(request, options);
      }
      // Decision 43: no window exists in -p mode, so WARN with the command list (never block).
      process.stderr.write(
        formatWorkflowCommandsWarning(request.toolName, listWorkflowCommands(request.input)),
      );
      return {
        decision: "allow",
        reason: `Headless CLI auto-approves ${request.toolName}: no interactive gate exists in -p mode.`,
        resolvedAt: new Date(),
      };
    },
  };
};

/**
 * The `type` of a dwf progress line in stream-json.
 *
 * Deliberately **not** in `sparkSessionEventTypeSchema` (`shared/src/forge-protocol/index.ts`):
 * that is a closed `z.enum` feeding the discriminated union of `sparkSessionEventSchema`; adding a value would make the
 * v3 app-server declare an event on the type surface that it never emits. stream-json is a CLI-private output format,
 * not bound by the strict protocol schema.
 */
export const WORKFLOW_RUN_PROGRESS_STREAM_TYPE = "workflow.run.progress";

/**
 * A line of canonicalized dwf progress NDJSON. Envelope fields align with `mapSessionEvent` verbatim (same keys, same
 * `String()`/`getTime()` normalization), so line readers need no second envelope interpretation rule for this one line type;
 * `payload` is the bounded payload of contracts **as-is**, field names not reshaped.
 */
interface WorkflowRunProgressStreamLine {
  type: typeof WORKFLOW_RUN_PROGRESS_STREAM_TYPE;
  eventId: string;
  sessionId: string;
  seq: number;
  timestamp: number;
  traceId: string;
  payload: DynamicWorkflowRunProgressPayload;
}

/** Is this session event dwf progress? stream-json and stderr progress share this one check. */
export const isDynamicWorkflowRunProgressEvent = (event: SessionEvent): boolean =>
  event.type === SessionEventType.DynamicWorkflowRunProgress;

const progressPayloadOf = (event: SessionEvent): DynamicWorkflowRunProgressPayload =>
  event.payload as DynamicWorkflowRunProgressPayload;

/**
 * dwf progress event -> canonicalized NDJSON line.
 *
 * Replaces today's bare leak: the default of `mapSessionEventType` folds this type into the catch-all
 * `session.updated` (`session-mapper.ts`), so stream-json consumers receive a line
 * with the same name as something-changed-in-the-session, yet carrying a run-internal payload - indistinguishable, and not subscribable alone.
 *
 * Note that dwf events are **out-of-turn** (`turnId` always empty), so the envelope carries no
 * `turnId`: writing an always-undefined key would only make readers think it sometimes has a value.
 */
export const mapWorkflowRunProgressStreamLine = (
  event: SessionEvent,
): WorkflowRunProgressStreamLine => ({
  type: WORKFLOW_RUN_PROGRESS_STREAM_TYPE,
  eventId: String(event.id),
  sessionId: String(event.sessionId),
  seq: event.sequenceNumber,
  timestamp: event.timestamp.getTime(),
  traceId: String(event.traceId),
  payload: progressPayloadOf(event),
});

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

const instanceLabel = (payload: Record<string, unknown>): string | undefined => {
  const instance = asRecord(payload.instance);
  const siteId = instance.siteId;
  if (typeof siteId !== "string") return undefined;
  const ordinal = instance.ordinal;
  return typeof ordinal === "number" ? `${siteId}@${ordinal}` : siteId;
};

/**
 * The **state-transition** surface among engine event kinds (`text` mode stderr only covers these + `log`).
 *
 * The vocabulary comes from the contract comment of `toProtocolEvent` (`bootstrap/src/app/dynamic-workflow-run-launch.ts`):
 * run-started / actor-created / node-queued / node-dispatched / node-repairing /
 * node-nudged / node-settled / usage-updated / log / run-settled。
 * `usage-updated` and `actor-created` are deliberately not printed: the former is pure counting, the latter is not a transition.
 */
const describeProgress = (payload: DynamicWorkflowRunProgressPayload): string | undefined => {
  const inner = asRecord(payload.payload);
  switch (payload.eventType) {
    case "run-started":
      return "started";
    case "run-settled": {
      // End-state vocabulary completed / errored / stopped;
      // stopped carries a reason: `stopped/provider: ...`.
      const rawStatus = typeof inner.status === "string" ? inner.status : "settled";
      const status =
        typeof inner.stopReason === "string" ? `${rawStatus}/${inner.stopReason}` : rawStatus;
      const error = asRecord(inner.error).message;
      return typeof error === "string" ? `${status}: ${error}` : status;
    }
    case "log":
      return typeof inner.message === "string" ? `log: ${inner.message}` : undefined;
    case "node-queued":
    case "node-dispatched":
    case "node-repairing":
    case "node-nudged": {
      const label = instanceLabel(inner);
      return label ? `${payload.eventType.slice("node-".length)} ${label}` : undefined;
    }
    case "node-settled": {
      const label = instanceLabel(inner);
      const outcome = typeof inner.outcome === "string" ? inner.outcome : "settled";
      return label ? `settled ${label} (${outcome})` : undefined;
    }
    default:
      return undefined;
  }
};

/**
 * Whether a transition belongs to the **must-print** surface. The run start and settlement are the two endpoints of this progress stream; no throttling may eat them
 * - otherwise `text` mode might print nothing during the whole wait, then suddenly print the final answer.
 * `log` is explicitly emitted by the script author (the `log()` facade) and likewise unthrottled: its frequency is decided by the script,
 * and the author wrote it to be seen.
 */
const isUnthrottledProgress = (eventType: string): boolean =>
  eventType === "run-started" || eventType === "run-settled" || eventType === "log";

interface WorkflowProgressReporterInput {
  /** Progress only goes to stderr - stdout belongs to the result (`text` mode prints brief progress on stderr). */
  write: (line: string) => void;
  /** Injected clock, letting throttling be exhaustively unit-tested without sleeps. */
  now?: () => number;
  /** Minimum interval of node phase transitions; `log` and run endpoints are not bound by it. */
  throttleMs?: number;
}

/** Default throttle interval of node phase transitions. A 100-node run produces about 5x100 events. */
const DEFAULT_WORKFLOW_PROGRESS_THROTTLE_MS = 400;

/**
 * The stderr progress printer under `--output-format text`.
 * Only accepts dwf progress events; other session events are ignored directly (no side effects after return).
 */
export const createWorkflowProgressReporter = (
  input: WorkflowProgressReporterInput,
): ((event: SessionEvent) => void) => {
  const now = input.now ?? Date.now;
  const throttleMs = input.throttleMs ?? DEFAULT_WORKFLOW_PROGRESS_THROTTLE_MS;
  let lastThrottledAt: number | undefined;
  return (event) => {
    if (!isDynamicWorkflowRunProgressEvent(event)) return;
    const payload = progressPayloadOf(event);
    const description = describeProgress(payload);
    if (description === undefined) return;
    if (!isUnthrottledProgress(payload.eventType)) {
      const at = now();
      if (lastThrottledAt !== undefined && at - lastThrottledAt < throttleMs) return;
      lastThrottledAt = at;
    }
    input.write(`workflow ${payload.runId}: ${description}\n`);
  };
};

interface HeadlessWriteStream {
  write: (chunk: string) => unknown;
}

interface HeadlessSessionObserverInput {
  options: Pick<GlobalOptions, "json" | "outputFormat">;
  stderr: HeadlessWriteStream;
  stdout: HeadlessWriteStream;
  /** Only needed by `--output-format stream-json`; absent means no NDJSON written. */
  mapSessionEvent?: (event: SessionEvent) => unknown;
}

interface HeadlessSessionObserver {
  /** The sole session event consumer. Mounted on **one** sink - two sinks writing once each would be duplicate lines. */
  observe: (event: SessionEvent) => void;
  /**
   * Starts recording turn text. Must be called **synchronously** after `submitPrompt` returns: from that moment to the first await
   * no event can jump the queue, so the first event of a notification-driven turn is never missed.
   * `excludeTurnId` is the id of the first turn - its text is already given by the return value of `submitPrompt`,
   * and if its `turn_complete` arrives late, this id blocks double counting.
   */
  beginWaitPhase: (excludeTurnId?: string) => void;
  /** Text of every completed turn during the wait, in arrival order. */
  waitPhaseTurnResponses: () => readonly string[];
}

/**
 * The headless session event observer: gathers what-each-output-format-should-do and what-the-wait-needs-to-know in one place.
 *
 * The division of the three formats:
 *   stream-json -> one NDJSON line per event to stdout, dwf progress via the canonicalized line; stderr does not repeat.
 *   text        -> only dwf progress, and only to stderr (stdout belongs to the result).
 *   json        -> no events written (the contract is "exactly one object").
 *
 * All three formats **must** observe events - even with json printing nothing, the wait still relies on this to record turn text.
 * So this function always returns an observer, never undefined again.
 */
export const createHeadlessSessionObserver = (
  input: HeadlessSessionObserverInput,
): HeadlessSessionObserver => {
  const { mapSessionEvent, options, stderr, stdout } = input;
  const writeStreamEvent = mapSessionEvent
    ? (event: SessionEvent) => {
        // One event per line, written as it happens. Deliberately not formatJson:
        // that pretty-prints with an indent, which would spread a single event
        // over several lines and break every line-oriented reader downstream.
        //
        // dwf progress takes the canonicalized line: the default of mapSessionEvent would fold it into the catch-all
        // `session.updated` (session-mapper.ts), leaving readers unable to distinguish it or
        // subscribe to it alone.
        const line = isDynamicWorkflowRunProgressEvent(event)
          ? mapWorkflowRunProgressStreamLine(event)
          : mapSessionEvent(event);
        stdout.write(`${JSON.stringify(line)}\n`);
      }
    : undefined;
  const reportProgress =
    mapSessionEvent === undefined && wantsWorkflowProgress(options)
      ? createWorkflowProgressReporter({ write: (line) => void stderr.write(line) })
      : undefined;

  let waiting = false;
  let excludedTurnId: string | undefined;
  const turnResponses: string[] = [];

  return {
    beginWaitPhase: (excludeTurnId) => {
      waiting = true;
      excludedTurnId = excludeTurnId;
    },
    waitPhaseTurnResponses: () => turnResponses,
    observe: (event) => {
      writeStreamEvent?.(event);
      reportProgress?.(event);
      if (!waiting || event.type !== SessionEventType.TurnComplete) return;
      // The first turn text comes from the submitPrompt return value; a late turn_complete would double-count.
      if (event.turnId !== undefined && String(event.turnId) === excludedTurnId) return;
      const response = (event.payload as { response?: unknown }).response;
      if (typeof response === "string" && response.trim().length > 0) turnResponses.push(response);
    },
  };
};

/** The two busy authoritative facts of the runtime. A narrow interface instead of the whole AgentRuntime - the wait only reads these two booleans. */
interface HeadlessRuntimeFacts {
  hasActiveOrQueuedTurnWork: () => boolean;
  hasRunningBackgroundTasks: () => boolean;
}

/** Polling interval. Waits are minute-scale, so this granularity costs nothing, and it decides exit responsiveness. */
const HEADLESS_SETTLE_POLL_INTERVAL_MS = 100;

/**
 * Waits for background work (Agent, Bash, workflow) to end **plus notification-driven turns to finish running**.
 *
 * Why polling these two booleans suffices (no race window - the key argument of this mechanism): between a background task turning terminal
 * (`updateRuntimeBackgroundTask` of `background-tasks.ts`) and the notification command enqueue
 * (`runtime-command-queue.ts`, via `maybeEnqueueBackgroundTaskNotification` ->
 * `enqueueBackgroundTaskNotification` -> `enqueueRuntimeCommand`) there is **no await**,
 * and `drainRuntimeCommandQueue` also sets `runtimeCommandDrainActive` true before its first await.
 * So task-no-longer-running and turn-work-already-pending flip within the same synchronous block; a poller cannot land in between.
 * A background task registers within the turn that started it, so it is already readable when submitPrompt returns.
 *
 * Every run enters the wait: with no background work, the first read finds both empty and returns at once, output identical to not waiting.
 * No waiting split by task kind: notification turns of all background task kinds interleave on the same queue; splitting makes no sense.
 *
 * No timeout, no env escape hatch: a never-ending background Bash (dev servers etc.) would keep the process waiting; stopping is left to
 * the outer layer (Ctrl-C, signals, the caller run limit). Ctrl-C records the workflow run as
 * `stopped(interrupted)` (failure code `Interrupted`, resumable) via the existing orphan convergence. Once the signal aborts, return at once; never swallow the signal.
 */
export const waitForHeadlessSettle = async (input: {
  intervalMs?: number;
  runtime: HeadlessRuntimeFacts;
  signal: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
}): Promise<void> => {
  const intervalMs = input.intervalMs ?? HEADLESS_SETTLE_POLL_INTERVAL_MS;
  const sleep =
    input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  while (!input.signal.aborted) {
    if (!input.runtime.hasRunningBackgroundTasks() && !input.runtime.hasActiveOrQueuedTurnWork()) {
      return;
    }
    await sleep(intervalMs);
  }
};

/**
 * Can the runtime of this app provide busy facts?
 *
 * The reason for the dynamic read is in `readRuntimeFunction` of `runtime-event-subscriber.ts` (the same
 * `RunDependencies.createSparkApp` injection-point boundary).
 *
 * **No silent degradation**: when busy facts cannot be obtained, do not enter the wait - the honest answer of "this host lacks this capability",
 * rather than faking a wait.
 */
export const readHeadlessRuntimeFacts = (runtime: unknown): HeadlessRuntimeFacts | undefined => {
  const turnWork = readRuntimeFunction(runtime, "hasActiveOrQueuedTurnWork");
  const backgroundTasks = readRuntimeFunction(runtime, "hasRunningBackgroundTasks");
  if (!turnWork || !backgroundTasks) return undefined;
  return {
    hasActiveOrQueuedTurnWork: () => turnWork.call(runtime) === true,
    hasRunningBackgroundTasks: () => backgroundTasks.call(runtime) === true,
  };
};

/**
 * Should this run print workflow progress on stderr?
 *
 * Only `text` has this slot: the contract of `json` is exactly one object, and `stream-json` already canonicalizes every progress
 * item into a stdout line. The default (no --output-format, no --json) is text, so it prints too.
 */
const wantsWorkflowProgress = (options: Pick<GlobalOptions, "json" | "outputFormat">): boolean =>
  options.outputFormat === undefined ? !options.json : options.outputFormat === "text";
