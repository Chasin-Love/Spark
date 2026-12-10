import type { ModelSelection } from "@spark/shared";
import type { IModelSelectionService } from "@spark/services";

/** Pin the model identity at the boundary where an Automation Select becomes a Submission. */
export async function resolveAutomationSubmissionModelSelection(params: {
  selection?: ModelSelection;
  fixedSelection?: ModelSelection;
  readSelection?: () => Promise<ModelSelection | undefined>;
  modelSelectionService: Pick<IModelSelectionService, "getView">;
}): Promise<ModelSelection> {
  // A pinned run is an execution fact; a retry must not re-resolve the account, let alone be changed by a current read failure.
  if (params.fixedSelection) return params.fixedSelection;
  // The Scheduler's snapshot may predate the Host one-way import; the first execution uses the new intent validated by the persistence layer.
  const selection = params.readSelection ? await params.readSelection() : params.selection;
  if (selection) {
    const view = await params.modelSelectionService.getView({ selection });
    if (view.selectionIssue || !view.effectiveSelection?.options?.reasoningLevel) {
      throw new Error("Automation model selection is unavailable. Choose the model and thinking level again");
    }
    return view.effectiveSelection;
  }

  const preferredSelection = (await params.modelSelectionService.getView()).preferredSelection;
  if (!preferredSelection?.options?.reasoningLevel) {
    throw new Error("Automation could not resolve the preferred model from the target Host");
  }
  return preferredSelection;
}
