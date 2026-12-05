// Resident Selection derivation for session forks (stable fork / pre-edit fork / side conversation).
// Extracted from v4-bridge: these functions are pure selection derivation, unrelated to gateway wiring, and need their own regression tests.
import type { ModelSelection } from "@spark/contracts";
import { isHighspeedProviderId } from "@spark/shared";

export function cloneModelSelection(
  selection: ModelSelection | undefined,
): ModelSelection | undefined {
  if (!selection) return undefined;
  return {
    providerId: selection.providerId,
    modelId: selection.modelId,
    ...(selection.options ? { options: { ...selection.options } } : {}),
  };
}

export function modelSelectionWithOptionFallback(
  selection: ModelSelection | undefined,
  fallback: ModelSelection | undefined,
): ModelSelection | undefined {
  if (!selection) return fallback && cloneModelSelection(fallback);
  // Tolerates old fork messages possibly lacking reasoning; the output budget belongs to a single request, not to the Selection.
  const reasoningLevel = selection.options?.reasoningLevel ?? fallback?.options?.reasoningLevel;
  return {
    providerId: selection.providerId,
    modelId: selection.modelId,
    ...(reasoningLevel !== undefined ? { options: { reasoningLevel } } : {}),
  };
}

/**
 * The initial resident Selection of a derived session: prefer inheriting the selection on the fork-point message; highspeed-card selections must be skipped.
 *
 * Bug root cause: a highspeed round records its real execution model on its user/assistant messages per highspeed-card-spec section 5 as
 * `account:*-highspeed-card`. That is a `selectionScope=execution` single-round fact, valid only paired with the same round
 * requestAuth (a highspeed round never rewrites the session resident Selection). If a derived session directly inherited that message selection,
 * the child session would stay resident on a credential-less highspeed Provider that is not even in the model list: the user sees the forked
 * session lost the original model, and the child first send fails with ModelRequestAuthMissing. After skipping the highspeed selection,
 * fall back to the parent resident Selection - during highspeed that is exactly the user original model (same rule as section 3 rule 13).
 */
export function derivedSessionModelSelection(
  messageSelection: ModelSelection | undefined,
  sessionSelection: ModelSelection | undefined,
): ModelSelection | undefined {
  const inheritable =
    messageSelection && isHighspeedProviderId(messageSelection.providerId)
      ? undefined
      : messageSelection;
  return modelSelectionWithOptionFallback(inheritable, sessionSelection);
}
