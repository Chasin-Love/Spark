// ============================================================
// The Dynamic Workflow Run **situation section**: phases / subagents / health
// ============================================================
// Split out of dynamic-workflow-run.port.ts for the same reason as dwf-journal-introspection.ts: that contract
// had reached the oxlint max-lines cap. The public face is unchanged - the main port file re-exports every name here in place,
// and the `@spark/contracts` import paths do not move a character.
//
// The three field groups hang on `DynamicWorkflowRunDetail`, derived by the read face inside `getRunDetail`;
// the contracts and invariants are in the type comments below.

// One discipline runs through all three groups: **time has a single source**, `dwf_event.time_created` (the moment the event landed in the
// journal). A reader reaching for `Date.now()` as a fallback is wrong - it would label a week of history "just now" in one cold read,
// and the whole reason these three groups exist is to make "how long ago" trustworthy. On an old journal without the column, the time fields are
// **absent** - never 0, never NaN.

/**
 * The situation of one phase in the situation section.
 *
 * - `ahead`: the script declared it, control flow has not arrived - the **only** state with `rounds: 0`;
 * - `current`: the run is alive and it is the phase entered last;
 * - `unfinished`: the run is terminal and this phase still holds unsettled asks (the process died beneath them);
 * - `done`: everything else.
 */
export type DynamicWorkflowRunPhaseState = "done" | "current" | "ahead" | "unfinished";

/** One phase in the situation section (a `phase("...")` marker). */
export interface DynamicWorkflowRunPhaseView {
  /** The author own word, the same vocabulary as `run-launched.phaseNames` / `phase-entered.name`. */
  name: string;
  state: DynamicWorkflowRunPhaseState;
  /** How many times it was entered (+1 on a same-name re-entry). `ahead` is always 0, the rest always >= 1. */
  rounds: number;
  /** The settled / unsettled counts of the nodes born into this phase. */
  nodesSettled: number;
  nodesRunning: number;
  /**
   * The **most recent** enter moment, and the leave moment of that entry (the moment of the next differently-named `phase-entered`).
   * The most recent, not the first: for a phase looped three times by back edges, what the reader asks is "how long has it been inside this round".
   * The current phase has no leave moment; both are absent when the events carry no timestamps.
   */
  enteredAt?: number;
  exitedAt?: number;
}

/**
 * The situation of one subagent right now. **Read in the order written**; the first hit decides:
 *
 * Run non-terminal: `parked` (has its own question parked, waiting for an answer) -> `waiting` (the current ask latest lifecycle
 * event is `node-waiting`: waiting for a slot or backing off) -> `executing` (an ask row is still running) -> `failed`
 * (the last settled ask failed) -> `idle`.
 *
 * Run terminal: the three alive words all step down - `unfinished` (an ask row still marked running, i.e. the process died beneath it)
 * -> `failed` -> `done`.
 */
export type DynamicWorkflowRunSubagentState =
  | "idle"
  | "executing"
  | "waiting"
  | "parked"
  | "done"
  | "failed"
  | "unfinished";

/**
 * The most recently observed tool call within one ask. `target` is a **clue** for humans (a file path, a command head),
 * not the input itself - every leg of the chain from the engine to here is cut at the same bound, and full inputs never enter.
 */
export interface DynamicWorkflowRunSubagentLastTool {
  name: string;
  target?: string;
  /** The persistence moment of the `node-progress` that observed it; absent when the event carries no timestamp. */
  at?: number;
}

/** The ask the subagent is running right now (present while an ask row is still `running`). */
export interface DynamicWorkflowRunSubagentAsk {
  siteId: string;
  ordinal: number;
  /** Which ask this is for the subagent (the journal `actorSeq`); absent on old rows without the column. */
  actorSeq?: number;
  /**
   * The first 240 chars of the instructions the author wrote for this ask. The read face answers "what was this subagent sent to do" from it - a phase can only
   * say "running". Absent on an old journal without `instructionsHead`, **never backfilled by reading the full instructions**.
   */
  instructionsHead?: string;
  /** The `node-dispatched` moment of this ask; absent when the event carries no timestamp. */
  startedAt?: number;
  /**
   * Which round it resolved to and the cumulative tool call count (arrive with `node-progress`).
   * Uniformly absent on an old journal without `node-progress` - absent reads as "unknown", `0` reads as
   * "not a single tool called"; those are two different facts.
   */
  turn?: number;
  toolCalls?: number;
  lastTool?: DynamicWorkflowRunSubagentLastTool;
}

/** What the current ask is waiting on (the observation of the last `node-waiting`). */
export interface DynamicWorkflowRunSubagentWait {
  /** `slot` = waiting on the process-level admission gate; `backoff` = the runner is backing off and retrying. */
  cause: "slot" | "backoff";
  reason?: string;
  retryAfterMs?: number;
  /**
   * The moment of **entering this wait** (the first `node-waiting` after the most recent non-waiting lifecycle event),
   * not the moment of the last one: the backoff ladder fires several in a row, and the reader asks "how long has it been stuck".
   * Absent when the events carry no timestamps.
   */
  since?: number;
}

/** One subagent in the situation section (= one actor instance). */
export interface DynamicWorkflowRunSubagentView {
  siteId: string;
  ordinal: number;
  /** The effective name of `agent("poet")`; absent for an anonymous actor, no fallback label synthesized here (same as pendingQuestions). */
  name?: string;
  state: DynamicWorkflowRunSubagentState;
  /** The phase its current (or last) ask was born into; falls back to its own birth phase when neither reads out. */
  phaseName?: string;
  currentAsk?: DynamicWorkflowRunSubagentAsk;
  wait?: DynamicWorkflowRunSubagentWait;
  /**
   * Which question it is parked on (`pendingQuestions[].qid`). **Present only when the parking table is actually queryable**:
   * a read where `health.pendingQuestionsKnown` is false does not know whether anyone is waiting; see that field.
   */
  parkedOn?: string;
  /** Its settled / failed-of-those ask counts, plus the token sum of those asks (the `stats` of the node rows). */
  stepsSettled: number;
  stepsFailed: number;
  tokens: number;
  /** The last moment it was observed moving (the last progress-class event under any of its nodes). */
  lastProgressAt?: number;
}

/**
 * Run-level concurrency status: what it is throttled to right now, what it should be, why, and since when.
 *
 * **The whole object is present only when `effective < cap`** (the same absence rule as the detail face `maxConcurrency`):
 * a run filling its own bound has nothing to say here, and presence equals "it is being throttled".
 */
export interface DynamicWorkflowRunConcurrencyHealth {
  /** The number the governor actually lets through right now = min(shared gate, {@link cap}). */
  effective: number;
  /**
   * **This run own** upper bound: the number the user set for it, or the machine ceiling when unset.
   *
   * Deliberately not reporting the ceiling: a run started with `max_concurrency: 3` on a six-core machine would forever show "3/6",
   * reading as throttled while running exactly on the bound the user set - that bound is not a fault, it is a setting.
   */
  cap: number;
  /** The reason of the last `concurrency-changed` (`rate_limited` / `recovered` etc.). */
  reason?: string;
  /** The journal moment of that event; absent when it carries no timestamp. */
  since?: number;
}

/** Whether the run as a whole is still moving. */
export interface DynamicWorkflowRunHealth {
  /** The moment of the run-wide last progress-class event. */
  lastProgressAt?: number;
  /**
   * The moment of the last `run-stalled`, with **no** progress-class event after it.
   * "Waiting for a slot" does not count as progress - that wait is the stall itself; counting it would hide every stall.
   */
  stalledSince?: number;
  concurrency?: DynamicWorkflowRunConcurrencyHealth;
  /** Asks failed **in a consecutive run at the tail** in settlement order: 3 in a row and 3 scattered are two different situations. */
  consecutiveFailures: number;
  /** Settlements that hit the completion cache (`node-settled { cached: true }`). */
  cachedSteps: number;
  /** **Terminal runs only**: node rows still marked `running`, i.e. the ones the process died beneath. Absent at 0. */
  leftoverRunning?: number;
  /**
   * Whether this read **can** answer "is there a question waiting for an answer".
   *
   * Parked questions live only in the memory of the process that asked them (see {@link DynamicWorkflowRunDetail.pendingQuestions}),
   * so reading a run in flight under another process, "no pending question" and "unknown" look identical - and to the model
   * those are two entirely different next steps. True when: this session holds the registry entry of the run, or the run is
   * terminal (a terminal run has no listener by definition). When false, the whole `pendingQuestions` field is absent and no
   * subagent is reported as `parked`.
   */
  pendingQuestionsKnown: boolean;
}
