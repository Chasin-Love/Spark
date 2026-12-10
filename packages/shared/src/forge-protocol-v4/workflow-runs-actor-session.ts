// ============================================================
// The actor's `sessionId`: the session that holds this subagent's transcript (one rule of the workflowRuns reduction)
// ============================================================
// lives outside the main reducer file, for the same reason as workflow-runs-actor-status.ts (the max-lines gate of the main file),
// and under the same discipline: pure functions, no clock, no I/O.
//
// Why sessionId moves (docs/dynamic-workflow/presentation.md "Subagent transcripts"):
// `actor-created` gives the session the run service minted for this run, but in an amended run a subagent whose answers all came from an import hit
// never built this session: a hit builds no session, and those exchanges live only in the predecessor's session. The transcript panel subscribes by
// `sessionId`, and pointing at a session that does not exist leaves only error + retry; so this field must follow "where the transcript is
// right now", rather than staying on the id that was minted.

import type { WorkflowRunActor } from "./workflow-runs.js";
import { boundedSessionId } from "./workflow-runs-entries.js";

interface ActorRef {
  siteId: string;
  ordinal: number;
}

/**
 * After a node event, the actor table of the subagent it names (the original reference if unchanged).
 *
 * Only two kinds of ask events say "which session this subagent's transcript is in":
 *   - **A settlement with a cache hit**: when the payload carries `sourceSessionId` the answer was read from that predecessor session (an import hit, or the replay of an imported row when an amended
 *     run resumes); when it does not, the answer was produced within this run, and the `actorSessionId` on the envelope
 *     (this run's session) is it;
 *   - **A dispatch**: the subagent starts running live, and this run's session is already built by now: ones that imported a prefix have already been seeded.
 *
 * The last one wins. The asks of the same subagent settle in order, and import divergence is monotonic: an import hit comes first and points at the predecessor's
 * session; from the first live dispatch on, this run's session holds everything, and the copied-in prefix is in it too. Other events, events with no
 * actor ref (world-read), old payloads where neither id can be read, and subagents not on the table: all left untouched.
 */
export function actorsWithTranscriptSession(
  actors: WorkflowRunActor[],
  eventType: string,
  payload: Record<string, unknown>,
  actorRef: ActorRef | null,
  envelopeSessionId: string | undefined,
): WorkflowRunActor[] {
  if (actorRef === null) return actors;
  const sessionId =
    eventType === "node-settled" && payload.cached === true
      ? (boundedSessionId(payload.sourceSessionId) ?? boundedSessionId(envelopeSessionId))
      : eventType === "node-dispatched"
        ? boundedSessionId(envelopeSessionId)
        : undefined;
  if (sessionId === undefined) return actors;
  const index = actors.findIndex(
    (actor) => actor.siteId === actorRef.siteId && actor.ordinal === actorRef.ordinal,
  );
  // Unchanged ones keep the reference: the key-level delta first checks by reference "did this one change" (workflow-runs-delta.ts).
  if (index < 0 || actors[index]!.sessionId === sessionId) return actors;
  const next = actors.slice();
  next[index] = { ...actors[index]!, sessionId };
  return next;
}
