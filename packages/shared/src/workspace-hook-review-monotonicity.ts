/**
 * The single arbitration function for Review monotonicity.
 *
 * Background: the rule `reviewFlowId/generation is monotonic only within a single Runtime controller`, if independently re-implemented in
 * the product projection (event replay), the prompt-turn observer (live monitor) and the renderer
 * review store (binding display) and mechanically diverged, relies only on word-for-word identical comments to stay in sync, which is fragile.
 * This module converges the "arbitration" into a pure function; the "apply policy" (drop/defer/accept a new flow) still belongs to each
 * consumer. A newly added mirror consumer must consume this function, and must not hand-write the comparison again.
 */

/** The review triple identity: only these three fields are compared, and the other payload fields take no part in monotonicity. */
export interface WorkspaceHookReviewIdentity {
  reviewFlowId: string;
  generation: number;
  interactionId: string;
}

/**
 * - no_current: no current authority, the candidate takes over;
 * - same_flow_advance: the same flow with a higher generation, accepted (supersede);
 * - same_flow_replay: the same flow, the same generation and the same interactionId, an idempotent replay, ignored;
 * - same_flow_conflict: the same flow and the same generation but a different interactionId, violating controller
 *   monotonicity, ignored;
 * - same_flow_stale: the same flow with a lower generation, a late event, ignored;
 * - cross_flow: a different flow (Runtime generation change), where generation is not comparable across flows; decided by the caller by its own
 *   epoch evidence (projection drop / prompt-turn defer / store accepts the new authority).
 */
export type WorkspaceHookReviewMonotonicityVerdict =
  | "no_current"
  | "same_flow_advance"
  | "same_flow_replay"
  | "same_flow_conflict"
  | "same_flow_stale"
  | "cross_flow";

export function verdictWorkspaceHookReviewRequest(
  current: WorkspaceHookReviewIdentity | undefined,
  candidate: WorkspaceHookReviewIdentity,
): WorkspaceHookReviewMonotonicityVerdict {
  if (!current) return "no_current";
  if (candidate.reviewFlowId !== current.reviewFlowId) return "cross_flow";
  if (candidate.generation > current.generation) return "same_flow_advance";
  if (candidate.generation < current.generation) return "same_flow_stale";
  return candidate.interactionId === current.interactionId
    ? "same_flow_replay"
    : "same_flow_conflict";
}
