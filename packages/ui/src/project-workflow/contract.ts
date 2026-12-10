import type {
  SparkSavedWorkflowEntry,
  SparkSavedWorkflowMeta,
  SparkSavedWorkflowScope,
  SparkWorkflowsForRunCandidate,
  SparkWorkflowsSaveResult,
} from "@spark/shared";
import type { WorkflowRunSavedState } from "@/store/workflowRunSavedStore.js";
import type {
  SavedWorkflowLaunchError,
  SavedWorkflowLaunchTarget,
} from "@/settings/saved-workflows/useSavedWorkflowLauncher.js";

export interface WorkflowRunSaveTarget {
  projectId?: string | null;
  hostId?: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

export interface WorkflowRunSaveHost extends WorkflowRunSaveTarget {
  sessionId?: string;
  runId: string;
  /** Candidates transcribed from the conversation (`buildWorkflowSaveCandidatesByRunId`). */
  candidates?: readonly SparkWorkflowsForRunCandidate[];
  /** Switch to the new session after a successful launch; when absent the host does not navigate (phone remote-control home, static render). */
  onNavigateToRun?: (target: SavedWorkflowLaunchTarget, sessionId: string) => void;
}

export interface WorkflowRunSaveSubmit {
  name: string;
  scope: SparkSavedWorkflowScope;
  meta: SparkSavedWorkflowMeta;
  overwrite?: boolean;
}

export interface WorkflowRunSaveController {
  /** The saved workflow of this run (derived). `undefined` = not yet looked up. */
  saved: WorkflowRunSavedState | undefined;
  /** The saved copy; when absent there is none. */
  entry: SparkSavedWorkflowEntry | undefined;
  /** The arguments this run ran with, used to prefill the arguments window of "Run again". */
  runArgs: Record<string, unknown> | undefined;
  /** An old agent has no `workflows/save`: the popover keeps only the Spark path. */
  directSaveUnsupported: boolean;
  /** A remote project gets no global tier: `~` is on the agent's machine, and the hub never reads it. */
  scopeLocked: boolean;
  saving: boolean;
  save: (input: WorkflowRunSaveSubmit) => Promise<SparkWorkflowsSaveResult>;
  /** Whether the name is already taken (a pre-check while typing in the popover); when it cannot be checked treat it as "not taken", and the final ruling is the agent's. */
  checkNameTaken: (name: string, scope: SparkSavedWorkflowScope) => Promise<boolean>;
  launching: boolean;
  launchError: SavedWorkflowLaunchError | null;
  clearLaunchError: () => void;
  /** "Run again": start by entry; when arguments are absent use the ones this run ran with. */
  launch: (
    entry: SparkSavedWorkflowEntry,
    args: Record<string, unknown>,
    target?: WorkflowRunSaveTarget,
  ) => Promise<{ ok: true } | { ok: false; error: SavedWorkflowLaunchError }>;
}
