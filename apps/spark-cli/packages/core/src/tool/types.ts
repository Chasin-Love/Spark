import type {
  ToolSearchExecutionContext,
  ModelCallWrapper,
  WaitForMcpServersOutput,
  InputPreemptionControl,
  InputPreemptionHandling,
} from "@spark/contracts";
import type { SessionControlBinding } from "./session-control/contract.js";
import type { McpToolUiDescriptor } from "@spark/shared/mcp-apps";
// ============================================================
// Tool Types - Core tool types for registry and executor
// ============================================================

import type {
  CollaborationMode,
  AutomationPort,
  BrowserControlPort,
  CoordinatorResponsePort,
  DynamicWorkflowRunPort,
  DynamicWorkflowSnippetPort,
  PluginDiscoveryPort,
  EmbeddedSearchBackend,
  ExecutionPort,
  ExecutionShellSelection,
  FileSystemPort,
  HttpClientPort,
  ImageProcessorPort,
  JsonSchema,
  Logger,
  Model,
  ModelCatalogPort,
  ModelContentProtection,
  ModelMessageContent,
  ModelToolSideEffectScope,
  OffPeakPort,
  TopicResourcePort,
  PdfDocumentPort,
  PermissionBrokerReasonSource,
  PermissionCapabilityGroup,
  PermissionRuleBehavior,
  PermissionRuleValue,
  PermissionUpdate,
  ProviderNativeToolSpec,
  RiskLevel,
  SessionEvent,
  SessionId,
  SessionModePort,
  SessionStorePort,
  SkillPort,
  SkillTelemetryMetadata,
  SubagentIdentity,
  SubagentPort,
  SubagentRunOptions,
  ToolArtifactStorePort,
  ToolCancellationPolicy,
  ToolContractDeclaration,
  ToolExecutionMode,
  ToolExecutionSpanWriter,
  ToolExecutionTelemetry,
  ToolResultBudgetStrategy,
  ToolResultDisplayPayload,
  ToolTimeoutPolicy,
  TraceContext,
  TraceId,
  TurnId,
  WorkflowEscalatePort,
  WorkflowWebSearchBudgetPort,
  WorkflowPort,
  WorkflowSubmitPort,
} from "@spark/contracts";
import type { RuntimeTaskRegistry } from "../runtime-task/registry.js";
import type { SystemReminderSource } from "../system-reminder/source.js";
import type {
  PersistedReadFileStateMetadata,
  PersistedReadFileStateTool,
} from "./read-file-state-metadata.js";

// -----------------------------------------------
// Tool Metadata
// -----------------------------------------------

export interface ToolMetadata {
  shouldDefer?: boolean;
  alwaysLoad?: boolean;
  searchHint?: string;
  name: string;
  description?: string;
  modelInstructions?: readonly string[];
  allowedInPlanMode?: boolean;
  readOnly: boolean;
  destructive: boolean;
  concurrentSafe: boolean;
  requiresUserInteraction?: boolean;
  timeoutMs?: number;
  maxOutputBytes?: number;
  sideEffectScope: ModelToolSideEffectScope;
  riskLevel: RiskLevel;
  needsApproval: boolean;
  providerVisible?: boolean;
  /**
   * Declares this tool a 'success ends the turn' terminal tool: once it returns a successful result, the executor hangs
   * turnControl on that result to end the current turn. This is an intrinsic capability declaration of the tool (like concurrentSafe/destructive),
   * read by the executor, not guessed by tool name at the call site. submit_result uses it for an actor's terminal submission.
   */
  stopTurnOnSuccess?: boolean;
  /** The trusted display source of MCP discovery; joins only the UI projection, never permission judgment.*/
  mcpPresentation?: {
    serverName: string;
    toolName: string;
    description?: string;
    /** From an MCP server declaring zcode_official auth; used only to trust the structured identifiers in its results.*/
    official?: boolean;
    /** The stable id of the plugin this server belongs to (`${name}@${marketplace}`); empty for non-plugin MCP.*/
    pluginId?: string;
    /** The MCP App description normalized from the tool's `_meta`; when present, display.ui is projected (serverName stands in when pluginId is absent).*/
    ui?: McpToolUiDescriptor;
  };
}

// -----------------------------------------------
// Tool Execution Context
// -----------------------------------------------

export type ToolRuntimeScope = "main" | "subagent";

/**
 * The subagent facts the Agent tool writes into the parent transcript's tool part. Identity (including the output file) is recorded when the child session is ready;
 * recorded once more when launch returns `async_launched`, with `background`.
 */
export interface SubagentToolPartFacts extends SubagentIdentity {
  background?: true;
}

export interface BackgroundTaskControlStopOptions {
  /** Who is stopping: TaskStop fills "model", and the terminal notification phrases from it.*/
  initiator?: "user" | "model";
  strict: true;
  traceContext?: TraceContext;
}

export interface BackgroundTaskControlStopResult {
  command?: string;
  ok: boolean;
  reason?:
    | "background_task_cancel_not_supported"
    | "background_task_not_found"
    | "background_task_not_running";
  status?: string;
  taskId: string;
  type?: string;
}

export interface BackgroundTaskControlPort {
  stopBackgroundTask(
    taskId: string,
    options: BackgroundTaskControlStopOptions,
  ): Promise<BackgroundTaskControlStopResult>;
}

/** The executor-side input preemption takeover point: a tool registers its judge function via `register`, and the executor gets the result via `decide`.*/
export interface InputPreemptionSlot extends InputPreemptionControl {
  /** Returns `cancel` when no judge function is registered.*/
  decide(): InputPreemptionHandling;
}

/**
 * The workflow tool surface's inactive forms (docs/dynamic-workflow/launch.md 'On demand: activation').
 * - `none`: not 'on demand and inactive' (disabled, alwaysOn, already activated).
 * - `session`: a session with the `/workflow` entry; after the user sends the command, the tools appear in this session.
 * - `subagent`: a child runtime (Agent subagent, `/expert` and other workflow child sessions). The inactive state comes from the parent config at creation;
 *   it has no command entry of its own, and this session's tool surface will not change again.
 */
export type DynamicWorkflowToolSurfaceDeferral = "none" | "session" | "subagent";

export interface ToolExecutionContext {
  toolSearch?: ToolSearchExecutionContext;
  toolCallId: string;
  /**
   * The current Tool's live observation writer. A handler writes facts only through the narrow interface and never touches the raw OTel Span.
   */
  telemetry?: ToolExecutionSpanWriter;
  /**
   * The Runtime log. Only for handlers that must record tool-internal facts (e.g. a Bash child process pid);
   * the generic tool-call start/end logs are still written by the executor.
   */
  logger?: Logger;
  /** Whether the current tool call belongs to an automation dispatch turn; write-tool handlers use it for the final permission check.*/
  automationTurn?: boolean;
  /** This turn's automationId injected by Host admission; CronPauseSelf's only pause target, never from model input.*/
  automationId?: string;
  /** Whether the current tool call belongs to an idle-time task dispatch turn; the OffPeakCreate handler uses it for the final refusal.*/
  offPeakTurn?: boolean;
  traceContext?: TraceContext;
  traceId: TraceId;
  spanId?: string;
  parentSpanId?: string;
  abortSignal: AbortSignal;
  /**
   * This call's input preemption takeover point (the executor creates one per call). Only the Agent handler passes it to SubagentPort;
   * other tools register no judge function, and an immediate send still cancels as before. Only register is exposed here: the judge function has side effects
   * (when it can turn background, it moves the foreground Agent into the background) and is called only by the executor when an immediate send arrives.
   */
  inputPreemption?: InputPreemptionControl;
  backgroundTaskControlPort?: BackgroundTaskControlPort;
  emitEvent?: (event: SessionEvent) => Promise<void>;
  executionPort?: ExecutionPort;
  /** The browser-use control port; node_repl's agent.browsers.* executes through it. Without it, browser is unavailable.*/
  browserControlPort?: BrowserControlPort;
  /** The official browser-use plugin docs asset directory; used by agent.browsers.documentation() only when browser-use is enabled.*/
  browserDocumentationRoot?: string;
  fileSystemPort?: FileSystemPort;
  httpClientPort?: HttpClientPort;
  imageProcessorPort?: ImageProcessorPort;
  pdfDocumentPort?: PdfDocumentPort;
  model?: Model;
  /** The Core Server's Selection override for a foreground child.*/
  subagentModelOverride?: SubagentRunOptions["modelOverride"];
  skillPort?: SkillPort;
  subagentPort?: SubagentPort;
  coordinatorResponsePort?: CoordinatorResponsePort;
  /** The port on which a workflow actor submits its terminal result and awaits the engine's verdict; injected only in workflow actor sessions.*/
  workflowSubmitPort?: WorkflowSubmitPort;
  /** The port on which a workflow actor escalates a blocking question and awaits the main agent's answer; injected only in workflow actor sessions.*/
  workflowEscalatePort?: WorkflowEscalatePort;
  /** The workflow actor's WebSearch budget per ask; injected only in workflow actor sessions, absent meaning no cap.*/
  webSearchBudget?: WorkflowWebSearchBudgetPort;
  artifactStore?: ToolArtifactStorePort;
  /** Assembled only for trusted root sessions; subagents do not inherit this control.*/
  sessionControl?: SessionControlBinding;
  automationPort?: AutomationPort;
  offPeakPort?: OffPeakPort;
  topicResourcePort?: TopicResourcePort;
  pluginDiscoveryPort?: PluginDiscoveryPort;
  sessionStore?: SessionStorePort;
  sessionModePort?: SessionModePort;
  workflowPort?: WorkflowPort;
  /** The workflow run submission port; when absent, CreateWorkflow returns a placeholder diagnostic instead of starting.*/
  dynamicWorkflowRunPort?: DynamicWorkflowRunPort;
  /** The dwf snippet synchronous execution port; when absent, EvalWorkflowSnippet reports a capability-absent business failure.*/
  dynamicWorkflowSnippetPort?: DynamicWorkflowSnippetPort;
  /** The model catalog port; when absent, ListModels reports capability-absent and CreateWorkflow's subagent_model is rejected.*/
  modelCatalogPort?: ModelCatalogPort;
  /** WaitForMcpServers' port; when absent, the tool reports capability-absent.*/
  mcpServerWaitPort?: McpServerWaitPort;
  runtimeTaskRegistry?: RuntimeTaskRegistry;
  readFileState?: ReadFileStateMap;
  recordReadFileStateMetadata?: (metadata: PersistedReadFileStateMetadata) => void;
  /** Records the subagent facts this call derived; the executor attaches the latest record (success and failure results both), and settlement writes it into the tool part.*/
  recordSubagent?: (facts: SubagentToolPartFacts) => void;
  /** Records Skill resolved metadata; telemetry only, never changes the model-visible result.*/
  recordSkillTelemetryMetadata?: (metadata: SkillTelemetryMetadata) => void;
  /**
   * A synchronous read-only probe for 'is this session's workflow tool surface on-demand and not yet activated right now, and which kind' (the
   * inactive notice in handlers/skill.ts). The runtime reads its own `dynamicWorkflowToolsActivated` directly; no copy is kept here. Absent =
   * the caller does not participate (a unit test's hand-made context, an embedder without a runtime), and no notice is added - the same
   * convention as the skill gate's 'a missing probe does not engage'.
   */
  getDynamicWorkflowToolSurfaceDeferral?: () => DynamicWorkflowToolSurfaceDeferral;
  bashShellSelection?: ExecutionShellSelection;
  embeddedSearch?: ToolEmbeddedSearchContext;
  setWorkingDirectory?: (cwd: string) => Promise<void> | void;
  workingDirectory: string;
  workspaceRoot: string;
  workspaceIdentity?: string;
  /** The key of the workspace this session belongs to; a managed worktree session = the project, not equal to workingDirectory.*/
  workspaceKey?: string;
  remoteSessionId?: string;
  clientMode?: "desktop-continuous" | "web-remote-replayable";
  deliveryKind?: "desktop-continuous" | "web-remote-replayable";
  memoryRoot?: string;
  runtimeScope?: ToolRuntimeScope;
  /** This runtime is a foreground-launched subagent; background Bash uses it to state that no notification will follow the final reply.*/
  syncSubagent?: boolean;
  providerVisibleToolNames?: readonly string[];
  sessionId: SessionId;
  turnId?: TurnId;
  /**
   * The fields the user adjusted in the confirmation window, already applied to this call's input ({@link ToolEntry.applyInputAdjustments}'
   * `applied`). The handler uses it to tell the model 'what actually ran is not the value you passed'; absent means no adjustment.
   */
  inputAdjustments?: Readonly<Record<string, unknown>>;
}

export interface ToolEmbeddedSearchContext {
  backend?: EmbeddedSearchBackend;
  enabled: boolean;
  findAndGrepEnabled?: boolean;
}

export interface ReadFileStateEntry {
  path: string;
  /**
   * The body the model saw. Records written at tool execution time all have it; records rebuilt from a new snapshot on cold recovery or
   * rewind carry only contentSha256, no body.
   * Content comparisons always use read-file-state.ts's readFileStateContentMatches.
   */
  content?: string;
  /** The body's sha256 (read-file-state.ts's hashReadFileStateContent); only records rebuilt from a new snapshot on cold recovery or rewind carry it.*/
  contentSha256?: string;
  offset?: number;
  limit?: number;
  isPartialView: boolean;
  readAt: Date;
  sourceTool?: PersistedReadFileStateTool;
  /**
   * The raw spelling of `file_path` in the tool input, present only when it differs from path. Read-permission rules match on the raw string,
   * and compaction backfill judges deny once with it and once with path (see rewind-compact.md's file recovery).
   */
  requestedPath?: string;
  revisionId?: string;
  mtimeMs?: number;
  sizeBytes?: number;
  /** Written by context at session start (the MEMORY.md index); used in-process only, never in tool part metadata.*/
  seededFromContext?: true;
  /** Written from the tool part snapshot on cold recovery; used in-process only. Compaction sorts by read time when choosing backfill files.*/
  restoredFromSession?: true;
}

/** The key is `createReadFileStatePathKey(path)`: one record per file.*/
export type ReadFileStateMap = Map<string, ReadFileStateEntry>;

// -----------------------------------------------
// Tool Handler
// -----------------------------------------------

/**
 * WaitForMcpServers' runtime port. The session view is the sole state source: the port only picks targets by name, waits for them to leave the connecting state and classifies,
 * never initiating connections or authorizations. With servers omitted it waits for all pending; with none pending it reports the failed servers.
 */
export interface McpServerWaitPort {
  waitForServers(
    servers: readonly string[] | undefined,
    signal?: AbortSignal,
  ): Promise<WaitForMcpServersOutput>;
}

// A tool handler uses this return value to express an expected business failure; a successful output never uses this reserved shape.
export interface ToolHandlerFailure {
  result: false;
  errorCode: number;
  message: string;
}

export interface ToolInputValidationContext {
  runtimeTaskRegistry?: RuntimeTaskRegistry;
  /** The same execution port as the handler's; Bash uses it to judge whether background is available.*/
  executionPort?: ExecutionPort;
  /** The same shell selection as the handler's; under CMD it does not judge by Bash syntax.*/
  bashShellSelection?: ExecutionShellSelection;
}

export type ToolInputValidationResult = { result: true } | ToolHandlerFailure;

/**
 * {@link ToolEntry.resolveInput}'s context. Narrowed to only what resolution truly needs - the working directory is the sole entry
 * to 'where things inside the project live'; giving more would turn a normalization hook into a second execution entry.
 */
export interface ToolInputResolutionContext {
  workingDirectory?: string;
  runtimeTaskRegistry?: RuntimeTaskRegistry;
  /**
   * The workflow run port and this session's id: AmendWorkflow uses them to resolve `run_id` into the fact block 'is the predecessor
   * this session's, is it still running'. Still read-only -
   * a normalization hook must not become a second execution entry over it.
   */
  dynamicWorkflowRunPort?: DynamicWorkflowRunPort;
  /**
   * The model catalog port: CreateWorkflow / AmendWorkflow use it to resolve `subagent_model` into canonical form, and an unresolvable
   * one is returned as a business failure **before** the confirmation window.
   * Synchronous and read-only, staying here for the same reason as `dynamicWorkflowRunPort`. When absent, a given field is rejected -
   * never silently passing through a string the host cannot resolve.
   */
  modelCatalogPort?: ModelCatalogPort;
  sessionId?: string;
  /**
   * The probe 'does this session currently have a skill loaded' (handlers/workflow-skill-gate.ts). The runtime answers it from
   * provider-visible history (agent/loaded-skills.ts), so after compaction the answer turns back to
   * no along with the history. Absent = this session has no Skill tool or the caller does not participate (a unit test's hand-made context); the gate does not engage.
   */
  hasLoadedSkill?: (skillName: string) => boolean;
}

export type ToolInputResolutionResult = { result: true; input: unknown } | ToolHandlerFailure;

/**
 * {@link ToolEntry.applyInputAdjustments}' result: the adjusted input, and the part of the adjustments that **actually took effect**
 * (keys match input field names; changes equal to the original input values do not count). `applied` absent means nothing changed.
 */
export type ToolInputAdjustmentResult =
  | { result: true; input: unknown; applied?: Readonly<Record<string, unknown>> }
  | ToolHandlerFailure;

export type ToolHandler<TInput = unknown, TOutput = unknown> = (
  input: TInput,
  context: ToolExecutionContext,
) => Promise<TOutput>;

// -----------------------------------------------
// Tool Entry
// -----------------------------------------------

export interface ToolEntry extends ToolContractDeclaration {
  /** Host resources are pinned before approval; every return path releases them, and the revocation signal enters the existing cancellation chain.*/
  retainExecution?: (callId: string) => { signal: AbortSignal; release(): void };
  aliases?: readonly string[];
  /**
   * Host-issued atomicity policy for model content. Only an authority-verified
   * registration path may set this; executor code must never infer it from a
   * tool name or from model-visible content.
   */
  modelContentProtection?: ModelContentProtection["kind"];
  /**
   * Optional provider-visible character threshold for tools whose upstream contract
   * budgets UTF-16 characters rather than UTF-8 bytes.
   */
  maxModelChars?: number;
  /**
   * MIME type for provider-visible model content persisted by the result budget.
   * Defaults to the handler result shape when omitted.
   */
  resultArtifactContentType?: string;
  metadata: ToolMetadata;
  /**
   * Written only by host-verified trusted sources; never derivable from model-visible MCP names or descriptors.
   */
  permissionCapabilityGroup?: PermissionCapabilityGroup;
  /**
   * After the provider contract is frozen, atomically switches the advertisement entry to the current live execution entry.
   * This step happens before input validation, hooks and permission judgment, and cannot change provider-visible contracts.
   */
  resolveForExecution?: (input: {
    signal?: AbortSignal;
  }) => Promise<{ status: "ready"; entry: ToolEntry } | { status: "unavailable"; message: string }>;
  executionMode?: ToolExecutionMode;
  providerNative?: ProviderNativeToolSpec;
  handler: ToolHandler;
  /**
   * The reconciliation note appended for the model when the call times out or is cancelled before the handler returns (spec 0.15); returning undefined appends nothing.
   *
   * Serves only write operations where 'the request may have been accepted but the receipt could not be sent back': they hand the request identity to the model via the receipt, and without it
   * the model never gets the identity, can only start a new request, and so executes twice. The executor calls it only on timeout and mid-execution cancellation.
   */
  describeUnsettledCall?: (input: unknown, toolCallId: string) => string | undefined;
  /**
   * Supplementary text appended for the model when a tool call fails (the handler throws, or the result-processing stage after it errors), following the original error;
   * returning undefined appends nothing. It enters only `ToolExecutionResult.modelContent`, never changing `error.message`, the tool error event or the logs.
   * Called synchronously in the executor's failure branch and must not throw: a throw would prevent this failure result from being produced at all.
   */
  formatErrorModelContent?: (error: unknown) => string | undefined;
  /** The same-source projection of the current turn's model capabilities onto the provider descriptor and the executor schema.*/
  resolveModelContract?: (context: ToolExecutionModelContext) => {
    description?: string;
    inputSchema?: JsonSchema;
  };
  validateInput?: (
    input: unknown,
    context: ToolInputValidationContext,
  ) => ToolInputValidationResult;
  /**
   * Normalizes the model-sent input **into the execution fact about to happen**. The executor calls it after `validateInput`
   * and before the PreToolUse hook, and the return value directly replaces `executionInput`.
   *
   * The position is the entire meaning. From then on, hooks, project permission rules, permission event payloads, `prepareApproval` and the handler
   * all read the same normalized input, so three things land at once:
   *   1. Policy cannot be bypassed - a script-scanning PreToolUse hook sees the real script on a saved run too;
   *   2. Visible across versions - the input channel is a schema-less passthrough for every client version, while the display channel is not;
   *   3. Confirmation and execution share the same bytes - parsed once, and those bytes travel all the way to the handler; no approving A and running B.
   *
   * The return value must therefore still satisfy `inputSchema` / `runtimeInputSchema` (the executor
   * validates once more after hook rewrites). A resolution failure returns {@link ToolHandlerFailure}, and the executor settles before the hook - that is
   * a business failure, not an infrastructure fault, and must not interrupt the user's confirmation first.
   */
  resolveInput?: (
    input: unknown,
    context: ToolInputResolutionContext,
  ) => Promise<ToolInputResolutionResult> | ToolInputResolutionResult;
  /**
   * Applies the adjustments the user made to the input in the confirmation window (docs/dynamic-workflow/launch.md 'Adjusting the settings in
   * the window'). The executor calls it after authorization and before the handler; `adjustments` is the broker result's
   * `inputAdjustments`. The returned input must still be the shape `resolveInput` produced - the handler gets no
   * separate path for adjustments; a failure is a tool failure and the handler does not run. Synchronous: reads only ports already in context, no I/O.
   * Tools that do not declare it ignore all adjustments.
   */
  applyInputAdjustments?: (
    input: unknown,
    adjustments: Readonly<Record<string, unknown>>,
    context: ToolInputResolutionContext,
  ) => ToolInputAdjustmentResult;
  formatModelContent?: (output: unknown) => ModelMessageContent;
  /**
   * Returns true when formatModelContent has already length-capped this output itself (e.g. a Bash failure result keeps head and tail by characters);
   * the serializer neither persists nor truncates such output by resultBudget.
   */
  isModelContentBounded?: (output: unknown) => boolean;
  /** The notice that follows this batch of results after tool-batch settlement, not entering tool_result (e.g. Read's partial-view truncation note).*/
  formatBatchNotice?: (output: unknown) => ToolBatchNotice | undefined;
  formatPersistedModelContent?: (
    input: ToolPersistedModelContentInput,
  ) => ModelMessageContent | undefined;
  resolveTimeoutBudgetMs?: (
    input: unknown,
    context?: ToolExecutionModelContext,
  ) => number | undefined;
  resolvePermissionCapability?: (
    input: unknown,
    context?: ToolRuntimePermissionCapabilityContext,
  ) => ToolRuntimePermissionCapability | undefined;
  resolvePermissionRulePolicy?: (
    input: unknown,
    context?: ToolRuntimePermissionCapabilityContext,
  ) => ToolPermissionRulePolicy | undefined;
  /**
   * Last word on an `ask` decision, owned by the tool. Runs after the permission service
   * has already decided to ask, so it can only narrow the ask to a pass (`proceed`) or
   * enrich it with a preview — it can never turn an allow into an ask.
   *
   * Synchronous like the other permission hooks: it inspects the input the executor
   * already holds and must not perform I/O on the approval path. A tool that needs to
   * read the world before it can build a preview belongs in {@link resolveInput}, which
   * runs earlier, is async, and whose result the whole downstream chain shares.
   */
  prepareApproval?: (input: unknown) => ToolApprovalGate;
  inputSchema: JsonSchema;
  runtimeInputSchema?: unknown;
  runtimeOutputSchema?: unknown;
  timeout: ToolTimeoutPolicy;
  cancellation: ToolCancellationPolicy;
}

export type ToolApprovalGate =
  | { gate: "proceed" }
  | { gate: "ask"; display?: ToolResultDisplayPayload };

export interface ToolPermissionRulePolicy {
  evaluateRules: (
    behavior: PermissionRuleBehavior,
    rules: readonly PermissionRuleValue[],
  ) => boolean;
  suggestedPermissionUpdates: PermissionUpdate[];
}

export interface ToolPersistedModelContentInput {
  output: unknown;
  content: string;
  persistedPath: string;
  originalBytes: number;
}

export interface ToolRuntimePermissionCapability {
  userApprovalRule?: string;
  allowedInPlanMode?: boolean;
  destructive?: boolean;
  needsApproval?: boolean;
  readOnly?: boolean;
  requiresUserInteraction?: boolean;
  riskLevel?: RiskLevel;
  sideEffectScope?: ModelToolSideEffectScope;
  permission?: Partial<ToolContractDeclaration["permission"]>;
}

export interface ToolRuntimePermissionCapabilityContext {
  mode?: CollaborationMode;
  bashShellSelection?: ExecutionShellSelection;
  runtimeScope?: ToolRuntimeScope;
  workingDirectory?: string;
  workspaceRoot?: string;
}

export interface ToolExecutionModelContext {
  model?: Model;
}

// -----------------------------------------------
// Execution Results
// -----------------------------------------------

export interface ToolBatchNotice {
  source: SystemReminderSource;
  content: string;
}

export interface ToolExecutionResult {
  toolCallId: string;
  toolName: string;
  success: boolean;
  output: unknown;
  turnControl?: ToolExecutionTurnControl;
  followUpUserInput?: ToolExecutionFollowUpUserInput;
  display?: ToolResultDisplayPayload;
  modelContent?: ModelMessageContent;
  /**
   * The additional context a tool hook gives the model, each already written as `<Event>:<ToolName> hook additional context: ...`.
   * It does not enter the tool result; settlement writes each as a `tool_hook_context` attachment after this batch of tool results.
   */
  hookAdditionalContexts?: string[];
  readFileStateMetadata?: PersistedReadFileStateMetadata;
  /** The subagent facts the Agent call derived (available only after the child session is ready); carried on success and failure results alike.*/
  subagent?: SubagentToolPartFacts;
  serialization?: ToolResultSerialization;
  /** The executor's aggregated internal performance facts; never enter the model-visible Tool Output.*/
  performance?: ToolExecutionTelemetry;
  error?: {
    code?: string;
    detail?: string;
    type: string;
    message: string;
    reasonSource?: PermissionBrokerReasonSource;
    stack?: string;
  };
  durationMs: number;
  startedAt: Date;
  completedAt: Date;
}

export interface ToolExecutionFollowUpUserInput {
  input: string;
  reasonSource: PermissionBrokerReasonSource;
}

export interface ToolExecutionTurnControl {
  reason: "automation_create_limit" | "plan_exit_denied" | "subagent_terminal";
  stopTurnAfterResult: boolean;
}

export interface ToolResultSerialization {
  content: string;
  modelContent?: ModelMessageContent;
  originalBytes: number;
  /**
   * The bytes that actually entered the model request. For protected CUA structured frames, the serialized text renders image blocks
   * only as short placeholders, while the real base64 rasters are sent as-is - so here = serialized-text
   * bytes + the real media payload, and cost/usage observability (setOutputBytes, turn-tool-usage,
   * usage-observability) must not undercount images. This aggregate is the only public metering state.
   */
  returnedBytes: number;
  truncated: boolean;
  budgetStrategy: ToolResultBudgetStrategy;
  artifactPath?: string;
}

export interface ToolBatchResult {
  toolCallId: string;
  results: ToolExecutionResult[];
  allSucceeded: boolean;
}

// -----------------------------------------------
// Executable Tool Call
// -----------------------------------------------

export interface ExecutableToolCall {
  modelCallWrapper?: ModelCallWrapper;
  id: string;
  name: string;
  input: unknown;
}

// -----------------------------------------------
// Batch Events
// -----------------------------------------------

export type ToolBatchEvent =
  | { type: "batch_start"; parallelGroupIndex: number; toolCallIds: string[] }
  | {
      type: "batch_complete";
      parallelGroupIndex: number;
      results: ToolExecutionResult[];
    }
  | { type: "tool_start"; toolCallId: string }
  | { type: "tool_complete"; result: ToolExecutionResult }
  | { type: "error"; error: Error; toolCallId?: string };
