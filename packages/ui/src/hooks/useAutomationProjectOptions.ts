import { useEffect, useMemo, useState } from "react";
import type { VirtualProject } from "@spark/services";
import type { WorkspaceTabState } from "@/store/tabStore.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { logger } from "@/logger.js";

export interface AutomationProjectOption {
  projectId: string;
  hostId: string;
  workspacePath: string;
  label: string;
}

export function isRemoteAutomationWorkspace(tab: WorkspaceTabState | undefined): boolean {
  return Boolean(tab?.remoteSessionId || tab?.remoteTarget || tab?.workspaceIdentity);
}

export function resolveAutomationProjectOptions(
  projects: readonly VirtualProject[],
): AutomationProjectOption[] {
  return projects
    .filter((project) => !project.deleted && project.hostId === "local")
    .map((project) => ({
      projectId: project.id,
      hostId: project.hostId,
      workspacePath: project.roots.find((root) => root.isPrimary)?.rootPath ?? "",
      label: project.name,
    }));
}

/** Defines the virtual project for choosing a Host; an empty project initializes its directory at submission and does not grow or shrink with open tabs. */
export function useAutomationProjectOptions(): AutomationProjectOption[] {
  const services = useBaseWorkspaceServices();
  const [projects, setProjects] = useState<VirtualProject[]>([]);
  useEffect(() => {
    let generation = 0;
    const refresh = async () => {
      const request = ++generation;
      try {
        if (!services.projectService) throw new Error("project.service-unavailable");
        const projects = await services.projectService.readProjects();
        if (request === generation) setProjects(projects);
      } catch (error) {
        if (request !== generation) return;
        setProjects([]);
        logger.error("[automation-projects] Failed to read the project options", error);
      }
    };
    void refresh();
    const subscription = services.broadcastService.onMessage((event) => {
      if (event.channel === "state:projects") void refresh();
    });
    return () => {
      generation++;
      subscription.dispose();
    };
  }, [services]);
  return useMemo(() => resolveAutomationProjectOptions(projects), [projects]);
}
