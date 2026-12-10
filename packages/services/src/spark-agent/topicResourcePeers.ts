import type { IChannel } from "@spark/rpc";
import { sparkTopicResourceRelayRequestSchema } from "@spark/shared";
import type { ISparkAgentService } from "./sparkAgent.js";
import { readTrustedSparkAgentV4Connection } from "./sparkAgentConnectionScope.js";

interface Peer {
  channel: IChannel;
  routes: Map<string, string>;
  closed: boolean;
}

/** The shared Server maintains only the resource return routes of authenticated connections, and stores no task or queue state. */
export function createTopicResourcePeers() {
  const owners = new Map<string, Peer>();
  const key = (identity: string, session: string) => JSON.stringify([identity.trim(), session]);
  return {
    getChannel(value: unknown): IChannel {
      const request = sparkTopicResourceRelayRequestSchema.parse(value);
      const peer = owners.get(key(request.workspaceIdentity, request.remoteSessionId));
      if (!peer || peer.closed) throw new Error("Topic resource source peer unavailable");
      return peer.channel;
    },
    attach(channel: IChannel) {
      const peer: Peer = { channel, routes: new Map(), closed: false };
      const bind = (value: unknown) => {
        // After a disconnect only registration stops; the old facade still needs to complete unsubscribe/flow cleanup through base.
        if (peer.closed) return;
        // Public parameters cannot declare a source; only the trusted carrier written by the connection facade can register a return route.
        if (!readTrustedSparkAgentV4Connection(value)) return;
        const request = value as Record<string, unknown>;
        if (request.remoteSessionId === undefined) return;
        if (
          typeof request.remoteSessionId !== "string" ||
          !request.remoteSessionId ||
          typeof request.workspaceIdentity !== "string" ||
          !request.workspaceIdentity.trim()
        )
          throw new Error("Topic resource remote identity unavailable");
        const route = key(request.workspaceIdentity, request.remoteSessionId);
        const owner = owners.get(route);
        if (owner && owner !== peer)
          throw new Error("Topic resource route belongs to another peer");
        const previous = peer.routes.get(request.remoteSessionId);
        if (previous && previous !== route && owners.get(previous) === peer)
          owners.delete(previous);
        owners.set(route, peer);
        peer.routes.set(request.remoteSessionId, route);
      };
      return {
        wrapAgent(base: ISparkAgentService): ISparkAgentService {
          return new Proxy(base, {
            get(target, property) {
              const value = Reflect.get(target, property, target);
              if (typeof value !== "function") return value;
              return (...args: unknown[]) => {
                bind(args[0]);
                return value.apply(target, args);
              };
            },
          });
        },
        dispose() {
          peer.closed = true;
          for (const route of peer.routes.values())
            if (owners.get(route) === peer) owners.delete(route);
          peer.routes.clear();
        },
      };
    },
  };
}
export type TopicResourcePeers = ReturnType<typeof createTopicResourcePeers>;
