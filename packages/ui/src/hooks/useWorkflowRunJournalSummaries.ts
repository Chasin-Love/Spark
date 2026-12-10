import { useEffect, useRef, useState } from "react";
import type { V4ConversationWorkflowRunSummary } from "@spark/shared/zcode-protocol-v4";
import { logger } from "@/logger.js";
import { useV4Conversation } from "@/v4/V4ConversationContext.js";

/**
 * Discovery query for dwf runs.
 *
 * It no longer does a fallback join for cards:
 * after a restart the projection is filled in by the CLI's cold materialization replaying the journal. The remaining consumers are the run directory page and the task list's
 * "Finished workflows · N" count: the directory lists the latest 64, while the projection keeps only 8. The first query on a cold open may still fail by landing before the subscription,
 * so the retry semantics below are kept as they were.
 *
 * This logic was originally inline in `SessionPane`, sent once, and silently `null` on failure.
 * And the discovery query's effect is declared before the lease/subscription effect, and the CLI dispatches requests strictly serially, so after a restart
 * when opening a history session it necessarily lands before the subscription, the host record is not yet registered → `sessionNotFound` → the fallback makes the whole block
 * disappear, and the card stays for life in the compiled state of "compiled but no run" (clicking shows only the script and a static diagram, with no entry to a detail page).
 * The CLI side has added the cold-session precondition; the second half is added here: the retryable hop really retries.
 */

/**
 * A missing capability (an old CLI without this query / dwf journal unavailable, the run service not constructed at all) must be separated from an ordinary failure:
 * the former is a stable fact, and retrying would only fire one more RPC that is bound to fail for every pane switched; the latter (cold session,
 * connection jitter) is fixed by asking once more.
 *
 * It reads the same way as `isWorkflowRunEventsCapabilityMissing`: after crossing JSON-RPC only the message is reliable,
 * so both patterns are accepted: a reasonCode hits it if passed through, otherwise the capability name hard-coded in the constructor hits it.
 * It deliberately does **not** count `sessionNotFound` as a missing capability: that is exactly the kind worth retrying.
 */
export function isWorkflowRunsCapabilityMissing(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("capabilityUnsupported") || message.includes("listDynamicWorkflowRuns");
}

/**
 * The journal run summaries under a session; `undefined` while querying, and `null` when unavailable: the fallback is whole absence, and the card stays in the
 * "compiled but no run" form, never pretending to have an entry.
 *
 * The subscription ACK of historyFirst only means history is readable; callers must wait for runtime ready before enabled/live.
 * After `live` rises only one extra query is made, with no polling or backoff to guess the initialization progress.
 *
 * `refreshKey` is the only seam for **actively** refetching after wrap-up (the freshness source of the run directory page and the task list count): callers give it
 * as a "monotonic count of settled runs", so finishing a run in the middle of a session costs one more page read. It deliberately does not hook the projection's `revision`: that key
 * rises on every node event, and would turn one read into a stream.
 */
export function useWorkflowRunJournalSummaries(options: {
  sessionId: string | null;
  live: boolean;
  /**
   * A gate where the caller declares "this query makes sense for this pane"; default true.
   *
   * The journal is keyed by the **parent session**, while SessionPane for nested read-only transcripts
   * (dwf actor / subagent) used to send this query indiscriminately with the child session id.
   * Coming back empty-handed is the small part; the big part is that the CLI's cold-session precondition would materialize a second (ghost) runtime for a **running** detached session,
   * double-writing the same event log, and the live view froze at "Worked xx seconds".
   * The CLI side has been closed out by hasLiveConversation; this is the UI-side half: a pane that should not ask does not ask at all.
   */
  enabled?: boolean;
  /** When omitted the key is not sent, and the count is decided by the CLI side (default 16 / upper limit 64). */
  limit?: number;
  refreshKey?: number | string;
}): readonly V4ConversationWorkflowRunSummary[] | null | undefined {
  const { workflowRuns } = useV4Conversation();
  const { enabled = true, limit, live, refreshKey, sessionId } = options;
  // The first frame has no query result yet and must not share null with a failure, otherwise the directory would first flash "cannot list".
  const [summaries, setSummaries] = useState<
    readonly V4ConversationWorkflowRunSummary[] | null | undefined
  >(undefined);
  /**
   * The **most recently** wrapped-up session and its answer (a successful summary, or `null` when the capability is absent).
   *
   * What is recorded is "session + answer" and not just a boolean for "already asked": the pane's `effectiveSessionId` changes
   * (draft promoted, fork, switching task), and if only the session id were recorded, switching back to a session already asked would fail on both ends:
   * it would exit early without requerying, and because switching session cleared the state it would stay empty forever. Switching to another session and back requeries one journal page,
   * which is cheap; an entry that stays empty forever is not cheap.
   *
   * `refreshKey` is recorded as well: a rise is treated as "this answer is stale" and refetches. **But a missing capability is not affected by it**
   * (see below), so that tier records a separate flag instead of being compared here.
   */
  const settledRef = useRef<{
    sessionId: string;
    refreshKey: number | string | undefined;
    summaries: readonly V4ConversationWorkflowRunSummary[] | null;
  } | null>(null);
  /**
   * A missing capability is a final fact **per session**: an old CLI / journal unavailable does not change because a run finished.
   * It is recorded separately from the wrap-up above, precisely so a `refreshKey` rise cannot cross this tier: otherwise every finished run
   * would fire one more RPC that is bound to fail, which is exactly the jitter this classification was written to avoid.
   */
  const capabilityMissingSessionRef = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled || !sessionId) {
      setSummaries(null);
      return;
    }
    if (capabilityMissingSessionRef.current === sessionId) {
      setSummaries(null);
      return;
    }
    const settled = settledRef.current;
    if (settled?.sessionId === sessionId && settled.refreshKey === refreshKey) {
      // There is already an answer: a `live` rise no longer fires an extra RPC (live runs belong to the projection, and the journal only fills in history).
      setSummaries(settled.summaries);
      return;
    }
    // Switching session: using the previous session's runs to join this session's cards is a wrong join.
    // (A `refreshKey` rise takes the same path: clear → refetch, and the old one is not shown before the new answer lands.)
    setSummaries(undefined);
    let alive = true;
    workflowRuns({ sessionId, ...(limit === undefined ? {} : { limit }) }).then(
      (result) => {
        if (!alive) return;
        settledRef.current = { sessionId, refreshKey, summaries: result.runs };
        setSummaries(result.runs);
      },
      (error: unknown) => {
        if (!alive) return;
        if (isWorkflowRunsCapabilityMissing(error)) {
          capabilityMissingSessionRef.current = sessionId;
        } else {
          // A cold session is the most common kind here, and when `live` rises it automatically comes again; the log trace helps diagnose the rest.
          logger.warn("[workflow-run] Failed to read the run summary (journal fallback not available yet)", {
            error: error instanceof Error ? error.message : String(error),
            live,
            sessionId,
          });
        }
        setSummaries(null);
      },
    );
    return () => {
      alive = false;
    };
  }, [enabled, limit, live, refreshKey, sessionId, workflowRuns]);

  return summaries;
}
