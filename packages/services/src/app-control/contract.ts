import type {
  AppSessionControl,
  AppScope,
  AppSessionRef,
  AppTrustedContext,
} from "@spark/session-control/contracts";
import type { ConversationInputSource } from "@spark/shared/zcode-protocol-v4";
import type { IProjectService, ProjectTree } from "#src/project/contract.js";
import type { ISparkTaskService } from "#src/index.js";
import type { ISparkAgentService, SparkAgentWorkspaceTarget } from "#src/spark-agent/sparkAgent.js";
import type { IModelSelectionService } from "#src/model-provider/providerFacadeServices.js";
import type { IWindowControllerService } from "#src/window-controller/windowController.js";

/** Connection facts shared by both kinds of callers: fence, owning Host, cancellation and generation checks. */
export interface AppControlCallerConnection {
  /** Authorization fence: verifies only the connection generation, not a project version. */
  connectionId: string;
  sourceServerId: string;
  signal: AbortSignal;
  /** Throws when the connection generation has changed, was released, or authorization was revoked. */
  assertCurrent(): void;
}

/** Constructed only from the Host's active CLI connection; model parameters cannot supply identity, permissions or bypass. */
export interface AppControlBinding extends SparkAgentWorkspaceTarget, AppControlCallerConnection {
  callerSessionId: string;
  uiTarget?: string;
  turnId?: string;
  callId?: string;
  trace?: import("@spark/shared").ZCodeProtocolTrace;
}

/**
 * A trusted non-session client (docs/plugins/extension-host.md section 17.2): constructed only by a trusted in-process component of the Host process
 * (the extension gateway), without any RPC. The business layer knows only "client", not plugins. There is no root session, so no self_wait.
 */
export interface AppControlClientBinding extends AppControlCallerConnection {
  kind: "client";
  /** Constant across connection generations (for example `extension:<pluginId>`), and part of the idempotency key. */
  clientId: string;
  /**
   * The source of inputs issued by this client (section 17.8), injected by the trusted component bound at construction (the extension gateway injects `extension`).
   * The first input of createSession and sendToSession must carry it; without it, report unavailable rather than send a message with no source.
   */
  inputSource?: ConversationInputSource;
}

/** The navigation owner may return opened only after actually completing the open; an open/resume check is not treated as navigation. */
export interface AppControlNavigationPort {
  openSession(input: {
    session: AppSessionRef;
    uiTarget?: string;
    binding: AppControlCallerConnection & { uiTarget?: string };
  }): Promise<{ status: "opened" | "unavailable"; uiTarget?: string; reason?: string }>;
}

/** Read-only source captured per trusted call; establishes no connection, creates no Agent, keeps no cross-call directory. */
export interface AppControlDiscoverySource {
  sourceServerId: string;
  scopes: readonly AppScope[];
  unavailableReason?: string;
  readTree(): Promise<ProjectTree>;
  /** Synchronously re-verifies the caller and the actual connection generation; after all async checks complete, it must run once more without await. */
  assertCurrent(): void;
}

export interface AppControlDiscoveryFailure {
  sourceServerId: string;
  reason: string;
}

export interface AppControlDiscoveryBatch {
  sources: readonly AppControlDiscoverySource[];
  /** Reads the owner directory snapshot once and returns a synchronous check; the snapshot is the entry authorization point in time and does not guarantee distributed atomicity. */
  prepareValidation(): Promise<() => readonly AppControlDiscoveryFailure[]>;
}

export interface AppControlDiscoveryPort {
  listSources(binding: AppControlCallerConnection): Promise<AppControlDiscoveryBatch>;
}

export interface AppControlServiceDependencies {
  sourceServerId: string;
  projects: IProjectService;
  discovery?: AppControlDiscoveryPort;
  /** Canonical identity resolution is injected only by the owning Source Server; remote identity is never inferred from paths. */
  resolveWorkspaceIdentity?: (workspacePath: string) => Promise<string>;
  tasks: Pick<
    ISparkTaskService,
    | "getTaskMeta"
    | "listTaskList"
    | "renameTask"
    | "setTaskPinned"
    | "archiveTask"
    | "unarchiveTask"
  >;
  agent: ISparkAgentService;
  models: Pick<IModelSelectionService, "getView">;
  controller?: Pick<IWindowControllerService, "getTaskMeta" | "listTaskList" | "mutateTask">;
  navigation?: AppControlNavigationPort;
  reserveFork?: (input: {
    workspacePath: string;
    workspaceIdentity?: string;
    taskId: string;
    projectId: string | null;
    /** Parent task ID: a child task shares cwd with the parent task, and at reservation inherits the worktree location from the parent row. */
    forkedFromTaskId: string;
  }) => Promise<void>;
  /** Resolves only the project directory of this creation; session identity is assigned by the Host at reservation by creation command. */
  prepareCreation?: (input: {
    projectId: string;
  }) => Promise<import("#src/project/contract.js").ProjectDirectories>;
  /**
   * Read-only lookup of a receipt by creation command, without workspace; on retry the main directory may have changed, and the receipt and its task directory are the only source of truth.
   * Returns an empty array when there is no receipt; no reservation, no identity allocation.
   */
  findCreationReceipts?: (input: { clientId: string; commandId: string }) => Promise<
    Array<{
      sessionId: string;
      directories: import("#src/project/contract.js").ProjectDirectories;
    }>
  >;
}

export interface AppControlService {
  control: AppSessionControl;
  /** The binding scope is produced only from Host project ownership facts; caller-reported authorization is not accepted. */
  bind(binding: AppControlBinding): Promise<AppTrustedContext>;
  /**
   * Client-class caller (section 17.2): callerId is `<sourceServerId>:client:<clientId>`, with the same scope as the session class
   * (readable and writable on this Host, discoverable for connected sources). The fence is binding.connectionId; every call goes through assertCurrent.
   */
  bindClient(binding: AppControlClientBinding): Promise<AppTrustedContext>;
}

/**
 * The session-control facade handed by createLocalServices to in-process trusted components (the extension gateway), together with the Host id it belongs to.
 * Passed only inside the Host process, not registered into ServiceCollection, and not on any RPC channel (section 17.2).
 */
export interface AppControlServiceHandle {
  service: AppControlService;
  sourceServerId: string;
}
