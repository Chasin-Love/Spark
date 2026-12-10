import { IProjectService } from "@spark/services";
import {
  buildRemoteHostWorkspaceIdentity,
  buildServerRemoteWorkspaceIdentity,
  parseRemoteWorkspaceIdentity,
  remoteHostIdFromWorkspaceIdentity,
} from "@spark/shared";
import type {
  AppControlDiscoverySource,
  AppControlDiscoverySourceResolverOptions,
} from "#src/app-control-navigation/discovery-contract.js";

export type {
  AppControlDiscoverySource,
  AppControlDiscoveryRegisteredSource,
  AppControlDiscoveryManagedSource,
  AppControlDiscoverySourceResolverOptions,
} from "#src/app-control-navigation/discovery-contract.js";
export { createAppControlNavigationBridge } from "#src/app-control-navigation/hostBridge.js";
export { appNavigationResultMessageSchema } from "#src/app-control-navigation/contract.js";

function assertVirtualProjects(virtualProjects: boolean | undefined): void {
  // Old Servers may also register compatible project services; handshake capabilities must be checked, and the compatible projection must not widen the read-only discovery scope.
  if (virtualProjects !== true) {
    throw Object.assign(new Error("App control discovery requires virtual-project support"), {
      code: "source_unsupported",
    });
  }
}

export function createAppControlDiscoverySourceResolver(
  options: AppControlDiscoverySourceResolverOptions,
): (hostId: string) => Promise<AppControlDiscoverySource> {
  return async (hostId) => {
    const serverId = parseRemoteWorkspaceIdentity(
      buildRemoteHostWorkspaceIdentity(hostId, "/"),
    )?.sourceServerId;
    const registered = serverId ? options.registry.getOnlineSource(serverId) : undefined;
    if (registered && serverId) {
      assertVirtualProjects(registered.capabilities?.virtualProjects);
      const services = registered.services;
      const physicalOwner = registered.capabilities?.physicalOwner?.();
      return {
        // Discovery must preserve source identity; a project service with a bound identity calls resolveWorkspace and must not be reused here.
        projects: services.get(IProjectService),
        assertCurrent() {
          // Reconnect keeps the logical handle but replaces services or the physical owner; comparing only the handle would accept a stale tree.
          if (
            options.registry.getOnlineSource(serverId) !== registered ||
            registered.services !== services ||
            registered.capabilities?.physicalOwner?.() !== physicalOwner
          ) {
            throw new Error("project.host-offline");
          }
          assertVirtualProjects(registered.capabilities?.virtualProjects);
        },
      };
    }
    const manager = options.getSourceServerConnectionManager();
    const source = manager?.listStates().find(
      (state) =>
        state.sourceServerId &&
        remoteHostIdFromWorkspaceIdentity(
          buildServerRemoteWorkspaceIdentity({
            serverId: state.sourceServerId,
            workspacePath: "/",
          }),
        ) === hostId,
    );
    const sourceServerId = source?.sourceServerId;
    const connection = sourceServerId ? manager?.getOnlineConnection(sourceServerId) : undefined;
    if (!connection || !sourceServerId || !manager) throw new Error("project.host-offline");
    assertVirtualProjects(connection.serverInfo.capabilities.virtualProjects);
    const projects = connection.services.projectService;
    if (!projects) throw new Error("project.host-offline");
    return {
      projects,
      assertCurrent() {
        if (
          options.getSourceServerConnectionManager() !== manager ||
          manager.getOnlineConnection(sourceServerId) !== connection
        ) {
          throw new Error("project.host-offline");
        }
        assertVirtualProjects(connection.serverInfo.capabilities.virtualProjects);
      },
    };
  };
}
