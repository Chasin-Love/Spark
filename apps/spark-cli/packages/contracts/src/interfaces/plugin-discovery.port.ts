import type { SessionEvent } from "../events/session.events.js";
import type {
  PluginActivationStatus,
  SearchPluginsInput,
  SearchPluginsOutput,
  SuggestPluginInstallInput,
  SuggestPluginInstallOutput,
} from "../tools/plugin-discovery.js";

export interface PluginDiscoveryContext {
  sessionId: string;
  turnId?: string;
  toolCallId: string;
  traceId: string;
  signal: AbortSignal;
  emitEvent?: (event: SessionEvent) => Promise<void>;
}
export interface PluginDiscoveryPort {
  search(input: SearchPluginsInput, context: PluginDiscoveryContext): Promise<SearchPluginsOutput>;
  suggest(
    input: SuggestPluginInstallInput,
    context: PluginDiscoveryContext,
  ): Promise<SuggestPluginInstallOutput>;
}
/** Session refresh is wired by a separate implementation; without it injected, an install completing must never be taken as the tools already being usable. */
export interface PluginActivationPort {
  activate(
    input: {
      sessionId: string;
      pluginId: string;
      workspacePath: string;
      workspaceIdentity?: string;
      remoteSessionId?: string;
    },
    context: PluginDiscoveryContext,
  ): Promise<PluginActivationStatus>;
}
