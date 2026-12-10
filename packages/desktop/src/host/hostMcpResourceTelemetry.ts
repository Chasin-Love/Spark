import type { IDisposable } from "@spark/rpc";
import type { ISparkAgentService } from "@spark/services";
import { HostResponseTypes, type ProcessResourceRuntimeSurface } from "@spark/shared";

export function registerHostMcpResourceTelemetry(options: {
  agentService: Pick<ISparkAgentService, "onDynamicMcpResourceSamples">;
  postMessage(message: unknown): void;
  runtimeSurface: ProcessResourceRuntimeSurface;
  environmentKey?: string;
}): IDisposable {
  return options.agentService.onDynamicMcpResourceSamples()((samples) => {
    try {
      options.postMessage({
        type: HostResponseTypes.McpResourceSamples,
        runtimeSurface: options.runtimeSurface,
        ...(options.environmentKey === undefined ? {} : { environmentKey: options.environmentKey }),
        samples,
      });
    } catch {
      // When main has exited or IPC is closed, drop only the current resource fact; it does not affect the MCP lifecycle.
    }
  });
}
