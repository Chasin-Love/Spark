import { SessionEventType } from "@spark/contracts";
import type { WorkspaceHookReviewFlow, WorkspaceHookReviewFlowRegistry } from "@spark/core";
import type { WorkspaceHookReviewHostPort } from "./workspace-hook-review-types.js";
import type { WorkspaceHookReviewTelemetry } from "./workspace-hook-review-telemetry.js";

/**
 * Supervise a review flow until it ends: follow the supersede chain, and backfill
 * telemetry and ReviewSettled at timeout.
 *
 * This logic is the **only** place awaiting flow.result: with nobody awaiting, its 10-minute deadline would quietly settle it as timed_out inside the registry,
 * the frontend never receiving ReviewSettled, the panel rendering pending forever,
 * every later click judged workspace_hooks_review_superseded by registry.validate
 * (measured: 9 consecutive clicks all refused, never reopening on its own).
 *
 * Pulled into a module of its own, shared by requestReview and the reopen-after-revoke path: every entry that opens a flow must
 * hand it to supervision, or the same unsupervised orphan flow results.
 */
export async function superviseWorkspaceHookReviewFlow(input: {
  flow: WorkspaceHookReviewFlow;
  host: WorkspaceHookReviewHostPort;
  registry: WorkspaceHookReviewFlowRegistry;
  sessionId: string;
  telemetry: WorkspaceHookReviewTelemetry;
}): Promise<void> {
  let flow = input.flow;
  while (true) {
    const outcome = await flow.result;
    if (outcome.reasonCode === "workspace_hooks_review_superseded") {
      const current = input.registry.getCurrentFlow(input.sessionId);
      if (!current || current === flow) return;
      flow = current;
      continue;
    }
    if (outcome.reasonCode === "workspace_hooks_interaction_timeout") {
      input.telemetry.timeout(flow.request);
      await input.host.emit({
        type: SessionEventType.WorkspaceHookReviewSettled,
        payload: {
          interactionId: flow.request.interactionId,
          state: "timed_out",
          reasonCode: outcome.reasonCode,
        },
      });
    }
    return;
  }
}
