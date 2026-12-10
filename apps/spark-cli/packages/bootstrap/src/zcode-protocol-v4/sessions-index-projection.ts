// The CLI-side reduction of the sessions-index topic: derives each session
// ConversationSnapshot under a workspace into SessionSummary, maintaining the conflated latest state + producing upsert/remove deltas.
// Pure reduction, no IO; the publisher (sessions-index-publisher) owns seq bookkeeping and frame construction,
// event subscription and flush scheduling belong to the gateway (v4-gateway).
import {
  deriveSessionWorkflowActivity,
  type ConversationSnapshot,
  type SessionSummary,
  type SessionsIndexDelta,
  type SessionsIndexSnapshot,
} from "@spark/shared/zcode-protocol-v4";

/** Session-level metadata beyond the snapshot that deriving one summary needs (from the session-store record / event moment). */
export interface SessionSummaryDeriveExtra {
  workspaceId: string;
  createdAt: number;
  lastActivityAt: number;
  lastOutcome?: SessionSummary["lastOutcome"];
  parentSessionId?: string;
}

const MAX_PREVIEW_CHARS = 120;

/** Derives SessionSummary from ConversationSnapshot + session metadata (pure function, golden-testable). */
export function deriveSessionSummary(
  snapshot: ConversationSnapshot,
  extra: SessionSummaryDeriveExtra,
): SessionSummary {
  // The text of the last assistantText row as preview (<=120 chars).
  let lastAssistantPreview: string | undefined;
  const lastOutcome = extra.lastOutcome;
  const rows = snapshot.rows.window;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i];
    if (
      !lastAssistantPreview &&
      row &&
      row.kind === "assistantText" &&
      row.text.trim().length > 0
    ) {
      lastAssistantPreview = row.text.slice(0, MAX_PREVIEW_CHARS);
    }
    if (lastAssistantPreview) break;
  }
  const hasBackgroundWork = snapshot.backgroundWorks.some((work) => work.status === "running");
  // The data of the sidebar workflow run row:
  // derived from the same snapshot workflowRuns + backgroundWorks, so the sidebar need not subscribe to run progress.
  const workflowActivity = deriveSessionWorkflowActivity({
    workflowRuns: snapshot.workflowRuns,
    backgroundWorks: snapshot.backgroundWorks,
  });
  // workspaceHookReview is presented by Hooks Settings, not degraded into a permission/userInput sidebar badge.
  const pending = snapshot.pendingInteractions.find(
    (interaction) =>
      interaction.kind === "permission" ||
      interaction.kind === "userInput" ||
      interaction.kind === "pluginInstall",
  );
  const permissionCount = snapshot.pendingInteractions.filter(
    (interaction) => interaction.kind === "permission",
  ).length;
  const userInputCount = snapshot.pendingInteractions.filter(
    (interaction) => interaction.kind === "userInput" || interaction.kind === "pluginInstall",
  ).length;
  // Compatibility with trimmed snapshots built by recovery migration or reduction tests: the newly added lightweight toolName projection must not
  // block the whole task list when an old pending interaction temporarily lacks payload.
  const pendingPayload = pending?.payload;
  const pendingToolName =
    pendingPayload?.kind === "pluginInstall"
      ? "SuggestPluginInstall"
      : pendingPayload && "toolName" in pendingPayload
        ? pendingPayload.toolName
        : undefined;
  const pendingInteraction =
    pending &&
    pendingPayload &&
    (pendingPayload.kind === "permission" ||
      pendingPayload.kind === "userInput" ||
      pendingPayload.kind === "pluginInstall")
      ? {
          interactionId: pending.interactionId,
          kind:
            pendingPayload.kind === "pluginInstall" ? ("userInput" as const) : pendingPayload.kind,
          ...(pendingToolName ? { toolName: pendingToolName } : {}),
          ...(pending.autoResolution ? { autoResolution: pending.autoResolution } : {}),
        }
      : undefined;
  return {
    sessionId: snapshot.sessionId,
    workspaceId: extra.workspaceId,
    ...(extra.parentSessionId ? { parentSessionId: extra.parentSessionId } : {}),
    title: snapshot.meta.title,
    titleSource: snapshot.meta.titleSource,
    ...(lastOutcome ? { lastOutcome } : {}),
    phase: snapshot.control.phase,
    // Faithfully passes control.sessionEnded through (semantics: true right after a successful turn closes, not meaning deleted).
    sessionEnded: snapshot.control.sessionEnded,
    hasBackgroundWork,
    hasCompactWork: snapshot.control.activeWorks.some((work) => work.kind === "compact"),
    ...(workflowActivity === undefined ? {} : { workflowActivity }),
    ...(pendingInteraction ? { pendingInteraction } : {}),
    ...(permissionCount > 0 || userInputCount > 0
      ? {
          pendingInteractionSummary: {
            permissionCount,
            userInputCount,
          },
        }
      : {}),
    ...(snapshot.goal ? { goalStatus: snapshot.goal.status } : {}),
    lastActivityAt: extra.lastActivityAt,
    ...(lastAssistantPreview ? { lastAssistantPreview } : {}),
    createdAt: extra.createdAt,
  };
}

/** Whether two summaries are equivalent (conflation: equivalent produces no delta). */
function summariesEqual(a: SessionSummary, b: SessionSummary): boolean {
  return (
    a.sessionId === b.sessionId &&
    a.workspaceId === b.workspaceId &&
    a.parentSessionId === b.parentSessionId &&
    a.title === b.title &&
    a.titleSource === b.titleSource &&
    a.lastOutcome === b.lastOutcome &&
    a.phase === b.phase &&
    a.sessionEnded === b.sessionEnded &&
    a.hasBackgroundWork === b.hasBackgroundWork &&
    // compact does not flip phase, so it must be compared separately, avoiding start/end being conflated away; a missing old frame counts as false.
    Boolean(a.hasCompactWork) === Boolean(b.hasCompactWork) &&
    // phase flips / settlements / running-subagent-count changes are never eaten by conflation; conversely, node-only events compare equal here
    // (in the real system they still produce frames by lastActivityAt advancing - that is an activity fact, semantics unchanged).
    JSON.stringify(a.workflowActivity ?? null) === JSON.stringify(b.workflowActivity ?? null) &&
    JSON.stringify(a.pendingInteraction ?? null) === JSON.stringify(b.pendingInteraction ?? null) &&
    a.pendingInteractionSummary?.permissionCount === b.pendingInteractionSummary?.permissionCount &&
    a.pendingInteractionSummary?.userInputCount === b.pendingInteractionSummary?.userInputCount &&
    a.goalStatus === b.goalStatus &&
    a.lastActivityAt === b.lastActivityAt &&
    a.lastAssistantPreview === b.lastAssistantPreview &&
    a.createdAt === b.createdAt
  );
}

/**
 * The sessions-index reduction state of one workspace: Map<sessionId, SessionSummary> +
 * upsert/remove delta generation (conflation key = sessionId).
 */
export class SessionsIndexProjection {
  private readonly summaries = new Map<string, SessionSummary>();

  constructor(
    readonly workspaceId: string,
    readonly logEpoch: string,
  ) {}

  /** Updates one session summary with its latest snapshot; returns an upsert delta on change, empty otherwise. */
  upsertFromConversation(
    snapshot: ConversationSnapshot,
    extra: Omit<SessionSummaryDeriveExtra, "workspaceId">,
  ): SessionsIndexDelta[] {
    const summary = deriveSessionSummary(snapshot, {
      workspaceId: this.workspaceId,
      ...extra,
    });
    const prev = this.summaries.get(summary.sessionId);
    // Degradation defense (the stored->live switch window): the cold-recovered live projection, before hydration backfills
    // meta, has an empty title and a record time possibly reset by resume - the stable fields in the store seed
    // must not be overwritten by degraded values (or the sidebar would show "the original session disappeared, a new task popped up").
    if (prev) {
      // The sessions-index read side must distinguish "storage/protocol physical title" from "user explicit rename".
      // A cold-recovered live projection may have only a default/generated title before hydration completes; if the old seed is already
      // custom, it must not be degraded by such an auto title, or the sidebar would flash the user manual title back to the generated one.
      if (prev.titleSource === "custom" && summary.titleSource !== "custom") {
        summary.title = prev.title;
        summary.titleSource = prev.titleSource;
      } else if (!summary.title && prev.title) {
        summary.title = prev.title;
        // The old store seed titleSource may be absent; the cold projection
        // default is only a transient value. Keeping the title must also keep "the field absent", or
        // summariesEqual would produce one upsert frame with no product change.
        if (prev.titleSource === undefined) {
          delete summary.titleSource;
        } else {
          summary.titleSource = prev.titleSource;
        }
      }
      if (prev.createdAt > 0 && summary.createdAt > prev.createdAt) {
        summary.createdAt = prev.createdAt;
      }
      if (!summary.lastAssistantPreview && prev.lastAssistantPreview) {
        summary.lastAssistantPreview = prev.lastAssistantPreview;
      }
      // The cold-recovered live projection phase is the initial draft before hydration completes.
      // A session that once had real content can never return to draft; if it overwrote a non-draft baseline,
      // opening a history task would broadcast one "completedSuccess->draft" pure-degradation delta,
      // clearing the UI list row state and re-querying the whole workspace list (shown as "the task list reloads on click").
      // phase/sessionEnded/goalStatus share the same window and source; keep the baseline for all.
      if (summary.phase === "draft" && prev.phase !== "draft") {
        summary.phase = prev.phase;
        summary.sessionEnded = prev.sessionEnded;
        if (summary.goalStatus === undefined && prev.goalStatus !== undefined) {
          summary.goalStatus = prev.goalStatus;
        }
      }
    }
    if (prev && summariesEqual(prev, summary)) return [];
    this.summaries.set(summary.sessionId, summary);
    return [{ op: "session.upserted", session: summary }];
  }

  /** Directly places one summary (a store session at cold start / without live projection). */
  seed(summary: SessionSummary): void {
    this.summaries.set(summary.sessionId, summary);
  }

  /**
   * The compat post-migration store re-read only fills missing digests; existing live/seed state must not be overwritten by the cold-storage default.
   * Returns a delta for the publisher to advance seq, notifying list subscribers already online.
   */
  insertSeedIfMissing(summary: SessionSummary): SessionsIndexDelta[] {
    if (this.summaries.has(summary.sessionId)) return [];
    this.summaries.set(summary.sessionId, summary);
    return [{ op: "session.upserted", session: summary }];
  }

  /** Removes a session; returns a remove delta on hit. */
  remove(sessionId: string): SessionsIndexDelta[] {
    if (!this.summaries.has(sessionId)) return [];
    this.summaries.delete(sessionId);
    return [{ op: "session.removed", sessionId }];
  }

  has(sessionId: string): boolean {
    return this.summaries.has(sessionId);
  }

  /** The current full snapshot (sessions unordered; sorting is client logic). */
  getSnapshot(): SessionsIndexSnapshot {
    return {
      protocolVersion: 1,
      workspaceId: this.workspaceId,
      logEpoch: this.logEpoch,
      sessions: [...this.summaries.values()],
    };
  }
}
