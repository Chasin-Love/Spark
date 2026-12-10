import type { Event } from "@spark/rpc";
import type { ConversationTelemetryInput } from "@spark/shared/zcode-protocol-v4";
import type { ISparkAgentService } from "#src/spark-agent/sparkAgent.js";

export interface ConversationTelemetryWorkspaceTarget {
  workspacePath: string;
  workspaceIdentity?: string;
}

/**
 * The workspace-level read-only service surface of conversation telemetry. It only wraps the connection-scoped
 * agent service that has already passed clientMode auth, opens no extra RPC channel, and does not let Web/mobile bypass the desktop-continuous gate.
 */
export interface IConversationTelemetryService {
  onFact(target: ConversationTelemetryWorkspaceTarget): Event<ConversationTelemetryInput>;
}

export function createConversationTelemetryService(
  sparkAgentService: Pick<ISparkAgentService, "onDynamicConversationTelemetryFact">,
): IConversationTelemetryService {
  return {
    onFact: (target) =>
      // An RPC Event carrying a workspace parameter must use onDynamic* naming,
      // otherwise ProxyChannel would treat it as an ordinary Event and mistake the target for a listener.
      sparkAgentService.onDynamicConversationTelemetryFact(target),
  };
}
