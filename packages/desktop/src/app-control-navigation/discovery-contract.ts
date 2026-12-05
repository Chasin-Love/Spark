import type { IProjectService, ServiceDescriptor } from "@spark/services";

/** Read-only discovery connection proof; after reading, the caller re-verifies it, and it must not be used as authorization for body or write operations. */
export interface AppControlDiscoverySource {
  projects: Pick<IProjectService, "readTree">;
  assertCurrent(): void;
}

/** Relies only on the public structure of already-online sources; provides no connection or identity-binding capability to resolvers. */
export interface AppControlDiscoveryRegisteredSource {
  services: {
    get(descriptor: ServiceDescriptor<IProjectService>): Pick<IProjectService, "readTree">;
  };
  capabilities?: {
    readonly virtualProjects?: boolean;
    physicalOwner?: () => object;
  };
}

export interface AppControlDiscoveryManagedSource {
  serverInfo: { capabilities: { virtualProjects?: boolean } };
  services: { projectService?: Pick<IProjectService, "readTree"> };
}

export interface AppControlDiscoverySourceResolverOptions {
  registry: {
    getOnlineSource(serverId: string): AppControlDiscoveryRegisteredSource | undefined;
  };
  getSourceServerConnectionManager():
    | {
        listStates(): ReadonlyArray<{ sourceServerId?: string }>;
        getOnlineConnection(serverId: string): AppControlDiscoveryManagedSource | undefined;
      }
    | undefined;
}
