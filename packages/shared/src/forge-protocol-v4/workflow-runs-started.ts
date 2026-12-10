// ============================================================
// The `run-started` branch of the workflowRuns reduction
// ============================================================
// Split out of workflow-runs-reducer.ts (max-lines gate): the main reducer keeps only the switch dispatch, with the same precedent as
// `concurrency-changed` / `phase-entered`. This event has the most to say: the re-arming semantics of resume,
// the lineage pointer, and this run's own concurrency bound: and the three are related to each other: the second `run-started` of the same runId
// must both clear the settlement afterimage of the previous generation, and not wipe the shared cap learned in the process back to the default concurrency.

import { reduceRunStartedConcurrency } from "./workflow-runs-concurrency.js";
import { workflowRunTablesForNewLife } from "./workflow-runs-eviction.js";
import { withoutWaitingHoles } from "./workflow-runs-holes.js";
import { readRunIdField } from "./workflow-runs-lineage.js";
import { WORKFLOW_RUNS_LIMITS, type WorkflowRunState } from "./workflow-runs.js";

/**
 * The subagent model on the payload (canonical string `providerId/modelId[$reasoningLevel]`).
 * Over the bound the whole entry is dropped rather than truncated: a shortened model id is a false statement, and it is better to show nothing.
 */
function readSubagentModel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text.length > 0 && text.length <= WORKFLOW_RUNS_LIMITS.maxSubagentModelLength
    ? text
    : undefined;
}

/**
 * `run-started` -> the run goes back to running, usage is zeroed, and the settlement afterimage of the previous generation is stripped clean.
 *
 * resume fix:
 * The same runId may run-started again (in-process cancel -> resume). Spreading as is would leave the previous generation's
 * settlement afterimage (error / resultPreview) hanging on a running run: the journal side's clearing
 * semantics (updateRunStatus clears settlement on a non-terminal state) correspond on the projection side to exactly these lines of stripping.
 * Parked escalation questions likewise belong to "the afterimage of the previous generation", and have even less reason to live on than the settlement afterimage: those questions
 * hang on the previous generation's parked deferred, and were already rejected together with cancelAsk at cancel. In the new generation the corresponding
 * ask reruns, the actor asks again, and gets a **new qid**: keeping the old one would only make the sidebar show a question that will never
 * get an answer and that nobody is waiting for any more.
 * `resumable` likewise belongs to the settlement facts of the previous generation: once a resume starts running, it is no longer resumable.
 *
 * Usage is replaced whole by a zero object, so **the two counters of rejected instances (`nodesUnlisted` / `nodesUnlistedSettled`)
 * are also zeroed with it**: which is exactly the semantics they need: re-arming re-sends the whole script prefix (cached
 * settle of completed instances, queued of new instances), and not zeroing would add together the "steps not in the table" of two generations. See workflow-runs-caps.ts.
 * For the same reason `unlistedByPhase` is cleared (that is where the previous generation's bound was spent), and **for a run that overflowed, both tables are cleared too**
 * : the rule and reason are in workflowRunTablesForNewLife of workflow-runs-eviction.ts.
 *
 * `concurrency` is **not** among those stripped: it is not an afterimage of the previous generation, but a fact about the concurrency this run runs under
 * (both bounds), and the shared bucket side is even the process-level current state. The rule is in workflow-runs-concurrency.ts.
 * `subagentModel` likewise, and even harder: it is a condition the user set for this run, and a resume re-arm carries the same value.
 */
export function reduceRunStarted(
  run: WorkflowRunState,
  payload: Record<string, unknown>,
): WorkflowRunState {
  const {
    error: staleError,
    resultPreview: staleResultPreview,
    pendingQuestions: staleQuestions,
    resumable: staleResumable,
    stopReason: staleStopReason,
    unlistedByPhase: staleUnlisted,
    ...rebased
  } = run;
  void [
    staleError,
    staleResultPreview,
    staleQuestions,
    staleResumable,
    staleStopReason,
    staleUnlisted,
  ];
  // The lineage pointer arrives with `run-started` (the CLI derives it from launch arguments or journal rows); a re-arm carries the same value, so just carry it over.
  const resumedFrom = readRunIdField(payload.resumedFrom) ?? rebased.resumedFrom;
  // Subagent model: "this run's own condition" of the same family as `limit`, arriving only with
  // this event. When unreadable fall back to the known value: an old CLI does not send this key, and wiping a model already displayed is the worst of the degradations:
  // the run looks like it changed models, when in fact it only lacks a field. Absent means the whole key is not there (not undefined).
  const subagentModel = readSubagentModel(payload.subagentModel) ?? rebased.subagentModel;
  // Parked blanks and parked questions likewise belong to the afterimage of the previous generation (workflow-runs-holes.ts): when a resume reruns to that site it sends again
  // a `hole-reached`; a blank that has been filled is code connected into the run, and is kept across generations.
  return reduceRunStartedConcurrency(
    {
      ...withoutWaitingHoles(rebased as WorkflowRunState),
      ...(resumedFrom === undefined ? {} : { resumedFrom }),
      ...(subagentModel === undefined ? {} : { subagentModel }),
      status: "running",
      usage: { spentTokens: 0, nodesUsed: 0 },
      ...workflowRunTablesForNewLife(run),
    },
    payload,
  );
}
