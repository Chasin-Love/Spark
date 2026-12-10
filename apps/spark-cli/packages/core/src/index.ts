// ============================================================
// Core package exports
// ============================================================

// Agent components
export * from "./agent/index.js";

// Context Builder
export * from "./context/index.js";

// Compact helpers
export * from "./compact/index.js";

// Memory paths
export { resolveProjectMemoryRoot } from "./memory/project-root.js";

// Idea 2: AI comment watch (pure module; the host manages lifecycle and dispatch)
export {
  startAiCommentWatch,
  settleTriggerComment,
  extractTriggerComments,
} from "./runtime/ai-comments/aiCommentWatch.js";
export type {
  AiCommentWatchHandle,
  AiCommentWatchOptions,
  AiTriggerComment,
} from "./runtime/ai-comments/aiCommentWatch.js";

// v128: staged review for watched AI comments (detection stages only; approval in the app is what sends)
export { createAiCommentStage } from "./runtime/ai-comments/aiCommentStage.js";
export type { AiCommentStage, StagedAiComment } from "./runtime/ai-comments/aiCommentStage.js";

// Tool components
export { ToolScheduler, defaultToolScheduler, READ_ONLY_TOOLS } from "./tool/scheduler.js";
export type { ToolSchedule, ToolScheduleItem, ToolDependency } from "./tool/scheduler.js";
export { createToolRegistry, ToolRegistry, ToolRegistryImpl } from "./tool/registry.js";
export { createToolExecutor, ToolExecutor, ToolExecutorImpl } from "./tool/executor.js";
export { builtInTools, registerBuiltInTools } from "./tool/handlers/index.js";
export {
  supportsBackgroundTaskWaiter,
  supportsBashBackgroundLifecycle,
  type BackgroundTaskWaiterExecutionPort,
  type BashBackgroundLifecycleExecutionPort,
} from "./tool/handlers/bash-background-lifecycle.js";
// The submit profile runtime guard of the dwf driver must swap the typed declaration back to the generic declaration.
export {
  createSubmitResultToolEntry,
  submitResultToolEntry,
} from "./tool/handlers/submit-result.js";
// Store / codec of saved workflows: the protocol handler of the GUI hub lives in
// bootstrap, but the parser and serializer can have only one copy: the symptom of the write side and read side evolving separately is "the workflow I just saved
// is not listed", so it is exported from here instead of letting bootstrap copy another one.
export {
  SAVED_WORKFLOW_SENTINEL,
  findSavedWorkflowShadowing,
  listSavedWorkflows,
  moveSavedWorkflow,
  parseSavedWorkflow,
  resolveSavedWorkflow,
  saveSavedWorkflow,
  savedWorkflowExists,
  savedWorkflowFileName,
  savedWorkflowPath,
  savedWorkflowRoot,
  savedWorkflowRoots,
  serializeSavedWorkflow,
  validateWorkflowArgs,
} from "./tool/handlers/saved-workflows/index.js";
// The same type checker (docs/dynamic-workflow/launch.md, "`SaveWorkflow`"): when the GUI saves directly from a run
// it must go through it too: "saved but cannot run" is the hardest-to-explain way for this feature to break, and compiling once at each of the two entries
// is its standard source.
export { analyzeScript } from "./tool/handlers/workflow-script-analysis.js";
// The draft name minting rule has only this one copy (docs/dynamic-workflow/launch.md, "The draft after a fill"): the run
// service of bootstrap uses it via injection to mint a name when completing a run that was not written as a draft at launch, instead of copying slug / `-2` / `wx` again.
export {
  writeWorkflowDraft,
  type WriteWorkflowDraftInput,
} from "./tool/handlers/workflow-drafts.js";
export type {
  ResolvedSavedWorkflow,
  SavedWorkflowListResult,
  SavedWorkflowMoveResult,
  SavedWorkflowParseErrorReason,
  SavedWorkflowParseResult,
  SavedWorkflowResolveFailure,
  SavedWorkflowResolveResult,
  SavedWorkflowRoot,
  SavedWorkflowRootsOptions,
  WorkflowArgsValidation,
} from "./tool/handlers/saved-workflows/index.js";
export {
  DEFAULT_BASH_MAX_TIMEOUT_MS,
  DEFAULT_BASH_TIMEOUT_MS,
  DEFAULT_BASH_TIMEOUT_POLICY,
  resolveBashTimeoutMs,
  resolveBashTimeoutPolicy,
} from "./tool/bash-timeout-policy.js";
export type { BashTimeoutPolicy } from "./tool/bash-timeout-policy.js";
export type {
  ToolMetadata,
  ToolHandler,
  ToolExecutionContext,
  ToolEntry,
  ToolExecutionResult,
  ToolResultSerialization,
  ToolBatchResult,
  ExecutableToolCall,
  ToolBatchEvent,
} from "./tool/types.js";

// Hooks
export * from "./hooks/index.js";

// MCP components
export * from "./mcp/index.js";

// Plugin conversation reference (@ Plugin capability hint)
export * from "./plugin-reference/index.js";

// Node REPL/browser-use plugin runtime primitives
export { NodeReplSession } from "./repl/node-repl-session.js";
export type {
  NodeReplCuaAppIdentity,
  NodeReplImage,
  NodeReplRequestMeta,
  NodeReplRunResult,
  NodeReplStructuredResult,
  NodeReplSessionOptions,
} from "./repl/node-repl-session.js";
export { setupBrowserRuntime } from "./browser-client/index.js";
export type { BrowserClientTransport } from "./browser-client/index.js";

// Subagent components
export * from "./subagent/index.js";

// Runtime task components
export * from "./runtime-task/index.js";

// Workflow components
export * from "./workflow/definition.js";
export * from "./workflow/expert.js";
export * from "./workflow/lifecycle.js";
export * from "./workflow/scheduler.js";

// Permission components
export {
  DenyPermissionBroker,
  ManualPermissionBroker,
  PermissionService,
  createDenyPermissionBroker,
  createManualPermissionBroker,
  defaultPermissionConfig,
} from "./permission/index.js";
export type {
  ManualPermissionBrokerOptions,
  PermissionBehavior,
  PermissionContext,
  PermissionDecisionResult,
  PermissionToolCapability,
} from "./permission/index.js";
export type { PermissionConfig } from "./permission/index.js";

// Runtime
export { AgentRuntime } from "./runtime.js";
export { createExternalTurnFaultError } from "./runtime/helpers/turn-errors.js";
export { repairPersistedRemoteSessionPaths } from "./runtime/helpers/persisted-remote-session-path-repair.js";
// A cloner that "copies a transcript into another session by value". The second consumer besides fork is dwf's amend-resume
// transcript truncation (workflow-actor-transcript.ts of bootstrap): the same action, where the new session continues with local ids,
// and parentID / part embedded anchors are remapped accordingly. It is exported instead of letting it write another copy, because the symptoms of missing any remap
// (a dangling parentID, an anchor pointing to the parent session) are far from the cause.
export { cloneMessageForFork, clonePartForFork } from "./runtime/helpers/steering.js";
// Context composition: the v4 contextComposition handler of bootstrap consumes the query result type.
export type {
  ContextCompositionChangeListener,
  ContextCompositionChangeReason,
  ContextCompositionMeasurement,
  ContextCompositionQuery,
} from "./runtime/context-composition/index.js";
// Phone remote control input prediction: the v4 inputPrediction handler of bootstrap consumes these pure functions directly.
export {
  decideInputPrediction,
  generateInputPredictionCandidates,
  normalizeInputPredictionDraft,
  inputPredictionMinTurns,
  INPUT_PREDICTION_QUERY_SOURCE,
} from "./runtime/methods/input-prediction-sidecar.js";
export type {
  InputPredictionCandidate,
  InputPredictionModelCall,
  InputPredictionOutcome,
  InputPredictionTurnContext,
} from "./runtime/methods/input-prediction-sidecar.js";
export type {
  ChildClientPortsContext,
  ClientFacingPorts,
} from "./runtime/helpers/child-client-ports.js";
export type {
  ActiveTurnInfo,
  AgentRuntimeConfig,
  AgentRuntimeDeps,
  ConversationRewindResult,
  EditPendingInputOptions,
  EditPendingInputResult,
  ExecuteTurnOptions,
  LockPendingInputEditResult,
  McpStartupPolicy,
  ModelExecutionContext,
  PromptAdmissionOptions,
  PromptAdmissionReceipt,
  ProviderRuntimeHeadersPort,
  ResumeSessionOptions,
  ResumeSessionResult,
  StartSavedWorkflowRunResult,
  StableConversationForkTargetCwd,
  AmendWorkflowRunSettingsInput,
  AmendWorkflowRunSettingsResult,
  TurnResult,
  WorkspaceGenerateTextInput,
  WorkspaceGenerateTextResult,
  WorkspaceForkResult,
  WorkspaceCheckpointSummary,
  WorkspaceFileRewindApplyResult,
  WorkspaceFileRewindPreview,
  WorkspaceRewindRestoredFile,
  WorkspaceRewindResult,
  RuntimeFactory,
} from "./runtime.js";

// Output helpers
export { color, formatJson, supportsColor } from "./output.js";

// Environment helpers
export { getRuntimeInfo } from "./environment.js";
export type { RuntimeInfo } from "./environment.js";

export type {
  Logger,
  LoggerFactory,
  LogContext,
  LogEntry,
  SessionEvent,
  SessionEventSink,
} from "@spark/contracts";
export { LogLevel, SessionEventType } from "@spark/contracts";

export { normalizeGenUiInput } from "./agent/message-history.js";
export * from "./usage/spark-usage-ledger.js";
