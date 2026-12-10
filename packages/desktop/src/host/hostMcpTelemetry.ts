import type { IDisposable } from "@spark/rpc";
import type { ISparkAgentService } from "@spark/services";
import type { ProcessResourceRuntimeSurface } from "@spark/shared";
import { HostResponseTypes } from "@spark/shared";

interface RegisterHostMcpTelemetryOptions {
  agentService: Pick<ISparkAgentService, "onDynamicMcpTelemetry">;
  postMessage(message: unknown): void;
  runtimeSurface: ProcessResourceRuntimeSurface;
}

export function registerHostMcpTelemetry(options: RegisterHostMcpTelemetryOptions): IDisposable {
  return options.agentService.onDynamicMcpTelemetry()((event) => {
    try {
      options.postMessage({
        type: HostResponseTypes.McpTelemetry,
        runtimeSurface: options.runtimeSurface,
        event,
      });
    } catch {
      // When main has exited or IPC is unavailable, drop only the current telemetry; it does not affect the MCP lifecycle.
    }
  });
}
