import type {
  SparkProvider,
  AgentSummary,
  AgentsListResult,
  AgentCreateParams,
  AgentUpdateParams,
  AgentDeleteParams,
  BuiltInSubagentModelOverrideParams,
  PluginSubagentModelOverrideParams,
  SubagentsListMode,
} from "@spark/shared";
import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "../descriptors.js";

export interface ISubagentsService {
  list(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    provider?: SparkProvider;
    mode?: SubagentsListMode;
  }): Promise<AgentsListResult>;

  setEnabled(params: { agentId: string; enabled: boolean }): Promise<void>;

  setBuiltInModelOverride(params: BuiltInSubagentModelOverrideParams): Promise<void>;

  /** A full override that writes only the user state, and does not change the plugin Markdown. */
  setPluginAgentModelOverride(params: PluginSubagentModelOverrideParams): Promise<void>;

  /** The user-level agent root directory for the current filter source (consistent with the built-in scan order, taking the first item of buildUserRoots). */
  getPrimaryUserAgentsDirectory(params: { provider: SparkProvider }): Promise<{ path: string }>;

  /** Create a new agent file*/
  createAgent(params: AgentCreateParams): Promise<{ agent: AgentSummary }>;

  /** Update an existing agent file*/
  updateAgent(params: AgentUpdateParams): Promise<{ agent: AgentSummary }>;

  /** Delete an agent file*/
  deleteAgent(params: AgentDeleteParams): Promise<void>;
}

export const ISubagentsService = createServiceDescriptor<ISubagentsService>(
  ServiceChannels.Subagents,
);
