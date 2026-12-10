import { useCallback } from "react";
import type { SparkSavedWorkflowRun } from "@spark/shared";
import type {
  SavedWorkflowsOpenArtifactParams,
  SavedWorkflowsOpenRunParams,
} from "@/settings/saved-workflows/savedWorkflowContract.js";

/** The project a run record row belongs to (constant for the project tier; looked up by `run.cwd` for the global tier). */
export interface SavedWorkflowRunOpenTarget {
  workspacePath: string;
  workspaceIdentity?: string;
}

/**
 * The two "Open" gates on the hub run history rows and the argument construction.
 *
 * ⚠ Terminology: the artifact here is the output a script publishes to the user through `artifact.*`, not the script's top-level return value.
 *
 * Extracted into one hook rather than written once in each of the two groups: the only difference between the project tier and the global tier is **how the target project is computed**
 * (constant for the former, looked up from opened projects by `run.cwd` for the latter), while the criteria of the two gates must be identical - if each were written separately,
 * the rule "an artifact does not need toolCallId" would very naturally be written in one place as "same as View instance".
 *
 * ```
 *                       parentSessionId?   toolCallId?   project openable?
 * "View instance"           required        required        required
 * artifact chip             required          -             required
 * ```
 *
 * `toolCallId` serves only the static causal graph in the run detail page (it hangs on the display of that
 * CreateWorkflow tool row). The artifact tab draws no graph, so an artifact can still be opened when an old row lacks `toolCallId`.
 */
export function useSavedWorkflowRunOpeners(options: {
  /** The project this row belongs to; returning null means both entries are closed (in the global tier, the project corresponding to cwd is not open). */
  resolveTarget: (run: SparkSavedWorkflowRun) => SavedWorkflowRunOpenTarget | null;
  onOpenWorkflowRun?: (params: SavedWorkflowsOpenRunParams) => void;
  onOpenWorkflowArtifact?: (params: SavedWorkflowsOpenArtifactParams) => void;
}): {
  handleOpenRun: (run: SparkSavedWorkflowRun, workflowName: string) => void;
  handleOpenArtifact: (run: SparkSavedWorkflowRun, artifactId: string) => void;
} {
  const { onOpenWorkflowArtifact, onOpenWorkflowRun, resolveTarget } = options;

  const handleOpenRun = useCallback(
    (run: SparkSavedWorkflowRun, workflowName: string) => {
      if (!run.parentSessionId || !run.toolCallId) return;
      const target = resolveTarget(run);
      if (!target) return;
      onOpenWorkflowRun?.({
        sessionId: run.parentSessionId,
        runId: run.runId,
        toolCallId: run.toolCallId,
        workflowName,
        workspacePath: target.workspacePath,
        ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
      });
    },
    [onOpenWorkflowRun, resolveTarget],
  );

  const handleOpenArtifact = useCallback(
    (run: SparkSavedWorkflowRun, artifactId: string) => {
      if (!run.parentSessionId) return;
      const target = resolveTarget(run);
      if (!target) return;
      // The chip payload on the row (`SparkSavedWorkflowRun.artifacts`) carries the latest version's `contentType`:
      // the terminal uses it to open an html artifact directly as a browser tab. For an old row the whole `artifacts` is absent, and one fewer key is a degradation, not an error.
      const artifact = run.artifacts?.find((candidate) => candidate.id === artifactId);
      onOpenWorkflowArtifact?.({
        sessionId: run.parentSessionId,
        runId: run.runId,
        artifactId,
        ...(artifact?.title === undefined ? {} : { title: artifact.title }),
        ...(artifact?.contentType === undefined ? {} : { contentType: artifact.contentType }),
        workspacePath: target.workspacePath,
        ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
      });
    },
    [onOpenWorkflowArtifact, resolveTarget],
  );

  return { handleOpenArtifact, handleOpenRun };
}
