/**
 * Spark Agent Slash Commands convenience hook
 *
 * Returns the list of available slash commands broadcast by the Agent under the current workspace.
 */
import { useSparkSessionStore, selectWorkspaceSparkState } from "../store/sparkSessionStore.js";

export function useSlashCommands(workspacePath: string, workspaceIdentity?: string) {
  return useSparkSessionStore(
    (state) => selectWorkspaceSparkState(state, workspacePath, workspaceIdentity).slashCommands,
  );
}
