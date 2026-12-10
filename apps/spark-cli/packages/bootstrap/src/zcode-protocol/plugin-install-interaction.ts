import {
  createSessionEvent,
  SessionEventType,
  type PluginDiscoveryCandidate,
  type PluginDiscoveryContext,
  type SessionId,
  type TraceId,
  type TurnId,
} from "@spark/contracts";
import {
  boundPluginLocalizedText,
  pluginInstallRequestPayloadSchema,
} from "@spark/shared/zcode-protocol-v4";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";

/** Register first, publish after; a card action only accepts install, and an unknown/late answer must never approve. */
export async function confirmPluginInstall(
  server: ZCodeProtocolAgentServerContext,
  plugin: PluginDiscoveryCandidate,
  reason: string,
  context: PluginDiscoveryContext,
): Promise<boolean> {
  context.signal.throwIfAborted();
  if (!context.emitEvent) throw new Error("plugin_install_interaction_unavailable");
  const interactionId = `plugin-install:${context.sessionId}:${context.toolCallId}`;
  const request = pluginInstallRequestPayloadSchema.parse({
    kind: "pluginInstall",
    pluginId: plugin.pluginId,
    name: plugin.name,
    displayName: plugin.displayName,
    displayNameI18n: boundPluginLocalizedText(plugin.displayNameI18n),
    description: plugin.description,
    descriptionI18n: boundPluginLocalizedText(plugin.descriptionI18n),
    icon: plugin.icon,
    reason,
    action: plugin.action,
    scope: plugin.scope,
    toolCallId: context.toolCallId,
  });
  let answer!: (accepted: boolean) => void;
  let rejectAnswer!: (error: unknown) => void;
  const response = new Promise<boolean>((resolve, reject) => {
    answer = resolve;
    rejectAnswer = reject;
  });
  // A publish failure/cancel may precede the awaited response; hang the rejection handler early, avoiding an unhandled Promise rejection.
  void response.catch(() => undefined);
  const unregister = server.v4Interactions.register(
    interactionId,
    (value) =>
      answer(
        value.optionId === "install" && value.action !== "decline" && value.action !== "cancel",
      ),
    { sessionId: context.sessionId, kind: "pluginInstall" },
  );
  const abort = () =>
    rejectAnswer(context.signal.reason ?? new Error("Plugin installation cancelled"));
  context.signal.addEventListener("abort", abort, { once: true });
  let decision: "install" | "skip" | "cancel" = "cancel";
  const emit = (
    type:
      | typeof SessionEventType.PluginInstallRequested
      | typeof SessionEventType.PluginInstallResolved,
    payload: unknown,
  ) =>
    context.emitEvent!(
      createSessionEvent(type, context.sessionId as SessionId, payload, {
        turnId: context.turnId as TurnId | undefined,
        traceId: context.traceId as TraceId,
      }),
    );
  try {
    await emit(SessionEventType.PluginInstallRequested, { interactionId, request });
    context.signal.throwIfAborted();
    const accepted = await response;
    decision = accepted ? "install" : "skip";
    return accepted;
  } finally {
    unregister();
    context.signal.removeEventListener("abort", abort);
    await emit(SessionEventType.PluginInstallResolved, {
      interactionId,
      pluginId: plugin.pluginId,
      toolCallId: context.toolCallId,
      decision,
      turnId: context.turnId,
    });
  }
}
