import { useMemo } from "react";
import {
  remoteHostIdFromWorkspaceIdentity,
  type ProjectSidebarProps,
  type RemoteProjectDirectory,
} from "@/project-sidebar/contract.js";

const NO_READ_ERRORS: ReadonlyMap<string, string> = new Map();

/**
 * Merges only the Host projection with the old workspace's connection errors; connection progress is read by the details directly from the connection management service's operation log.
 * Fix reason: this used to subscribe to the requestId text log, but the Host does not inject that channel and Main does not register it, so the sidebar always got an empty log.
 * readErrors is the sidebar's most recent per-Host project tree read failure, used as a project error only while the device is online.
 */
export function useProjectConnectionDiagnostics(
  directory: RemoteProjectDirectory,
  props: ProjectSidebarProps,
  readErrors: ReadonlyMap<string, string> = NO_READ_ERRORS,
) {
  return useMemo(
    () =>
      new Map(
        directory.hosts.map((host) => {
          const keys = new Set<string>(
            Object.keys(props.remoteWorkspaceErrorByWorkspaceKey ?? {})
              .concat(props.reconnectingRemoteWorkspaceKeys ?? [])
              .filter((key) => remoteHostIdFromWorkspaceIdentity(key) === host.id),
          );
          for (const entry of directory.entries)
            if (entry.hostId === host.id && entry.legacyWorkspace?.workspaceIdentity)
              keys.add(entry.legacyWorkspace.workspaceIdentity);
          return [
            host.id,
            {
              // Bug cause: a project read failure on an online device (such as the remote SQLite failing to open) used to be dropped,
              // and the project row could only be derived as "Connecting" with no error. While online, use this read error instead, shown as "Connection failed".
              error:
                host.connectionStatus === "online"
                  ? readErrors.get(host.id)
                  : host.lastConnectionError ||
                    [...keys]
                      .map((key) => props.remoteWorkspaceErrorByWorkspaceKey?.[key])
                      .find(Boolean),
            },
          ];
        }),
      ),
    [
      directory,
      props.remoteWorkspaceErrorByWorkspaceKey,
      props.reconnectingRemoteWorkspaceKeys,
      readErrors,
    ],
  );
}
