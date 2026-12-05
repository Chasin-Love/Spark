import type { ISparkTaskService } from "#src/index.js";
import type { IModelSelectionService } from "#src/model-provider/providerFacadeServices.js";
import type {
  ISparkAgentService,
  SparkAgentAppRuntimePreferences,
} from "#src/spark-agent/sparkAgent.js";
import type { IRemoteProjectService } from "#src/remote-projects/contract.js";
export type { ISparkTaskService, SparkAgentAppRuntimePreferences };
export type BotRemoteTarget = { workspacePath: string; workspaceIdentity: string; hostId?: string };
export type BotRuntimeSubscription = { dispose(): void };
export interface BotProjectConnection {
  /** Generation identifier of the physical connection; the router neither owns nor closes that connection. */
  owner: object;
  taskService: ISparkTaskService;
  modelSelectionService: Pick<IModelSelectionService, "getView">;
  agentService: Pick<ISparkAgentService, "syncAppRuntimePreferences">;
  bindWorkspace(target: BotRemoteTarget): Promise<void>;
}
export interface BotProjectRuntimePort {
  remoteProjectService: Pick<IRemoteProjectService, "readDirectory" | "connectHost">;
  resolveOnline(hostId: string): BotProjectConnection | undefined;
  onConnectionsChanged(listener: () => void): BotRuntimeSubscription;
  readBoundTargets(): Promise<readonly BotRemoteTarget[]>;
  readRuntimePreferences(): Promise<SparkAgentAppRuntimePreferences>;
  warn(message: string): void;
}
/** Routes only existing Sources; does not create a workspace/session/Agent, and does not own the accepted queue. */
export interface BotRemoteRuntimeService {
  isConnected(target: BotRemoteTarget): Promise<boolean>;
  ensureConnected(target: BotRemoteTarget): Promise<{ ok: boolean; message?: string }>;
  getSparkTaskService(target: BotRemoteTarget): Promise<ISparkTaskService | null>;
  getModelSelectionService(
    target: BotRemoteTarget,
  ): Promise<Pick<IModelSelectionService, "getView"> | null>;
  syncAppRuntimePreferences(preferences: SparkAgentAppRuntimePreferences): Promise<void>;
}
