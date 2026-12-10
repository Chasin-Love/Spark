import { useEffect, useState } from "react";
import { useWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { formatWorkspaceContextPath } from "@/WorkspaceHeaderSections/workspaceContextPathFormat.js";

export function WorkspaceContextPath({
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}) {
  const { systemService } = useWorkspaceServices(workspacePath, remoteSessionId, workspaceIdentity);
  const [home, setHome] = useState<{ service: typeof systemService; path: string } | null>(null);
  useEffect(() => {
    let disposed = false;
    // Path shortening must use the current workspace's host info, not apply the local home to a remote path.
    void systemService.info().then(
      (info) => {
        if (!disposed) setHome({ service: systemService, path: info.homedir });
      },
      () => {},
    );
    return () => {
      disposed = true;
    };
  }, [systemService]);
  return (
    <span
      data-workspace-context-path=""
      className="min-w-0 break-words text-ui-sm font-normal text-foreground-subtle [overflow-wrap:anywhere]"
    >
      {formatWorkspaceContextPath(
        workspacePath,
        home?.service === systemService ? home.path : undefined,
      )}
    </span>
  );
}
