import { ServiceChannels } from "@spark/shared";
import type { McpAppsAppToolCallResult, McpAppsAppToolDescriptor } from "@spark/shared/mcp-apps";
import { createServiceDescriptor } from "../descriptors.js";
import type { PluginUiPluginScope } from "./contract.js";

/**
 * The renderer -> agent channel of App-Provided Tools. Page instance identity = session + sandbox scope + generation (the same triple as resource subscriptions).
 * Registration replaces per instance as a whole; model calls reach the renderer through the instance mailbox (`pluginUi.appToolCall` live increments), and claim / return are idempotent by callId.
 * The registry, the exposed set and pending calls are held solely by the agent; this service stores no state.
 */
export interface PluginUiAppToolInstanceParams extends PluginUiPluginScope {
  scopeId: string;
  generation: number;
}
export interface PluginUiRegisterAppToolsParams extends PluginUiAppToolInstanceParams {
  tools: McpAppsAppToolDescriptor[];
}
export interface PluginUiRegisterAppToolsResult {
  tools: Array<{ name: string; modelName: string }>;
}
export interface PluginUiAppToolCallParams extends PluginUiAppToolInstanceParams {
  callId: string;
}
export interface PluginUiResolveAppToolCallParams extends PluginUiAppToolCallParams {
  result?: McpAppsAppToolCallResult;
  error?: { message: string };
}
export interface PluginUiAppToolAcceptedResult {
  accepted: boolean;
}

export interface IPluginUiAppToolsService {
  /** A page's `tools/list` result replaces this instance's registration as a whole; returns the names actually exposed to the model. Throws unavailable when a dependency is missing (web / remote). */
  registerAppTools(params: PluginUiRegisterAppToolsParams): Promise<PluginUiRegisterAppToolsResult>;
  /** Unregister on instance destruction; replies `{ removed: 0 }` when there is no agent or the session is already closed. */
  unregisterAppTools(params: PluginUiAppToolInstanceParams): Promise<{ removed: number }>;
  /** Claim a pending call in the mailbox; only after the first claim succeeds is tools/call sent to the page. */
  claimAppToolCall(params: PluginUiAppToolCallParams): Promise<PluginUiAppToolAcceptedResult>;
  /** Return a page result or error; an unclaimed / already finished call replies `{ accepted: false }`. */
  resolveAppToolCall(
    params: PluginUiResolveAppToolCallParams,
  ): Promise<PluginUiAppToolAcceptedResult>;
}

export const IPluginUiAppToolsService = createServiceDescriptor<IPluginUiAppToolsService>(
  ServiceChannels.PluginUiAppTools,
);
