import { useMemo } from "react";
import { useOptionalServices } from "@/hooks/useServices.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useWorkflowSubagentModelProviderName } from "@/hooks/useWorkflowSubagentModelProviderName.js";
import { useToolPresentationCapabilities } from "@/ToolCallBlocks/presentationCapabilities.js";
import type { ToolPresentationCapabilities } from "@/ToolCallBlocks/presentationCapabilities.js";

/** Host capabilities are assembled only in the App; the public renderer reads no user config or platform services. */
export function useToolPresentationHostCapabilities(
  workspacePath: string,
): ToolPresentationCapabilities {
  const services = useOptionalServices();
  const platform = useOptionalPlatform();
  const modelProviderName = useWorkflowSubagentModelProviderName(workspacePath);
  // A standalone presentation entry has no service or Tab Provider; config loading stays in the SessionPane host.
  const { agentColor } = useToolPresentationCapabilities();
  return useMemo(
    () => ({
      readMediaPreview: services
        ? (path: string) => services.fileService.readMediaPreview({ path })
        : undefined,
      getApplicationIcon: platform?.getApplicationIcon
        ? (request) => platform.getApplicationIcon!(request)
        : undefined,
      modelProviderName,
      agentColor,
    }),
    [services, platform, modelProviderName, agentColor],
  );
}
