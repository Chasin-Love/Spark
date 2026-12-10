// ============================================================
// Bash Tool Handler
// ============================================================

import { matchDangerousCommand } from "./guarded/command.js";
import { analyzeCmdCommand } from "./guarded/cmd.js";
import { analyzeBashCommand, directAdbWord } from "./bash-command-parser.js";
import {
  BashInputSchema,
  BashInputJsonSchema,
  BashOutputJsonSchema,
  BashOutputSchema,
  CoreErrorType,
  SessionEventType,
  createCoreError,
  traceContextToLogContext,
  type BashInput,
  type BashOutput,
  type BackgroundExecutionStartResult,
  type CommandCategory,
  type CommandExecutionSpanWriter,
  type CommandShellKind,
  type ExecutionEvent,
  type ExecutionResult,
  type ExecutionRequest,
  type ExecutionRunOptions,
  type ExecutionShellSelection,
  type TraceContext,
} from "@spark/contracts";
import {
  shouldInjectEmbeddedSearchBashPrelude,
  supportsEmbeddedSearchShellSelection,
} from "../../embedded-search/shell.js";
import type {
  ToolEntry,
  ToolExecutionContext,
  ToolHandler,
  ToolRuntimePermissionCapability,
  ToolRuntimePermissionCapabilityContext,
} from "../types.js";
import { resolveToolWorkingDirectory } from "../path-policy.js";
import { decideBashCwdPolicy } from "./bash-cwd-policy.js";
import { analysisContainsDirectoryChange } from "./bash-git-runtime-safety.js";
export {
  getBashActivityDescription,
  getBashAutoClassifierInput,
  getBashDescription,
  getBashToolUseSummary,
  getBashUserFacingName,
} from "./bash-metadata.js";
import { readStringProperty } from "./bash-metadata.js";
import {
  formatBashModelContent,
  formatPersistedBashModelContent,
  isBashModelContentBounded,
} from "./bash-model-content.js";

/** The grammar the guarded matcher uses before the session shell selection initializes; consistent with the readonly judgment's assumption.*/
const GUARDED_DEFAULT_DIALECT: ExecutionShellSelection["dialect"] = "posix";
import { createBashProviderDescription } from "./bash-prompt.js";
import {
  createBashBackgroundPerformanceTelemetry,
  createEmptyBashPerformanceTelemetry,
  toBashOutput,
  type BashProgressTiming,
} from "./bash-output.js";
import {
  attachToolExecutionTelemetry,
  classifyCommand,
  classifySafeCommandIdentity,
} from "./tool-perf.js";
import { applyBashReadFileStateEffects } from "./bash-read-file-state.js";
import {
  prepareBashPermissionMatcherForCommand,
  isBashReadOnlyCommand,
  isRuntimeReadOnlyBashCommand,
  validateBashForegroundSleep,
  type BashPermissionMatcher,
} from "./bash-semantics.js";
import { isBashAutoBackgroundEligible } from "./bash-background-policy.js";
import { supportsBashBackgroundLifecycle } from "./bash-background-lifecycle.js";
import { resolveBashPermissionRulePolicy } from "./bash-command-permission-policy.js";
import { isCmdShellReadOnlyCommand } from "./bash-cmd-readonly-policy.js";
import {
  DEFAULT_BASH_TIMEOUT_POLICY,
  resolveBashTimeoutMs,
  type BashTimeoutPolicy,
} from "../bash-timeout-policy.js";

const MAX_INLINE_OUTPUT_BYTES = 30_000;
const MAX_RUNTIME_PERSISTED_OUTPUT_BYTES = 5 * 1024 * 1024 * 1024;
const BASH_PROVIDER_DESCRIPTION = createBashProviderDescription({
  defaultTimeoutMs: DEFAULT_BASH_TIMEOUT_POLICY.defaultTimeoutMs,
  maxTimeoutMs: DEFAULT_BASH_TIMEOUT_POLICY.maxTimeoutMs,
});

export function getBashPrompt(
  timeoutPolicy: BashTimeoutPolicy = DEFAULT_BASH_TIMEOUT_POLICY,
): string {
  return createBashProviderDescription({
    defaultTimeoutMs: timeoutPolicy.defaultTimeoutMs,
    maxTimeoutMs: timeoutPolicy.maxTimeoutMs,
  });
}

export function isBashInputReadOnly(input: unknown): boolean {
  const command = readStringProperty(input, "command");
  return command ? isBashReadOnlyCommand(command) : false;
}

export function isBashInputConcurrencySafe(input: unknown): boolean {
  return isBashInputReadOnly(input);
}

export function checkBashInputPermissions(input: unknown): { behavior: "allow" } | undefined {
  return resolveBashPermissionCapability(input) ? { behavior: "allow" } : undefined;
}

export function prepareBashPermissionMatcher(input: unknown): BashPermissionMatcher | undefined {
  const command = readStringProperty(input, "command");
  return command === undefined ? undefined : prepareBashPermissionMatcherForCommand(command);
}

export function resolveBashPermissionCapability(
  input: unknown,
  context?: ToolRuntimePermissionCapabilityContext,
): ToolRuntimePermissionCapability | undefined {
  const command = readStringProperty(input, "command");
  if (command && context?.mode === "guarded") {
    // A missing selection is an infrastructure state, not a syntax boundary; like isRuntimeReadOnlyBashCommand below, it matches by POSIX
    // grammar, so guarded does not silently fall back to YOLO before selection initializes. An explicit legacy-shell is still unsupported.
    const match = matchDangerousCommand(
      command,
      context.bashShellSelection?.dialect ?? GUARDED_DEFAULT_DIALECT,
    );
    if (match.status === "matched") return { userApprovalRule: match.ruleId };
  }
  // Bash treats the CMD command after # as a comment; a heterogeneous shell cannot be proven fully read-only by a Bash AST.
  // When actually executed via cmd.exe, the conservative judgment switches to CMD syntax; the rest (e.g. POSIX's legacy-shell) still get no read-only.
  const dialect = context?.bashShellSelection?.dialect;
  if (dialect === "cmd" || dialect === "legacy-shell") {
    if (!command || !isCmdShellReadOnlyCommand(command, context)) return undefined;
  } else if (!command || !isRuntimeReadOnlyBashCommand(command, context)) return undefined;
  return {
    destructive: false,
    needsApproval: false,
    readOnly: true,
    riskLevel: "low" as const,
    sideEffectScope: "none" as const,
    permission: {
      needsApproval: false,
      riskLevel: "low" as const,
      sideEffectScope: "none" as const,
    },
  };
}

export const bashHandler: ToolHandler = (input, context) =>
  executeBashHandler(input, context, DEFAULT_BASH_TIMEOUT_POLICY);

function createBashHandler(timeoutPolicy: BashTimeoutPolicy): ToolHandler {
  return (input, context) => executeBashHandler(input, context, timeoutPolicy);
}

async function executeBashHandler(
  input: unknown,
  context: ToolExecutionContext,
  timeoutPolicy: BashTimeoutPolicy,
): Promise<BashOutput> {
  const parsed = BashInputSchema.parse(input) as BashInput;
  const executionPort = context.executionPort;

  if (!executionPort) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "ExecutionPort is not configured for Bash tool",
      {
        context: {
          toolCallId: context.toolCallId,
          toolName: "Bash",
        },
        recoverable: false,
      },
    );
  }

  if (parsed.command.trim().length === 0) {
    const commandTelemetry = startBashCommandTelemetry(parsed, context);
    commandTelemetry?.finishCompleted();
    return emptyBashOutput(parsed);
  }

  const request = createExecutionRequest(parsed, context, timeoutPolicy);
  if (request.command.mode === "shell") {
    request.command.command = await prepareAdbCommand(parsed.command, context, request.cwd!);
  }
  const progressTiming: BashProgressTiming = {};
  const commandTelemetry = startBashCommandTelemetry(parsed, context);
  const processLog: BashProcessLogState = {
    runInBackground: parsed.run_in_background === true,
    startedLogged: false,
  };
  const runOptions = createExecutionRunOptions(
    context,
    progressTiming,
    commandTelemetry,
    processLog,
  );
  // Idle-time background attribution is kept by the Runtime lifecycle; Bash reuses the ordinary explicit/timeout background paths.
  const eligibleForAutoBackground = isBashAutoBackgroundEligible(parsed);
  const backgroundLifecyclePort = supportsBashBackgroundLifecycle(executionPort)
    ? executionPort
    : undefined;

  if (parsed.run_in_background && !backgroundLifecyclePort) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "ExecutionPort does not support the Bash background lifecycle",
      {
        context: {
          toolCallId: context.toolCallId,
          toolName: "Bash",
        },
        recoverable: false,
      },
    );
  }

  const runCommand = async () =>
    parsed.run_in_background && backgroundLifecyclePort
      ? backgroundLifecyclePort.runBashWithBackgroundLifecycle(
          request,
          { mode: "explicit" },
          runOptions,
        )
      : eligibleForAutoBackground && backgroundLifecyclePort
        ? backgroundLifecyclePort.runBashWithBackgroundLifecycle(
            request,
            { mode: "auto_on_timeout" },
            runOptions,
          )
        : {
            kind: "foreground" as const,
            result: await executionPort.run(request, runOptions),
          };
  const runResult = commandTelemetry
    ? await commandTelemetry.run(async () => {
        const observed = await runCommand();
        if (observed.kind === "backgrounded") {
          commandTelemetry.finishBackgrounded();
        } else {
          finishBashCommandTelemetry(commandTelemetry, observed.result);
        }
        return observed;
      })
    : await runCommand();

  if (runResult.kind === "backgrounded") {
    // In explicit mode the adapter commits backgrounding at the started event, and later events (including this started) are no longer forwarded;
    // the start log is backfilled here with task.pid. auto_on_timeout already received started in the foreground phase and does not write again.
    logBashProcessStarted(context, processLog, runResult.task.pid);
    // auto_on_timeout turns background only when the timeout timer fires, so what is recorded here is exactly the timeout that triggered it.
    const timedOutAfterMs =
      !parsed.run_in_background && eligibleForAutoBackground ? request.timeoutMs : undefined;
    return toBackgroundedBashOutput(runResult.task, parsed, context, {
      timedOutAfterMs,
      sessionCwd: request.cwd,
    });
  }

  const result = runResult.result;
  logBashProcessExited(context, result);
  const cwdDecision = decideBashCwdPolicy({
    status: result.status,
    exitCode: result.exitCode,
    resolvedCwd: result.resolvedCwd,
    workspaceRoot: context.workspaceRoot,
    runtimeScope: context.runtimeScope,
  });
  if (cwdDecision.nextWorkingDirectory) {
    // The main thread's Bash keeps the in-project cwd after success;
    // leaving the project boundary resets to the original workspace, with the reset copy placed in Bash stderr.
    await context.setWorkingDirectory?.(cwdDecision.nextWorkingDirectory);
  }
  const output = await toBashOutput(result, parsed, context, {
    progressTiming,
    stderrSuffix: cwdDecision.stderrSuffix,
    timeoutMs: request.timeoutMs,
  });
  await applyBashReadFileStateEffects({
    command: parsed.command,
    context,
    output,
    result,
  });
  return output;
}

function emptyBashOutput(input: BashInput): BashOutput {
  return attachToolExecutionTelemetry(
    {
      stdout: "",
      stderr: "",
      interrupted: false,
      isImage: false,
      noOutputExpected: false,
      status: "completed",
      dangerouslyDisableSandbox: input.dangerouslyDisableSandbox,
    },
    createEmptyBashPerformanceTelemetry(input),
  );
}

function toBackgroundedBashOutput(
  task: BackgroundExecutionStartResult,
  input: BashInput,
  context: ToolExecutionContext,
  { timedOutAfterMs, sessionCwd }: { timedOutAfterMs?: number; sessionCwd?: string },
): BashOutput {
  // The session cwd is not written back when a background command ends; a directory-changing command records this execution's cwd, and the model copy states it does not change.
  const changesDirectory =
    sessionCwd !== undefined &&
    analysisContainsDirectoryChange(analyzeBashCommand(input.command).commands);
  return attachToolExecutionTelemetry(
    {
      stdout: "",
      stderr: "",
      interrupted: false,
      status: "backgrounded",
      backgroundTaskId: task.taskId,
      ...(timedOutAfterMs !== undefined && timedOutAfterMs > 0 ? { timedOutAfterMs } : {}),
      ...(changesDirectory ? { backgroundSessionCwd: sessionCwd } : {}),
      ...(context.syncSubagent ? { backgroundInSyncSubagent: true } : {}),
      rawOutputPath: task.outputPath,
      persistedOutputPath: task.outputPath,
      stdoutPersistedOutputPath: task.stdoutPersistedOutputPath,
      stderrPersistedOutputPath: task.stderrPersistedOutputPath,
      dangerouslyDisableSandbox: input.dangerouslyDisableSandbox,
    },
    createBashBackgroundPerformanceTelemetry(input),
  );
}

function createExecutionRunOptions(
  context: ToolExecutionContext,
  progressTiming?: BashProgressTiming,
  telemetry?: CommandExecutionSpanWriter,
  processLog?: BashProcessLogState,
): ExecutionRunOptions {
  return {
    signal: context.abortSignal,
    onEvent: async (event) => {
      if (event.type === "started") {
        if (processLog) logBashProcessStarted(context, processLog, event.pid);
        return;
      }
      if (event.type !== "progress") return;
      if (
        progressTiming &&
        progressTiming.firstOutputMs === undefined &&
        event.stdoutBytes + event.stderrBytes > 0
      ) {
        progressTiming.firstOutputMs = Math.max(0, Math.round(event.elapsedMs));
        telemetry?.markFirstOutput();
      }
      await emitProgressEvent(event, context);
    },
  };
}

// The system side (task manager, Windows resource-exhaustion events) recognizes only pids; pid and toolCallId must both land in the info log
// to tie a memory-holding process back to the concrete tool call. On Windows this is the bash.exe / cmd.exe shell's pid,
// the command itself being its descendant. A background command's end log is written by background task tracking.
interface BashProcessLogState {
  runInBackground: boolean;
  /** One shared entry for the started event and the turn-background backfill, guaranteeing one start log per call.*/
  startedLogged: boolean;
}

function logBashProcessStarted(
  context: ToolExecutionContext,
  state: BashProcessLogState,
  pid: number | undefined,
): void {
  if (state.startedLogged) return;
  state.startedLogged = true;
  context.logger?.info("Bash process started", {
    ...(context.traceContext ? traceContextToLogContext(context.traceContext) : {}),
    event: "tool.bash.process.started",
    module: "core.tool.bash",
    pid,
    runInBackground: state.runInBackground,
    toolCallId: context.toolCallId,
  });
}

function logBashProcessExited(context: ToolExecutionContext, result: ExecutionResult): void {
  context.logger?.info("Bash process exited", {
    ...(context.traceContext ? traceContextToLogContext(context.traceContext) : {}),
    cancelled: result.cancelled,
    durationMs: result.durationMs,
    event: "tool.bash.process.exited",
    exitCode: result.exitCode,
    module: "core.tool.bash",
    pid: result.pid,
    signal: result.signal,
    executionStatus: result.status,
    timedOut: result.timedOut,
    toolCallId: context.toolCallId,
  });
}

function startBashCommandTelemetry(
  input: BashInput,
  context: ToolExecutionContext,
): CommandExecutionSpanWriter | undefined {
  const identity = classifySafeCommandIdentity(input.command);
  return context.telemetry?.startCommand({
    category: commandCategory(input.command),
    commandCount: identity.count ?? 0,
    safeName: identity.name ?? "other",
    sandboxed: input.dangerouslyDisableSandbox !== true,
    shellKind: commandShellKind(context.bashShellSelection),
  });
}

function finishBashCommandTelemetry(
  telemetry: CommandExecutionSpanWriter | undefined,
  result: ExecutionResult,
): void {
  if (!telemetry) return;
  if (result.exitCode !== undefined) telemetry.setExitCode(result.exitCode);
  if (result.signal) telemetry.setSignal(result.signal);
  telemetry.setOutputBytes(result.stdout.bytes + result.stderr.bytes);
  telemetry.setTimedOut(result.timedOut);

  if (result.timedOut) {
    telemetry.markTerminationRequested("timeout");
    telemetry.finishFailed("timeout", "timeout", result.error);
  } else if (result.cancelled) {
    telemetry.markTerminationRequested("cancelled");
    telemetry.finishCancelled("abort_signal");
  } else if (result.status === "spawn_error") {
    telemetry.finishFailed("spawn", "configuration", result.error);
  } else if (result.status === "failed" && result.error) {
    // A non-zero exit code is a command fact (e.g. grep found no match), not equivalent to an execution-framework failure.
    // The command failure rate is polluted only when the Adapter explicitly provides a structured failure.
    telemetry.finishFailed("execute", "internal", result.error);
  } else {
    telemetry.finishCompleted();
  }
}

function commandCategory(command: string): CommandCategory {
  switch (classifyCommand(command)) {
    case "git":
      return "git";
    case "package":
      return "package_manager";
    case "build":
      return "build";
    case "test":
      return "test";
    case "network":
      return "network";
    default:
      return "shell";
  }
}

function commandShellKind(
  selection: ToolExecutionContext["bashShellSelection"],
): CommandShellKind | undefined {
  const displayName = selection?.display.name.toLowerCase();
  if (displayName?.includes("powershell")) return "powershell";
  if (displayName?.includes("zsh")) return "zsh";
  if (displayName?.includes("bash")) return "bash";
  if (selection?.dialect === "cmd") return "cmd";
  if (selection?.dialect === "posix") return "sh";
  return selection ? "other" : undefined;
}

async function emitProgressEvent(
  event: Extract<ExecutionEvent, { type: "progress" }>,
  context: ToolExecutionContext,
): Promise<void> {
  if (!context.emitEvent) return;

  await context.emitEvent({
    id: crypto.randomUUID() as any,
    sessionId: context.sessionId,
    turnId: context.turnId,
    type: SessionEventType.ToolCallProgress,
    timestamp: event.timestamp,
    traceId: context.traceId,
    sequenceNumber: 0,
    payload: {
      toolCallId: context.toolCallId,
      toolName: "Bash",
      elapsedMs: event.elapsedMs,
      pid: event.pid,
      stdoutBytes: event.stdoutBytes,
      stderrBytes: event.stderrBytes,
      outputBytes: event.stdoutBytes + event.stderrBytes,
      outputPreview: event.outputPreview,
      stdoutTail: event.stdoutTail,
      stderrTail: event.stderrTail,
    },
  });
}

function createBashSessionEnv(context: ToolExecutionContext): Record<string, string> {
  // The workspace root is the working directory at session creation; it does not follow `cd`.
  return {
    CLAUDE_CODE_SESSION_ID: context.sessionId,
    CLAUDE_PROJECT_DIR: context.workspaceRoot,
    CLAUDE_SESSION_ID: context.sessionId,
    SPARK_PROJECT_DIR: context.workspaceRoot,
    SPARK_SESSION_ID: context.sessionId,
  };
}

function createExecutionRequest(
  input: BashInput,
  context: ToolExecutionContext,
  timeoutPolicy: BashTimeoutPolicy,
): ExecutionRequest {
  const shellSelection = context.bashShellSelection;
  const bashPrelude =
    shouldInjectEmbeddedSearchBashPrelude() &&
    context.embeddedSearch?.enabled === true &&
    context.embeddedSearch.backend &&
    supportsEmbeddedSearchShellSelection(shellSelection)
      ? {
          kind: "embedded-search" as const,
          backend: context.embeddedSearch.backend,
          ...(context.embeddedSearch.findAndGrepEnabled === false
            ? { findAndGrepEnabled: false }
            : {}),
        }
      : undefined;
  return {
    command: {
      mode: "shell",
      command: input.command,
      shellProfile: "posix-bash",
      ...(shellSelection ? { shellOverride: shellSelection } : {}),
    },
    cwd: resolveToolWorkingDirectory(undefined, {
      operation: "execute",
      workingDirectory: context.workingDirectory,
      workspaceRoot: context.workspaceRoot,
    }),
    ...(bashPrelude ? { bashPrelude } : {}),
    // Session context variables are consistent with the hooks' plugin environment (configured-runner-input.ts createPluginEnvOverlay).
    // After a custom command's `!` block switched to being handed to the model for Bash execution, this set of variables,
    // formerly provided by the command-parse-stage executor, can only be provided here; a plugin script reads the session ID in its own process to tell sessions apart, and without it effects would cross sessions.
    env: { set: createBashSessionEnv(context) },
    captureCwdAfterSuccess: input.run_in_background ? undefined : true,
    timeoutMs: resolveBashTimeoutMs(input.timeout, timeoutPolicy),
    outputLimit: {
      maxInlineBytes: MAX_INLINE_OUTPUT_BYTES,
      maxBufferBytes: MAX_INLINE_OUTPUT_BYTES,
      maxPersistedBytes: MAX_RUNTIME_PERSISTED_OUTPUT_BYTES,
      persistOutput: input.run_in_background ? "always" : "on_truncate",
    },
    sandbox: {
      enabled: !input.dangerouslyDisableSandbox,
      dangerouslyDisableSandbox: input.dangerouslyDisableSandbox,
    },
    trace: {
      traceId: context.traceId,
      spanId: context.spanId,
      parentSpanId: context.parentSpanId,
      sessionId: context.sessionId,
      turnId: context.turnId,
      attributes: {
        toolCallId: context.toolCallId,
        toolName: "Bash",
      },
    } as unknown as TraceContext,
  };
}

async function prepareAdbCommand(
  command: string,
  context: ToolExecutionContext,
  cwd: string,
): Promise<string> {
  const dialect = context.bashShellSelection?.dialect ?? GUARDED_DEFAULT_DIALECT;
  // legacy-shell falls back to /bin/sh only when POSIX finds no bash/zsh; Windows no longer produces it, and it is recognized by POSIX syntax only.
  // A CMD parser used to additionally analyze the same command: CMD recognizes neither POSIX single quotes nor heredocs and would rewrite adb in the text as a command.
  const cmd = dialect === "cmd";
  const windows = cmd || dialect === "git-bash";
  const invocations = cmd
    ? analyzeCmdCommand(command).commands
    : analyzeBashCommand(command).commands.map((invocation) => invocation.words);
  const replacements = new Map<number, { end: number; text: string }>();
  for (const words of invocations) {
    const word = directAdbWord(words, windows, cmd, command);
    if (!word || replacements.has(word.start)) continue;
    const resolve = context.executionPort?.resolveAdbExecutable;
    if (!resolve)
      throw createCoreError(
        CoreErrorType.ConfigurationError,
        "Execution adapter cannot resolve adb safely",
      );
    const result = await resolve.call(context.executionPort, {
      file: word.value,
      cwd,
      workspaceRoot: context.workspaceRoot,
    });
    if (result.status !== "resolved")
      throw createCoreError(
        result.status === "workspace"
          ? CoreErrorType.PermissionDenied
          : CoreErrorType.ConfigurationError,
        result.status === "workspace"
          ? "Workspace-controlled adb execution is blocked. Use an installed SDK outside the workspace."
          : "adb was not found outside the workspace. Configure Android SDK/PATH or use an installed SDK absolute path.",
        {
          context: {
            reason: result.status === "workspace" ? "workspace-adb-blocked" : "adb-not-found",
          },
          recoverable: true,
        },
      );
    // The old ban hit legitimate SDKs by name; after validation it is pinned to the real absolute path, so a shell lookup never executes an adb inside the project.
    if (cmd && /[%!"\r\n]/.test(result.path)) {
      throw createCoreError(
        CoreErrorType.ConfigurationError,
        "adb path cannot be safely quoted for CMD",
      );
    }
    const path = dialect === "git-bash" ? result.path.replaceAll("\\", "/") : result.path;
    const text = cmd ? `"${path}"` : `'${path.replaceAll("'", "'\\''")}'`;
    replacements.set(word.start, { end: word.end, text });
  }
  for (const [start, item] of [...replacements].sort(([a], [b]) => b - a)) {
    command = command.slice(0, start) + item.text + command.slice(item.end);
  }
  return command;
}

export const bashToolEntry: ToolEntry = {
  capability: "Execute platform shell commands through the execution adapter",
  metadata: {
    name: "Bash",
    description: BASH_PROVIDER_DESCRIPTION,
    readOnly: false,
    destructive: false,
    concurrentSafe: false,
    timeoutMs: DEFAULT_BASH_TIMEOUT_POLICY.defaultTimeoutMs,
    maxOutputBytes: 10_000_000,
    sideEffectScope: "system",
    riskLevel: "high",
    needsApproval: true,
  },
  formatModelContent: formatBashModelContent,
  formatPersistedModelContent: formatPersistedBashModelContent,
  // The failure body already keeps head and tail by characters; it is no longer persisted by byte budget.
  isModelContentBounded: isBashModelContentBounded,
  handler: bashHandler,
  validateInput: validateBashForegroundSleep,
  resolveTimeoutBudgetMs: createBashTimeoutBudgetResolver(DEFAULT_BASH_TIMEOUT_POLICY),
  resolvePermissionCapability: resolveBashPermissionCapability,
  resolvePermissionRulePolicy: resolveBashPermissionRulePolicy,
  inputSchema: BashInputJsonSchema,
  outputSchema: BashOutputJsonSchema,
  runtimeInputSchema: BashInputSchema,
  runtimeOutputSchema: BashOutputSchema,
  permission: {
    permission: "bash",
    reason: "Bash can run subprocesses and may affect workspace, git, network, or system state",
    riskLevel: "high",
    sideEffectScope: "system",
    needsApproval: true,
    patternSources: ["command"],
    alwaysAllowPatternSources: ["command"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: MAX_INLINE_OUTPUT_BYTES,
    maxModelBytes: 30_000,
    strategy: "artifact",
    preview: {
      maxBytes: 30_000,
      direction: "tail",
    },
    artifact: {
      enabled: true,
      retention: "session",
    },
  },
  timeout: {
    defaultMs: DEFAULT_BASH_TIMEOUT_POLICY.defaultTimeoutMs,
    maxMs: DEFAULT_BASH_TIMEOUT_POLICY.maxTimeoutMs,
    allowCallOverride: true,
    cleanupGraceMs: 6_000,
  },
  cancellation: {
    supported: true,
    cleanup: "bestEffort",
    userVisibleMessage: "Bash was cancelled and the child process was asked to stop",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};

export function createBashToolEntry(
  options: {
    bashTimeoutPolicy?: BashTimeoutPolicy;
    embeddedSearchEnabled?: boolean;
  } = {},
): ToolEntry {
  const timeoutPolicy = options.bashTimeoutPolicy ?? DEFAULT_BASH_TIMEOUT_POLICY;
  return {
    ...bashToolEntry,
    handler: createBashHandler(timeoutPolicy),
    inputSchema: createBashInputJsonSchema(timeoutPolicy),
    resolveTimeoutBudgetMs: createBashTimeoutBudgetResolver(timeoutPolicy),
    metadata: {
      ...bashToolEntry.metadata,
      description: createBashProviderDescription({
        defaultTimeoutMs: timeoutPolicy.defaultTimeoutMs,
        embeddedSearchEnabled: options.embeddedSearchEnabled,
        maxTimeoutMs: timeoutPolicy.maxTimeoutMs,
      }),
      timeoutMs: timeoutPolicy.defaultTimeoutMs,
    },
    timeout: {
      defaultMs: timeoutPolicy.defaultTimeoutMs,
      maxMs: timeoutPolicy.maxTimeoutMs,
      allowCallOverride: true,
      cleanupGraceMs: 6_000,
    },
  };
}

function createBashTimeoutBudgetResolver(
  timeoutPolicy: BashTimeoutPolicy,
): NonNullable<ToolEntry["resolveTimeoutBudgetMs"]> {
  return (input) => {
    const parsed = BashInputSchema.safeParse(input);
    // The old watchdog read the raw timeout directly, squashing 0 into 1ms, and string numbers bypassed
    // the Bash policy. Here and the handler share timeout || default / max parsing, then add cleanup grace.
    return resolveBashTimeoutMs(parsed.success ? parsed.data.timeout : undefined, timeoutPolicy);
  };
}

function createBashInputJsonSchema(timeoutPolicy: BashTimeoutPolicy): Record<string, unknown> {
  const schema = BashInputJsonSchema as Record<string, unknown>;
  const properties = schema.properties as Record<string, unknown> | undefined;
  const timeoutProperty = properties?.timeout as Record<string, unknown> | undefined;
  if (!properties || !timeoutProperty) return schema;

  return {
    ...schema,
    properties: {
      ...properties,
      timeout: {
        ...timeoutProperty,
        description: `Optional timeout in milliseconds (max ${timeoutPolicy.maxTimeoutMs} for a foreground command)`,
      },
    },
  };
}
