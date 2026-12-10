import { HostResponseTypes } from "@spark/shared";
import { registerHostToolExecResourceTelemetry } from "./hostToolExecResourceTelemetry.js";
import { registerHostMcpResourceTelemetry } from "./hostMcpResourceTelemetry.js";
import type { IDisposable } from "@spark/rpc";
import { ISparkAgentService, type ServiceCollection } from "@spark/services";
import type { ProcessResourceRuntimeSurface } from "@spark/shared";
import { registerHostAgentResourceTelemetry } from "./hostAgentResourceTelemetry.js";
import { registerHostMcpTelemetry } from "./hostMcpTelemetry.js";

interface RegisterHostServiceResourceTelemetryOptions {
  services: Pick<ServiceCollection, "getOptional">;
  postMessage(message: unknown): void;
  runtimeSurface: ProcessResourceRuntimeSurface;
  /** Supported locally by default; every remote must pass it explicitly per the server-info capability declaration. */
  telemetrySupported?: boolean;
  remoteConversationTelemetrySupported?: boolean;
  /** The Host-hashed run-environment identity, only passed through for main's resource grouping; never enters ARMS. */
  environmentKey?: string;
  onError?(error: unknown): void;
}

const NO_TELEMETRY: IDisposable = { dispose() {} };

function disposeAll(registrations: IDisposable[]): void {
  while (registrations.length > 0) {
    try {
      registrations.pop()?.dispose();
    } catch {
      // One subscription failing to release must not block the rest, otherwise listeners are left behind when the connection closes.
    }
  }
}

/**
 * Resource telemetry subscription for one service collection. Forwards CLI self-collected resource samples, MCP process-tree resource samples,
 * Bash slow-command completion facts, and MCP lifecycle telemetry.
 *
 * Called once each by local host services and by every remote workspace connection; `runtimeSurface` is supplied by the caller:
 * the local CLI is local, a CLI on a remote forge-server is remote, and the hardware dimension self-reported by samples is overridden by main's global default.
 * The subscription lives as long as its collection; when the remote connection is released, the handle calls `dispose()`, leaving no listener.
 * Multiple dedicated connections to the same remote machine create multiple subscriptions; main merges the latest CLI/MCP
 * readings by environment and instance, and Bash completion facts are deduped by main via completionToken, avoiding double counting across connections or windows.
 *
 * Attachments (desktop renderer / phone remote control) are not an entry here: attachments only reuse an already-ready collection,
 * and these events are restricted to trusted host relay at the Agent connection scope and never enter the session message surface.
 */
export function registerHostServiceResourceTelemetry(
  options: RegisterHostServiceResourceTelemetryOptions,
): IDisposable {
  // An unknown-event error from an old Server happens in the peer's async read loop, which the local try/catch below cannot protect;
  // therefore, when the capability is missing, it must exit before acquiring the service or sending any EventListen.
  if (
    options.telemetrySupported === false &&
    options.remoteConversationTelemetrySupported !== true
  ) {
    return NO_TELEMETRY;
  }
  const agentService = options.services.getOptional(ISparkAgentService);
  if (!agentService) {
    return NO_TELEMETRY;
  }
  const registrations: IDisposable[] = [];
  try {
    if (
      options.remoteConversationTelemetrySupported !== false &&
      typeof agentService.onDynamicRemoteConversationTelemetry === "function"
    ) {
      registrations.push(
        agentService.onDynamicRemoteConversationTelemetry()((event) => {
          try {
            options.postMessage({ type: HostResponseTypes.RemoteConversationTelemetry, event });
          } catch {
            /* Main exiting does not change the terminal execution state. */
          }
        }),
      );
    }
    if (options.telemetrySupported !== false) {
      registrations.push(
        registerHostAgentResourceTelemetry({
          agentService,
          postMessage: options.postMessage,
          runtimeSurface: options.runtimeSurface,
          environmentKey: options.environmentKey,
        }),
      );
      registrations.push(
        registerHostMcpTelemetry({
          agentService,
          postMessage: options.postMessage,
          runtimeSurface: options.runtimeSurface,
        }),
      );
      registrations.push(
        registerHostMcpResourceTelemetry({
          agentService,
          postMessage: options.postMessage,
          runtimeSurface: options.runtimeSurface,
          environmentKey: options.environmentKey,
        }),
      );
      registrations.push(
        registerHostToolExecResourceTelemetry({
          agentService,
          postMessage: options.postMessage,
          runtimeSurface: options.runtimeSurface,
        }),
      );
    }
  } catch (error) {
    // A telemetry subscription failure must not change Host service initialization or the remote connection result, nor leave half a chain behind.
    disposeAll(registrations);
    options.onError?.(error);
    return NO_TELEMETRY;
  }
  let disposed = false;
  return {
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      disposeAll(registrations);
    },
  };
}
