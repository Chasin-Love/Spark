// Pure logic of the global workflow group. Kept in a separate file from the component to stay within max-lines 400,
// and also to make these React-free judgments easy to unit test.
import { resolveWorkspaceKey, type SparkSavedWorkflowRun } from "@spark/shared";
import type { SparkAgentSavedWorkflowTarget } from "@spark/services";
import type { AutomationWorkspaceOption } from "@/settings/automationWorkspaceOptions.js";
import type { SavedWorkflowProjectTarget } from "@/settings/saved-workflows/savedWorkflowContract.js";
import type { SavedWorkflowRunProject } from "@/settings/saved-workflows/SavedWorkflowRunHistoryPanel.js";

/** RPC carrier constant of the global tier: carries no workspace, and the services layer picks the local runtime itself. */
export const GLOBAL_SAVED_WORKFLOW_TARGET: SparkAgentSavedWorkflowTarget = { scope: "global" };

/** Take the last path segment (across `/` and `\\`), as the fallback label for run rows of projects that are not open. */
function basenameOfPath(path: string): string {
  return (
    path
      .replace(/[\\/]+$/u, "")
      .split(/[\\/]/u)
      .filter(Boolean)
      .pop() ?? path
  );
}

/** The landing of "Revise" / "Create via chat": the active local project, the first local project if it is not among the candidates; null if there is none. */
export function resolveGlobalActionTarget(
  localProjects: readonly AutomationWorkspaceOption[],
  activeProjectKey: string | null,
): SavedWorkflowProjectTarget | null {
  const active = localProjects.find((project) => resolveWorkspaceKey(project) === activeProjectKey);
  const target = active ?? localProjects[0];
  if (!target) return null;
  return {
    projectId: target.projectId, hostId: target.hostId,
    workspacePath: target.workspacePath,
    ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
  };
}

/** Which opened local project the cwd of a run row hits (compared verbatim by absolute path). */
export function findProjectByCwd(
  localProjects: readonly AutomationWorkspaceOption[],
  cwd: string | undefined,
): AutomationWorkspaceOption | null {
  if (!cwd) return null;
  return localProjects.find((project) => project.workspacePath === cwd) ?? null;
}

/**
 * The project column of each run history row on the detail page (global tier across cwd): cwd hits an opened project -> that project's label and "View instance" is available;
 * otherwise fall back to `basename(cwd)`, attach the full path to title, and "View instance" is unavailable; old rows without cwd draw no project column.
 */
export function buildGlobalRunProjectResolver(
  localProjects: readonly AutomationWorkspaceOption[],
): (run: SparkSavedWorkflowRun) => SavedWorkflowRunProject | null {
  return (run) => {
    if (!run.cwd) return null;
    const project = findProjectByCwd(localProjects, run.cwd);
    if (project) {
      return { label: project.label, title: run.cwd, canOpen: true };
    }
    return { label: basenameOfPath(run.cwd), title: run.cwd, canOpen: false };
  };
}
