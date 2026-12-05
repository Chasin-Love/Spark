// ProductProjection state factory and derivation rules.
// This file holds only pure functions: the initial snapshot, availability/inputRouting derivation, the revision-advance check.
import type {
  ActionAvailability,
  ConversationDelta,
  ConversationSnapshot,
  GoalState,
  InputRouting,
  SessionActionAvailability,
  SessionControl,
  StatePatch,
} from "@spark/shared/zcode-protocol-v4";

/**
 * The traceId sentinel of cold-recovery synthesized events.
 * Synthesized events are "view rebuilding", not authoritative user actions: config-class synthesized events like ModelSelected
 * update the projection config but must not declare seed authority (configModelTouchedByEvent) -
 * or the model of the last historical turn would override the runtime truth written back by resume (including draft-state selection).
 */
export const HYDRATION_TRACE_ID = "hydrate-trace";

export function createInitialConversationSnapshot(
  sessionId: string,
  logEpoch: string,
): ConversationSnapshot {
  // draft initial value: availability and inputRouting share the same derivation input.
  const draftContext: SessionAvailabilityContext = {
    phase: "draft",
    goalStatus: null,
    compacting: false,
    goalVerifying: false,
    queueLength: 0,
    autoDrain: true,
    activeWorkCount: 0,
    pendingInteractionCount: 0,
  };
  return {
    protocolVersion: 1,
    sessionId,
    logEpoch,
    seq: 0,
    revision: 0,
    control: {
      // draft adjudication: the session entity exists but has no input yet.
      phase: "draft",
      sessionEnded: false,
      canStop: false,
      stopState: "idle",
      stopTargetKind: "unknown",
      activeWorks: [],
      lastError: null,
      apiRetry: null,
    },
    availability: computeAvailability(draftContext),
    inputRouting: computeInputRouting(draftContext, "queue"),
    meta: { title: "", titleSource: "default" },
    // mode initial value = the core default collaboration mode (the "build" fallback of session-mode-port getMode).
    // Although the SessionCreated event carries mode, the draft semantics require no visible delta (no revision bump);
    // when the persisted preference is not build, the first SessionModeChanged prevails (TODO: a revision-free seed channel for the draft period).
    config: {
      provider: "",
      model: "",
      thought: "",
      thoughtLevels: [],
      followupMode: "queue",
      mode: "build",
    },
    modelTransition: null,
    usage: {
      contextWindow: null,
      cumulative: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    },
    queue: { items: [], autoDrain: true },
    pendingInteractions: [],
    pendingCommands: [],
    backgroundWorks: [],
    subagents: { revision: 0, childSessionIds: [], running: [], endedTotal: 0 },
    goal: null,
    plan: null,
    // Soft gate: initially no pending-review state; written by the projection after activate() reports.
    workspaceHookAdmission: null,
    rows: { window: [], totalCount: 0, firstRowId: null },
  };
}

const ALLOWED: ActionAvailability = { allowed: true };

function denied(reasonCode: string): ActionAvailability {
  return { allowed: false, reasonCode };
}

// The guard-derived input surface (same source as the projection, P5-3). compacting/goalVerifying are not independent phases
// (10 section 4.2.1 phase closed enum); derived from activeWorks / goal.status and passed in.
// queueLength/autoDrain serve the held derivation (heldQueueInputRequiresChoice, 2026-07-05 adjudication).
export interface AvailabilityContext {
  phase: SessionControl["phase"];
  goalStatus: GoalState["status"] | null;
  compacting: boolean;
  goalVerifying: boolean;
  queueLength: number;
  autoDrain: boolean;
  /** The queue head is frozen by the composer editing state (docs/ui/composer-edit-mode.md); default = not frozen. */
  queueHeadEditLocked?: boolean;
}

// The two items availability reads beyond inputRouting: the file-undo session lock (forbidden while active work or a pending
// interaction exists, avoiding racing the tool loop that is writing files).
export interface SessionAvailabilityContext extends AvailabilityContext {
  activeWorkCount: number;
  pendingInteractionCount: number;
}

/**
 * availability derives from only one full state (ProductProjection passes the prospective snapshot after each event reduction).
 * It must not be computed once per reducer local patch: within one event, control and pendingInteractions may be rewritten by different
 * patches (like a TurnComplete cancelled with a pending permission request), each computed on the pre-event state, and the last-written
 * one would read the other half old value.
 */
export function availabilityContextOf(
  snapshot: Pick<ConversationSnapshot, "control" | "goal" | "queue" | "pendingInteractions">,
): SessionAvailabilityContext {
  const { activeWorks } = snapshot.control;
  return {
    phase: snapshot.control.phase,
    goalStatus: snapshot.goal?.status ?? null,
    // compacting is not an independent phase (closed enum); derived from activeWorks.
    compacting: activeWorks.some((work) => work.kind === "compact"),
    goalVerifying: activeWorks.some((work) => work.kind === "goalVerifier"),
    queueLength: snapshot.queue.items.length,
    autoDrain: snapshot.queue.autoDrain,
    queueHeadEditLocked: snapshot.queue.items[0]?.editLock !== undefined,
    activeWorkCount: activeWorks.length,
    pendingInteractionCount: snapshot.pendingInteractions.length,
  };
}

// The adjudication table aligns entry by entry with the evaluate of packages/formal-proof/src/model.ts
// (endorsed by the golden test formal-proof-consistency); reasonCode = product-protocol guard id.
// fork / rewindFiles only express the session lock; target-row eligibility lives in row actions (02-projection "Session lock and row-level eligibility").
export function computeAvailability(
  context: SessionAvailabilityContext,
): SessionActionAvailability {
  const { phase, goalStatus, compacting } = context;
  const running = phase === "running" || phase === "prewarming";
  const compact = compacting
    ? // formal-proof: duplicateCompactRejected - dedup of the running/queued compact operation lock.
      denied("compactOperationLock")
    : phase === "draft"
      ? // formal-proof: idleCannotCompact - no compressible context.
        denied("idleCannotCompact")
      : // While running/goal verifier, commands enter the typed FIFO; when completed, they execute immediately or enter the held queue.
        ALLOWED;
  return {
    fork: compacting
      ? denied("compactOperationLock")
      : phase === "draft"
        ? denied("forkTargetNotStable")
        : ALLOWED,
    compact,
    switchModelConfig: ALLOWED,
    setFollowupMode: ALLOWED,
    queueEdit: ALLOWED,
    sendQueuedNow: compacting
      ? denied("compactOperationLock")
      : running
        ? ALLOWED
        : denied("sendQueuedNowRequiresRunning"),
    // An independent pauseGoal changes the target product state; during verifier/notSatisfied the underlying target is still active,
    // so pausing is also allowed, without requiring a provider abort controller to exist right now.
    pauseGoal:
      goalStatus === "active" || goalStatus === "verifying" || goalStatus === "notSatisfied"
        ? ALLOWED
        : denied(goalStatus === null ? "noGoalToPause" : "goalNotActive"),
    // resumeGoal = the inverse of stopPausesActiveGoalTarget: only paused can resume.
    resumeGoal:
      goalStatus === "paused"
        ? ALLOWED
        : denied(goalStatus === null ? "noGoalToResume" : "goalNotPaused"),
    rewindFiles: compacting
      ? denied("compactOperationLock")
      : context.activeWorkCount > 0 || context.pendingInteractionCount > 0
        ? denied("fileRewindUnavailable")
        : ALLOWED,
  };
}

export function computeInputRouting(
  context: AvailabilityContext,
  followupMode: "queue" | "guide",
): InputRouting {
  // formal-proof: compactingAcceptsFutureInput
  // -- compact is a maintenance step; the input is a future intent -> enqueue, not interrupting the compact.
  if (context.compacting) {
    return { mode: "enqueue", reasonCode: "compactingAcceptsFutureInput" };
  }
  // The goal verifier is completion-blocking active work, but not an ordinary
  // assistant active turn; looking only at phase=running would try steer in guide mode,
  // where core has no steerable activeTurn right now, so the user input would enter neither the queue nor history.
  if (context.goalVerifying) {
    return { mode: "enqueue", reasonCode: "goalVerifierAcceptsFutureInput" };
  }
  if (context.phase === "running" || context.phase === "prewarming") {
    return { mode: followupMode === "guide" ? "guide" : "enqueue" };
  }
  // With the queue head frozen and auto-continuation on, the idle queue is only waiting for the edit to finish; new input queues at the tail keeping FIFO,
  // never startNow jumping over the frozen item, and no paused-queue confirmation pops (that is the autoDrain=false semantics).
  if (context.queueHeadEditLocked && context.queueLength > 0 && context.autoDrain) {
    return { mode: "enqueue", reasonCode: "queueHeadEditLocked" };
  }
  // With completed + queue>0 + autoDrain=false, input does not silently enqueue;
  // the client presents the clear/keep choice, and the disposition travels up with the command.
  const completed =
    context.phase === "completedSuccess" || context.phase === "completedInterrupted";
  if (completed && context.queueLength > 0 && !context.autoDrain) {
    return { mode: "choice", reasonCode: "heldQueueInputRequiresChoice" };
  }
  return { mode: "startNow" };
}

// revision advance rules (closed definition): row-structure change + area-A change (except usage/pendingCommands) each +1.
// `workflowRuns` is **deliberately not listed**, filed under the usage/pendingCommands exemption class: it is high-frequency derived data
// (about 5 migrations per node), carries its own monotonic revision field, and no command baseRevision CAS
// reads it - listing it would jitter the conversation revision on every node migration of an in-flight run,
// adding pointless CAS false failures.
const REVISION_BEARING_PATCH_KEYS: ReadonlyArray<keyof StatePatch> = [
  "control",
  "availability",
  "inputRouting",
  "meta",
  "config",
  "queue",
  "pendingInteractions",
  "backgroundWorks",
  "activitySummaryDismissed",
  "subagents",
  "goal",
  "plan",
];

export function deltaBumpsRevision(delta: ConversationDelta): boolean {
  switch (delta.op) {
    case "row.appended":
    case "row.upserted":
    case "row.removed":
      return true;
    case "row.delta":
      return false;
    case "state.updated":
      return REVISION_BEARING_PATCH_KEYS.some((key) => delta.patch[key] !== undefined);
    case "pluginUi.resourceUpdated":
    case "pluginUi.resourceListChanged":
    case "pluginUi.instanceClosed":
    case "pluginUi.appToolCall":
    // live-only notifications change no snapshot, no bookkeeping.
    // Key-level deltas and the whole-key `workflowRuns` patch share the same exemption (see the comment above): they express exactly that key change,
    // and a different encoding should not change the bookkeeping rule - listing it would jitter the conversation revision on every node migration of an in-flight run.
    case "workflowRun.updated":
    case "workflowRun.removed":
      return false;
  }
}
