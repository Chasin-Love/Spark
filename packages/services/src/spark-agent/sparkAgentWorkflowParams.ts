import type {
  SparkSavedWorkflowMeta,
  SparkSavedWorkflowScope,
  SparkWorkflowsForRunCandidate,
} from "@spark/shared";
import type { SparkAgentWorkspaceTarget } from "./sparkAgentPluginParams.js";

// The GUI hub of saved workflows: five workspace-level methods with no session.
// Same path as the Skill catalog (the workspace agent client), not going through a standalone plugin management process -- the files are in
// the workspace, and for a remote workspace the remote directory is scanned inside the remote agent process.
//
// Global workflows: with `scope: "global"` the files land on the agent machine's
// `~/.spark/workflows/`. The caller may omit workspace -- then the services layer picks the **carrier runtime** itself
// (an active local runtime -> the management-plane workspace), and the protocol handler does not read the workspace's path for the global tier.
// Actions inside the project group still carry their own workspace (both the run target and the carrier), so a union is used below:
// either carry workspace (scope optional, default project), or give only `scope: "global"` (workspace may be omitted).
export type SparkAgentSavedWorkflowTarget =
  | (SparkAgentWorkspaceTarget & { scope?: SparkSavedWorkflowScope })
  | ({ scope: "global" } & Partial<SparkAgentWorkspaceTarget>);

export type SparkAgentListSavedWorkflowsParams = SparkAgentSavedWorkflowTarget;

export type SparkAgentGetSavedWorkflowParams = SparkAgentSavedWorkflowTarget & {
  name: string;
};

export type SparkAgentUpdateSavedWorkflowMetaParams = SparkAgentSavedWorkflowTarget & {
  name: string;
  meta: SparkSavedWorkflowMeta;
};

export type SparkAgentDeleteSavedWorkflowParams = SparkAgentSavedWorkflowTarget & {
  name: string;
};

export type SparkAgentListSavedWorkflowRunsParams = SparkAgentSavedWorkflowTarget & {
  /** Only runs under this workflow name; default is all (under that scope). */
  name?: string;
  /** [1, 50]; clamped by the server. */
  limit: number;
};

// workflows/move: move the global tier back to the project tier,
// **in this one direction only**. `workspace`
// is required, being both the carrier and the target project selected by "Move to project..."; same machine, same user, and an existing target is not overwritten.
export type SparkAgentMoveSavedWorkflowParams = SparkAgentWorkspaceTarget & {
  name: string;
};

// The completion card's "Save directly" and "Saved" determination (docs/dynamic-workflow/transcript-and-notifications.md
// "Saving the run, and running it again"). Both **must carry workspace**, the global tier being no exception: the script to save
// is in that agent's journal, and the carrier cannot be picked by services as another local runtime.
export type SparkAgentSaveSavedWorkflowFromRunParams = SparkAgentWorkspaceTarget & {
  /** The run to save; the script taken is the one it actually executed. */
  runId: string;
  name: string;
  meta: SparkSavedWorkflowMeta;
  /** Defaults to `project`. */
  scope?: SparkSavedWorkflowScope;
  /** Pass true only after the overwrite warning has been shown to the user. */
  overwrite?: boolean;
};

export type SparkAgentFindSavedWorkflowForRunParams = SparkAgentWorkspaceTarget & {
  runId: string;
  /** Candidates transcribed from the conversation (the model saved it and claimed this run); at most 8, parsed once more by the agent. */
  candidates?: readonly SparkWorkflowsForRunCandidate[];
};
