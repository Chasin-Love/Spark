// The sole owner of the context composition revision. Spec: apps/spark-cli/docs/design/v2/model/context-composition.md section 3.4.
//
// runtime calls listeners synchronously at change points; here changes merge per session: several changes in one event-loop turn bump the revision once
// and send one notification (queueMicrotask, no timer). The revision bumps at the first change, so a query arriving in the same turn
// already reads the new value, and the notification arriving later does not trigger a redundant pull.
// The revision lives with the CLI process; a runtime rebuild (cold restore) does not reset it; a CLI process restart begins again from 0.
import {
  V4_NOTIFICATIONS,
  v4ConversationContextCompositionChangedSchema,
  type ContextCompositionChangedEvent,
} from "@spark/shared/zcode-protocol-v4";
import type { AgentRuntime } from "@spark/core";
import type { ZCodeProtocolAgentServerContext } from "../server-types.js";

export class ContextCompositionRevisionTracker {
  private readonly revisions = new Map<string, number>();
  private readonly pending = new Set<string>();

  constructor(private readonly emit: (event: ContextCompositionChangedEvent) => void) {}

  /** The current revision; 0 for a session that never changed. */
  revision(sessionId: string): number {
    return this.revisions.get(sessionId) ?? 0;
  }

  markChanged(sessionId: string): void {
    if (this.pending.has(sessionId)) return;
    this.pending.add(sessionId);
    this.revisions.set(sessionId, this.revision(sessionId) + 1);
    queueMicrotask(() => {
      this.pending.delete(sessionId);
      this.emit(
        v4ConversationContextCompositionChangedSchema.parse({
          sessionId,
          revision: this.revision(sessionId),
        }),
      );
    });
  }
}

/** One tracker per protocol server, hung on context, surviving cross-session record rebuilds. */
export function getContextCompositionTracker(
  context: Pick<ZCodeProtocolAgentServerContext, "contextCompositionTracker" | "notify">,
): ContextCompositionRevisionTracker {
  context.contextCompositionTracker ??= new ContextCompositionRevisionTracker((params) =>
    context.notify({ method: V4_NOTIFICATIONS.conversationContextCompositionChanged, params }),
  );
  return context.contextCompositionTracker;
}

/** Wired at session record creation: runtime composition changes -> tracker. Returns the unsubscribe function. */
export function subscribeSessionContextComposition(
  context: Pick<ZCodeProtocolAgentServerContext, "contextCompositionTracker" | "notify">,
  sessionId: string,
  runtime: Partial<Pick<AgentRuntime, "subscribeContextCompositionChanged">> | undefined,
): () => void {
  // A test-stub runtime may lack this method (`as never`); absent means no wiring.
  if (typeof runtime?.subscribeContextCompositionChanged !== "function") return () => {};
  const tracker = getContextCompositionTracker(context);
  return runtime.subscribeContextCompositionChanged(() => tracker.markChanged(sessionId));
}
