// Each RPC service proxy corresponds to one attachment; hello/clientHello is done only once, and all
// conversation/sessions-index transports share that Promise, avoiding duplicate handshakes from concurrent first subscriptions.
import type { ISparkAgentService } from "@spark/services";
import {
  V4_WIRE_PROTOCOL_VERSION,
  helloMessageSchema,
  hostSupportsWorkflowRunDeltas,
  type ClientHello,
  type HelloMessage,
} from "@spark/shared/forge-protocol-v4";
import { getV4ClientId } from "@/v4/commandFactory.js";

type AgentV4HandshakeService = Pick<
  ISparkAgentService,
  "helloConversationV4" | "initializeConversationV4"
>;

const handshakes = new WeakMap<object, Promise<HelloMessage>>();
export function ensureAgentV4ConnectionHandshake(
  service: AgentV4HandshakeService,
): Promise<HelloMessage> {
  const key = service as object;
  const existing = handshakes.get(key);
  if (existing) return existing;

  const handshake = (async () => {
    const hello = helloMessageSchema.parse(await service.helloConversationV4());
    // The declaration of `workflowRunDeltas` is **one-way**: only after the Host announces it in hello may the client declare back.
    // The capabilities of clientHello are `.strict()`; sending a key an old Host does not recognize makes the whole
    // clientHello fail to parse and the connection fail to handshake. This is not a degradation, it means the whole session panel cannot open.
    const capabilities: NonNullable<ClientHello["capabilities"]> = {
      workspaceHookReviewUi: true,
      ...(hello.capabilities.pluginDiscovery === true ? { pluginDiscoveryUi: true } : {}),
      ...(hello.capabilities.historyFirst === true ? { historyFirst: true } : {}),
      ...(hostSupportsWorkflowRunDeltas(hello.capabilities) ? { workflowRunDeltas: true } : {}),
    };
    await service.initializeConversationV4({
      kind: "clientHello",
      protocolVersion: V4_WIRE_PROTOCOL_VERSION,
      // The handshake and commandFactory used to each generate their own page clientId, so the facade
      // could not verify whether a command envelope belongs to the bound client. Unify on the persisted V4 clientId.
      clientId: getV4ClientId(),
      clientKind: hello.clientMode === "desktop-continuous" ? "desktop" : "web",
      appVersion: "unknown",
      capabilities,
    });
    return hello;
  })();
  handshakes.set(key, handshake);
  void handshake.catch(() => {
    if (handshakes.get(key) === handshake) handshakes.delete(key);
  });
  return handshake;
}
