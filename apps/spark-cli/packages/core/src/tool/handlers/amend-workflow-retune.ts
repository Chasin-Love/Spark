// ============================================================
// AmendWorkflow: changing only concurrency takes effect in place
// ============================================================
// docs/dynamic-workflow/launch.md 'Changing only the parallelism of a live run'; how the engine and driver sides
// absorb the new cap is in docs/dynamic-workflow/concurrency.md 'Retuning a live run'.
//
// A call 'carrying only `run_id` and `max_concurrency`, with the predecessor alive' **is not an amendment**: it moves one number in place,
// the run keeps its id, subagents, transcript and in-flight asks; nothing stops, nothing is replaced, not one window opens.
// The reason for splitting out of amend-workflow.ts is the same as amend-workflow-source.ts (the 400-line discipline + each owning one stretch):
// that side is the amendment's handler; this side is this route's entirety - the judgment, the port call, the model-facing copy, and the facts
// that must be re-read when a settlement race falls back to a real amendment.

import {
  AmendWorkflowInputSchema,
  isAmendWorkflowOwnedPredecessor,
  type AmendWorkflowInput,
  type AmendWorkflowPredecessor,
  type CreateWorkflowOutput,
  type DynamicWorkflowRunPort,
  type DynamicWorkflowRunRetuneResult,
} from "@spark/contracts";
import type { ToolExecutionContext, ToolHandlerFailure } from "../types.js";
import {
  AMEND_WORKFLOW_ERROR_CODE,
  describePredecessor,
  resolveAmendMaxConcurrency,
  resolveAmendScript,
} from "./amend-workflow-source.js";
import { normalizeWorkflowMaxConcurrency } from "./create-workflow-source.js";
import { workflowRunNotFoundFailure } from "./workflow-run-introspection.js";

/**
 * 'Nothing but concurrency changed' (docs/dynamic-workflow/launch.md): judges the **input's shape**, not the new fields.
 * `script`, `path`, `subagent_model` and `name`, whatever they carry, send this call down the amendment path -
 * each of them may change what will run, and this path's premise is 'the same script and the same subagents still run'.
 *
 * The normalized input applies too: the amendment path always settles a script, so 'no script, yet concurrency' can only be
 * an in-place concurrency retune.
 */
export function isConcurrencyOnlyAmend(model: AmendWorkflowInput): boolean {
  return (
    model.max_concurrency !== undefined &&
    model.script === undefined &&
    model.path === undefined &&
    model.subagent_model === undefined &&
    model.name === undefined
  );
}

/**
 * The routing judgment inside resolveInput (docs/dynamic-workflow/launch.md: routing lives in the one step that knows both halves
 * of the condition). A hit returns the normalized input **without a script** - prepareApproval then lets it through and the handler calls
 * `retuneConcurrency`; a miss returns `undefined`, and the caller proceeds with an amendment as usual.
 *
 * All three preconditions are required: the input shape changes only concurrency, the predecessor is alive (both `pending` and `running` are tried, liveness is the port's
 * word), and the port can absorb this control surface. When the port lacks `retuneConcurrency` (old hosts), this path does not exist, and the call
 * lands as today's amendment as-is - including the confirmation window for someone else's run.
 */
export function resolveConcurrencyRetuneRoute(options: {
  model: AmendWorkflowInput;
  port: DynamicWorkflowRunPort;
  predecessor: AmendWorkflowPredecessor;
  /** The cap on the predecessor snapshot; absent means it runs at the default concurrency.*/
  inherited: number | undefined;
}): { result: true; input: AmendWorkflowInput } | ToolHandlerFailure | undefined {
  const { model, port, predecessor } = options;
  if (!isConcurrencyOnlyAmend(model)) return undefined;
  if (predecessor.status !== "pending" && predecessor.status !== "running") return undefined;
  if (typeof port.retuneConcurrency !== "function") return undefined;

  // The tri-state is **not** normalized here: `null` must reach the port as-is (see resolveAmendMaxConcurrency's comment).
  const requested = model.max_concurrency ?? null;
  const defaultConcurrency = port.defaultConcurrency?.();
  const unchanged = refuseUnchangedBound(
    model.run_id,
    requested,
    options.inherited,
    defaultConcurrency,
  );
  if (unchanged !== undefined) return unchanged;
  return {
    result: true,
    input: { run_id: model.run_id, max_concurrency: requested, predecessor },
  };
}

/**
 * An equal value settles right here - before hooks, before the confirmation window, the port untouched. When the default concurrency is unreadable (old hosts lack
 * `defaultConcurrency`), `null` cannot be converted into a number, so this net steps aside and the port itself answers `unchanged`.
 */
function refuseUnchangedBound(
  runId: string,
  requested: number | null,
  inherited: number | undefined,
  defaultConcurrency: number | undefined,
): ToolHandlerFailure | undefined {
  const current = inherited ?? defaultConcurrency;
  const next = requested === null ? defaultConcurrency : normalizeWorkflowMaxConcurrency(requested);
  if (current === undefined || next === undefined || current !== next) return undefined;
  return retuneUnchangedFailure(runId, current, defaultConcurrency);
}

/**
 * The handler-side body: calls the port and translates the three replies into model-facing results.
 *
 * Returning `undefined` has exactly one meaning - the port answered `not_live` (or the host lacks this control surface entirely), and this call
 * now describes an amendment; whether to do it is for {@link resolveRetuneFallbackAmend} to decide.
 */
export async function runConcurrencyRetune(
  parsed: AmendWorkflowInput,
  context: ToolExecutionContext,
): Promise<CreateWorkflowOutput | ToolHandlerFailure | undefined> {
  const port = context.dynamicWorkflowRunPort;
  if (port === undefined || typeof port.retuneConcurrency !== "function") return undefined;
  const answer = await port.retuneConcurrency({
    runId: parsed.run_id,
    // The routing judgment already guarantees 'a number or null' here; `?? null` merely reads an absence that bypassed normalization as 'back to default'.
    maxConcurrency: parsed.max_concurrency ?? null,
  });
  if (answer.ok) {
    return {
      diagnostics: [],
      ok: true,
      // It does not enter the background tracker: the run is already in it, and it is the same run throughout - there is no `backgrounded`
      // contract to speak of and no compile artifact to draw (docs/dynamic-workflow/launch.md). `retuned` is the **explicit**
      // discriminating block: consumers must not guess by 'ok and no status' - that shape has other sources.
      response: retuneResponse(parsed.run_id, answer),
      retuned: {
        runId: parsed.run_id,
        maxConcurrency: answer.maxConcurrency,
        previous: answer.previous,
        defaultConcurrency: answer.defaultConcurrency,
      },
    } satisfies CreateWorkflowOutput;
  }
  if (answer.reason === "unchanged") {
    return retuneUnchangedFailure(parsed.run_id, answer.current, port.defaultConcurrency?.());
  }
  return undefined;
}

/**
 * The settlement race (docs/dynamic-workflow/launch.md 'When the port says `not_live`'): the same input now
 * describes an amendment. Feasibility hangs on one thing - **whether that amendment would have opened a window**.
 *
 * This session's own run, not stopped by the user's own hand: the owner rule opens no window anyway, so amend as usual, with script and compile deferred
 * to this moment (a missing script or a failed compile reports by the amendment's own refusals). Someone else's run, or a user-stopped run: refuse.
 * This path never opened a window, so 'nothing was approved' must not be stretched into 'start another run'.
 */
export async function resolveRetuneFallbackAmend(
  parsed: AmendWorkflowInput,
  context: ToolExecutionContext,
): Promise<{ result: true; input: AmendWorkflowInput } | ToolHandlerFailure> {
  const port = context.dynamicWorkflowRunPort;
  // The facts must be re-read: the run just settled between the liveness judgment and the port call, and the copy in the input still says 'running'.
  const snapshot = port === undefined ? undefined : await port.getTask(parsed.run_id);
  if (snapshot === undefined) return predecessorNotFoundFailure(parsed.run_id);
  const predecessor = describePredecessor(snapshot, context.sessionId);
  if (!isAmendWorkflowOwnedPredecessor(predecessor)) {
    // Not-yet-settled (pending, engine not built) and settled are two different statements, but the next step is the same: call once more.
    return predecessor.status === "pending" || predecessor.status === "running"
      ? notRetunableFailure(parsed.run_id)
      : runSettledFailure(parsed.run_id);
  }
  const script = await resolveAmendScript({
    model: parsed,
    cwd: context.workingDirectory,
    port,
    predecessorScriptPath: snapshot.scriptPath,
  });
  if (!script.result) return script;
  return {
    result: true,
    input: AmendWorkflowInputSchema.parse({
      run_id: parsed.run_id,
      ...script.fields,
      // Falling back to an amendment returns to 'a number or none': this call gave the value explicitly, with nothing to inherit.
      ...resolveAmendMaxConcurrency(parsed.max_concurrency, undefined),
      predecessor: {
        ...predecessor,
        ...(script.inherited ? { script_inherited: true as const } : {}),
      },
    }) as AmendWorkflowInput,
  };
}

/** The predecessor does not exist: same source and same wording as resolveInput's (a mistyped run id deserves exactly one phrasing).*/
function predecessorNotFoundFailure(runId: string): ToolHandlerFailure {
  const base = workflowRunNotFoundFailure(runId);
  return {
    ...base,
    message: `${base.message} Nothing was stopped or created: \`run_id\` pointed at a run that does not exist — pass an existing run's ID (see ListWorkflowRuns), or start a fresh run with CreateWorkflow.`,
  };
}

/** The currently effective bound read as one sentence; equal to the default concurrency means 'no bound of its own'.*/
function describeBoundInForce(
  bound: number | undefined,
  defaultConcurrency: number | undefined,
): string {
  if (bound === undefined || bound === defaultConcurrency) {
    return defaultConcurrency === undefined
      ? "already runs at the default parallelism"
      : `already runs at the default parallelism (at most ${defaultConcurrency} subagents at once)`;
  }
  return bound === 1
    ? "already runs at most 1 subagent at once"
    : `already runs at most ${bound} subagents at once`;
}

/** Same value: nothing written, nothing stopped; the refusal names the bound in effect right now.*/
export function retuneUnchangedFailure(
  runId: string,
  current: number | undefined,
  defaultConcurrency: number | undefined,
): ToolHandlerFailure {
  return {
    result: false,
    errorCode: AMEND_WORKFLOW_ERROR_CODE.RETUNE_UNCHANGED,
    message: `workflow_retune_unchanged: run ${runId} ${describeBoundInForce(current, defaultConcurrency)}, so there is nothing to change. Nothing was stopped, created or changed — pass a different \`max_concurrency\`, or a revised script if you meant to amend the run.`,
  };
}

/** Someone else's run, already settled: call once more, and that call runs the amendment from the top, including the confirmation window it demands.*/
export function runSettledFailure(runId: string): ToolHandlerFailure {
  return {
    result: false,
    errorCode: AMEND_WORKFLOW_ERROR_CODE.RUN_SETTLED,
    message: `workflow_run_settled: run ${runId} settled before the new parallelism limit could take hold, so there is nothing running to retune. Nothing was stopped, created or changed — call AmendWorkflow again if you want a new run of it under that limit.`,
  };
}

/** Someone else's run this agent never held (`pending`, engine not yet built): the same next step.*/
export function notRetunableFailure(runId: string): ToolHandlerFailure {
  return {
    result: false,
    errorCode: AMEND_WORKFLOW_ERROR_CODE.NOT_RETUNABLE,
    message: `workflow_run_not_retunable: run ${runId} is not being executed by this agent, so its parallelism cannot be changed in place. Nothing was stopped, created or changed — call AmendWorkflow again if you want a new run of it under that limit.`,
  };
}

/**
 * The model-facing reply (docs/dynamic-workflow/launch.md): **names one run, no successor** - the model uses exactly this to
 * tell which path its call took, without being told the routing itself. When the bound equals the default concurrency it notes '(default)', the same
 * line `CreateWorkflow` draws.
 *
 * Warning: this text is the **only** fact that survives v4: this path has no display payload (the `retuned` block ends inside the
 * process; the protocol's `toolOutputSchema` carries only text / display / truncated), and the tool card draws it as a whole line. So it
 * must be self-sufficient - name the run, name the current bound, say there is no new run - and stable: changing words equals changing the UI.
 * Each of the two bounds has a verbatim test pinned in core/tests/amend-workflow-permission.test.ts.
 */
function retuneResponse(
  runId: string,
  answer: Extract<DynamicWorkflowRunRetuneResult, { ok: true }>,
): string {
  const count =
    answer.maxConcurrency === 1
      ? "at most 1 subagent runs at once"
      : `at most ${answer.maxConcurrency} subagents run at once`;
  const bound =
    answer.maxConcurrency === answer.defaultConcurrency ? `${count} (the default)` : count;
  return `Applied to the running run ${runId}; ${bound}. Run ${runId} keeps running under it: nothing was stopped and no new run was started.`;
}
