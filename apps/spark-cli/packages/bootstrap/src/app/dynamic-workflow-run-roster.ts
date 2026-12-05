// ============================================================
// Dynamic Workflow Run **situation section**: phases / sub-agents / health
// ============================================================
// `getRunDetail` could originally give only counts and a stretch of
// log tail - it could not answer the three things the model really asks: where the run has walked to, what each sub-agent is doing right now, whether it is still moving.
// This module is the derivation of those three things, and **only derivation** - pure functions, touching neither the journal nor the registry nor the clock:
// events, node rows, actor rows, the reduced state, parked questions, and `now` are all passed in by the caller.
//
// Why pure: the rules of these three field groups (the judgment order of the status words, the reading of absence, the single source of time) are dense and
// error-prone, while their data faces (SQLite journal + engine registry) are absurdly expensive in tests. Separating the rules from the data,
// the rules can be pinned with a handful of hand-made events and rows, and the data face needs only one integration case to prove the wiring is through.
//
// The split: the event scan is in -roster-events.ts, the phase table in -roster-phases.ts, the roster in
// -roster-subagents.ts (each file header states its own data discipline); this file keeps the public contract, the health face, and the orchestration.

import type {
  DynamicWorkflowRunHealth,
  DynamicWorkflowRunLifecycleStatus,
  DynamicWorkflowRunPendingQuestion,
  DynamicWorkflowRunPhaseView,
  DynamicWorkflowRunSubagentView,
} from "@spark/contracts";
import type { ActorRecord, NodeRecord, StoredEvent } from "@spark/dynamic-workflow";
import type { WorkflowRunState } from "@spark/shared/zcode-protocol-v4";
import { TERMINAL_RUN_STATUSES } from "./dynamic-workflow-run-observation.js";
import {
  indexRosterEvents,
  instanceKey,
  type RosterEventIndex,
} from "./dynamic-workflow-run-roster-events.js";
import { buildPhaseViews } from "./dynamic-workflow-run-roster-phases.js";
import { buildSubagentViews, NODE_ROW_RUNNING } from "./dynamic-workflow-run-roster-subagents.js";

/** The `kind` of an ask node row. The losing streak counts ask settlements only: a world-read failure is not "sub-agents dying in a row". */
const ASK_NODE_KIND = "ask";

/** The data inputs of the situation section. */
export interface WorkflowRunRosterInput {
  /**
   * The reduced state of this run (the journal events replayed through the same reducer as the run panel).
   * A run without a single event (the registry gap) passes `undefined`: then the phase table is absent and the roster is empty.
   */
  run: WorkflowRunState | undefined;
  /** All journal events of this run, in ascending sequence. The **only** source of time. */
  events: readonly StoredEvent[];
  /**
   * Non-report node rows, without results (`listNodes(runId, {kinds: NON_REPORT_NODE_KINDS, withResult:
   * false})`). They contribute only status and `stats`; the rows carry no time column at all.
   */
  nodes: readonly NodeRecord[];
  /** `journal.listActors(runId, {withPersona: false})`. The roster own name list. */
  actors: readonly ActorRecord[];
  /** The run lifecycle status, the same value the detail face gives (terminal or not rewrites half the status words). */
  status: DynamicWorkflowRunLifecycleStatus;
  /**
   * The questions parked on this run right now; **`undefined` means this read cannot reach the parked table** (the run is owned by another process),
   * in which case `health.pendingQuestionsKnown` is false and no sub-agent is reported as `parked`.
   * An empty array is the opposite - a definite "nobody is waiting".
   */
  pendingQuestions?: readonly DynamicWorkflowRunPendingQuestion[];
  /** The moment of this read, used only to **upper-clamp** event times (see `timeOf` in -roster-events.ts). */
  now: number;
}

/** The situation section: the detail face expands exactly these three keys. */
export interface WorkflowRunRoster {
  phases?: DynamicWorkflowRunPhaseView[];
  subagents: DynamicWorkflowRunSubagentView[];
  health: DynamicWorkflowRunHealth;
}

/** Derive the situation section from the few facts one getRunDetail has already read. */
export function buildWorkflowRunRoster(input: WorkflowRunRosterInput): WorkflowRunRoster {
  const { run, events, nodes, actors, status, pendingQuestions, now } = input;
  const terminal = TERMINAL_RUN_STATUSES.has(status);
  const index = indexRosterEvents(events, now);
  const phases = buildPhaseViews({ run, index, terminal, rows: nodes });
  return {
    ...(phases === undefined ? {} : { phases }),
    subagents: buildSubagentViews({
      actors,
      nodes,
      run,
      index,
      terminal,
      ...(pendingQuestions === undefined ? {} : { pendingQuestions }),
    }),
    health: buildHealth({ run, nodes, index, terminal, pendingQuestions }),
  };
}

/** Whether the run as a whole is still moving (see `DynamicWorkflowRunHealth`). */
function buildHealth(input: {
  run: WorkflowRunState | undefined;
  nodes: readonly NodeRecord[];
  index: RosterEventIndex;
  terminal: boolean;
  pendingQuestions?: readonly DynamicWorkflowRunPendingQuestion[];
}): DynamicWorkflowRunHealth {
  const { run, nodes, index, terminal, pendingQuestions } = input;
  // Leftovers are counted only on terminal runs: while a run is alive, "a row marked running" is just it doing its job normally.
  const leftoverRunning = terminal
    ? nodes.filter((node) => node.status === NODE_ROW_RUNNING).length
    : 0;
  return {
    ...(index.lastProgressAt === undefined ? {} : { lastProgressAt: index.lastProgressAt }),
    ...(index.stalledSince === undefined ? {} : { stalledSince: index.stalledSince }),
    ...concurrencyField(run, index),
    consecutiveFailures: countTrailingFailures(nodes, index),
    cachedSteps: index.settlements.filter((settlement) => settlement.cached).length,
    ...(leftoverRunning === 0 ? {} : { leftoverRunning }),
    pendingQuestionsKnown: pendingQuestions !== undefined,
  };
}

/**
 * The concurrency situation.
 *
 * `cap` is **this-run own** ceiling: the number the user set for it, or the default concurrency when unset (`concurrency.ceiling`,
 * the key name predates the "default concurrency" concept).
 * `effective` is the number the governor actually lets through right now, i.e. min-ed once more against the shared gate.
 *
 * **Present only when `effective < cap`**, the same absence rule as the detail face `maxConcurrency`: a run filling its own
 * bound has nothing to say. Reporting the default as `cap` would be wrong - a run launched with `max_concurrency: 3` on
 * a six-core machine would forever show "3/6", reading as throttled while it is running exactly at the bound the user set by hand.
 */
function concurrencyField(
  run: WorkflowRunState | undefined,
  index: RosterEventIndex,
): Pick<DynamicWorkflowRunHealth, "concurrency"> {
  const concurrency = run?.concurrency;
  if (concurrency === undefined) return {};
  const cap = concurrency.limit ?? concurrency.ceiling;
  const effective = Math.min(concurrency.cap, cap);
  if (effective >= cap) return {};
  return {
    concurrency: {
      effective,
      cap,
      ...(index.concurrencyReason === undefined ? {} : { reason: index.concurrencyReason }),
      ...(index.concurrencySince === undefined ? {} : { since: index.concurrencySince }),
    },
  };
}

/**
 * The number of asks failing **in a row at the tail** of the settlement order: three consecutive failures and three scattered failures are two different situations,
 * and the former says the next one will probably fail too. Asks only - a world-read failure is the script business, not sub-agents collapsing.
 * `cancelled` breaks the streak just like a success: being canceled is not a failure.
 */
function countTrailingFailures(nodes: readonly NodeRecord[], index: RosterEventIndex): number {
  const askKeys = new Set(
    nodes
      .filter((node) => node.kind === ASK_NODE_KIND)
      .map((node) => instanceKey(node.siteId, node.ordinal)),
  );
  let failures = 0;
  for (let position = index.settlements.length - 1; position >= 0; position -= 1) {
    const settlement = index.settlements[position]!;
    if (!askKeys.has(settlement.key)) continue;
    if (settlement.outcome !== "failed") break;
    failures += 1;
  }
  return failures;
}
