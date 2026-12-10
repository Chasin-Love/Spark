import { resolveExecutionState, type ModelSelection } from "@spark/shared";
import { submissionModeSchema, type SubmissionMode } from "@spark/shared/forge-protocol-v4";
import type { ModelSelectionView } from "@spark/services";
import { validateModelSelectionOptions } from "@spark/provider";
import type { ModelSelectionState } from "@/hooks/useModelSelectionView.js";
import type { SparkUiError } from "@/lib/forgeUiError.js";

export interface ComposerSubmissionConfig {
  modelSelection: ModelSelection;
  mode: SubmissionMode;
  planEnabled: boolean;
}

/** At the instant of the submit click, freeze the Composer intent into the execution config of this Submission. */
export function createComposerSubmissionConfig(
  composer:
    | { mode?: string; planEnabled?: boolean; modelSelection?: ModelSelection }
    | null
    | undefined,
  view: ModelSelectionView | null,
): ComposerSubmissionConfig | null {
  // A read-only child session and a SessionPane with no mounted Composer provide no draft; such scenarios have no submittable config,
  // and must not read undefined because of the render submit gate and crash the whole session area.
  if (!composer) {
    return null;
  }
  const selection = composer.modelSelection;
  const mode = submissionModeSchema.safeParse(composer.mode);
  const model =
    selection &&
    view?.providers
      .find((provider) => provider.providerId === selection.providerId)
      ?.models.find((candidate) => candidate.modelId === selection.modelId);
  if (!mode.success || !selection || !model || !validateModelSelectionOptions(model, selection).ok)
    return null;
  // Do not read the Session or display aliases; copy all selection leaves, so that after an await a model switch by the user cannot change this request.
  return Object.freeze({
    mode: mode.data === "plan" ? "build" : mode.data,
    planEnabled: resolveExecutionState(composer).planEnabled,
    modelSelection: Object.freeze({
      providerId: selection.providerId,
      modelId: selection.modelId,
      options: Object.freeze({ reasoningLevel: selection.options!.reasoningLevel! }),
    }),
  });
}

/** A stable code shared with the CLI old-protocol rejection and restoreWarning; ChatErrorBanner localizes by it. */
export const SESSION_MODEL_UNAVAILABLE_ERROR_CODE = "SPARK_RUNTIME_MODEL_UNAVAILABLE";

/** The three reasons the session's original selection cannot resolve to an executable model in the current Registry view; a tier problem does not count as "model unavailable". */
const SESSION_MODEL_UNAVAILABLE_ISSUES = new Set<ModelSelectionView["selectionIssue"]>([
  "provider-not-found",
  "model-not-found",
  "account-connection-unavailable",
]);

export interface SessionModelUnavailable {
  /**
   * Dismiss fingerprint = invalidation reason + the session's original selection identity. After the user dismisses the banner, the same selection with the same reason does not pop up again
   * (unrelated changes such as the catalog revision do not matter); after the selection changes or the reason changes it is evaluated again.
   * Root cause of the bug: the fingerprint used to contain only the reason, so after dismissing the banner for model A and switching to B, when B became invalid for the same reason the banner was swallowed by the old record,
   * sending was disabled again with no explanation, reproducing the silent blocking that was meant to be solved.
   */
  key: string;
  error: SparkUiError;
}

/**
 * Whether the session's resident model is no longer in the current Registry view.
 *
 * Root cause of the bug: after a trial plan expires, a campaign ends or the account is switched, the account Provider is taken off the Registry while the session is still bound to the old selection.
 * For the session's original selection the Model Selection View resolves only a `selectionIssue`, and `effectiveSelection` is null, so
 * the Composer's draftConfig has no model and the submit gate silently returns null: the send button and Enter stop working, the toolbar falls back to the
 * "Select model" placeholder, and there is no explanation at all, so the user thinks it is "stuck" or "cannot send".
 * Here we directly reuse the selectionIssue the View has already computed (the single source, same origin as the clearing of draftConfig), and do no
 * second catalog comparison and add no protocol state. Only an existing session is judged: the empty selection of a draft is
 * handled by useDraftModelReadinessGate; when the view is not ready, "not loaded yet" must not be misreported as "no longer valid".
 */
export function resolveSessionModelUnavailable(params: {
  sessionId: string | null;
  /** The session's original selection (the View's resolution input); what is null when effectiveSelection is invalid is the resolution result, not this. */
  modelSelection: ModelSelection | undefined;
  modelSelectionState: ModelSelectionState;
}): SessionModelUnavailable | null {
  const { sessionId, modelSelection, modelSelectionState } = params;
  if (!sessionId || !modelSelection || modelSelectionState.status !== "ready") return null;
  const issue = modelSelectionState.view.selectionIssue;
  if (!issue || !SESSION_MODEL_UNAVAILABLE_ISSUES.has(issue)) return null;
  return {
    key: `${issue}:${modelSelection.providerId}/${modelSelection.modelId}`,
    error: {
      code: SESSION_MODEL_UNAVAILABLE_ERROR_CODE,
      message: `The session model selection is unavailable in the current model registry (${issue}).`,
    },
  };
}
