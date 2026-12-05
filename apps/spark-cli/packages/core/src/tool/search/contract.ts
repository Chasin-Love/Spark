/** The contract directly reuses the existing entry; the projection does not rewrite canonical history, and tool execution remains the executor's job. */
export {
  buildToolExposure,
  buildToolSearchAnnouncement,
  isDeferredTool,
  resolveToolSearchMode,
} from "./exposure.js";
export {
  collectDiscoveredTools,
  collectToolSearchHistory,
  compactDiscoveryMetadata,
  projectToolReferences,
} from "./history.js";
export { searchTools } from "./search.js";
export { toolSearchToolEntry } from "../handlers/tool-search.js";
export { deferredToolCallEntry } from "../handlers/deferred-tool-call.js";
export { ToolSearchInputSchema, TOOL_SEARCH_NAME, LOCAL_TOOL_SEARCH_NAME } from "@spark/contracts";
export { ToolSearchAnnouncementSchema, ToolSearchMcpDeltaSchema } from "@spark/contracts";
export type { ToolSearchExecutionContext, ToolSearchLiveView } from "@spark/contracts";
