import type { GoalStatus } from "@spark/contracts";

/**
 * The only auto-promotion gate of a normal queue. fail-open opens no bypass here: the verifier still persists the
 * target as complete first, then shares this one check with the explicit pass.
 */
export function shouldAutoDrainV4QueueHead(input: {
  autoDrain: boolean;
  dispatchState: "queued" | "reserved" | "promoting";
  /** The queue head is frozen by the composer editing state: continuation stops here, later items keep waiting in order. */
  editLocked?: boolean;
  sessionBusy: boolean;
  targetStatus: GoalStatus | null;
}): boolean {
  return (
    input.autoDrain &&
    input.dispatchState === "queued" &&
    input.editLocked !== true &&
    !input.sessionBusy &&
    (input.targetStatus === null || input.targetStatus === "complete")
  );
}
