// ============================================================
// GetWorkflowRun's `<summary>`: the situation in one sentence
// ============================================================
//
// This sentence is **deterministically** assembled from structured fields with no model involved: the same snapshot always assembles the same sentence,
// so it can be pinned verbatim and never changes its mind between two reads. It answers the three things the reader truly asks -
// where is this run, is it moving, is anything waiting for me - and the blocks below expand those three answers.
//
// One discipline runs through: **unknown means unsaid**. No timestamp, no age; no stages, no stage position;
// the parked table unreadable, say 'unknown' outright - never standing 0 or "unknown" in for a fact.

import type { GetWorkflowRunOutput } from "@spark/contracts";
import { GET_WORKFLOW_RUN_SUMMARY_MAX_CHARS } from "@spark/contracts";
import {
  formatRelativeAge,
  formatWorkflowRunCount,
  formatWorkflowRunDuration,
} from "./workflow-run-introspection.js";

/** The facts the summary reads = the whole output minus the summary itself (the handler mints the output first, then assembles this sentence from it).*/
export type WorkflowRunSummaryFacts = Omit<GetWorkflowRunOutput, "summary">;

/** The three terminal words: the run has no next action (same set as the port's terminal judgment).*/
const TERMINAL_STATUSES: ReadonlySet<string> = new Set(["completed", "errored", "stopped"]);

/** Past the character budget, whole sentences drop, and only when nothing more can drop is it hard-cut - the ellipsis keeps one character.*/
const SUMMARY_ELLIPSIS = "…";

export function buildWorkflowRunSummary(run: WorkflowRunSummaryFacts): string {
  const now = run.generatedAt;
  const terminal = TERMINAL_STATUSES.has(run.status);

  // The first two sentences are the skeleton (where this run is + which step it reached), never dropped under any budget.
  const required = [
    `${statusClause(run, now, terminal)}${phaseClause(run)}.`,
    `${stepsClause(run, terminal)}.`,
  ];
  const optional = [
    failureClause(run),
    questionsClause(run),
    holesClause(run),
    progressClause(run, now, terminal),
    deliverableClause(run),
    ownershipClause(run),
  ].filter((clause): clause is string => clause !== undefined);

  const sentences = [...required, ...optional];
  while (
    sentences.length > required.length &&
    sentences.join(" ").length > GET_WORKFLOW_RUN_SUMMARY_MAX_CHARS
  ) {
    sentences.pop();
  }
  const text = sentences.join(" ");
  if (text.length <= GET_WORKFLOW_RUN_SUMMARY_MAX_CHARS) return text;
  return `${text.slice(0, GET_WORKFLOW_RUN_SUMMARY_MAX_CHARS - SUMMARY_ELLIPSIS.length)}${SUMMARY_ELLIPSIS}`;
}

/** Status + how long it has run / how long ago it ended.*/
function statusClause(run: WorkflowRunSummaryFacts, now: number, terminal: boolean): string {
  const elapsed = formatWorkflowRunDuration(run.updatedAt - run.createdAt);
  if (!terminal) {
    return run.status === "pending"
      ? "Pending, not dispatched yet"
      : `Running for ${formatWorkflowRunDuration(now - run.createdAt)}`;
  }
  if (run.status === "completed") return `Completed in ${elapsed}`;
  if (run.status === "errored") return `Errored after ${elapsed}`;
  // stopped: first say how long ago it stopped (the reader judges 'is this still fresh'), then how long it ran in total.
  const reason = run.stopReason === undefined ? "stopped" : run.stopReason;
  const endedAge = formatRelativeAge(now, run.updatedAt);
  const ended = endedAge === undefined ? "" : ` ${endedAge}`;
  return `Stopped (${reason})${ended} after ${elapsed}`;
}

/**
 * The stage position. A living run (or a terminal one with stages still unsealed) says 'N of M'; a fully walked one says only the total -
 * for a finished run, 'in stage 4' is a sentence with no information. With no stages in the script, the sentence never appears.
 */
function phaseClause(run: WorkflowRunSummaryFacts): string {
  const phases = run.phases;
  if (phases === undefined || phases.length === 0) return "";
  const index = phases.findIndex(
    (phase) => phase.state === "current" || phase.state === "unfinished",
  );
  if (index < 0) {
    // Only walked stages count: an `ahead` stage has not happened, and counting it would state undone work as done.
    const entered = phases.filter((phase) => phase.state !== "ahead").length;
    return `, across ${entered} phase${entered === 1 ? "" : "s"}`;
  }
  return `, in phase ${index + 1} of ${phases.length} (${phases[index]!.name})`;
}

/** The step count. `nodesObserved` is the persisted-node row count, never masquerading as 'total steps' - a dynamic workflow has no static total.*/
function stepsClause(run: WorkflowRunSummaryFacts, terminal: boolean): string {
  const settled = run.usage.nodesCompleted + run.usage.nodesFailed;
  const leftover = run.health.leftoverRunning;
  if (terminal && leftover !== undefined && leftover > 0) {
    return `${settled} of ${run.usage.nodesObserved} dispatched steps settled; ${leftover} ${
      leftover === 1 ? "was" : "were"
    } still running ${leftoverEnding(run, leftover)}`;
  }
  if (terminal) {
    const failed = run.usage.nodesFailed > 0 ? `, ${run.usage.nodesFailed} failed` : "";
    return `${settled} step${settled === 1 ? "" : "s"} settled${failed}, ${formatWorkflowRunCount(
      run.usage.spentTokens,
    )} tokens`;
  }
  const running =
    run.usage.nodesRunning > 0 ? `, ${run.usage.nodesRunning} running${runningBreakdown(run)}` : "";
  return `${settled} of ${run.usage.nodesObserved} dispatched steps settled${running}`;
}

/**
 * How unsettled steps came to be, decided by the stop reason. This once uniformly said 'the process exited, redispatch on resume': a superseded-by-amendment run's
 * process is perfectly fine and resume would be refused (the same output's `<superseded>` says so) - the reader got two opposite sentences.
 */
function leftoverEnding(run: WorkflowRunSummaryFacts, leftover: number): string {
  if (run.stopReason === "superseded") {
    return `when the run was superseded; the new run owns ${leftover === 1 ? "it" : "them"}`;
  }
  if (run.status === "errored") return "when the run ended";
  if (run.stopReason === undefined || run.stopReason === "interrupted") {
    return "when the owning process exited and will be re-dispatched on resume";
  }
  return "when the run stopped and will be re-dispatched on resume";
}

/**
 * What the in-flight steps are each doing (the roster's phase counts). When the roster is unreadable, the whole parenthesis never appears.
 *
 * **Invariant**: a subagent in a live phase (`executing` / `waiting` / `parked`) has exactly one ask row still marked
 * `running` under its name - `waiting` means that ask awaits a slot or backs off, `parked` means it stands at a question,
 * and neither's rows are settled yet. So these three numbers are a **partition** of `usage.nodesRunning` and must add up to it.
 * If the numbers inside the parenthesis do not match those outside, whoever made the data hand-built a journal that cannot exist in reality.
 */
function runningBreakdown(run: WorkflowRunSummaryFacts): string {
  const counts = { executing: 0, waiting: 0, parked: 0 };
  for (const subagent of run.subagents) {
    if (subagent.state === "executing") counts.executing += 1;
    else if (subagent.state === "waiting") counts.waiting += 1;
    else if (subagent.state === "parked") counts.parked += 1;
  }
  const parts = (Object.keys(counts) as (keyof typeof counts)[])
    .filter((key) => counts[key] > 0)
    .map((key) => `${counts[key]} ${key}`);
  return parts.length === 0 ? "" : ` (${parts.join(", ")})`;
}

/**
 * Pending questions. **'Unknown' is a sentence that must be said aloud**: when reading a run under another process's name, 'nobody is waiting'
 * and 'cannot be queried' look identical, and the two are completely different next steps for the model.
 */
function questionsClause(run: WorkflowRunSummaryFacts): string | undefined {
  if (!run.health.pendingQuestionsKnown) return "Pending questions are unknown from this session.";
  const count = run.pendingQuestions?.length ?? 0;
  if (count === 0) return undefined;
  return `${count} question${count === 1 ? "" : "s"} awaiting your answer.`;
}

/** Waiting holes (docs/dynamic-workflow/launch.md 'The `FillWorkflowHole` tool'): the same kind of 'awaiting you' as pending questions.*/
function holesClause(run: WorkflowRunSummaryFacts): string | undefined {
  const count = (run.holes ?? []).filter((hole) => hole.state === "waiting").length;
  if (count === 0) return undefined;
  return `${count} hole${count === 1 ? "" : "s"} awaiting your code.`;
}

/** When it was last observed moving; when stalled, the word is said.*/
function progressClause(
  run: WorkflowRunSummaryFacts,
  now: number,
  terminal: boolean,
): string | undefined {
  if (terminal) return undefined;
  const age = formatRelativeAge(now, run.health.lastProgressAt);
  if (age === undefined) return undefined;
  return run.health.stalledSince === undefined
    ? `Last progress ${age}.`
    : `Stalled, last progress ${age}.`;
}

/** The failure code enters the summary: the model uses it to tell 'the process died' from 'the script truly failed', which decides its next route.*/
function failureClause(run: WorkflowRunSummaryFacts): string | undefined {
  if (run.error === undefined) return undefined;
  if (run.status !== "errored" && run.stopReason !== "provider") return undefined;
  return `Failure: ${run.error.code}.`;
}

/**
 * The deliverable (completed only): the reader is pointed at the one thing, not a list of artifacts.
 *
 * The title takes **no quotes**: this sentence eventually enters `<summary>` through XML-ish escaping, and that escape table turns `"` into
 * `&quot;` - a pair of quotes added for readability would become two lumps of entities before the model's eyes. The kind in parentheses already brackets the title.
 */
function deliverableClause(run: WorkflowRunSummaryFacts): string | undefined {
  if (run.status !== "completed") return undefined;
  const primary = run.artifacts?.find((artifact) => artifact.primary === true);
  if (primary === undefined) return undefined;
  return `Deliverable: ${primary.title ?? primary.id} (${primary.kind}, primary).`;
}

/** A run not owned by this session: no notification will come, and TaskOutput cannot see it - the summary's first sentence must state the ownership.*/
function ownershipClause(run: WorkflowRunSummaryFacts): string | undefined {
  return run.ownedByThisSession ? undefined : "Owned by another session.";
}
