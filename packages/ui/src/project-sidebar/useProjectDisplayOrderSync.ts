import { useEffect, useMemo } from "react";
import type { VirtualProject } from "@/project-sidebar/contract.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { logger } from "@/logger.js";

/**
 * Reports the project order actually shown in the desktop sidebar (pinned area first, local and remote Hosts mixed) to the Window Host.
 *
 * Bug cause: the sidebar manual order exists only in the renderer's localStorage preference, deliberately not written to Host/remote projects.position
 * (remote position is shared by multiple controllers, and positions of different Hosts are not comparable). Phone remote control can only sort by position,
 * so after a desktop drag the two ends' order did not match, and a refresh did not change it. Here only the display projection is reported, and the Host overlays it onto the phone's readTree and broadcasts
 * state:projects; it changes neither position nor the desktop's own sort source. Phone Web does not report, to avoid overwriting the desktop order.
 */
export function useProjectDisplayOrderSync(
  projects: readonly Pick<VirtualProject, "hostId" | "id">[],
  enabled: boolean,
) {
  const controller = useBaseWorkspaceServices().windowControllerService;
  const order = useMemo(
    () =>
      JSON.stringify(
        projects.map((project) => ({ hostId: project.hostId, projectId: project.id })),
      ),
    [projects],
  );
  useEffect(() => {
    if (!enabled || !controller) return;
    controller
      .setProjectDisplayOrder({
        order: JSON.parse(order) as { hostId: string; projectId: string }[],
      })
      .catch((error: unknown) =>
        logger.warn("[ProjectSidebar] sync project display order failed", error),
      );
  }, [controller, enabled, order]);
}
