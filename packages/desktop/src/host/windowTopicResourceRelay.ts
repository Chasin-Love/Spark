import { ISparkAgentService, type IBotsService, type ServiceCollection } from "@spark/services";
import { createTopicResourceRelayChannel } from "@spark/services/node";
import type { WindowHostAttachmentScope, SparkTopicResourceRelayRequest } from "@spark/shared";

/** A reverse request must belong to the physical connection that initiated it and still be bound to the current logical session; comparing file paths alone is not enough. */
export function createWindowTopicResourceRelay(deps: {
  getPeerAgentService(): ISparkAgentService | undefined;
  resolveServices(scope: WindowHostAttachmentScope): ServiceCollection;
  getBots(): IBotsService | undefined;
}) {
  const resolve = (
    request: Pick<
      SparkTopicResourceRelayRequest,
      "remoteSessionId" | "workspaceIdentity" | "workspacePath"
    >,
  ) => {
    const peer = deps.getPeerAgentService();
    if (
      !peer ||
      deps
        .resolveServices({
          kind: "remote",
          remoteSessionId: request.remoteSessionId,
          workspaceIdentity: request.workspaceIdentity,
          workspacePath: request.workspacePath,
        })
        .get(ISparkAgentService) !== peer
    )
      throw new Error("Topic resource source connection mismatch");
    const bots = deps.getBots();
    if (!bots?.readTopicResource || !bots.validateTopicResource)
      throw new Error("Desktop topic resource service unavailable");
    return bots;
  };
  return createTopicResourceRelayChannel({
    // The channel tool waits for the plugin entry to land; only the default send wiring is disabled, and the full implementation is kept.
    // reply: (request) => {
    //   if (!request.remoteSessionId || !request.workspaceIdentity)
    //     throw new Error("Remote channel reply scope missing");
    //   const bots = resolve({
    //     ...request,
    //     remoteSessionId: request.remoteSessionId,
    //     workspaceIdentity: request.workspaceIdentity,
    //   });
    //   if (!bots.replyToChannel) throw new Error("Bot channel reply unavailable");
    //   return bots.replyToChannel(request);
    // },
    validate: (request, signal) => resolve(request).validateTopicResource!({ ...request, signal }),
    read: (request, signal) => resolve(request).readTopicResource!({ ...request, signal }),
  });
}
