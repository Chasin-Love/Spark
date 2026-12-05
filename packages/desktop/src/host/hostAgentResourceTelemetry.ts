import type { IDisposable } from "@spark/rpc";
import type { ISparkAgentService } from "@spark/services";
import type { ProcessResourceRuntimeSurface } from "@spark/shared";
import { HostResponseTypes } from "@spark/shared";

interface RegisterHostAgentResourceTelemetryOptions {
  agentService: Pick<ISparkAgentService, "onDynamicProcessResourceSample">;
  postMessage(message: unknown): void;
  runtimeSurface: ProcessResourceRuntimeSurface;
  environmentKey?: string;
}

/**
 * Host forwarding of CLI resource samples.
 *
 * The Host only passes through: the sample's lane was already stamped by services when parsing the protocol notification per the owning process manager,
 * and new fields such as heap / uptime / runner machine memory / instanceToken are sent to main as-is,
 * where main decides role attribution and aggregation. The Host does no statistics and holds no window.
 */
export function registerHostAgentResourceTelemetry(
  options: RegisterHostAgentResourceTelemetryOptions,
): IDisposable {
  return options.agentService.onDynamicProcessResourceSample()((sample) => {
    try {
      options.postMessage({
        type: HostResponseTypes.AgentResourceSample,
        runtimeSurface: options.runtimeSurface,
        ...(options.environmentKey === undefined ? {} : { environmentKey: options.environmentKey }),
        sample,
      });
    } catch {
      // When main has exited or IPC is unavailable, drop only the current sample; it must not affect Agent service notification dispatch.
    }
  });
}
