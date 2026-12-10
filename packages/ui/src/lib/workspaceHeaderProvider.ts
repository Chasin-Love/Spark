import type { SparkProvider } from "@spark/shared";

export function resolveWorkspaceHeaderProvider(
  activeTaskProvider: SparkProvider | null,
  selectedProvider: SparkProvider,
): SparkProvider {
  // When the current task is open, the Header should show the task's own provider;
  // otherwise after "switching only the new-task provider" it would wrongly show a workspace-level choice, inconsistent with the current session context.
  return activeTaskProvider ?? selectedProvider;
}
