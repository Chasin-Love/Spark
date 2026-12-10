// The two **shell-level** landing points on the completion card (docs/dynamic-workflow/transcript-and-notifications.md):
// 「Saving the run, and running it again」）：
//
//   openWorkflow  ── "Saved" chip -> that page in the workflow hub;
//   navigateToRun ── "Run again" launched successfully -> switch to the newly created session.
//
// For the same reason as WorkflowRunOpenProvider, use context rather than layer-by-layer props: only the shell knows how to do these two things,
// while the card lives in two places, the session timeline and the run side panel, with several layers of pane / row context in between, and no layer needs to know
// "where the hub is". Without a provider (phone remote shell, unit tests, static replay) the chip is just text and launching does not switch page -
// the phone remote shell does not provide the hub anyway.
import { createContext, useContext, useMemo, useRef, type ReactNode } from "react";
import type { SparkSavedWorkflowScope } from "@spark/shared";
import type { SavedWorkflowLaunchTarget } from "@/settings/saved-workflows/useSavedWorkflowLauncher.js";

export interface SavedWorkflowHubTarget {
  name: string;
  scope: SparkSavedWorkflowScope;
  /** The project the project-level entry belongs to; ignored for a global entry (the hub's global group is not split by project). */
  workspacePath: string;
  workspaceIdentity?: string;
}

export interface SavedWorkflowHubHandlers {
  openWorkflow: (target: SavedWorkflowHubTarget) => void;
  navigateToRun: (target: SavedWorkflowLaunchTarget, sessionId: string) => void;
}

const SavedWorkflowHubContext = createContext<SavedWorkflowHubHandlers | null>(null);

export function SavedWorkflowHubProvider({
  children,
  navigateToRun,
  openWorkflow,
}: SavedWorkflowHubHandlers & { children: ReactNode }) {
  const ref = useRef({ openWorkflow, navigateToRun });
  ref.current = { openWorkflow, navigateToRun };
  // The reference is constant: the chip hangs on a card in the virtual list, and a callback reference change means re-rendering the whole column.
  const stable = useMemo<SavedWorkflowHubHandlers>(
    () => ({
      openWorkflow: (target) => ref.current.openWorkflow(target),
      navigateToRun: (target, sessionId) => ref.current.navigateToRun(target, sessionId),
    }),
    [],
  );
  return (
    <SavedWorkflowHubContext.Provider value={stable}>{children}</SavedWorkflowHubContext.Provider>
  );
}

export function useSavedWorkflowHub(): SavedWorkflowHubHandlers | null {
  return useContext(SavedWorkflowHubContext);
}
