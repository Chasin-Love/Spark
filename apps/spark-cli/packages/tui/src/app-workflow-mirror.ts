// ============================================================
// The TUI-side workflowRuns mirror
// ============================================================
// Single clock: runtime state is maintained **only** by the shared reducer reducing event by event (the
// workflow-runs-reducer of @spark/shared, the same implementation as the v4 projection), plus one-shot seeding on cold start/resume.
// No polling, no setInterval - the legacy workflow panel re-pulling everything every second is the anti-example.
//
// The mirror has two things more than the protocol state keys, both deliberate:
//   1. `logTailByRunId`: log events are **not** in the workflowRuns schema (they only go into the journal event log),
//      but expanded details show the log tail, so the TUI keeps the most recent few itself (bounded).
//   2. `seedByRunId`: the **display metadata** (label / updatedAt) brought back by cold seeding from listDynamicWorkflowRuns.
//      Runtime state (status, step counts, usage, resumable) does **not** come from the summary: on cold start / `/resume`, journal events
//      are replayed via `replayWorkflowRuns` into the same reducer (cold replay), so the runs in the mirror are byte-identical to before the restart; `resumable` is a state bit, decided by the CLI on
//      the run-settled payload - the existing verdict of dynamic-workflow-run.port.ts, rendering the server boolean, stands.

import {
  reduceWorkflowRunsState,
  workflowRunStepCounts as sharedWorkflowRunStepCounts,
  type WorkflowRunActor,
  type WorkflowRunUsage,
  type WorkflowRunProgressEnvelope,
  type WorkflowRunState,
  type WorkflowRunsState,
} from "@spark/shared/forge-protocol-v4";

/** Bounds of the log tail: both the count and the per-entry length are capped, so one chatty run cannot eat the mirror unbounded. */
const TUI_WORKFLOW_LOG_TAIL_LIMITS = {
  maxEntries: 10,
  maxEntryLength: 200,
} as const;

/**
 * The **display** fields the TUI renders from a cold-seed summary (runtime state always goes through replay, see the file header).
 *
 * `label` / `updatedAt` are additive optional (see the `/dwf` boundary row, implementation-period revision, of the spec):
 * they are undefined while the server does not send them; the render side always falls back to runId, never fabricating a label here.
 */
export type TuiWorkflowRunSeed = {
  runId: string;
  label?: string;
  updatedAt?: number;
};

export type TuiWorkflowMirror = {
  /** Authoritative runtime state maintained by the shared reducer. */
  state: WorkflowRunsState;
  logTailByRunId: Readonly<Record<string, readonly string[]>>;
  seedByRunId: Readonly<Record<string, TuiWorkflowRunSeed>>;
};

export const EMPTY_TUI_WORKFLOW_MIRROR: TuiWorkflowMirror = {
  state: { revision: 0, runs: [] },
  logTailByRunId: {},
  seedByRunId: {},
};

/**
 * One dwf progress event -> new mirror.
 *
 * **Returns the same passed-in reference when nothing changed**, so React setState skips the re-render directly:
 * the shared reducer contract of null-equals-no-semantic-change lands here as no-repaint, no extra equality check needed.
 */
export function applyWorkflowProgressToMirror(
  mirror: TuiWorkflowMirror,
  envelope: WorkflowRunProgressEnvelope,
): TuiWorkflowMirror {
  const state = reduceWorkflowRunsState(mirror.state, envelope);
  const logTailByRunId = appendWorkflowLogTail(mirror.logTailByRunId, envelope);
  if (state === null && logTailByRunId === mirror.logTailByRunId) return mirror;
  return {
    ...mirror,
    ...(state === null ? {} : { state }),
    logTailByRunId,
  };
}

/**
 * Cold seeding: merges the **display names** from the session-level summary of `listDynamicWorkflowRuns` into the mirror.
 *
 * Only fills metadata, **never** fabricates runtime entries - runtime state is given by cold replay (`replayWorkflowRuns` -> shared reducer),
 * byte-identical to before the restart; nothing the summary lacks (beyond label) is fabricated here.
 */
export function seedWorkflowMirror(
  mirror: TuiWorkflowMirror,
  seeds: readonly TuiWorkflowRunSeed[],
): TuiWorkflowMirror {
  if (seeds.length === 0) return mirror;
  const seedByRunId = { ...mirror.seedByRunId };
  let changed = false;
  for (const seed of seeds) {
    if (!seed.runId) continue;
    const existing = seedByRunId[seed.runId];
    if (existing && sameSeed(existing, seed)) continue;
    seedByRunId[seed.runId] = seed;
    changed = true;
  }
  return changed ? { ...mirror, seedByRunId } : mirror;
}

/**
 * Step progress: **settled / observed**.
 *
 * A dynamic workflow has no static total, so the denominator is the number of observed nodes; never pretend to be a whole-run percentage.
 *
 * There is only one place that counts - `workflowRunStepCounts` of @spark/shared (shared by the run card, the timeline summary and here).
 * This used to count `nodes` itself, so a run that had hit the node cap showed three numbers on three read surfaces, all
 * smaller than the real step count: hitting the cap **rejects new** nodes; rejected instances are not in `nodes` at all, only in the two usage counters.
 * This function only keeps the TUI field names (the card and i18n speak of nodesSettled / nodesTotal).
 */
export function workflowRunStepCounts(run: WorkflowRunState): {
  nodesSettled: number;
  nodesTotal: number;
} {
  const { total, settled } = sharedWorkflowRunStepCounts(run);
  return { nodesSettled: settled, nodesTotal: total };
}

/** All facts card rendering needs - making the view a pure function of props (TUI tests call components functionally). */
export type TuiWorkflowCard = {
  runId: string;
  status: WorkflowRunState["status"];
  /** The reason for `stopped`; the reducer moves it from the run-settled payload. */
  stopReason?: WorkflowRunState["stopReason"];
  nodesSettled: number;
  nodesTotal: number;
  label?: string;
  resumable?: boolean;
  usage?: WorkflowRunUsage;
  actors: readonly WorkflowRunActor[];
  logTail: readonly string[];
  error?: string;
  resultPreview?: string;
  truncated?: boolean;
};

/**
 * The link from tool card to workflow run, by `toolCallId` (the schema comment calls it the association key from tool card to detail page).
 * Same rule as the GUI `buildWorkflowRunByToolCallId`. Runtime state has only one source - the mirror state (live events and
 * cold replay go through the same reducer); seeding only gives display names.
 */
export function buildTuiWorkflowCardIndex(
  mirror: TuiWorkflowMirror,
): ReadonlyMap<string, TuiWorkflowCard> {
  const byToolCallId = new Map<string, TuiWorkflowCard>();
  for (const run of mirror.state.runs) {
    // A run without toolCallId has no card to link to and does not enter the table.
    if (!run.toolCallId) continue;
    byToolCallId.set(run.toolCallId, cardFromRun(run, mirror));
  }
  return byToolCallId;
}

function cardFromRun(run: WorkflowRunState, mirror: TuiWorkflowMirror): TuiWorkflowCard {
  const { nodesSettled, nodesTotal } = workflowRunStepCounts(run);
  const seed = mirror.seedByRunId[run.runId];
  return {
    runId: run.runId,
    status: run.status,
    ...(run.stopReason === undefined ? {} : { stopReason: run.stopReason }),
    nodesSettled,
    nodesTotal,
    // Only the server knows label; projection entries do not carry it, so a seed hit uses the seeded one.
    ...(seed?.label === undefined ? {} : { label: seed.label }),
    // resumable is a state bit (decided by the CLI on the run-settled payload, moved by the reducer); the TUI does not re-derive it.
    ...(run.resumable === undefined ? {} : { resumable: run.resumable }),
    usage: run.usage,
    actors: run.actors,
    logTail: mirror.logTailByRunId[run.runId] ?? [],
    ...(run.error === undefined ? {} : { error: run.error }),
    ...(run.resultPreview === undefined ? {} : { resultPreview: run.resultPreview }),
    ...(run.truncated === undefined ? {} : { truncated: run.truncated }),
  };
}

function appendWorkflowLogTail(
  current: Readonly<Record<string, readonly string[]>>,
  envelope: WorkflowRunProgressEnvelope,
): Readonly<Record<string, readonly string[]>> {
  if (envelope.eventType !== "log" || !envelope.runId) return current;
  const message = logMessage(envelope.payload);
  if (message === undefined) return current;
  const previous = current[envelope.runId] ?? [];
  const appended = [...previous, message].slice(-TUI_WORKFLOW_LOG_TAIL_LIMITS.maxEntries);
  return { ...current, [envelope.runId]: appended };
}

function logMessage(payload: Record<string, unknown> | undefined): string | undefined {
  if (!payload) return undefined;
  const raw = payload.message;
  if (typeof raw !== "string") return undefined;
  const collapsed = raw.replace(/\s+/gu, " ").trim();
  if (collapsed.length === 0) return undefined;
  return collapsed.slice(0, TUI_WORKFLOW_LOG_TAIL_LIMITS.maxEntryLength);
}

function sameSeed(left: TuiWorkflowRunSeed, right: TuiWorkflowRunSeed): boolean {
  return left.label === right.label && left.updatedAt === right.updatedAt;
}
