import { useCallback } from "react";
import { RefreshCw } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import {
  buildRemoteHostWorkspaceIdentity,
  type ProjectRowAction,
  type RemoteProjectDirectory,
  type VirtualProject,
} from "@/project-sidebar/contract.js";
import {
  resolveDataSyncEntrySourceServerId,
  useDataSyncEntry,
  type DataSyncEntryCategory,
} from "@/data-sync/index.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { useOptionalTabStore } from "@/store/TabStoreProvider.js";
import { isWorkspaceTab } from "@/store/tabStore.js";

const LABEL_ID: Record<DataSyncEntryCategory, string> = {
  skills: "remote.syncSkills",
  mcp: "remote.syncMcp",
  plugins: "remote.syncPlugins",
};

/**
 * The sync item of the sidebar remote project menu: opens the data sync dialog, locating the device the project is on and the selected category, and MCP does workspace mapping by that project.
 * Provided only while the device is online; the dialog reads and writes through the device's source-settings attachment, and showing the menu does not create a tab, connection or Agent.
 */
export function useProjectRemoteSync(directory: RemoteProjectDirectory) {
  const entry = useDataSyncEntry();
  // The first creation completes the local tab category; the sync menu consumes only the remote directory mapping, and must not therefore redraw all projects.
  const localWorkspacePaths = useOptionalTabStore(
    useShallow(
      (state) =>
        new Map(
          state.tabs
            .filter(isWorkspaceTab)
            .flatMap((tab) =>
              tab.workspaceIdentity && tab.localWorkspacePath
                ? [[tab.workspaceIdentity, tab.localWorkspacePath] as const]
                : [],
            ),
        ),
    ),
  );
  const { intl } = useSparkIntl();
  // ProjectSidebarNode does memo by shallow prop comparison; a changed actions reference would make task activity redraw all project nodes.
  const { available, open } = entry;
  const actions = useCallback(
    (project: VirtualProject): ProjectRowAction[] => {
      const host = directory.hosts.find(
        (item) => item.id === project.hostId && item.connectionStatus === "online",
      );
      if (!host || !available) return [];
      return project.roots.flatMap((root, index) => {
        const identity = buildRemoteHostWorkspaceIdentity(host.id, root.rootPath);
        const sourceServerId = resolveDataSyncEntrySourceServerId({
          workspacePath: root.rootPath,
          workspaceIdentity: identity,
          remoteTarget: host.target,
        });
        if (!sourceServerId) return [];
        const localWorkspacePath = localWorkspacePaths.get(identity);
        return (["skills", "mcp", "plugins"] as const).map((category) => ({
          id: `sync-${category}-${index}`,
          icon: RefreshCw,
          label: `${intl.formatMessage({ id: LABEL_ID[category] })}${project.roots.length > 1 ? ` · ${root.rootPath}` : ""}`,
          run: () =>
            open({
              sourceServerId,
              category,
              ...(localWorkspacePath
                ? {
                    workspace: {
                      sourceWorkspacePath: localWorkspacePath,
                      targetWorkspacePath: root.rootPath,
                    },
                  }
                : {}),
            }),
        }));
      });
    },
    [directory.hosts, available, open, localWorkspacePaths, intl],
  );
  return { actions, dialog: entry.dialog };
}
