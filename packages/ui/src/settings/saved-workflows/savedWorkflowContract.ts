// Cross-component type contract of the saved workflows hub.
// In a separate file, to avoid the cycle caused by the page (Section) and the project group (Group) importing each other.

/** The coordinates of the project a workflow belongs to: used for sending to a conversation (run / revise / create) and for opening an instance, and never taken from the active project. */
export type SavedWorkflowProjectTarget = {
  projectId?: string | null;
  hostId?: string;
  workspacePath: string;
  workspaceIdentity?: string;
};

/** Run history "View instance": switch to the session that started it and open the instance detail page; the page lists all projects, so the owning workspace is always carried. */
export interface SavedWorkflowsOpenRunParams {
  sessionId: string;
  runId: string;
  toolCallId: string;
  workflowName: string;
  workspacePath: string;
  workspaceIdentity?: string;
}

/**
 * The hub's artifact chip -> `workflow-artifact` tab.
 *
 * ⚠ Terminology: artifact = the output a script publishes to the user through `artifact.*`.
 *
 * It has **one fewer `toolCallId`** than {@link SavedWorkflowsOpenRunParams}: the artifact tab draws no causal graph,
 * so it need not go back to that CreateWorkflow tool row. The gate is therefore just the presence of `parentSessionId`.
 */
export interface SavedWorkflowsOpenArtifactParams {
  sessionId: string;
  runId: string;
  artifactId: string;
  title?: string;
  /**
   * The contentType of the latest version (carried by the chip payload of run history rows). The terminal `handleOpenWorkflowArtifact`
   * uses it to decide whether an html artifact opens a browser tab directly or opens the artifact tab; absence (an old row carries no artifact list) means opening the artifact tab.
   */
  contentType?: string;
  workspacePath: string;
  workspaceIdentity?: string;
}

/** A group reports its own loading state to the page; the page uses it to compute the total (count), the empty state and the first-screen spinner. */
export interface SavedWorkflowGroupState {
  loaded: boolean;
  empty: boolean;
  /** The number of valid workflows in this group (0 before loading); the page sums over loaded groups to get the total next to the title. */
  count: number;
}

/** The two modes of a group: list / a single workflow detail. Shared by project groups and the global group. */
export type SavedWorkflowGroupMode = { kind: "list" } | { kind: "detail"; name: string };
