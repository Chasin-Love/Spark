import { useMemo } from "react";
import type { SparkAgentWorkspaceTarget } from "@spark/services";
import type { AutomationWorkspaceOption } from "@/settings/automationWorkspaceOptions.js";
import type { SavedWorkflowProjectTarget } from "@/settings/saved-workflows/savedWorkflowContract.js";
import type { SavedWorkflowLaunchTarget } from "@/settings/saved-workflows/useSavedWorkflowLauncher.js";

interface SavedWorkflowProjectTargets {
  /** RPC target (including remoteSessionId), for store / service method calls. */
  target: SparkAgentWorkspaceTarget;
  /** Project coordinates sent to a conversation / used to open an instance: only workspacePath + identity (without remoteSessionId). */
  projectTarget: SavedWorkflowProjectTarget;
  /** Connection coordinates of direct launch: additionally carries remoteSessionId, which decides the conversation connection endpoint and the navigation target. */
  launchTarget: SavedWorkflowLaunchTarget;
}

/**
 * The three sets of coordinates a project group needs (all actions carry **this project's**
 * target). The three differ only in whether remoteSessionId is carried; references stay stable when dependencies are unchanged, for memo / effect dependencies.
 */
export function useSavedWorkflowProjectTargets(
  project: Pick<AutomationWorkspaceOption, "workspacePath" | "workspaceIdentity" | "projectId" | "hostId">,
  remoteSessionId: string | null,
): SavedWorkflowProjectTargets {
  const target = useMemo<SparkAgentWorkspaceTarget>(
    () => ({
      projectId: project.projectId, hostId: project.hostId,
      workspacePath: project.workspacePath,
      ...(project.workspaceIdentity?.trim()
        ? { workspaceIdentity: project.workspaceIdentity }
        : {}),
      ...(remoteSessionId ? { remoteSessionId } : {}),
    }),
    [project.projectId, project.hostId, project.workspacePath, project.workspaceIdentity, remoteSessionId],
  );
  const projectTarget = useMemo<SavedWorkflowProjectTarget>(
    () => ({
      projectId: project.projectId, hostId: project.hostId,
      workspacePath: project.workspacePath,
      ...(project.workspaceIdentity ? { workspaceIdentity: project.workspaceIdentity } : {}),
    }),
    [project.projectId, project.hostId, project.workspacePath, project.workspaceIdentity],
  );
  const launchTarget = useMemo<SavedWorkflowLaunchTarget>(
    () => ({
      projectId: project.projectId, hostId: project.hostId,
      workspacePath: project.workspacePath,
      ...(project.workspaceIdentity ? { workspaceIdentity: project.workspaceIdentity } : {}),
      ...(remoteSessionId ? { remoteSessionId } : {}),
    }),
    [project.projectId, project.hostId, project.workspacePath, project.workspaceIdentity, remoteSessionId],
  );
  return { target, projectTarget, launchTarget };
}
