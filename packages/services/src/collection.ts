import { ProxyChannel, type IChannelServer } from "@spark/rpc";
import type { ServiceDescriptor } from "./descriptors.js";
import { ICredentialService, scopeCredentialServiceForRpc } from "./credential/credential.js";

export interface ServiceExposurePolicy {
  readonly allowedChannels?: ReadonlySet<string>;
  /** Only the publishing point of the local Desktop MessagePort may be explicitly enabled; network/remote publishing is refused by default. */
  readonly credentialStoreRecovery?: "local-desktop";
}

/**
 * ServiceCollection: service registry
 *
 * The server side uses it to register service instances and automatically expose them to the ChannelServer.
 */
export class ServiceCollection {
  private readonly _services = new Map<string, unknown>();

  register<T>(descriptor: ServiceDescriptor<T>, instance: T): this {
    this._services.set(descriptor.channelName, instance);
    return this;
  }

  get<T>(descriptor: ServiceDescriptor<T>): T {
    const instance = this._services.get(descriptor.channelName);
    if (!instance) {
      throw new Error(`Service not registered: ${descriptor.channelName}`);
    }
    return instance as T;
  }

  getOptional<T>(descriptor: ServiceDescriptor<T>): T | undefined {
    return this._services.get(descriptor.channelName) as T | undefined;
  }

  /** Automatically expose all registered services as channels */
  exposeOnChannelServer(
    server: IChannelServer,
    overrides: ReadonlyMap<string, unknown> = new Map(),
    exposurePolicy?: ServiceExposurePolicy,
  ): void {
    for (const [channelName, instance] of this._services) {
      if (exposurePolicy?.allowedChannels && !exposurePolicy.allowedChannels.has(channelName))
        continue;
      const selected = overrides.get(channelName) ?? instance;
      const exposed =
        channelName === ICredentialService.channelName
          ? scopeCredentialServiceForRpc(
              selected as ICredentialService,
              exposurePolicy?.credentialStoreRecovery === "local-desktop",
            )
          : selected;
      server.registerChannel(
        channelName,
        ProxyChannel.fromService(exposed as Record<string, unknown>),
      );
    }
  }
}
