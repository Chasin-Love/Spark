// ============================================================
// The observation-face helpers of a Dynamic Workflow Run (the read-only half of the run service)
// ============================================================
// The synthesis rules of snapshot / list / detail. Split out of dynamic-workflow-run-service.ts: the service file carries entries and gates,
// this file carries the pure synthesis rules of "registry + journal -> the outward read face" (no I/O, no state).

import type { DwfRunListItem, DwfRunSessionListItem } from "@spark/adapters/storage";
import {
  boundDynamicWorkflowRunEventPayload,
  DYNAMIC_WORKFLOW_SNAPSHOT_MAX_REPORT_BYTES,
  DYNAMIC_WORKFLOW_SNAPSHOT_MAX_REPORTS,
  type DynamicWorkflowRunError,
  type DynamicWorkflowRunHole,
  type DynamicWorkflowRunLogEntry,
  type DynamicWorkflowRunPendingQuestion,
  type DynamicWorkflowRunSessionSummary,
  type DynamicWorkflowRunSnapshot,
  type DynamicWorkflowRunStopReason,
  type DynamicWorkflowRunSummary,
} from "@spark/contracts";
import type {
  JournalStorePort,
  RunRecord,
  RunSettlement,
  RunStatus,
  RunStopReason,
  StoredEvent,
  WorkflowErrorCode,
  WorkflowErrorJson,
} from "@spark/dynamic-workflow";
import { artifactsOf } from "./dynamic-workflow-run-artifact-projection.js";
import { runLineageActiveMs } from "./dynamic-workflow-run-elapsed.js";
import {
  readRunModelBindings,
  readRunScriptPath,
  readRunSubagentModel,
} from "./dynamic-workflow-run-launch-anchor.js";
import { resolveDynamicWorkflowRunLabel } from "./dynamic-workflow-run-label.js";
import { lineageFields, supersededByOf } from "./dynamic-workflow-run-lineage.js";
import type { CompiledHole } from "./dynamic-workflow-run-holes.js";
import type { ActorSessionQuiescence } from "./workflow-driver-quiescence.js";
import type { WorkflowRunControl } from "./workflow-run-control.js";

/**
 * The artifact merge lives in dynamic-workflow-run-artifact-projection.ts (this file hit the oxlint 400-line cap).
 * Re-exported as-is instead of making four call sites change imports: what they look for is "the observation face", and this split is a line-count constraint,
 * not a boundary change - turning it into a cross-module rename would only point git blame at a commit unrelated to intent.
 */
export { artifactsOf };

/** The registry entry: a run in flight or recently settled. */
export interface RunRegistryEntry {
  controller: AbortController;
  startedAt: Date;
  toolCallId?: string;
  parentSessionId?: string;
  /**
   * In-memory copies of three submit-time metadata, serving only the **submit -> createRun microtask gap**: at that moment
   * the journal has no row yet, and the enumeration face must be able to filter this run by project (cwd) and give a label (name /
   * script first line). Once the row appears, the journal is the authority on all three and the in-memory copies are no longer read.
   */
  cwd: string;
  name?: string;
  scriptText: string;
  /**
   * The concurrency cap actually in effect for this run (the in-memory copy of `dwf_run.caps_max_concurrency`, the same gap argument).
   * submit / amend land the value, **resume does not** - that path reuses the caps on the journal record, whose row has long existed.
   */
  maxConcurrency?: number;
  /**
   * The live control face of this run (docs/dynamic-workflow/concurrency.md "The control path"). Listed alongside
   * {@link controller}, not merged: that one is the only channel of "stop this run", this one is the only channel of "change one setting
   * of this run", and their recipients (the harness signal / the engine and seat gate) are not the same either.
   *
   * All three entry-building paths build one (submit / amend / resume), and launch wires its two ends. Entry present but the handle
   * `setMaxConcurrency` answering false means "the run settled between those two steps" - `retuneConcurrency` answers
   * `not_live` accordingly.
   */
  control?: WorkflowRunControl;
  /**
   * This-run sub-agent model (the in-memory copy of the canonical picker string
   * `providerId/modelId[$reasoningLevel]` on the `run-launched` event).
   * The same gap argument: `AmendWorkflow` resolveInput reads the snapshot to judge "what to reuse", and amending a just-started
   * run lands exactly in those few microtasks between submit and the engine recording the event.
   *
   * **All three entry-building paths land the value**: submit / amend use the just-normalized string, resume copies it from one event-head read.
   * The value is frozen in the run-creating incarnation and does not change for the rest of this run life, so the copy and the event cannot diverge - the read face keeps one rule:
   * read the entry when one exists, and only a cold row (no entry in this process) scans the events. Absent means sub-agents run on the session model.
   */
  subagentModel?: string;
  /**
   * The binding table of this-run script-named models (the in-memory copy of `modelBindings` on the `run-launched` event;
   * docs/dynamic-workflow/launch.md "Models the script names"). Same rule as {@link subagentModel}, line for line:
   * all three entry-building paths land the value, unchanged for life; read the entry when one exists. Absent means the script named no model.
   */
  modelBindings?: Record<string, string>;
  /**
   * This-run script file (the in-memory copy of that absolute path on the `run-launched` event). Same rule as {@link subagentModel}, line for line:
   * all three entry-building paths land the value (submit / amend use the input-given one, resume copies it from one event-head read),
   * the value frozen in the run-creating incarnation and unchanged for life, so the copy and the event cannot diverge. Absent means this run has no file.
   */
  scriptPath?: string;
  /** The predecessor of an amendment run (the in-memory copy of `dwf_run.resumed_from`, the only place the enumeration face can read before the journal row appears). */
  resumedFrom?: string;
  /**
   * The hole fact table of the **currently effective script** (docs/execution-engine.md "Holes"): the snapshot `type` / `line` and
   * the progress-payload `type` read it. All three entry-building paths land it from the compiled products; one fill swaps it for the effective-script table -
   * new holes nested in the function body appear through it. Swapped in sync with `scriptText`: the two must describe the same script.
   */
  holes?: readonly CompiledHole[];
  /**
   * The currently effective phase table (holes hold positions by name): submit / amend copy the submitter-given declaration table, resume reads it back from the event,
   * and after a fill it is swapped for the effective-script table (the same one the engine records on `hole-filled`). The snapshot before / after read it.
   */
  phaseNames?: readonly string[];
  /**
   * This-run usage start point (the predecessor settled `spentTokens`). The same gap argument: before the row lands, both read faces can only read usage from the entry, and amending
   * a just-started run lands exactly in those few microtasks. **Only the amend path lands the value**: a fresh submit starts the account from zero,
   * and the resume row has long existed.
   */
  inheritedTokens?: number;
  /**
   * The **session-quiescence probe** handed out by this-run driver (workflow-driver-quiescence.ts). Backfilled at driver construction,
   * so a just-built entry does not have it yet - in that gap this run has not even created one actor session, and asking it yields nothing to say.
   *
   * The only reader is amend: after superseding an in-flight predecessor, it must confirm those sessions have finished writing before it can continue that
   * unfinished ask (`inFlight`). The probe ownership lives on this entry - one per run, born and dying with the driver,
   * no separate process-level registry.
   */
  quiescence?: ActorSessionQuiescence;
  /** The settlement promise; waitForTask waits on it. The fire-and-forget chain hangs here. */
  settlement: Promise<RunSettlement>;
  /** The terminal state once settled (products/errors live only here; the journal does not store script return values). */
  terminal?: RunSettlement;
  completedAt?: Date;
  /**
   * Whether a "journal row is a foreign terminal" log was already recorded for this entry (see the
   * priority note of {@link synthesizeRunStatus}). The tracker polls every second; without this mark that is the same warn every second.
   */
  foreignTerminalLogged?: true;
}

/**
 * The terminal-state set of a run (excluding pending / running).
 * This is the **sole authority** on "what counts as terminal": the journal-side SQL only does an index-friendly prefilter, and convergence judges again
 * against this set, so adding a non-terminal state in the future touches only this one place.
 */
export const TERMINAL_RUN_STATUSES: ReadonlySet<RunStatus> = new Set<RunStatus>([
  "completed",
  "errored",
  "stopped",
]);

/**
 * Synthesizes a snapshot from the journal record + the live registry. Returns undefined when neither has the run (the upper layer normalizes to lost).
 *
 * `pendingQuestions` is projected by the caller from the **in-memory** escalation park table and handed in (this file discipline is no I/O,
 * no state). An empty array means "no pending questions right now" and the field is absent wholesale - no empty array is sent.
 *
 * `defaultConcurrency` is likewise caller-given (reading it means probing the process core count = I/O): absent means "this read does not judge the default",
 * and the whole `maxConcurrency` field does not appear - see {@link runConcurrencyField}.
 */
/** Whether the run engine is in this-process hands: shared by the `fillHole` release judgment and the snapshot `liveInThisProcess`. */
export function isRunLiveInThisProcess(
  entry: RunRegistryEntry | undefined,
): entry is RunRegistryEntry & { control: NonNullable<RunRegistryEntry["control"]> } {
  return entry !== undefined && entry.terminal === undefined && entry.control !== undefined;
}

export function snapshotOf(
  taskId: string,
  runs: Map<string, RunRegistryEntry>,
  journal: JournalStorePort,
  pendingQuestions: readonly DynamicWorkflowRunPendingQuestion[] = [],
  defaultConcurrency?: number,
  /**
   * Holes (docs/execution-engine.md "The run snapshot"), same rule as `pendingQuestions`: projected by the caller
   * and handed in (`waiting` reads the engine park table, live state beyond I/O); empty means the whole field is absent.
   */
  holes: readonly DynamicWorkflowRunHole[] = [],
): DynamicWorkflowRunSnapshot | undefined {
  const entry = runs.get(taskId);
  const record = journal.getRun(taskId);
  if (entry === undefined && record === undefined) return undefined;

  // The only implementation of status synthesis (see {@link synthesizeRunStatus}). The snapshot-face vocabulary has no pending,
  // so it folds at the last step: runStatusToTaskStatus reports pending and running together as running -
  // exactly the established "in the registry means running" behavior (without it, a just-submitted run would be judged lost at the first poll).
  const status: DynamicWorkflowRunSnapshot["status"] = runStatusToTaskStatus(
    synthesizeRunStatus(entry, record?.status),
  );

  // reports / artifacts / active elapsed time are sourced only in a terminal state: their only consumers are the terminal notification and the terminal TaskOutput,
  // while the snapshot is polled repeatedly by the background tracker - reading them in flight has no readers, only cost.
  const settled = status !== "running";

  // The lineage active elapsed time (docs/dynamic-workflow/transcript-and-notifications.md "How long it took").
  const activeDurationMs = settled ? runLineageActiveMs(journal, taskId) : undefined;

  // The real terminal word + stop reason + structured failure (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md): the snapshot base-class
  // `status` is the generic vocabulary of the background-task tracker (stopped folds into cancelled, errored into failed), and a notification
  // can only tell the truth by reading these three fields. Absent before the terminal state (no final outcome to tell yet).
  const runStatus = synthesizeRunStatus(entry, record?.status);
  const terminal = TERMINAL_RUN_STATUSES.has(runStatus);
  const stopReason = terminal ? stopReasonOf(entry, record) : undefined;
  const failure = terminal ? terminalErrorField(runStatus, entry, record).error : undefined;
  const error = failure?.message;
  // Ownership: AmendWorkflow
  // resolveInput reads the snapshot to judge "is it this-session run"; the pointers at both lineage ends, see lineageFields.
  const parentSessionId = entry?.parentSessionId ?? record?.parentSessionId;
  // The run own name: once the row lands, the journal is the authority; the registry copy is read only in the submit -> createRun gap.
  // name was once missed here, and the GUI "settings" (dynamic-workflow-run-settings.ts) reading the snapshot for a name always got empty,
  // so the settings-turn text, the synthesized AmendWorkflow and the successor-run notification all degraded to the run id (launch.md "The settings turn").
  const name = record?.name ?? entry?.name;

  return {
    runId: taskId,
    taskId,
    startedAt: entry?.startedAt ?? new Date(0),
    status,
    ...(name === undefined ? {} : { name }),
    ...(terminal ? { runStatus } : {}),
    ...(stopReason === undefined ? {} : { stopReason }),
    ...(parentSessionId === undefined ? {} : { parentSessionId }),
    ...(terminal ? {} : { liveInThisProcess: isRunLiveInThisProcess(entry) }),
    ...lineageFields(entry?.resumedFrom ?? record?.resumedFrom, supersededByOf(entry, record)),
    // The in-memory copy wins over the journal, the same rule as every gap field above: in the few microtasks between submit and createRun
    // the row does not exist yet, and AmendWorkflow resolveInput happens to read this snapshot right then.
    ...runConcurrencyField(
      entry?.maxConcurrency ?? record?.caps.maxConcurrency,
      defaultConcurrency,
    ),
    // Sub-agent model: **read the entry when one exists** (all three entry-building paths land the value, see RunRegistryEntry.subagentModel),
    // and only a cold row - no entry in this process - scans the event head once (a bounded scan of eight entries, not the whole journal).
    // It has no "not worth mentioning" criterion like the concurrency cap: it exists only when the user set it explicitly, and presence itself is all
    // the information. Absent means running on the session model.
    ...runSubagentModelField(
      entry === undefined ? readRunSubagentModel(journal, taskId) : entry.subagentModel,
    ),
    // Script file: same rule as the sub-agent model, line for line (read the entry when one exists, only a cold row scans the event head once), likewise
    // "present only when recorded". The terminal notification phrases the next step as "edit that file in place" from it, so the snapshot must carry it.
    ...runScriptPathField(
      entry === undefined ? readRunScriptPath(journal, taskId) : entry.scriptPath,
    ),
    // Script-named models: same rule as the sub-agent model, line for line. AmendWorkflow and the GUI "settings" use it to carry same-named bindings forward.
    ...runModelBindingsField(
      entry === undefined ? readRunModelBindings(journal, taskId) : entry.modelBindings,
    ),
    ...(failure === undefined ? {} : { failure }),
    ...(activeDurationMs === undefined ? {} : { activeDurationMs }),
    ...(entry?.completedAt === undefined ? {} : { completedAt: entry.completedAt }),
    ...(error === undefined ? {} : { error }),
    // Zero entries means the whole field is absent (same rule as reports): the read side lets the whole pending section disappear instead of rendering an empty section.
    ...(pendingQuestions.length === 0 ? {} : { pendingQuestions }),
    ...(holes.length === 0 ? {} : { holes }),
    ...(settled ? reportsOf(taskId, journal) : {}),
    // User-facing artifacts. Note: the adjacent `output`
    // (`entry.terminal.artifact` = the script top-level return value, also called artifact inside the engine) is a **different thing**:
    // here it is the output a script publishes to the user via `artifact.*`; there it is the return value for the model.
    ...(settled ? artifactsOf(taskId, journal) : {}),
    ...(entry?.terminal?.status === "completed"
      ? { output: entry.terminal.artifact }
      : // After a restart this-process registry is empty, and artifacts can only come from the journal record (migration 0020
        // result_json). The in-memory terminal wins in the earlier branch - it is the original value this process just received from the engine.
        record?.status === "completed" && record.result !== undefined
        ? { output: record.result }
        : {}),
  };
}

/**
 * The `maxConcurrency` on both read faces (the `getTask` snapshot and the `getRunDetail` detail)
 *
 * **Present only when unequal to the default concurrency** (higher or lower alike): a run on the default has nothing to say - it is the default
 * behavior, and every row carrying a number equal to the default would only let the model read "no limit set" as "a limit was set". When the default is absent (the caller
 * did not give it) the whole field likewise does not appear: without the criterion, reporting a number is guessing.
 *
 * One implementation shared by both read faces: judged separately in two places, "does equaling the default count as present" would diverge on some future tuning.
 */
export function runConcurrencyField(
  applied: number | undefined,
  defaultConcurrency: number | undefined,
): { maxConcurrency?: number } {
  if (applied === undefined || defaultConcurrency === undefined || applied === defaultConcurrency) {
    return {};
  }
  return { maxConcurrency: applied };
}

/**
 * The `subagentModel` on both read faces (the `getTask` snapshot and the `getRunDetail` detail)
 *
 * One rule only: **present only when set**. Unlike {@link runConcurrencyField}, there is no comparable default here -
 * "runs on the session model" is not a string writable into this field, and filling in the current session model would let the read side take "not set"
 * for "set, happening to equal the session model", two different meanings in the amend three-state.
 *
 * One implementation shared by both read faces, the same argument as the concurrency cap.
 */
export function runSubagentModelField(subagentModel: string | undefined): {
  subagentModel?: string;
} {
  return subagentModel === undefined ? {} : { subagentModel };
}

/** The `modelBindings` on both read faces: the same rule as {@link runSubagentModelField}, present only when recorded (and non-empty). */
export function runModelBindingsField(modelBindings: Record<string, string> | undefined): {
  modelBindings?: Record<string, string>;
} {
  return modelBindings === undefined || Object.keys(modelBindings).length === 0
    ? {}
    : { modelBindings };
}

/**
 * The `scriptPath` on both read faces. The rule is
 * verbatim the same as {@link runSubagentModelField}: **present only when recorded**, no comparable default - "this run has no
 * script file" is not a path writable into this field, and filling in a guessed path would send the model to edit a file
 * unrelated to this run. One implementation shared by both read faces.
 */
export function runScriptPathField(scriptPath: string | undefined): { scriptPath?: string } {
  return scriptPath === undefined ? {} : { scriptPath };
}

/**
 * The `reports` and `reportCount` on the terminal snapshot: journal node rows with `kind = "report"` (written once, always
 * `completed`, the reported items right on `result`), in insertion order = report order.
 *
 * Why read from the journal instead of the projection: `workflowRuns.reports` is a bounded memory-only display face
 * (empty after cold recovery), while these rows are the **persistent home** of those entries. The completion notification must carry
 * artifacts on failed / cancelled alike - a run that died on the 12th ask still did the work of 11 asks, and fishing that back is exactly
 * the reason `report` exists - so it must read the persistent copy.
 *
 * Reads only the first {@link DYNAMIC_WORKFLOW_SNAPSHOT_MAX_REPORTS} entries, at most
 * {@link DYNAMIC_WORKFLOW_SNAPSHOT_MAX_REPORT_BYTES} bytes of items; the total is one `count(*)`
 * (docs/execution-engine.md "Reading the journal"). Fix reason: before, this read the whole node table with every
 * report item into memory - a fully reporting run would decode GiB-scale items at the settlement moment, while the notification section
 * character budget holds only dozens. A count bound alone is not enough either: at a 1 MiB per-item cap, 256 entries are 256 MiB. With zero entries, both
 * fields are absent: the notification side lets the whole `<reports>` section disappear instead of sending an empty one.
 */
function reportsOf(
  taskId: string,
  journal: JournalStorePort,
): { reports?: readonly unknown[]; reportCount?: number } {
  const reportCount = journal.countNodes(taskId, "report");
  if (reportCount === 0) return {};
  const reports = journal
    .listNodes(taskId, {
      kinds: ["report"],
      withResult: true,
      limit: DYNAMIC_WORKFLOW_SNAPSHOT_MAX_REPORTS,
      maxResultBytes: DYNAMIC_WORKFLOW_SNAPSHOT_MAX_REPORT_BYTES,
    })
    .map((node) => node.result);
  return { reports, reportCount };
}

/**
 * **The only implementation of status-truth synthesis**, four priority tiers:
 *   in-memory terminal > live entry (journal status trusted only when non-terminal) > journal status > "in the registry but no row yet".
 *
 * While this-process engine is still alive, a terminal row in the journal may come from another-instance orphan convergence and must not end local tracking.
 * The in-memory terminal wins once locally settled; the second tier handles a not-yet-settled live entry, ignoring the foreign terminal row and waiting for the engine to settle,
 * avoiding notifying the model early and discarding the real completion result after marking the task done.
 *
 * Three read faces (snapshot, list, detail) share it. It returns the journal {@link RunStatus} vocabulary instead of
 * the snapshot one because that tier is the finest - `pending` (submitted, engine has not created the row) is a distinction the model understands on the introspection face,
 * and the snapshot face folding it into `running` is only its own vocabulary limit ({@link runStatusToTaskStatus} does the folding).
 * The other way around (fold first, then try to restore) would leave the downstream guessing "which kind of running is this".
 */
function synthesizeRunStatus(
  entry: RunRegistryEntry | undefined,
  journalStatus: RunStatus | undefined,
): RunStatus {
  // In-memory terminal first: the settlement this process just received from the engine is newer than the journal row (which may still be writing).
  if (entry?.terminal !== undefined) return terminalRunStatus(entry.terminal);
  // Reaching here with `entry !== undefined` means "a live run this service holds": a terminal status on the row can only be a foreign write,
  // so ignore it and honestly say running. A non-terminal row (pending / running) is trusted as usual - the engine wrote those itself.
  // Deliberately blocking only terminal: a gap with `journalStatus` absent still lands on the `pending` below (that tier is finer,
  // and the introspection face treats it as a distinction the model understands).
  if (
    entry !== undefined &&
    journalStatus !== undefined &&
    TERMINAL_RUN_STATUSES.has(journalStatus)
  ) {
    return "running";
  }
  if (journalStatus !== undefined) return journalStatus;
  // Registry has it, journal does not: the submit -> createRun microtask gap. `pending` is the **only honest**
  // status at this moment - the run was accepted, but the engine has not landed any row yet.
  return "pending";
}

function terminalRunStatus(settlement: RunSettlement): RunStatus {
  switch (settlement.status) {
    case "completed":
      return "completed";
    case "stopped":
      return "stopped";
    default:
      return "errored";
  }
}

/**
 * Logical terminal state -> the generic vocabulary of the background-task tracker. The tracker (shared with bash / subagent tasks) does not know
 * stopped / errored: stopped folds into `cancelled`, errored into `failed`; the real words surface separately through the snapshot
 * `runStatus` / `stopReason`.
 */
function runStatusToTaskStatus(status: RunStatus): DynamicWorkflowRunSnapshot["status"] {
  switch (status) {
    case "completed":
      return "completed";
    case "errored":
      return "failed";
    case "stopped":
      return "cancelled";
    // pending / running are both still running.
    default:
      return "running";
  }
}

/**
 * The stop reason: in-memory terminal first (the settlement this process just received from the engine), then the journal row. Meaningful only on stopped;
 * every other state returns undefined.
 *
 * The same priority as {@link synthesizeRunStatus}: **there is no stop reason under a live entry**. A row carrying one can only be
 * a foreign write, and all three read faces must give the same answer - status saying "running" while
 * the reason says "interrupted" is harder to debug than both being wrong.
 */
function stopReasonOf(
  entry: RunRegistryEntry | undefined,
  record: { status?: RunStatus; stopReason?: RunStopReason } | undefined,
): DynamicWorkflowRunStopReason | undefined {
  if (entry?.terminal !== undefined) {
    return entry.terminal.status === "stopped" ? entry.terminal.reason : undefined;
  }
  if (entry !== undefined) return undefined;
  if (record?.status === "stopped") return record.stopReason ?? "user";
  return undefined;
}

/**
 * A journal row (+ the optional in-memory entry) -> the common section of list and detail.
 *
 * Timestamps **read the journal row directly**, deliberately bypassing the `new Date(0)` fallback of {@link snapshotOf}: after the in-memory entry is
 * evicted, that start time is fake, and the introspection-face times are what the model judges "how long ago" by.
 */
export function journalRunSummary(
  row: DwfRunListItem,
  entry: RunRegistryEntry | undefined,
  ownerSessionId: string,
): DynamicWorkflowRunSummary {
  const ownedByThisSession = entry !== undefined || row.parentSessionId === ownerSessionId;
  // Reads the **journal** status, not the synthesized one: the semantics is exactly "the journal says it has not ended, and this session
  // cannot confirm". (On this branch the two are necessarily equal - not this-session, not in the registry, so no in-memory terminal can override
  // the journal - spelled out so the assertion still holds when a new truth source is added later.)
  const possiblyInterrupted = !TERMINAL_RUN_STATUSES.has(row.status) && !ownedByThisSession;
  const stopReason = stopReasonOf(entry, row);
  return {
    runId: row.runId,
    ...resolveDynamicWorkflowRunLabel({
      runId: row.runId,
      ...(row.name === undefined ? {} : { name: row.name }),
      ...(row.scriptText === undefined ? {} : { scriptText: row.scriptText }),
    }),
    status: synthesizeRunStatus(entry, row.status),
    ...(stopReason === undefined ? {} : { stopReason }),
    ...lineageFields(entry?.resumedFrom ?? row.resumedFrom, supersededByOf(entry, row)),
    ownedByThisSession,
    // Present only when true: absence reads as "no such doubt", while `false` would put a noise field on every row.
    ...(possiblyInterrupted ? { possiblyInterrupted: true } : {}),
    createdAt: row.timeCreated,
    updatedAt: row.timeUpdated,
  };
}

/**
 * A run with only an in-memory entry (the submit -> createRun microtask gap) -> the common section.
 *
 * Ownership is always true (it sits in this-session registry), so it never carries `possiblyInterrupted`. The timestamp is the
 * registration moment - not a fallback guess, but the real submission time of this run (the journal row writes the same millisecond
 * `Date.now()` when it lands).
 */
export function registryRunSummary(
  runId: string,
  entry: RunRegistryEntry,
): DynamicWorkflowRunSummary {
  return {
    runId,
    ...resolveDynamicWorkflowRunLabel({
      runId,
      ...(entry.name === undefined ? {} : { name: entry.name }),
      scriptText: entry.scriptText,
    }),
    status: synthesizeRunStatus(entry, undefined),
    ...(entry.terminal?.status === "stopped" ? { stopReason: entry.terminal.reason } : {}),
    ...lineageFields(entry.resumedFrom, supersededByOf(entry, undefined)),
    ownedByThisSession: true,
    createdAt: entry.startedAt.getTime(),
    updatedAt: (entry.completedAt ?? entry.startedAt).getTime(),
  };
}

/**
 * Only a completed run carries artifacts, and `undefined` artifacts = **the whole field absent** (same rule as the completion notification).
 *
 * The same priority as {@link snapshotOf}: the in-memory-terminal artifact is the **original value** this process just received from the engine,
 * and the journal result_json is its shape after one JSON round trip; the fallback to the latter happens only after the entry is evicted.
 * The value itself is **handed out as-is, not serialized** - the model-facing text projection has its only implementation in core, and a second one on the port would
 * produce "the same artifact looks different in the notification and in the tool".
 */
export function terminalResultField(
  status: RunStatus,
  entry: RunRegistryEntry | undefined,
  row?: { result?: unknown },
): { result?: unknown } {
  if (status !== "completed") return {};
  if (entry?.terminal?.status === "completed" && entry.terminal.artifact !== undefined) {
    return { result: entry.terminal.artifact };
  }
  // `result: null` is a legal artifact (`ask<T | null>` returns it), so the criterion is `!== undefined`
  // not truthiness - the decode side likewise writes this key only when the column is non-NULL.
  return row?.result === undefined ? {} : { result: row.result };
}

/**
 * errored always carries a failure; stopped carries one only for provider / interrupted (a user / model stop has no failure to speak of).
 * The journal `failure_json` is the **authority**: it carries the structured code, so `Interrupted` (the process died),
 * `ProviderStop` (a deterministic model-side error) and `DriverError` (the script truly failed) are distinguishable by the model - so
 * the code surfaces here as-is, never folded into one generic failure; the `ProviderStop` structured details surface along.
 */
export function terminalErrorField(
  status: RunStatus,
  entry: RunRegistryEntry | undefined,
  row?: { failure?: WorkflowErrorJson },
): { error?: DynamicWorkflowRunError } {
  if (status !== "errored" && status !== "stopped") return {};
  // In-memory terminal first: the settlement this process just received from the engine carries the original value (ProviderStop details complete); the journal row is
  // its shape after one JSON round trip; the fallback to the latter happens only after the entry is evicted.
  const memoryError =
    entry?.terminal?.status === "errored"
      ? entry.terminal.error
      : entry?.terminal?.status === "stopped"
        ? entry.terminal.error
        : undefined;
  if (memoryError !== undefined) {
    // A path that failed before engine construction (subprocess cannot spawn, constructor throws) puts a wrapped
    // plain Error in the registry - it may carry no code at runtime. Filed under DriverError instead of minting a new code: that-path failures
    // do come from the driving layer outside the engine.
    const code = typeof memoryError.code === "string" ? memoryError.code : "DriverError";
    const providerStop = (memoryError as { providerStop?: WorkflowErrorJson["providerStop"] })
      .providerStop;
    return {
      error: {
        code,
        message: memoryError.message,
        ...(providerStop === undefined ? {} : { providerStop }),
      },
    };
  }
  if (row?.failure !== undefined) {
    return {
      error: {
        code: row.failure.code,
        message: row.failure.message,
        ...(row.failure.providerStop === undefined
          ? {}
          : { providerStop: row.failure.providerStop }),
      },
    };
  }
  return {};
}

/**
 * One journal `log` event -> one port logTail entry.
 *
 * The message is bounded by {@link boundDynamicWorkflowRunEventPayload} instead of slicing here: the string cap
 * (2048) and the surrogate-safe truncation rule were already written once on the port side, and a second copy would diverge on some future tuning.
 * The query already pushed down the `type='log'` filter, so a non-log event can only come from implementation drift - then give an empty message instead of
 * crashing the whole detail face.
 */
export function toLogTailEntry(stored: StoredEvent): DynamicWorkflowRunLogEntry {
  const message = stored.event.type === "log" ? stored.event.message : "";
  const { payload } = boundDynamicWorkflowRunEventPayload({ message });
  return {
    sequence: stored.sequence,
    message: typeof payload.message === "string" ? payload.message : "",
    // The persisted moment passes the bound as-is; absent on an old journal without this column (the read side then gives no age).
    ...(stored.timeCreated === undefined ? {} : { at: stored.timeCreated }),
  };
}

/** Wait for settlement, but respect the caller signal (an interrupted wait does not mean the run is canceled). */
export async function settleOrAbort(
  settlement: Promise<unknown>,
  signal?: AbortSignal,
): Promise<void> {
  if (signal === undefined) {
    await settlement;
    return;
  }
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const onAbort = (): void => resolve();
    signal.addEventListener("abort", onAbort, { once: true });
    void settlement.then(
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      },
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      },
    );
  });
}

/**
 * The failure encoding orphan convergence writes (a host-level member the engine itself never produces). Persisted with `stopped(interrupted)`:
 * status + stopReason already say "process death interrupted"; this code is a second witness of the same fact (old rows have only it).
 */
export const INTERRUPTED_FAILURE_CODE: WorkflowErrorCode = "Interrupted";

/**
 * The only predicate of the resume gate: **stopped means resumable**,
 * except `superseded` - its unfinished work already belongs to the successor, and replaying would redo the same thing twice over the workspace the successor is changing;
 * errored / completed are not. {@link DynamicWorkflowRunSessionSummary.resumable} uses the same one -
 * if the UI re-derived it from status on its own, the two predicates would disagree one day: the button lit but the command refused.
 */
export function isResumableRecord(record: Pick<RunRecord, "status" | "stopReason">): boolean {
  return isResumableSettlement(record.status, record.stopReason);
}

/**
 * The "settlement fact" form of the same predicate: the `resumable` bit on the `run-settled` payload is computed by it (live by
 * toProgressPayload from the engine event, cold replay by the re-seed from the journal row); the reducer only transports.
 */
export function isResumableSettlement(status: RunStatus, stopReason?: RunStopReason): boolean {
  return status === "stopped" && stopReason !== "superseded";
}

/**
 * An enumeration row -> the session enumeration summary. All three things deliberately share sources with elsewhere:
 *   - `resumable` uses the same predicate as the resume gate ({@link isResumableRecord});
 *   - `label` uses the derivation chain shared by both read faces ({@link resolveDynamicWorkflowRunLabel}) - the enumeration face
 *     assembling its own fallback would show the same run under different names on `/dwf list` and the tool card;
 *   - `updatedAt` reads the row `timeUpdated` directly (`RunRecord` carries no time, hence the input is the enumeration row).
 */
export function toSessionSummary(
  row: DwfRunSessionListItem,
  entry?: RunRegistryEntry,
): DynamicWorkflowRunSessionSummary {
  const { label } = resolveDynamicWorkflowRunLabel({
    runId: row.runId,
    ...(row.name === undefined ? {} : { name: row.name }),
    ...(row.scriptText === undefined ? {} : { scriptText: row.scriptText }),
  });
  // The fourth read face walks the same priority ({@link synthesizeRunStatus}): a terminal row under a live entry is a foreign write,
  // the status reports running, and neither stop reason nor failure appears. Without this branch, the session list alone would show a run as "stopped"
  // while snapshot / list / detail all say it is running.
  const status = synthesizeRunStatus(entry, row.status);
  const stopReason = stopReasonOf(entry, row);
  const live = entry !== undefined && entry.terminal === undefined;
  return {
    runId: row.runId,
    ...(row.toolCallId === undefined ? {} : { toolCallId: row.toolCallId }),
    label,
    updatedAt: row.timeUpdated,
    status,
    ...(stopReason === undefined ? {} : { stopReason }),
    ...lineageFields(row.resumedFrom, supersededByOf(entry, row)),
    ...(live || row.failure?.code === undefined ? {} : { failureCode: row.failure.code }),
    ...(live || row.failure?.message === undefined ? {} : { failureMessage: row.failure.message }),
    resumable: isResumableSettlement(status, stopReason),
  };
}
