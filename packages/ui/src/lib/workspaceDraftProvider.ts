import type { SparkProvider } from "@spark/shared";
import type { WorkspaceSparkUIState } from "@/store/sparkSessionStore.js";

interface ResolveWorkspaceSwitchDraftProviderOptions {
  currentSelectedProvider: SparkProvider;
  targetWorkspacePath: string;
  targetWorkspaceIdentity?: string;
  workspaces: Record<string, WorkspaceSparkUIState | undefined>;
}

export function resolveWorkspaceSwitchDraftProvider({
  currentSelectedProvider,
  targetWorkspacePath,
  targetWorkspaceIdentity,
  workspaces,
}: ResolveWorkspaceSwitchDraftProviderOptions): SparkProvider {
  const workspaceKey = targetWorkspaceIdentity?.trim() || targetWorkspacePath;
  const targetWorkspaceState = workspaces[workspaceKey] ?? workspaces[targetWorkspacePath];

  // When a draft is created directly after switching workspace from the empty state, the "Agent currently selected in the source workspace" was always
  // forcibly written to the target workspace, overwriting the Agent the target project itself had just used.
  // Here the provider already remembered by the target workspace is preferred, and the current selection is inherited only when the target has not yet built UI state.
  return targetWorkspaceState?.selectedProvider ?? currentSelectedProvider;
}
