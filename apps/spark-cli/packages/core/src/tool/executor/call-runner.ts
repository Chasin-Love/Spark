import { toolSearchNameForMode } from "@spark/contracts";
import { resolveDeferredToolCall } from "../deferred-call.js";
import {
  type AgentTelemetryErrorCategory,
  CoreErrorType,
  HookEventName,
  createChildTraceContext,
  createCoreError,
  createRootTraceContext,
  getCurrentTraceContext,
  modelMessageContentToText,
  traceContextToLogContext,
  type ToolExecutionSpanWriter,
  type SessionEvent,
} from "@spark/contracts";
import {
  OFFICIAL_CUA_FRAME_MODEL_CONTENT_PROTECTION,
  attestOfficialCuaFrameContent,
  containsOfficialCuaImageRefCredentialText,
} from "@spark/cua/frame-contract";
import {
  normalizeToolExecutionInput,
  prepareInitialToolExecutionInput,
} from "../input-normalization.js";
import { hasOfficialCuaFrameAuthority } from "../../mcp/image-normalization.js";
import type { SkillTelemetryMetadata } from "@spark/contracts";
import type { ToolExecutionContext, ToolExecutionResult } from "../types.js";
import type { ToolEntry } from "../types.js";
import type { BackgroundTaskTracker } from "./background-tasks.js";
import {
  annotateUnsettledCall,
  createErrorResult,
  createPermissionErrorResult,
  createToolHandlerFailureError,
  isToolHandlerFailure,
  isToolOutputError,
} from "./errors.js";
import { emitToolCallError, emitToolCallResult, emitToolCallStarted } from "./events.js";
import {
  formatToolHookAdditionalContexts,
  runPostToolUseFailureHooks,
  runPostToolUseHooks,
  runPreToolUseHooks,
} from "./hook-flow.js";
import { resolveToolCallCapabilityFlags } from "./permission-capability.js";
import { resolveToolPermission } from "./permission-flow.js";
import { snapshotPermissionInput } from "./permission-input.js";
import { buildToolInputResolutionContext } from "./permission-input-adjustments.js";
import { createMcpToolDisplay, createToolResultDisplay } from "./result-display.js";
import { serializeOutput } from "./result-serialization.js";
import {
  ToolDeadline,
  createInputPreemptionSlot,
  executeWithTimeout,
  linkAbortSignal,
  observeToolAdmissionClock,
  resolveTimeoutMs,
} from "./timeout.js";
import { createToolModelStatusSink, withDefaultToolModelStatusSink } from "./model-status-sink.js";
import { runToolCallWithTelemetry } from "./telemetry.js";
import {
  withAutomationCreateLimitTurnStop,
  withPlanExitDeniedTurnStop,
  withTerminalToolTurnStop,
  withWorkflowRefineDeniedFollowUp,
} from "./turn-control.js";
import { mergeToolExecutionTelemetry, readToolExecutionTelemetry } from "../handlers/tool-perf.js";
import type { ToolExecuteOptions, ToolExecutorDeps } from "./types.js";
import {
  createUnparsedToolInputError,
  validateHookUpdatedInput,
  validateInitialModelToolInput,
  validateOutput,
} from "./validation.js";
import type { ExecutableToolCall } from "../types.js";
import { resolveEmbeddedSearchBranchCapability } from "../../embedded-search/capability.js";
import { resolveToolEntryModelContract } from "../model-contract.js";
import { isEmptyToolName, lookupToolEntry, resolveLiveToolEntry } from "./live-entry-resolution.js";

const UNDISCOVERED_TOOL_SCHEMA_EXPLANATION =
  "\n\nThis tool's schema was not sent to the API — it was not in the discovered-tool set derived from message history. " +
  "Without the schema in your prompt, typed parameters (arrays, numbers, booleans) get emitted as strings and the client-side parser rejects them. ";

export async function executeToolCall(
  deps: ToolExecutorDeps,
  backgroundTasks: BackgroundTaskTracker,
  toolCall: ExecutableToolCall,
  options?: ToolExecuteOptions,
): Promise<ToolExecutionResult> {
  const admission = resolveDeferredToolCall(toolCall, options?.toolSearch, deps.registry);
  if (admission.error) {
    const result = createErrorResult(admission.call, admission.error);
    await emitToolCallError(
      deps,
      toolCall.id,
      options?.traceContext ??
        deps.traceContext ??
        createRootTraceContext({ sessionId: deps.sessionId, turnId: deps.turnId }),
      deps.turnId,
      result.error,
    );
    return result;
  }
  // History keeps only one copy of the original target arguments; objects that execution/hooks may modify are copied independently at the execution entry.
  toolCall = admission.call.modelCallWrapper
    ? { ...admission.call, input: structuredClone(admission.call.input) }
    : admission.call;
  const totalStartedAt = Date.now();
  const entry = isEmptyToolName(toolCall.name) ? undefined : deps.registry.get(toolCall.name);
  const canonicalToolCall =
    entry && toolCall.name !== entry.metadata.name
      ? { ...toolCall, name: entry.metadata.name }
      : toolCall;
  // Privacy and cardinality bound: an unregistered tool name comes from model output and cannot be assumed to be a controlled enumeration.
  // Business errors still keep the real name so the model can self-repair, while remote Trace uniformly lands in a fixed unknown bucket.
  const telemetryToolCall = entry ? canonicalToolCall : { ...toolCall, name: "unknown" };
  return runToolCallWithTelemetry(deps, telemetryToolCall, options, (telemetry) =>
    executeToolCallImpl(deps, backgroundTasks, toolCall, totalStartedAt, options, telemetry),
  );
}

async function executeToolCallImpl(
  deps: ToolExecutorDeps,
  backgroundTasks: BackgroundTaskTracker,
  toolCall: ExecutableToolCall,
  totalStartedAt: number,
  options?: ToolExecuteOptions,
  telemetry?: ToolExecutionSpanWriter,
): Promise<ToolExecutionResult> {
  const parentTraceContext =
    options?.traceContext ??
    getCurrentTraceContext() ??
    deps.traceContext ??
    createRootTraceContext({ sessionId: deps.sessionId, turnId: deps.turnId });
  const emptyToolName = isEmptyToolName(toolCall.name);
  const lookup = await lookupToolEntry(deps, toolCall, options, parentTraceContext, telemetry);
  if (lookup.cancelled) return lookup.cancelled;
  const model = options?.model ?? deps.model;
  const modelContractContext = { model };
  let entry = lookup.entry
    ? resolveToolEntryModelContract(lookup.entry, modelContractContext)
    : undefined;
  const pluginId = entry?.metadata.mcpPresentation?.pluginId;
  const canonicalToolCall =
    entry && toolCall.name !== entry.metadata.name
      ? { ...toolCall, name: entry.metadata.name }
      : toolCall;
  const traceContext = createChildTraceContext(parentTraceContext, {
    sessionId: deps.sessionId,
    turnId: deps.turnId,
    attributes: {
      toolCallId: canonicalToolCall.id,
      toolName: canonicalToolCall.name,
    },
  });
  const traceId = traceContext.traceId;
  const turnId = traceContext.turnId ?? deps.turnId;

  if (!entry) {
    const result = createErrorResult(
      toolCall,
      createCoreError(
        CoreErrorType.ToolNotFound,
        emptyToolName
          ? "Model returned an invalid tool call: tool name is empty."
          : `Tool not found: ${toolCall.name}`,
        {
          context: { toolCallId: toolCall.id, toolName: toolCall.name },
          recoverable: false,
        },
      ),
    );
    // Stopping at the admission stage on an empty name would leave the model never receiving a paired result. Reuse the
    // registry-miss lifecycle, and the provider content strictly keeps the original name the model returned (including a whitespace name).
    // Fix reason: a non-empty unknown tool name sent only `Tool not found: X`, with no tool_use_error wrapper.
    // An MCP tool gets the status of its server attached (pointing to WaitForMcpServers while still connecting), and the model decides from it whether to wait or give up;
    // for other suffixes (Grep/Glob, unregistered built-in tools, letter case) see docs/model-tool-call-validation.md "suffixes of unknown tools".
    const reason = deps.describeUnavailableTool?.(toolCall.name, model) ?? "";
    result.modelContent = `<tool_use_error>Error: No such tool available: ${toolCall.name}${reason}</tool_use_error>`;
    // A registry miss happens before handler/ToolCallStarted; the old code only returned the failure
    // to the provider and did not publish ToolCallError, so the V4 tool row stayed in inputStreaming forever.
    await emitToolCallError(
      deps,
      toolCall.id,
      traceContext,
      turnId,
      result.error,
      undefined,
      pluginId,
    );
    deps.logger?.warn("Tool call rejected because the tool is not registered", {
      ...traceContextToLogContext(traceContext),
      event: "tool.call.not_found",
      module: "core.tool.executor",
      status: "failed",
      toolCallId: toolCall.id,
      toolName: toolCall.name,
    });
    telemetry?.finishFailed("lookup", "configuration", result.error);
    return result;
  }

  let lifetime: ReturnType<NonNullable<ToolEntry["retainExecution"]>> | undefined;
  try {
    lifetime = entry.retainExecution?.(canonicalToolCall.id);
  } catch (error) {
    const result = createErrorResult(
      canonicalToolCall,
      createCoreError(
        CoreErrorType.ToolCancelled,
        error instanceof Error ? error.message : "Tool instance is unavailable",
      ),
    );
    await emitToolCallError(
      deps,
      canonicalToolCall.id,
      traceContext,
      turnId,
      result.error,
      undefined,
      pluginId,
    );
    return result;
  }
  if (lifetime)
    options = {
      ...options,
      signal: options?.signal
        ? AbortSignal.any([options.signal, lifetime.signal])
        : lifetime.signal,
    };
  try {
    const mode = deps.getMode();

    if (options?.signal?.aborted) {
      const result = createErrorResult(
        canonicalToolCall,
        createCoreError(CoreErrorType.ToolCancelled, "Tool execution cancelled"),
      );
      telemetry?.finishCancelled("abort_signal");
      return result;
    }

    if (entry.resolveForExecution) {
      const resolution = await resolveLiveToolEntry(
        entry.resolveForExecution,
        canonicalToolCall,
        options?.signal,
      );
      if (resolution.status === "failed") {
        const result = createErrorResult(canonicalToolCall, resolution.error);
        const id = canonicalToolCall.id;
        await emitToolCallError(deps, id, traceContext, turnId, result.error, undefined, pluginId);
        if (resolution.cancelled) {
          telemetry?.finishCancelled("abort_signal");
        } else {
          telemetry?.finishFailed(
            "lookup",
            "configuration",
            "cause" in resolution ? resolution.cause : result.error,
          );
        }
        return result;
      }
      // After switching to the live entry, the model contract projection for this turn must be reapplied, or resolveModelContract would be bypassed.
      entry = resolveToolEntryModelContract(resolution.entry, modelContractContext);
    }

    const preparedInitialInput = prepareInitialToolExecutionInput({
      entry,
      input: canonicalToolCall.input,
      logger: deps.logger,
    });
    let executionInput = preparedInitialInput.input;
    const search = options?.toolSearch;
    const inputSchema = entry.inputSchema;
    // When the arguments are not valid JSON, return this error first instead of validating the schema against {} (we only get here if the tool exists; an unknown tool is still reported as unknown first).
    const initialInputValidation =
      createUnparsedToolInputError(canonicalToolCall.name, canonicalToolCall.input) ??
      validateInitialModelToolInput(
        executionInput,
        entry,
        preparedInitialInput.runtimeValidationIssues,
        // An unloaded deferred schema only provides a correction hint and adds no condition for rejecting tool execution; it is generated only when validation fails.
        // The original hint omitted the reason for the type degradation; the full explanation is provided together with the schema, so it does not only steer blind retries.
        // Fix reason: this hint used to follow `</tool_use_error>`, landing outside the wrapper; it belongs to this validation error,
        // and is now placed inside the wrapper as part of the error body.
        () =>
          search?.enabled &&
          !search.discovered.has(canonicalToolCall.name) &&
          search.catalog.some((tool) => tool.name === canonicalToolCall.name && tool.deferred)
            ? UNDISCOVERED_TOOL_SCHEMA_EXPLANATION +
              `Load the tool first: call ${toolSearchNameForMode(search.mode)} with query "select:${canonicalToolCall.name}", then retry this call. ` +
              `For reference, this tool's input schema is: ${JSON.stringify(inputSchema)}` +
              (search.mode === "local"
                ? `\nCall DeferredToolCall with {name: "${canonicalToolCall.name}", input: {...}}.`
                : "")
            : "",
      );
    if (initialInputValidation) {
      const result = createErrorResult(canonicalToolCall, initialInputValidation);
      // A schema failure and a registry miss are both early exits before handler/ToolCallStarted; the old code
      // only fed the failure back to the model and did not publish ToolCallError, so the V4 tool row stayed in
      // inputStreaming for the whole turn (the CreateWorkflow card kept showing "writing the workflow"), and after the model retried another one was stacked on top.
      await emitToolCallError(
        deps,
        canonicalToolCall.id,
        traceContext,
        turnId,
        result.error,
        undefined,
        pluginId,
      );
      telemetry?.finishFailed("validation", "parse", result.error);
      return result;
    }

    const toolInputValidation = entry.validateInput?.(executionInput, {
      runtimeTaskRegistry: deps.runtimeTaskRegistry,
      executionPort: deps.executionPort,
      bashShellSelection: deps.getBashShellSelection?.() ?? deps.bashShellSelection,
    });
    if (toolInputValidation && isToolHandlerFailure(toolInputValidation)) {
      // Tool-specific semantic validation could previously only live in the handler, so an invalid call still ran
      // PreToolUse, permissions and the failure hook first; semantic validation must finish before the hooks.
      const result = createErrorResult(
        canonicalToolCall,
        createToolHandlerFailureError(canonicalToolCall, toolInputValidation),
      );
      await emitToolCallError(
        deps,
        canonicalToolCall.id,
        traceContext,
        turnId,
        result.error,
        undefined,
        pluginId,
      );
      // Tool-specific validation returns as an ordinary failure result and does not go through the handler execution's try/catch failure wrap-up.
      // Emit ToolCallError first to update the tool row, then explicitly mark the telemetry as failed, so it is not recorded as abandoned.
      telemetry?.finishFailed("validation", "parse", result.error);
      return result;
    }

    // Normalization: swap the arguments the model emitted for "the execution fact that is about to happen". The position is deliberately **before** the hooks - from then on
    // hooks, permission rules, the confirmation window payload, prepareApproval and the handler all read the same input, so
    // "policy sees the real script", "visible across versions" and "confirmation and execution are byte-identical" are all achieved at once.
    if (entry.resolveInput) {
      const resolution = await entry.resolveInput(
        executionInput,
        buildToolInputResolutionContext(deps),
      );
      if (isToolHandlerFailure(resolution)) {
        // The same lifecycle exit as validateInput: something that cannot be parsed is something the model should take back and fix immediately,
        // and should not first pop up a confirmation window that is bound to fail.
        const result = createErrorResult(
          canonicalToolCall,
          createToolHandlerFailureError(canonicalToolCall, resolution),
        );
        await emitToolCallError(
          deps,
          canonicalToolCall.id,
          traceContext,
          turnId,
          result.error,
          undefined,
          pluginId,
        );
        telemetry?.finishFailed("validation", "parse", result.error);
        return result;
      }
      executionInput = resolution.input;
    }

    const preToolHookResult = await runPreToolUseHooks(
      deps,
      canonicalToolCall,
      executionInput,
      entry,
      mode,
      traceContext,
      options?.signal,
    );
    // Format on demand at each exit: the success path must filter credentials before formatting (see below); an oversized context is written to disk, and computing it early would write the file once more.
    const formatPreToolHookContexts = () =>
      formatToolHookAdditionalContexts(
        deps,
        HookEventName.PreToolUse,
        canonicalToolCall,
        preToolHookResult.additionalContexts,
        traceContext,
      );
    // The Pre context already filtered and formatted on the success path; when an error is thrown afterwards, the catch reuses it.
    let formattedSafePreContexts: string[] | undefined;
    if (preToolHookResult.permissionBehavior === "deny" || preToolHookResult.preventContinuation) {
      const result = withHookAdditionalContexts(
        withPlanExitDeniedTurnStop(
          createPermissionErrorResult(
            canonicalToolCall,
            preToolHookResult.hookPermissionDecisionReason ??
              preToolHookResult.stopReason ??
              `Hook PreToolUse:${canonicalToolCall.name} denied this tool`,
            {
              decision: "deny",
              mode,
              reason:
                preToolHookResult.hookPermissionDecisionReason ?? preToolHookResult.stopReason,
              source: "hook.PreToolUse",
            },
          ),
          {
            mode,
            planEnabled: deps.sessionModePort?.isPlanEnabled?.(),
            toolName: canonicalToolCall.name,
          },
        ),
        await formatPreToolHookContexts(),
      );
      telemetry?.setPermissionDecision("denied");
      telemetry?.finishDenied("policy_denied");
      return result;
    }
    if (preToolHookResult.updatedInput !== undefined) {
      executionInput = normalizeToolExecutionInput({
        entry,
        input: preToolHookResult.updatedInput,
        logger: deps.logger,
        source: "hook",
      });
      const hookInputValidation = validateHookUpdatedInput(executionInput, entry);
      if (hookInputValidation) {
        // When validation of the hook-modified input fails it returns directly before the handler, and the old branch did not carry the
        // PreToolUse context, so the model saw only the schema error and not the diagnostic context
        // the hook had already produced; this was inconsistent with the early-failure contract of deny and permission-deny.
        const result = withHookAdditionalContexts(
          createErrorResult(canonicalToolCall, hookInputValidation),
          await formatPreToolHookContexts(),
        );
        telemetry?.finishFailed("validation", "parse", result.error);
        return result;
      }
    }

    // The shell is already fixed by the session owner; matching and execution reuse the same selection, and no snapshot is built for a hot switch that does not exist.
    const bashShellSelection = deps.getBashShellSelection?.() ?? deps.bashShellSelection;
    const guardedWorkingDirectory = mode === "guarded" ? deps.getWorkingDirectory() : undefined;
    if (mode === "guarded") executionInput = snapshotPermissionInput(executionInput);
    const permissionResult = await resolveToolPermission(
      deps,
      canonicalToolCall,
      entry,
      executionInput,
      preToolHookResult,
      mode,
      traceContext,
      options?.signal,
      telemetry,
      {
        mode,
        bashShellSelection,
        ...(guardedWorkingDirectory === undefined
          ? {}
          : { workingDirectory: guardedWorkingDirectory }),
      },
    );
    if (!permissionResult.allowed) {
      const result = withHookAdditionalContexts(
        withWorkflowRefineDeniedFollowUp(
          withPlanExitDeniedTurnStop(permissionResult.result, {
            mode,
            planEnabled: deps.sessionModePort?.isPlanEnabled?.(),
            toolName: canonicalToolCall.name,
          }),
          { toolName: canonicalToolCall.name },
        ),
        await formatPreToolHookContexts(),
      );
      if (result.error?.type === CoreErrorType.PermissionDenied) {
        telemetry?.finishDenied("user_denied");
      } else {
        telemetry?.finishFailed(
          "permission",
          errorCategoryForToolError(result.error?.type),
          result.error,
        );
      }
      return result;
    }
    executionInput = permissionResult.executionInput;
    const permissionWaitMs = permissionResult.permissionWaitMs;
    const inputAdjustments = permissionResult.inputAdjustments;

    const startTime = Date.now();
    // Resolve the side-effect flag once from the **execution arguments** (Bash's read-only command judgment is settled here) and emit it with ToolCallStarted:
    // the event precedes the handler, so subscribers (the dynamic-workflow driver's import-cache shutdown) know before the first byte hits disk.
    await emitToolCallStarted(
      deps,
      canonicalToolCall,
      traceContext,
      turnId,
      startTime,
      createMcpToolDisplay(entry.metadata.mcpPresentation),
      resolveToolCallCapabilityFlags(deps, entry, executionInput),
    );

    deps.logger?.info("Tool call started", {
      ...traceContextToLogContext(traceContext),
      event: "tool.call.started",
      module: "core.tool.executor",
      status: "started",
      toolCallId: canonicalToolCall.id,
      toolName: canonicalToolCall.name,
    });

    const timeoutMs = resolveTimeoutMs(entry, executionInput, deps.defaultTimeoutMs, {
      model,
    });
    const executionAbortController = new AbortController();
    const unlinkParentAbort = linkAbortSignal(options?.signal, executionAbortController);
    // Pausable deadline: the timer pauses while a model request inside this call queues before the admission gate. The two ends of the queueing
    // arrive as ModelNetworkStatus session events carrying this toolCallId, so intercepting at the event exit is enough, and the handler is unaware.
    const deadline = new ToolDeadline(timeoutMs);
    const emitEvent =
      deps.emitEvent === undefined
        ? undefined
        : async (event: SessionEvent): Promise<void> => {
            observeToolAdmissionClock(event, canonicalToolCall.id, deadline);
            await deps.emitEvent(event);
          };
    let readFileStateMetadata: ToolExecutionResult["readFileStateMetadata"];
    let subagent: ToolExecutionResult["subagent"];
    let skillTelemetryMetadata: SkillTelemetryMetadata | undefined;
    let failureStage: "handler" | "serialize" | "post_hook" = "handler";

    try {
      const model = options?.model ?? deps.model;
      const embeddedSearchDecision = resolveEmbeddedSearchBranchCapability({
        bashAvailable: deps.registry.has("Bash"),
      });
      // The tool only gets register; the takeover point with decide stays in the executor and is handed to executeWithTimeout.
      const inputPreemption = createInputPreemptionSlot();
      const context: ToolExecutionContext = {
        toolCallId: canonicalToolCall.id,
        toolSearch: options?.toolSearch,
        telemetry,
        logger: deps.logger,
        automationTurn: options?.automationTurn,
        automationId: options?.automationId,
        offPeakTurn: options?.offPeakTurn,
        traceContext,
        traceId,
        spanId: traceContext.spanId,
        parentSpanId: traceContext.parentSpanId,
        abortSignal: executionAbortController.signal,
        inputPreemption,
        backgroundTaskControlPort: deps.backgroundTaskControlPort,
        emitEvent,
        executionPort: deps.executionPort,
        browserControlPort: deps.browserControlPort,
        browserDocumentationRoot: deps.browserDocumentationRoot,
        fileSystemPort: deps.fileSystemPort,
        httpClientPort: deps.httpClientPort,
        imageProcessorPort: deps.imageProcessorPort,
        pdfDocumentPort: deps.pdfDocumentPort,
        // A model request inside a tool sends status events into the session by default: both the deadline pause and the driver phase depend on this stream.
        model: withDefaultToolModelStatusSink(
          model,
          createToolModelStatusSink({ emitEvent, sessionId: deps.sessionId, turnId, traceId }),
        ),
        subagentModelOverride: options?.subagentModelOverride,
        embeddedSearch: {
          ...(deps.embeddedSearchBackend ? { backend: deps.embeddedSearchBackend } : {}),
          enabled: embeddedSearchDecision?.useEmbeddedSearchBranch ?? false,
          ...(deps.nativeSearchEnhancementsEnabled === false ? { findAndGrepEnabled: false } : {}),
        },
        skillPort: deps.skillPort,
        subagentPort: deps.subagentPort,
        coordinatorResponsePort: deps.coordinatorResponsePort,
        workflowSubmitPort: deps.workflowSubmitPort,
        workflowEscalatePort: deps.workflowEscalatePort,
        webSearchBudget: deps.webSearchBudget,
        artifactStore: deps.artifactStore,
        sessionControl: deps.sessionControl,
        automationPort: deps.automationPort,
        offPeakPort: deps.offPeakPort,
        pluginDiscoveryPort: options?.pluginDiscoveryUi ? deps.pluginDiscoveryPort : undefined,
        topicResourcePort: deps.topicResourcePort,
        sessionStore: deps.sessionStore,
        sessionModePort: deps.sessionModePort,
        workflowPort: deps.workflowPort,
        dynamicWorkflowRunPort: deps.dynamicWorkflowRunPort,
        dynamicWorkflowSnippetPort: deps.dynamicWorkflowSnippetPort,
        modelCatalogPort: deps.modelCatalogPort,
        mcpServerWaitPort: deps.mcpServerWaitPort,
        runtimeTaskRegistry: deps.runtimeTaskRegistry,
        readFileState: deps.readFileState,
        recordReadFileStateMetadata: (metadata) => {
          // Fix reason: parts are written to disk in declaration order before the tool starts and updated in place on completion; the order tool results return is also not the
          // order they were written (after the handler writes there are still async steps such as serialization, hooks and result events). A cold restore replays the
          // snapshot in either of these orders, and parallel tools pick the wrong view. Call this synchronously after the tool writes live state: the number taken now is the live write order.
          readFileStateMetadata = {
            ...metadata,
            snapshotIndex: deps.nextReadFileStateSnapshotIndex(),
          };
        },
        recordSkillTelemetryMetadata: (metadata) => {
          skillTelemetryMetadata = metadata;
        },
        getDynamicWorkflowToolSurfaceDeferral: deps.getDynamicWorkflowToolSurfaceDeferral,
        recordSubagent: (facts) => {
          subagent = facts;
        },
        bashShellSelection,
        setWorkingDirectory: deps.setWorkingDirectory,
        workingDirectory: guardedWorkingDirectory ?? deps.getWorkingDirectory(),
        workspaceRoot: deps.getWorkspaceRoot(),
        workspaceIdentity: deps.workspaceIdentity,
        workspaceKey: deps.workspaceKey,
        remoteSessionId: deps.remoteSessionId,
        clientMode: deps.clientMode,
        deliveryKind: deps.deliveryKind,
        memoryRoot: deps.getMemoryRoot?.(),
        runtimeScope: deps.runtimeScope,
        syncSubagent: deps.syncSubagent,
        providerVisibleToolNames: deps.registry
          .list()
          .filter((name) => deps.registry.getMetadata(name)?.providerVisible !== false),
        sessionId: deps.sessionId,
        turnId,
        ...(inputAdjustments === undefined ? {} : { inputAdjustments }),
      };

      const output = await executeWithTimeout(
        entry.handler,
        executionInput,
        context,
        deadline,
        executionAbortController,
        entry,
        inputPreemption,
      );
      const durationMs = Date.now() - startTime;
      if (isToolHandlerFailure(output)) {
        // The handler expresses an expected business failure through its return value; here it is only converted into the existing exception control flow,
        // continuing to reuse the original failure hook, events and logs, without introducing a second execution lifecycle.
        throw createToolHandlerFailureError(canonicalToolCall, output);
      }
      validateOutput(output, entry);
      // node_repl carries both Browser Use and CUA, so the whole server cannot be marked official at registration.
      // Only when a CUA SDK result carries producer integrity metadata is atomic-frame protection temporarily turned on for this serialization;
      // otherwise the generic resultBudget would truncate/reorder image_ref, or a non-authority path would strip the reference.
      const modelOutputEntry = resolveModelOutputEntry(entry, output);
      failureStage = "serialize";
      let serialization = await serializeOutput(
        deps,
        output,
        modelOutputEntry,
        traceContext,
        canonicalToolCall.id,
        executionAbortController.signal,
      );
      failureStage = "post_hook";
      // Fix reason: hooks used to pick the event by "whether it threw"; a non-zero Bash exit or an MCP isError does not throw, the model received
      // is_error: true, yet the hook ran PostToolUse. It now uses the same judgment as is_error (hooks.md "definition of failure"):
      // an error result runs only PostToolUseFailure, and error is the tool_result body the model sees.
      // The hook uses the signal passed in by the turn: after an immediate send it is already aborted, so the hook is recorded as cancelled at once
      // (HookRunFailed, outcome cancelled), and the tool result is unchanged; an immediate send does not wait for the hook to finish.
      const outputIsError = isToolOutputError(canonicalToolCall.name, output);
      const postToolHookEventName = outputIsError
        ? HookEventName.PostToolUseFailure
        : HookEventName.PostToolUse;
      const postToolHookResult = outputIsError
        ? await runPostToolUseFailureHooks(
            deps,
            canonicalToolCall,
            executionInput,
            createCoreError(
              CoreErrorType.ToolExecutionFailed,
              modelMessageContentToText(serialization.modelContent ?? serialization.content),
            ),
            traceContext,
            options?.signal,
          )
        : await runPostToolUseHooks(
            deps,
            canonicalToolCall,
            executionInput,
            output,
            serialization.artifactPath,
            traceContext,
            options?.signal,
          );
      // Fix reason: hook text used to be concatenated into the tool result and consume its budget; now the tool result holds only the tool's original text,
      // and the hook text is written by settlement as an attachment after this batch of results.
      // The image_ref credentials of official CUA frames must not enter the model context through hook text: drop such contexts and account for them as truncation.
      const isCredentialSafe = (context: string) =>
        modelOutputEntry.modelContentProtection !== OFFICIAL_CUA_FRAME_MODEL_CONTENT_PROTECTION ||
        !containsOfficialCuaImageRefCredentialText(context);
      const safePreContexts = preToolHookResult.additionalContexts.filter(isCredentialSafe);
      const safePostContexts = postToolHookResult.additionalContexts.filter(isCredentialSafe);
      if (
        safePreContexts.length < preToolHookResult.additionalContexts.length ||
        safePostContexts.length < postToolHookResult.additionalContexts.length
      ) {
        serialization = { ...serialization, truncated: true };
      }
      formattedSafePreContexts = await formatToolHookAdditionalContexts(
        deps,
        HookEventName.PreToolUse,
        canonicalToolCall,
        safePreContexts,
        traceContext,
      );
      const hookAdditionalContexts = [
        ...formattedSafePreContexts,
        ...(await formatToolHookAdditionalContexts(
          deps,
          postToolHookEventName,
          canonicalToolCall,
          safePostContexts,
          traceContext,
        )),
      ];
      const display = createToolResultDisplay(canonicalToolCall.name, output, {
        mcp: entry.metadata.mcpPresentation,
        officialCua: entry.modelContentProtection === OFFICIAL_CUA_FRAME_MODEL_CONTENT_PROTECTION,
      });
      const perf = mergeToolExecutionTelemetry(readToolExecutionTelemetry(output), {
        permissionWaitMs,
        // totalMs is the tool lifecycle as the user perceives it: registry lookup, validation, hooks, permission wait,
        // handler, serialization and PostToolUse. durationMs continues to mean only the handler's main execution segment.
        totalMs: Date.now() - totalStartedAt,
      });

      const finalModelContent = serialization.modelContent ?? serialization.content;
      const modelContentProtection = modelOutputEntry.modelContentProtection
        ? attestOfficialCuaFrameContent(finalModelContent, modelOutputEntry.modelContentProtection)
        : undefined;
      if (
        modelOutputEntry.modelContentProtection &&
        Array.isArray(finalModelContent) &&
        finalModelContent.some((block) => block.type === "image") &&
        !modelContentProtection
      ) {
        throw createCoreError(
          CoreErrorType.ToolExecutionFailed,
          "Official CUA frame failed final model-content attestation",
          { recoverable: true },
        );
      }

      const result: ToolExecutionResult = withTerminalToolTurnStop(
        {
          toolCallId: canonicalToolCall.id,
          toolName: canonicalToolCall.name,
          success: true,
          output,
          display,
          modelContent: finalModelContent,
          ...(hookAdditionalContexts.length > 0 ? { hookAdditionalContexts } : {}),
          ...(readFileStateMetadata ? { readFileStateMetadata } : {}),
          ...(subagent ? { subagent } : {}),
          performance: perf,
          serialization,
          durationMs,
          startedAt: new Date(startTime),
          completedAt: new Date(),
        },
        { entry },
      );

      await emitToolCallResult(
        deps,
        canonicalToolCall,
        traceContext,
        turnId,
        serialization,
        durationMs,
        display,
        perf,
        skillTelemetryMetadata,
        pluginId,
      );

      await backgroundTasks.trackBackgroundTask(canonicalToolCall, output, traceContext, turnId);

      deps.logger?.info("Tool call completed", {
        ...traceContextToLogContext(traceContext),
        durationMs,
        event: "tool.call.completed",
        module: "core.tool.executor",
        status: "completed",
        toolCallId: canonicalToolCall.id,
        toolName: canonicalToolCall.name,
      });

      telemetry?.setOutputBytes(serialization.returnedBytes);
      telemetry?.setOutputTruncated(serialization.truncated);
      telemetry?.finishCompleted();
      return result;
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const failureHookResult = await runPostToolUseFailureHooks(
        deps,
        canonicalToolCall,
        executionInput,
        error,
        traceContext,
        options?.signal,
      );
      // Fix reason: hook text used to be concatenated onto the UI summary as the base of the failure result, so the model saw a different
      // error with a hook than without one. Now the tool result holds only the original text of createErrorResult, and hook text becomes a separate attachment.
      // Spec 0.15: a timeout and an in-flight cancellation interrupt the handler after "the request may already have been accepted", and the receipt cannot come back;
      // let the tool append the reconciliation identity to the same error, otherwise the model can only start a new request and repeat the execution.
      const failure = annotateUnsettledCall(
        error instanceof Error ? error : new Error(String(error)),
        entry ?? {},
        executionInput,
        canonicalToolCall.id,
      );
      // Fix reason: when a synchronous subagent failed, the parent model received only the provider's original text and could not get the agentId needed to resume.
      // Text the tool adds is appended only after the model-visible original; the UI summary, error events and logs are all unchanged.
      const errorResult = createErrorResult(canonicalToolCall, failure, durationMs, {
        modelNote: entry?.formatErrorModelContent?.(error),
      });
      let result = withHookAdditionalContexts(errorResult, [
        // Fix reason: when an error is thrown after the success-path formatting (for example an official CUA frame validation failure, or a failure writing the result event),
        // reformatting would use the unfiltered context, send the filtered credentials into the attachment, and write an oversized context to disk once more.
        ...(formattedSafePreContexts ?? (await formatPreToolHookContexts())),
        ...(await formatToolHookAdditionalContexts(
          deps,
          HookEventName.PostToolUseFailure,
          canonicalToolCall,
          failureHookResult.additionalContexts,
          traceContext,
        )),
      ]);
      result = withAutomationCreateLimitTurnStop(result, {
        error,
        toolName: canonicalToolCall.name,
      });
      // Fix reason: when a synchronous subagent failed after the child session was ready, the parent transcript had no structured identity,
      // and a cold load could only look for the agentId line in the model-visible text; the failure result now carries the identity too, and settlement writes it into the tool part.
      if (subagent) result = { ...result, subagent };

      // After a Skill has been resolved successfully, serialize/post_hook can still fail; the error event must also keep
      // the resolved metadata, otherwise the failed Skill agent_step cannot be attributed to a specific skill.
      await emitToolCallError(
        deps,
        canonicalToolCall.id,
        traceContext,
        turnId,
        result.error,
        skillTelemetryMetadata,
        pluginId,
      );

      deps.logger?.error(
        "Tool call failed",
        error instanceof Error ? error : new Error(String(error)),
        {
          ...traceContextToLogContext(traceContext),
          durationMs,
          event: "tool.call.failed",
          module: "core.tool.executor",
          status: "failed",
          toolCallId: canonicalToolCall.id,
          toolName: canonicalToolCall.name,
        },
      );

      if (options?.signal?.aborted || result.error?.type === CoreErrorType.ToolCancelled) {
        telemetry?.finishCancelled("abort_signal");
      } else {
        telemetry?.finishFailed(
          failureStage,
          errorCategoryForToolError(result.error?.type),
          // The original exception goes only to Telemetry for controlled redaction; result.error is the error rewrapped for the business protocol,
          // and must not overwrite the source message/type/code in the Trace used to locate the root cause.
          error,
        );
      }
      return result;
    } finally {
      unlinkParentAbort();
    }
  } finally {
    lifetime?.release();
  }
}

function resolveModelOutputEntry(entry: ToolEntry, output: unknown): ToolEntry {
  const isSharedNodeRepl =
    entry.metadata.name === "mcp__node_repl__js" ||
    entry.metadata.mcpPresentation?.serverName === "node_repl";
  if (
    entry.modelContentProtection === OFFICIAL_CUA_FRAME_MODEL_CONTENT_PROTECTION ||
    !isSharedNodeRepl ||
    !hasOfficialCuaFrameAuthority(output)
  ) {
    return entry;
  }
  return {
    ...entry,
    modelContentProtection: OFFICIAL_CUA_FRAME_MODEL_CONTENT_PROTECTION,
    resultBudget: {
      ...entry.resultBudget,
      maxInlineBytes: Math.max(entry.resultBudget.maxInlineBytes, 256 * 1024),
      maxModelBytes: Math.max(entry.resultBudget.maxModelBytes, 256 * 1024),
      strategy: "truncate",
      preview: { direction: "head" },
    },
  };
}

function errorCategoryForToolError(type: string | undefined): AgentTelemetryErrorCategory {
  switch (type) {
    case CoreErrorType.ConfigurationError:
    case CoreErrorType.ToolNotFound:
      return "configuration";
    case CoreErrorType.PermissionDenied:
    case CoreErrorType.PermissionEscalation:
    case CoreErrorType.PermissionTimeout:
      return "permission";
    case CoreErrorType.InvalidInput:
      return "parse";
    case CoreErrorType.ToolCancelled:
      return "cancelled";
    case CoreErrorType.ToolTimeout:
      return "timeout";
    default:
      return "internal";
  }
}

/**
 * Success, failure and early-return failure (PreToolUse deny, validation failure after a hook rewrite, permission denial) all carry the hook context.
 * PreToolUse deny and permission denial return early before the handler, and the old logic carried the context only on the handler's success/exception paths,
 * so even though the hook returned additionalContext, the model could not see it.
 */
function withHookAdditionalContexts(
  result: ToolExecutionResult,
  hookAdditionalContexts: readonly string[],
): ToolExecutionResult {
  if (hookAdditionalContexts.length === 0) return result;
  return { ...result, hookAdditionalContexts: [...hookAdditionalContexts] };
}
