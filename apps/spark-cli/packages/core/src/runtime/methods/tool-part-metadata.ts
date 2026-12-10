import { PersistedToolSearchContentSchema } from "@spark/contracts";
import {
  COMPLETED_TOOL_PART_METADATA_SCHEMA_VERSION,
  type CompletedToolPartMetadata,
  type ToolExecutionResult,
} from "../deps.js";
import { createMcpToolDisplay } from "../../tool/executor/result-display.js";
import { isErrorForToolResult } from "../helpers/tool-result.js";

export function mcpToolPartMetadata(
  presentation: { serverName: string; toolName: string; description?: string } | undefined,
): CompletedToolPartMetadata | undefined {
  const display = createMcpToolDisplay(presentation);
  return display
    ? { schemaVersion: COMPLETED_TOOL_PART_METADATA_SCHEMA_VERSION, display }
    : undefined;
}

export function completedToolPartMetadata(result: ToolExecutionResult): CompletedToolPartMetadata {
  const modelContent = PersistedToolSearchContentSchema.safeParse(result.modelContent);
  const serialization = result.serialization
    ? {
        truncated: result.serialization.truncated,
        originalBytes: result.serialization.originalBytes,
        returnedBytes: result.serialization.returnedBytes,
        budgetStrategy: result.serialization.budgetStrategy,
        ...(result.serialization.artifactPath
          ? { artifactPath: result.serialization.artifactPath }
          : {}),
      }
    : undefined;
  return {
    schemaVersion: COMPLETED_TOOL_PART_METADATA_SCHEMA_VERSION,
    ...(modelContent.success ? { modelContent: modelContent.data } : {}),
    ...(result.display ? { display: result.display } : {}),
    ...(serialization ? { serialization } : {}),
    // resume must restore the file snapshot the model actually read at the time; relying only on the tool_result text
    // would pin the main path to the provider's display format, so new sessions persist read-state structurally.
    ...(result.readFileStateMetadata ? { readFileState: result.readFileStateMetadata } : {}),
    // Fix reason: the part of an error result (Bash non-zero exit, timeout, cancel, MCP isError) is still completed, and cold recovery used to replay it
    // unconditionally as a success, losing the is_error of the live request, and the cache went stale from that result on after recovery. The same verdict as live is stored here.
    ...(isErrorForToolResult(result) ? { providerIsError: true } : {}),
  };
}
