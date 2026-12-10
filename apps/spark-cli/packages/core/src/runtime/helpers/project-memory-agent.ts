import type {
  ExecutableToolCall,
  ExecutionShellSelection,
  Model,
  ModelToolContract,
  ToolCall,
  ToolExecutionResult,
  TraceContext,
} from "../deps.js";
import type { AgentTelemetryCausation, ModelApiOperation } from "@spark/contracts";
import {
  PermissionService,
  createDenyPermissionBroker,
  createToolExecutor,
  defaultPermissionConfig,
  traceContextToLogContext,
} from "../deps.js";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import type { ReadFileStateMap } from "../../tool/types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { getSessionShellSelectionFromConfig } from "../methods/session-shell-environment.js";
import { scheduleTools } from "../methods/tools.js";
import { prepareRuntimeProviderRequest } from "./runtime-provider-request-messages.js";
import { createRefreshRuntimeHeadersBeforeModelAttempt } from "../methods/model-runtime-headers.js";
import { createRuntimeModel, withModelInvocationContext } from "../methods/runtime-model.js";

export interface ProjectMemoryAgentContext {
  /** The shell the Memory executor runs Bash with; the tool policy is judged from the same verdict - the two sides must not each read it once.*/
  bashShellSelection: ExecutionShellSelection | undefined;
  causation?: AgentTelemetryCausation;
  memoryRoot: string;
  providerEntries: readonly RuntimeMessageEntry[];
  midConversationSystem: AgentRuntimeInternal["config"]["midConversationSystem"];
  model: Model;
  operation: ModelApiOperation;
  readFileState: ReadFileStateMap;
  tools: readonly ModelToolContract[];
  traceContext: TraceContext;
  workingDirectory: string;
  workspaceRoot: string;
}

export function captureProjectMemoryAgentContext(
  runtime: AgentRuntimeInternal,
  input: {
    memoryRoot: string;
    /** Extraction inherits the Turn Model that produced the work.*/
    model?: Model;
    operation: ModelApiOperation;
    traceContext: TraceContext;
  },
): ProjectMemoryAgentContext {
  const baseModel =
    input.model ??
    createRuntimeModel(runtime, {
      selection: runtime.getSessionModelSelection(),
    });
  const model = withModelInvocationContext(baseModel, (request) => ({
    // Extraction is a consumer of the transcript; its own requests are not written back into the same model-io directory,
    // so the background path does not occupy a rollout slot and self-feed in later Extractions.
    metadata: {
      ...traceContextToLogContext(input.traceContext),
      querySource: input.operation,
      skipTranscript: true,
    },
    modelCall: { operation: input.operation },
    refreshRuntimeHeadersBeforeAttempt: createRefreshRuntimeHeadersBeforeModelAttempt(runtime, {
      abortSignal: request.abortSignal,
      model,
      traceContext: input.traceContext,
    }),
    traceContext: input.traceContext,
  }));
  return {
    bashShellSelection: getSessionShellSelectionFromConfig(runtime.config),
    causation: runtime.agentTelemetry.captureCausation(),
    memoryRoot: input.memoryRoot,
    // Extraction consumes this shallow member snapshot across async boundaries; it relies on RuntimeMessageEntry
    // staying immutable once inside MessageHistory. Later code may only append, wholesale-replace or copy-on-write;
    // in-place mutation of the shared entry/message/content is forbidden, or it pollutes the already-scheduled Memory context.
    providerEntries: [...runtime.messageHistory.borrowReadOnlyRuntimeEntries()],
    midConversationSystem: runtime.config.midConversationSystem,
    model,
    operation: input.operation,
    readFileState: new Map(runtime.readFileState),
    // Memory's existing execution policy does not allow ToolSearch; history references degrade only in this request's projection.
    tools: runtime
      .getTools(model)
      .filter((tool) => tool.name !== "ToolSearch")
      .map((tool) => ({ ...tool })),
    traceContext: input.traceContext,
    workingDirectory: runtime.workingDirectory,
    workspaceRoot: runtime.workspaceRoot,
  };
}

/** The Memory Agent's initial entries: Main's provider entries plus the prompt.*/
export function projectMemoryAgentEntries(
  context: ProjectMemoryAgentContext,
  prompt: string,
): RuntimeMessageEntry[] {
  // Same shape as prepareRuntimeProviderRequest appending the prompt; the first turn's request is byte-identical.
  return [...context.providerEntries, { message: { role: "user", content: prompt } }];
}

/** Generate the Memory request from entries with Main's renderer (MCS, tool_result folding, ToolSearch exposure, cache control).*/
export function renderProjectMemoryAgentRequest(
  context: ProjectMemoryAgentContext,
  entries: readonly RuntimeMessageEntry[],
) {
  return prepareRuntimeProviderRequest(
    {
      config: { midConversationSystem: context.midConversationSystem },
    },
    {
      applyCacheControl: true,
      entries,
      model: context.model,
      tools: context.tools,
    },
  ).request;
}

/** The Memory Agent's tools execute on Main's scheduling: concurrentSafe in parallel, the rest in order.*/
export function createProjectMemoryAgentToolRunner(
  runtime: AgentRuntimeInternal,
  context: ProjectMemoryAgentContext,
) {
  const executor = createProjectMemoryAgentToolExecutor(runtime, context);
  return async (
    toolCalls: ExecutableToolCall[],
    options: { abortSignal?: AbortSignal },
  ): Promise<ToolExecutionResult[]> => {
    const schedule = await scheduleTools.call(runtime, toolCalls as ToolCall[]);
    const run = executor.executeSchedule(toolCalls, schedule, {
      signal: options.abortSignal,
      traceContext: context.traceContext,
    });
    for (;;) {
      const next = await run.next();
      if (next.done) return next.value;
    }
  };
}

function createProjectMemoryAgentToolExecutor(
  runtime: AgentRuntimeInternal,
  context: ProjectMemoryAgentContext,
) {
  return createToolExecutor({
    artifactStore: runtime.artifactStore,
    emitEvent: async () => {},
    executionPort: runtime.executionPort,
    fileSystemPort: runtime.fileSystemPort,
    getBashShellSelection: () => context.bashShellSelection,
    getMode: () => "yolo",
    getMemoryRoot: () => context.memoryRoot,
    getWorkingDirectory: () => context.workingDirectory,
    getWorkspaceRoot: () => context.workspaceRoot,
    imageProcessorPort: runtime.imageProcessorPort,
    pdfDocumentPort: runtime.pdfDocumentPort,
    maxConcurrency: runtime.config.toolConcurrency?.maxConcurrency,
    model: context.model,
    permissionBroker: createDenyPermissionBroker(),
    permissionService: new PermissionService(defaultPermissionConfig),
    // The Memory agent must inherit Main's completed Reads; otherwise the provider context says the file was read,
    // yet the Edit execution boundary rejects the same file, inconsistent with the baseline's cloned tool context.
    readFileState: new Map(context.readFileState),
    registry: runtime.registry,
    runtimeScope: "main",
    sessionId: runtime.sessionId,
    sessionStore: runtime.sessionStore,
    skillPort: runtime.skillPort,
    traceContext: context.traceContext,
  });
}
