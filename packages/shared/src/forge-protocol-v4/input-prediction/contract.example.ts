/**
 * Standard call example of remote-input-prediction: the phone validates parameters before sending the request, and the desktop validates the result after the reply.
 */
import {
  emptyInputPredictionResult,
  v4ConversationInputPredictionParamsSchema,
  v4ConversationInputPredictionResultSchema,
  type V4ConversationInputPredictionResult,
} from "./contract.js";

export function exampleRemoteInputPrediction(raw: unknown): V4ConversationInputPredictionResult {
  const params = v4ConversationInputPredictionParamsSchema.safeParse(raw);
  // When parameters are illegal the model is not called, and unavailable is returned directly (requestId is echoed where possible, so the phone can discard expired responses).
  if (!params.success) return emptyInputPredictionResult("unavailable");
  return v4ConversationInputPredictionResultSchema.parse(
    emptyInputPredictionResult("suppress_no_context", params.data.requestId),
  );
}
