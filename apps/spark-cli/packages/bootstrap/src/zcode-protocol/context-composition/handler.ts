// The CLI-side handling of v4/conversation/contextComposition. Spec: apps/spark-cli/docs/design/v2/model/context-composition.md section 3.3.
//
// existing-only: null when the session is not in memory; a query never cold-starts or restores a session.
// The revision is read before measuring: if something changes during measuring, the later notification carries a larger revision, and the consumer drops the stale result by it.
import {
  v4ConversationContextCompositionParamsSchema,
  v4ConversationContextCompositionResultSchema,
  type V4ConversationContextCompositionResult,
} from "@spark/shared/zcode-protocol-v4";
import { parseParams, type ZCodeProtocolAgentServerContext } from "../server-types.js";
import { getContextCompositionTracker } from "./tracker.js";

export async function getConversationContextComposition(
  context: Pick<
    ZCodeProtocolAgentServerContext,
    "contextCompositionTracker" | "notify" | "sessions"
  >,
  rawParams: unknown,
): Promise<V4ConversationContextCompositionResult> {
  const params = parseParams(v4ConversationContextCompositionParamsSchema, rawParams);
  const record = context.sessions.get(params.sessionId);
  if (!record) return { composition: null };
  const revision = getContextCompositionTracker(context).revision(params.sessionId);
  const measurement = await record.app.runtime.getContextComposition({
    ...(params.modelSelection ? { modelSelection: params.modelSelection } : {}),
    traceContext: record.traceContext,
  });
  return v4ConversationContextCompositionResultSchema.parse({
    composition: measurement ? { sessionId: params.sessionId, revision, ...measurement } : null,
  });
}
