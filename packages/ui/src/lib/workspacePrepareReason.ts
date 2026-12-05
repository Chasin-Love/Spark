import type { SparkProvider } from "@spark/shared";

type DraftWorkspacePrepareReason = "mount" | "select-provider";
type WorkspacePrepareReason =
  | DraftWorkspacePrepareReason
  | "retry"
  | "first-send";

interface ResolveDraftWorkspacePrepareReasonOptions {
  previousDraftProvider: SparkProvider | null;
  previousTaskProvider: SparkProvider | null;
  selectedProvider: SparkProvider;
  returningFromTask: boolean;
}

export function resolveDraftWorkspacePrepareReason({
  previousDraftProvider,
  previousTaskProvider,
  selectedProvider,
  returningFromTask,
}: ResolveDraftWorkspacePrepareReasonOptions): DraftWorkspacePrepareReason {
  // Bugfix: in the task -> draft scenario, if the user first switched provider inside the task,
  // it used to be uniformly judged as mount, so the draft kept using the previous provider's configOptions,
  // and the model dropdown briefly or even persistently showed the old task's model. This now gives "provider changed" priority as select-provider,
  // and only takes mount when the provider is unchanged, balancing correctness with avoiding useless loading.
  if (previousDraftProvider === null) {
    return "mount";
  }

  if (returningFromTask) {
    // Bugfix: the user may change the next draft's provider through the sidebar while "still on the old task detail".
    // This would overwrite workspace.selectedProvider early, so comparing only with previousDraftProvider
    // would misjudge it as "provider unchanged". Here the provider frozen before the task was switched away is preferred as the reference,
    // ensuring task -> draft correctly recognizes a cross-provider switch and takes select-provider to clean up the old config.
    const taskProviderBeforeDraft = previousTaskProvider ?? previousDraftProvider;
    return taskProviderBeforeDraft === selectedProvider ? "mount" : "select-provider";
  }

  return previousDraftProvider === selectedProvider ? "mount" : "select-provider";
}

interface ShouldShowDraftWorkspacePrepareLoadingOptions {
  taskId: string | null;
  reason: WorkspacePrepareReason;
  hasHydratedConfigOptions: boolean;
}

export function shouldShowDraftWorkspacePrepareLoading({
  taskId,
  reason,
  hasHydratedConfigOptions,
}: ShouldShowDraftWorkspacePrepareLoadingOptions): boolean {
  if (taskId) {
    return false;
  }

  if (reason === "select-provider") {
    return true;
  }

  // Bugfix: on first-screen cold start, selectedProvider is first restored from the most recent selection,
  // but the model config still has to wait for the async prepareWorkspace to return.
  // Previously the mount path did not enter loading, so the toolbar first showed the default Agent
  // with no "loading" hint. Loading is added here only when "there is no configOptions snapshot at all yet",
  // which both fixes the no-feedback problem on the first screen and avoids repeated flicker on task -> draft.
  return reason === "mount" && !hasHydratedConfigOptions;
}
