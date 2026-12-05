import type { IDisposable } from "@spark/rpc";
import type { ISparkAgentService } from "@spark/services";
import { HostResponseTypes, type ProcessResourceRuntimeSurface } from "@spark/shared";

export function registerHostToolExecResourceTelemetry(options: {
  agentService: Pick<ISparkAgentService, "onDynamicToolExecResource">;
  postMessage(message: unknown): void;
  runtimeSurface: ProcessResourceRuntimeSurface;
}): IDisposable {
  return options.agentService.onDynamicToolExecResource()((sample) => {
    try {
      options.postMessage({
        type: HostResponseTypes.ToolExecResource,
        runtimeSurface: options.runtimeSurface,
        sample,
      });
    } catch {
      // When main exits or the channel closes, drop only the current completion fact; it does not affect the Bash lifecycle.
    }
  });
}
