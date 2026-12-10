// ============================================================
// Dynamic Workflow Run Service: the three launch entries (submit / amend / resume) and "compile once"
// ============================================================
// dynamic-workflow-run-service.ts hit the oxlint max-lines cap (400 lines), so the `submit` /
// `resume` entries, together with the mintRunId they share, were split into this file (compileOnce split further into dynamic-workflow-run-compile.ts); the public surface is still exported from
// dynamic-workflow-run-service.ts. The two entries point in opposite directions and never share a gate (file-header invariant 1 there),
// but they share the same registry, the same parked table, and the same settlement bookkeeping - these three are handed in
// explicitly from the service through {@link DynamicWorkflowRunEntryContext}; this file holds no state of its own.

import { randomUUID } from "node:crypto";
import type {
  DynamicWorkflowRunAmendRequest,
  DynamicWorkflowRunAmendResult,
  DynamicWorkflowRunResumeResult,
  DynamicWorkflowRunSubmitRequest,
  DynamicWorkflowRunSubmitResult,
  TraceContext,
} from "@spark/contracts";
import {
  collectDiagnostics,
  createWorkflowProgram,
  type Caps,
  type ImportedRunCache,
  type RunSettlement,
} from "@spark/dynamic-workflow";
import { formatModelPickerValue } from "@spark/shared/model-selection";
import type { ModelSelection } from "@spark/shared/model-selection";
import {
  buildImportedCache,
  preflightAmendImport,
  rebuildImportedCacheForResume,
} from "./dynamic-workflow-import.js";
import {
  boundedResumeDiagnostics,
  compileOnce,
  compileProgram,
} from "./dynamic-workflow-run-compile.js";
import {
  openHoleIndexes,
  phaseNamesFromEvents,
  readRunHoleEvents,
} from "./dynamic-workflow-run-holes.js";
import { launchDynamicWorkflowRun } from "./dynamic-workflow-run-launch.js";
import {
  readRunLaunchAnchor,
  readRunModelBindings,
  readRunScriptPath,
  readRunSubagentModel,
  resolveLaunchAnchor,
  type RunLaunch,
} from "./dynamic-workflow-run-launch-anchor.js";
import { isResumableRecord, type RunRegistryEntry } from "./dynamic-workflow-run-observation.js";
import type { DynamicWorkflowRunServiceDeps } from "./dynamic-workflow-run-service.js";
import { workflowSubagentPermissionModeField } from "./workflow-actor-permission.js";
import type { WorkflowEscalationRegistry } from "./workflow-escalation-registry.js";
import { createWorkflowRunControl } from "./workflow-run-control.js";

/**
 * The service internal state the two entries need. All **references**, not copies: the registry and parked table are the service own,
 * `trackSettlement` is the service settlement bookkeeping (terminal into entry, failure normalization, settlement notification), and `caps` is the ceiling computed on the submit
 * path from the current concurrency probe (resume carries the caps in the journal record over, bypassing it).
 */
export interface DynamicWorkflowRunEntryContext {
  assertOpen(): void;
  deps: DynamicWorkflowRunServiceDeps;
  runs: Map<string, RunRegistryEntry>;
  escalations: WorkflowEscalationRegistry;
  /**
   * The caps of this launch. The input is the **requested** concurrency ceiling (the
   * `max_concurrency` of `CreateWorkflow` / `AmendWorkflow`, already normalized by the tool layer into a number or absence): absent means the default concurrency; given, floored, at least 1, no upper cap.
   */
  caps: (requestedMaxConcurrency?: number) => Caps;
  trackSettlement: (
    runId: string,
    entry: RunRegistryEntry,
    launched: Promise<RunSettlement>,
  ) => Promise<RunSettlement>;
}

/** The implementation body of `DynamicWorkflowRunPort.submit`: a brand-new run, no predecessor, no cache. */
export async function submitDynamicWorkflowRun(
  ctx: DynamicWorkflowRunEntryContext,
  request: DynamicWorkflowRunSubmitRequest,
): Promise<DynamicWorkflowRunSubmitResult> {
  const runId = startNewRun(ctx, {
    runId: mintRunId(),
    scriptText: request.scriptText,
    cwd: request.cwd,
    ...(request.name === undefined ? {} : { name: request.name }),
    ...(request.args === undefined ? {} : { args: request.args }),
    ...(request.parentSessionId === undefined ? {} : { parentSessionId: request.parentSessionId }),
    ...(request.toolCallId === undefined ? {} : { toolCallId: request.toolCallId }),
    ...(request.launchInputId === undefined ? {} : { launchInputId: request.launchInputId }),
    ...(request.phaseNames === undefined ? {} : { phaseNames: request.phaseNames }),
    ...(request.maxConcurrency === undefined ? {} : { maxConcurrency: request.maxConcurrency }),
    ...(request.subagentModel === undefined ? {} : { subagentModel: request.subagentModel }),
    ...(request.modelBindings === undefined ? {} : { modelBindings: request.modelBindings }),
    // The script file rides the same car as the sub-agent model: passed down as-is,
    // with no inference by the port - whether a draft was written is a tool-side fact, and absence means there really is no file.
    ...(request.scriptPath === undefined ? {} : { scriptPath: request.scriptPath }),
    ...(request.phaseAlongside === undefined ? {} : { phaseAlongside: request.phaseAlongside }),
    trace: request.trace,
  });
  return { ok: true, runId };
}

/**
 * The implementation body of `DynamicWorkflowRunPort.amend`.
 *
 * The order is the whole semantics:
 *   1. **Pre-check** the predecessor (exists AND boundaries complete) - on refusal nothing has moved and the predecessor keeps running;
 *   2. Mint a new id;
 *   3. When the predecessor is in flight, cancel it with `{ superseded: newRunId }` and **await its own settlement promise** - no timeout,
 *      no journal polling; the predecessor thereby settles as `stopped(superseded, supersededBy)`;
 *   4. Boundedly wait for the aborted turns to finish writing their tails, asking "which sessions are safe to count right now" - only that affects
 *      the continuation of in-flight asks; the boundaries of finished prefixes are journal facts (the full argument in the comment below);
 *   5. Build the cache from the settled predecessor - the pre-check has passed, so a refusal here can only be a host failure, rethrown;
 *   6. Launch down the same launch road as a brand-new submit, carrying `resumedFrom` and the cache.
 *
 * The old version answered `not_amendable` to `submit({resumeFrom})` against an in-flight predecessor, and the model could only TaskStop -> poll until
 * stopped -> resubmit, three steps; this method folds the stop and the settlement wait into the service, and the race disappears with them.
 */
export async function amendDynamicWorkflowRun(
  ctx: DynamicWorkflowRunEntryContext,
  request: DynamicWorkflowRunAmendRequest,
): Promise<DynamicWorkflowRunAmendResult> {
  const { deps, runs } = ctx;
  const preflight = preflightAmendImport(deps.journal, request.predecessorRunId);
  if (!preflight.ok) {
    deps.logger?.info?.("Dynamic workflow amend refused", {
      event: "dynamic_workflow.amend.refused",
      module: "bootstrap.app",
      predecessorRunId: request.predecessorRunId,
      reason: preflight.reason,
    });
    return { ok: false, reason: preflight.reason };
  }
  const predecessor = preflight.run;
  const runId = mintRunId();

  // The in-flight check looks at **this-process registry**, not the journal status: the journal says running while the registry has no such entry, meaning it is another
  // process (or a dead-process) run that this service can neither stop nor wait for - treat it as settled and let the import-builder terminal gate speak
  // (non-terminal throws, see below).
  const live = runs.get(request.predecessorRunId);
  let supersededRunId: string | undefined;
  if (live !== undefined && live.terminal === undefined) {
    live.controller.abort({ superseded: runId });
    // Wait for the predecessor own settlement promise (the same promise as waitForTask; trackSettlement guarantees it never rejects).
    await live.settlement;
    supersededRunId = request.predecessorRunId;
    deps.logger?.info?.("Dynamic workflow run superseded by an amendment", {
      event: "dynamic_workflow.amend.superseded",
      module: "bootstrap.app",
      predecessorRunId: request.predecessorRunId,
      runId,
    });
  }

  // The quiet gate (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "What is imported").
  //
  // Root cause: `dispose()` is synchronous - for a session with turns still in flight it only hangs a `state.turn.then(close, close)`
  // without waiting for it, and the engine settles immediately after `cancelAsk` aborts the turn. So the `await live.settlement` above
  // guarantees "the run settled", **not** "the aborted turns finished writing their tails". Counting the predecessor-session
  // messages at this moment could miss one, or count a message whose parts have not all landed - and that number becomes the continuation position
  // (`inFlight.messageBoundary`), which the driver uses for truncation copying. Finished prefixes are not in this class: their boundaries were
  // journaled at ask settlement - facts, not current observations.
  //
  // So ask the driver once "which sessions have gone quiet", and talk continuation only about quiet sessions. **This is not masking a race with a timeout**:
  // a session still unlanded by the deadline is not treated as quiet and kept in use - it just gets no `inFlight`, which is exactly the
  // behavior before this feature (the whole in-flight transcript discarded, the ask restarted from its complete prefix). We would rather lose one optimization
  // than truncate a transcript by a count that is still moving.
  //
  // Two cases wait zero seconds, because neither has a suspicious number to speak of:
  //   - This process has no live entry for that predecessor (settled long ago, or a dead-process row) -> with no driver, nothing is
  //     writing its sessions;
  //   - The whole assembly has no transcript access face -> no count can be produced at all, `inFlight` cannot arise (the builder likewise needs
  //     `messageCount` to talk continuation), and waiting would pay for nothing.
  // Both land on the same rule: "absent = all quiet" (see AmendImportOptions.quietSessions).
  const quietSessions =
    deps.actorTranscriptStore === undefined ? undefined : await live?.quiescence?.quietSessions();

  const built = await buildImportedCache(
    deps,
    request.predecessorRunId,
    quietSessions === undefined ? undefined : { quietSessions },
  );
  if (!built.ok) {
    // The pre-check just passed: the run exists, boundaries complete; a refusal here can only be "predecessor not terminal" - the registry says it is not in flight while
    // the journal says it is still running (held by another process). Not an input the model can fix - rethrown as a wiring failure.
    throw new Error(
      `dynamic workflow amend could not import from run ${request.predecessorRunId} after preflight: ${built.reason}`,
    );
  }

  // The usage starting point: read the row **once more after the predecessor settles**. The preflight copy is a snapshot from before the stop, and using it would miss the cost of the predecessor last few turns -
  // and amending an in-flight run happens to be the most common use of this road. A missing row counts as 0 (the predecessor was just swept).
  const settledPredecessor = deps.journal.getRun(request.predecessorRunId);
  const inheritedTokens = settledPredecessor?.spentTokens ?? 0;
  // Args carry over only when the caller says so explicitly (the GUI "configure" rerun reruns the predecessor own script - see the port field comment); the tool path
  // passes none, and the amendment goes without args as usual. When the predecessor has no args (an inline script / an old row), the whole field is absent.
  const inheritedArgs =
    request.inheritArgs === true && settledPredecessor?.args !== undefined
      ? settledPredecessor.args
      : undefined;

  startNewRun(ctx, {
    runId,
    scriptText: request.scriptText,
    cwd: request.cwd,
    inheritedTokens,
    // The display name carries over from the predecessor: an amendment is the next version of the same work, and a new name on the card and in notifications would only make the user think it is another workflow.
    ...(request.name !== undefined
      ? { name: request.name }
      : predecessor.name === undefined
        ? {}
        : { name: predecessor.name }),
    ...(inheritedArgs === undefined ? {} : { args: inheritedArgs }),
    ...(request.parentSessionId === undefined ? {} : { parentSessionId: request.parentSessionId }),
    ...(request.toolCallId === undefined ? {} : { toolCallId: request.toolCallId }),
    ...(request.phaseNames === undefined ? {} : { phaseNames: request.phaseNames }),
    // The concurrency ceiling is not inherited from the predecessor: "omitted means carry over from the predecessor" is the **tool-face** tri-state, and `AmendWorkflow`
    // resolveInput has already normalized it into a number or absence here (absent = the default concurrency). Were the port to inherit once more,
    // "lift the limit" (`null`) could never arrive here.
    ...(request.maxConcurrency === undefined ? {} : { maxConcurrency: request.maxConcurrency }),
    // The sub-agent model is likewise not inherited from the predecessor, the same argument as the concurrency ceiling above: "omitted means carry over from the predecessor" is the **tool-face**
    // tri-state, and `AmendWorkflow` resolveInput has already normalized it into a selection or absence here (absent = back to
    // the session model). Were the port to inherit once more, "back to the session model" (`null`) could never arrive here.
    ...(request.subagentModel === undefined ? {} : { subagentModel: request.subagentModel }),
    // Script-named models are likewise not inherited by the port from the predecessor: "a same-named one carries over the predecessor binding" is a tool-face rule, and AmendWorkflow
    // resolveInput has already normalized it into a table here.
    ...(request.modelBindings === undefined ? {} : { modelBindings: request.modelBindings }),
    // The script file is **never inherited from the predecessor**: an amendment records which file this-amendment script came from (a `path` submission is
    // that file, an inline submission is the draft just written). Carrying over the predecessor path would have the model edit the old script next time.
    ...(request.scriptPath === undefined ? {} : { scriptPath: request.scriptPath }),
    ...(request.phaseAlongside === undefined ? {} : { phaseAlongside: request.phaseAlongside }),
    trace: request.trace,
    imported: { cache: built.cache, resumedFrom: built.resumedFrom },
  });
  return { ok: true, runId, ...(supersededRunId === undefined ? {} : { supersededRunId }) };
}

interface StartNewRunInput {
  runId: string;
  scriptText: string;
  cwd: string;
  name?: string;
  args?: Record<string, unknown>;
  parentSessionId?: string;
  toolCallId?: string;
  launchInputId?: string;
  /** The script-declared phase table (both submit and amend pass it: an amendment uses the **new script** phase table). */
  phaseNames?: string[];
  /** The requested concurrency ceiling; absent means the default concurrency. Normalized inside {@link DynamicWorkflowRunEntryContext.caps}. */
  maxConcurrency?: number;
  /**
   * This-run sub-agent model. Absent means sub-agents run on the session model.
   * A structured selection comes in and is normalized into a picker string before persisting - see the comment in startNewRun.
   */
  subagentModel?: ModelSelection;
  /** Script-named models (name -> structured selection); normalized into canonical strings together with the sub-agent model before persisting. Absent means none named. */
  modelBindings?: Record<string, ModelSelection>;
  /**
   * The absolute path of this-run script file. Absent means this
   * run has no editable script file. Pure model-face metadata: it participates in neither execution nor the resume check.
   */
  scriptPath?: string;
  /** The "running simultaneously" table aligned with `phaseNames`; the subscript points into that table above, and the two come and go together. */
  phaseAlongside?: number[][];
  trace: TraceContext;
  /**
   * This-run usage starting point (the predecessor post-settlement `spentTokens`). Given on the amend path, absent on a brand-new submit (= 0).
   */
  inheritedTokens?: number;
  /** The amend path: lineage pointers and the import cache appear in pairs. */
  imported?: { cache: ImportedRunCache; resumedFrom: string };
}

/**
 * The launch tail shared by submit and amend: compile -> anchor -> registry entry -> fire-and-forget launch.
 * Returns the runId (synchronously: the registry entry exists before this function returns - see the comment below).
 */
function startNewRun(ctx: DynamicWorkflowRunEntryContext, input: StartNewRunInput): string {
  const { deps, runs, escalations } = ctx;
  const { imported, runId } = input;
  const compiled = compileOnce(input.scriptText);
  // The normalized ceiling is computed **exactly once**: it must both persist to dwf_run.caps_max_concurrency with EngineConfig and serve as
  // the registry-entry gap copy (the only place getTask / getRunDetail can read before the journal row appears).
  // Computing it twice would let the two read faces give different numbers at the exact moment the default changes.
  const caps = ctx.caps(input.maxConcurrency);
  // The canonical string form (`providerId/modelId[$reasoningLevel]`). The port takes a structured selection, while journal
  // events, the two read faces, and the progress payload all want one string - normalized once here, carried downstream throughout.
  const subagentModel =
    input.subagentModel === undefined ? undefined : formatModelPickerValue(input.subagentModel);
  // The binding table shares the same normalization point: structured selection -> canonical string; the same table is recorded into `run-launched` and into the entry.
  const modelBindings = formatModelBindings(input.modelBindings);

  // The launch anchor: an amendment carries the predecessor over, a direct launch uses the explicit value, a chat uses the active turn,
  // and with none of those, one is minted. The engine records it as run-launched in the run-minting life.
  // The script-declared phase table merges in alongside this-run sub-agent model and anchor: an amended continuation carries the predecessor inputId over,
  // but uses the **new script** phase table and never inherits the predecessor model, so neither goes into resolveLaunchAnchor.
  const launch: RunLaunch = {
    ...resolveLaunchAnchor({
      ...(input.launchInputId === undefined ? {} : { requested: input.launchInputId }),
      trace: input.trace,
      ...(deps.resolveLaunchInputId === undefined
        ? {}
        : { resolveLaunchInputId: deps.resolveLaunchInputId }),
      ...(imported === undefined
        ? {}
        : (() => {
            const predecessor = readRunLaunchAnchor(deps.journal, imported.resumedFrom);
            return predecessor === undefined ? {} : { predecessor };
          })()),
    }),
    ...(input.phaseNames === undefined ? {} : { phaseNames: input.phaseNames }),
    // The sub-agent model rides alongside the phase table (likewise not into resolveLaunchAnchor: an amendment never inherits the predecessor model).
    // Zero SQL - it lives inside this event, and `dwf_run` has no corresponding column (deliberately no migration).
    ...(subagentModel === undefined ? {} : { subagentModel }),
    // Script-named models ride alongside the sub-agent model (likewise not into resolveLaunchAnchor). Zero SQL.
    ...(modelBindings === undefined ? {} : { modelBindings }),
    // The sub-agent permission mode: read the session mode **at the run-minting moment** (docs/dynamic-workflow/launch.md "Permissions
    // inside a run"). Not into resolveLaunchAnchor - an amendment is a new run and never carries the predecessor over; resume does not walk here.
    ...workflowSubagentPermissionModeField(deps.permissionMode?.()),
    // The script file rides alongside the sub-agent model (likewise not into resolveLaunchAnchor: an amendment records the new-script file).
    // Zero SQL - it lives inside this event, and `dwf_run` has no corresponding column.
    ...(input.scriptPath === undefined ? {} : { scriptPath: input.scriptPath }),
    ...(input.phaseAlongside === undefined ? {} : { phaseAlongside: input.phaseAlongside }),
    // Which sites in the phase table are open holes (docs/execution-engine.md "Holes"): holes stand by name in the submitter-given
    // declaration table (9012 guarantees the names are mutually unique), and the subscripts are matched out by the compile-product open-hole names. No holes means the field is absent.
    ...(() => {
      const holes = openHoleIndexes(input.phaseNames, compiled.holes);
      return holes === undefined ? {} : { holes };
    })(),
  };

  // Registration must precede the start: a cancel can arrive at any moment after submit returns, and the background tracker
  // starts polling the snapshot right away - the registry is the only synchronous fact that "the run exists" (the journal dwf_run row
  // waits for engine construction, several microtasks later).
  const controller = new AbortController();
  // The live control face and the AbortController are built together and enter the entry together (see RunRegistryEntry.control):
  // "stop this run" and "change one setting of this run" are two channels that should both be usable from the same moment, and both must exist
  // before launch - a retune can arrive in any microtask after submit returns.
  const control = createWorkflowRunControl();
  const entry: RunRegistryEntry = {
    controller,
    control,
    startedAt: new Date(),
    ...(input.toolCallId === undefined ? {} : { toolCallId: input.toolCallId }),
    ...(input.parentSessionId === undefined ? {} : { parentSessionId: input.parentSessionId }),
    // The only item-key and label source the enumeration face can read before the journal row appears (see RunRegistryEntry).
    cwd: input.cwd,
    ...(input.name === undefined ? {} : { name: input.name }),
    scriptText: input.scriptText,
    // The effective concurrency ceiling (= the persisted copy). The same gap argument: `AmendWorkflow` resolveInput reads
    // getTask to judge "what to carry over", and amending a just-started run happens to land in this gap.
    maxConcurrency: caps.maxConcurrency,
    // The gap copy of the sub-agent model, same rule as the concurrency ceiling (see RunRegistryEntry.subagentModel). This is the
    // **only** normalization point of "structured selection -> canonical string": what is recorded into `run-launched` is it, and what the two read faces and
    // the `run-started` payload read is also it, so the format cannot fork among the three places.
    ...(subagentModel === undefined ? {} : { subagentModel }),
    // The gap copy of the binding table, same rule as the sub-agent model (see RunRegistryEntry.modelBindings).
    ...(modelBindings === undefined ? {} : { modelBindings }),
    // The gap copy of the script file, same rule as the sub-agent model (see RunRegistryEntry.scriptPath).
    ...(input.scriptPath === undefined ? {} : { scriptPath: input.scriptPath }),
    ...(imported === undefined ? {} : { resumedFrom: imported.resumedFrom }),
    // The hole fact table and the phase table (see RunRegistryEntry.holes / phaseNames): one completion swaps both for the effective-script ones.
    holes: compiled.holes,
    ...(input.phaseNames === undefined ? {} : { phaseNames: input.phaseNames }),
    // The gap copy of the usage starting point, same rule as the concurrency ceiling: before the journal row lands, the two read faces can only read usage from the entry,
    // and amending a just-started run happens to land in those few microtasks - reporting 0 would have the detail face say "this lineage spent nothing".
    ...(input.inheritedTokens === undefined ? {} : { inheritedTokens: input.inheritedTokens }),
    // The real settlement promise is swapped in below; a placeholder first, to satisfy the type (synchronously visible).
    settlement: Promise.resolve<RunSettlement>({ status: "stopped", reason: "user" }),
  };
  // amend/resume may already have crossed an await; after close, no new engine may be registered on the old owner.
  ctx.assertOpen();
  runs.set(runId, entry);

  // Fire-and-forget: never await settlement inside submit. The submit contract is "start and hand out the runId".
  entry.settlement = ctx.trackSettlement(
    runId,
    entry,
    launchDynamicWorkflowRun({
      caps,
      compiled,
      cwd: input.cwd,
      deps,
      // name walks the same metadata road as scriptText / cwd: launch -> harness hands it to EngineConfig as-is,
      // and the engine lands it on dwf_run.name at createRun. The service side deliberately does no second UPDATE backfill - that would
      // create a second writer of dwf_run (the same argument as file-header invariant 1).
      ...(entry.name === undefined ? {} : { name: entry.name }),
      // Args walk the same metadata road: launch -> harness -> EngineConfig (persisted to args_json) + the spawn
      // payload (the args global injected into the sandbox). An inline script has no args, and the whole field is absent.
      ...(input.args === undefined ? {} : { args: input.args }),
      ...(entry.parentSessionId === undefined ? {} : { parentSessionId: entry.parentSessionId }),
      escalationRegistry: escalations,
      control,
      runId,
      scriptText: input.scriptText,
      signal: controller.signal,
      ...(entry.toolCallId === undefined ? {} : { toolCallId: entry.toolCallId }),
      // The session-quiet probe is backfilled onto the entry: when this run is amended one day, that amend will ask it
      // (quietSessions in dynamic-workflow-import.ts). All three entries wire it, because which run becomes
      // a predecessor is only known in the future.
      onQuiescenceProbe: (probe) => {
        entry.quiescence = probe;
      },
      // Hole types read the entry **current** fact table: after a completion swaps the table, arrivals of new holes in the function body can still name their types.
      holeTypeOf: (siteId) => entry.holes?.find((hole) => hole.siteId === siteId)?.type,
      // The lineage pointers and the cache table go down in pairs (launch -> harness -> EngineConfig): the former lands on dwf_run
      // resumed_from (written once and for all by createRun); the latter lives only inside this execution.
      ...(imported === undefined
        ? {}
        : { importedCache: imported.cache, resumedFrom: imported.resumedFrom }),
      // The usage starting point walks the same road (launch -> harness -> EngineConfig): the engine writes the initial value of spent_tokens from it.
      ...(input.inheritedTokens === undefined ? {} : { inheritedTokens: input.inheritedTokens }),
      // The sub-agent model does not go down a road of its own: it is inside launch (see RunLaunch above), lands in the journal with the same `run-launched`,
      // and the launch side reads it back from the same object, resolving it into a selection for the actor-runtime factory.
      launch,
    }),
  );

  return runId;
}

/** The implementation body of `DynamicWorkflowRunPort.resume`. */
export async function resumeDynamicWorkflowRun(
  ctx: DynamicWorkflowRunEntryContext,
  runId: string,
): Promise<DynamicWorkflowRunResumeResult> {
  const { deps, runs, escalations } = ctx;
  const record = deps.journal.getRun(runId);
  if (record === undefined) return { ok: false, reason: "not_found" };
  // An in-process in-flight run with the same runId: the journal status is running, unresumable by nature; it gets its own reason because
  // it calls for a different action than "an unresumable terminal state" (wait for its settlement vs give up).
  const live = runs.get(runId);
  if (live !== undefined && live.terminal === undefined) {
    return { ok: false, reason: "already_running" };
  }
  // A run superseded by an amendment gets its own reason: a different action than "an unresumable terminal state" (go look at the successor vs give up).
  if (record.status === "stopped" && record.stopReason === "superseded") {
    return { ok: false, reason: "superseded" };
  }
  if (!isResumableRecord(record)) return { ok: false, reason: "not_resumable" };
  // scriptText persistence began with workflow-live-run; earlier records have no rerunnable script.
  if (record.scriptText === undefined) return { ok: false, reason: "script_missing" };

  // The journal text of an old run was written against the facade **of its time**, and after the rework it
  // may no longer type-check. compileOnce is a hard failure for a dirty script (that is the wiring-error channel), but a resume hitting it is
  // a user-expectable business branch - a structured refusal plus bounded diagnostics, with which the UI / TUI / tool face points at AmendWorkflow,
  // instead of a generic "execution failed". The diagnostics and the compilation that follows share one Program - still "compile once".
  const workflow = createWorkflowProgram(record.scriptText);
  const diagnostics = collectDiagnostics(workflow.program);
  if (diagnostics.length > 0) {
    deps.logger?.warn?.("Dynamic workflow resume refused: stored script no longer compiles", {
      diagnosticCount: diagnostics.length,
      event: "dynamic_workflow.resume.compile_failed",
      module: "bootstrap.app",
      runId,
    });
    return {
      ok: false,
      reason: "compile_failed",
      message: boundedResumeDiagnostics(runId, diagnostics),
    };
  }
  const compiled = compileProgram(record.scriptText, workflow);
  // The service-side prior check (the engine re-validates at construction, defense in depth): when the record itself was rewritten by an outside force (scriptText and
  // scriptHash no longer self-consistent), build no registry entry and do not start - a synchronous engine-side throw would book the entry as
  // a failed terminal, masking the fact that "the record is still repairable".
  if (record.scriptHash !== undefined && record.scriptHash !== compiled.scriptHash) {
    deps.logger?.warn?.("Dynamic workflow resume refused: script hash mismatch", {
      event: "dynamic_workflow.resume.script_hash_mismatch",
      expected: record.scriptHash,
      got: compiled.scriptHash,
      module: "bootstrap.app",
      runId,
    });
    return { ok: false, reason: "script_mismatch" };
  }

  // Resuming an amended run: rebuild the import cache.
  // Consumed hits are real rows in this-run journal and short-circuit on replay as usual; unconsumed imports live only in memory,
  // and without a rebuild they would become live reruns in this continuation. The rebuild and the submit-time build are the same pure function reading the same predecessor
  // journal, so determinism holds - the engine re-derives the divergence point from this-run record rows (reconcileRecorded in imported-cache.ts),
  // and the two sides cannot slip out of sync.
  //
  // **A rebuild failure never sinks the resume**: the predecessor journal is a survival dependency of the amended run, but only an acceleration structure -
  // losing it makes things costlier, never wrong. When the predecessor was swept or the boundary gate no longer passes, start without a cache as usual; unconsumed imports degrade into
  // live re-execution, while the run own journal rows still replay one by one.
  const rebuilt =
    record.resumedFrom === undefined
      ? undefined
      : await rebuildImportedCacheForResume(deps, {
          predecessorRunId: record.resumedFrom,
          runId,
        });

  // Swap the registry entry: same runId, new AbortController, new settlement promise - cancel is usable again from here.
  // Must precede launch (file-header invariant 5: the entry is the watcher prerequisite).
  const resumedSubagentModel = readRunSubagentModel(deps.journal, runId);
  const resumedModelBindings = readRunModelBindings(deps.journal, runId);
  const resumedScriptPath = readRunScriptPath(deps.journal, runId);
  // The phase table in effect right now: after a completion, the one on the last `hole-filled`; otherwise the `run-launched` declaration table.
  const resumedPhaseNames = phaseNamesFromEvents(readRunHoleEvents(deps.journal, runId));
  const controller = new AbortController();
  // Same rule as the submit road: a new entry = a new AbortController + a new control face. The previous-life handle is bound to the already-settled
  // engine; keeping it would have a retune talking to a dead engine.
  const control = createWorkflowRunControl();
  const entry: RunRegistryEntry = {
    controller,
    control,
    startedAt: new Date(),
    // The concurrency ceiling in effect for this run: **the resume road is row-authoritative** (an in-place retune already wrote the new value into
    // `caps_max_concurrency`, so the one on the row is the ceiling this life runs at). Copied into the entry so
    // `retuneConcurrency` and the two read faces keep one rule only - with an entry, read the entry.
    maxConcurrency: record.caps.maxConcurrency,
    ...(record.toolCallId === undefined ? {} : { toolCallId: record.toolCallId }),
    ...(record.parentSessionId === undefined ? {} : { parentSessionId: record.parentSessionId }),
    // The enumeration-face gap metadata (see RunRegistryEntry): the resume authority is the journal record,
    // and this is only the in-memory copy of the same fact. cwd shares its source with the launch value below.
    cwd: record.cwd ?? process.cwd(),
    ...(record.name === undefined ? {} : { name: record.name }),
    scriptText: record.scriptText,
    // The sub-agent model: read the event head once and copy it into the entry (see RunRegistryEntry.subagentModel). The value was written
    // once and for all onto `run-launched` in the run-minting life and never changes for the rest of this run, so the copy cannot fork from the event; once copied, the two read faces
    // keep one rule only - with an entry, read the entry; only a cold row scans the events.
    ...(resumedSubagentModel === undefined ? {} : { subagentModel: resumedSubagentModel }),
    // The binding table: the same read and the same argument as the sub-agent model.
    ...(resumedModelBindings === undefined ? {} : { modelBindings: resumedModelBindings }),
    // The script file: the same read and the same argument as the sub-agent model (written once in the run-minting life, unchanged thereafter; the copy cannot
    // fork from the event). After a resume, the two read faces therefore keep "with an entry, read the entry" as usual.
    ...(resumedScriptPath === undefined ? {} : { scriptPath: resumedScriptPath }),
    // The hole fact table comes from this compile of the (effective) script on the row; the phase table is read back from the events (for a completed run, the one on `hole-filled`).
    holes: compiled.holes,
    ...(resumedPhaseNames === undefined ? {} : { phaseNames: resumedPhaseNames }),
    settlement: Promise.resolve<RunSettlement>({ status: "stopped", reason: "user" }),
  };
  // amend/resume may already have crossed an await; after close, no new engine may be registered on the old owner.
  ctx.assertOpen();
  runs.set(runId, entry);

  entry.settlement = ctx.trackSettlement(
    runId,
    entry,
    launchDynamicWorkflowRun({
      holeTypeOf: (siteId) => entry.holes?.find((hole) => hole.siteId === siteId)?.type,
      // caps carry over from the journal record: spentTokens was accumulated against this set of caps,
      // and recomputing it would quietly move the goalposts.
      caps: record.caps,
      compiled,
      cwd: record.cwd ?? process.cwd(),
      deps,
      ...(record.name === undefined ? {} : { name: record.name }),
      // resume **replays** the stored args and never accepts new ones: a run identity includes its args,
      // the same discipline as "valid only for a byte-identical script". The resume entry deliberately has no args parameter,
      // so the only source here is the journal record; old rows without that column (absent -> the sandbox
      // reads `{}`). Changing args = a new run = a new confirmation window.
      ...(record.args === undefined ? {} : { args: record.args }),
      // The sub-agent model is not handed down either: it lives with the anchor on `run-launched`, written once and for all in the run-minting life, and the launch side
      // reads it back from the journal event head itself (the same read as the copy into the entry above). The same discipline as caps / args
      // - a run identity includes which model it runs on; resume replays the stored one and never accepts a new one.
      ...(record.parentSessionId === undefined ? {} : { parentSessionId: record.parentSessionId }),
      // Both entries share the same parked table (see the field comment above).
      escalationRegistry: escalations,
      // Unlike the parked table, the control face: **each entry builds its own** (it is bound to this-life engine and this-life seat gate).
      control,
      runId,
      scriptText: record.scriptText,
      signal: controller.signal,
      ...(record.toolCallId === undefined ? {} : { toolCallId: record.toolCallId }),
      // The same rule as submit / amend: a resumed run can still become the predecessor of a later amendment.
      onQuiescenceProbe: (probe) => {
        entry.quiescence = probe;
      },
      // resumedFrom is no longer handed down: createRun wrote it once and for all back at submission, and on the resume path the engine hits the existing
      // row and never walks createRun. Only the rebuilt cache needs to go down.
      ...(rebuilt === undefined ? {} : { importedCache: rebuilt }),
    }),
  );

  return {
    ok: true,
    runId,
    ...(record.toolCallId === undefined ? {} : { toolCallId: record.toolCallId }),
  };
}

/**
 * The run id. The charset must be safe: it goes into actor session ids, URLs, file paths, and logs, so only
 * `[A-Za-z0-9-]` (the randomUUID output charset) - never `#`/`@`/`/`.
 */
function mintRunId(): string {
  return `dwfrun-${randomUUID()}`;
}

/** The only normalization point of the binding table: structured selection -> canonical picker string. An empty table means the same as absent (no empty-shell key). */
function formatModelBindings(
  bindings: Record<string, ModelSelection> | undefined,
): Record<string, string> | undefined {
  if (bindings === undefined) return undefined;
  const entries = Object.entries(bindings);
  if (entries.length === 0) return undefined;
  return Object.fromEntries(
    entries.map(([name, selection]) => [name, formatModelPickerValue(selection)]),
  );
}
