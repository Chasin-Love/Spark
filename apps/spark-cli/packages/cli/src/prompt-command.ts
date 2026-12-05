import type { ToolSearchMode } from "@spark/contracts";
import { createCliProviderRefreshReporter } from "./provider-runtime-env.js";
import { extname } from "node:path";
import { formatJson, type PresentationSurface } from "@spark/core";
import type { RunContext, GlobalOptions } from "@spark/shared-types";
import { loadBootstrapModule } from "./bootstrap-loader.js";
import {
  buildManualSkillPrompt,
  createCommandCenter,
  formatSlashCommandHelp,
  parseSlashCommand,
} from "./command-center.js";
import { loadCliDotenv } from "./env.js";
import { createCliHeadlessBrowserRuntime } from "./headless-browser.js";
import {
  createHeadlessPermissionBroker,
  createHeadlessSessionObserver,
  readHeadlessRuntimeFacts,
  waitForHeadlessSettle,
} from "./headless-workflow.js";
import { runLoginCommand, runLogoutCommand } from "./login-command.js";
import { resolveResumeSession } from "./resume.js";
import { readRuntimeEventSubscriber } from "./runtime-event-subscriber.js";
import {
  DEFAULT_CLI_CLEANUP_TIMEOUT_MS,
  registerCliShutdownHandlers,
  runCliCleanupWithTimeout,
} from "./shutdown.js";
import { runSkillsCommand } from "./skills-command.js";
import {
  DEFAULT_CLI_WORKFLOW_MODE,
  isWorkflowModeEnabled,
  resolveWorkflowModeRuntimeConfig,
  WORKFLOW_DISABLED_NOTICE,
} from "./workflow-mode.js";
import type { DynamicWorkflowMode } from "@spark/shared";
import type { CommandCenterApp, SlashCommand } from "./command-center.js";
import type {
  CliPermissionMode,
  CliResumeRequest,
  ModeCapableApp,
  RunDependencies,
} from "./cli-types.js";
import { workspaceTrustCommandArgument } from "./hooks-trust-command.js";

/**
 * Does this run print a JSON summary at the end?
 *
 * An explicit --output-format wins over the older --json flag, so that
 * `--output-format text` can turn the summary off again. Checking only
 * `options.json` here is a trap: `--output-format json` would parse fine and
 * then silently print plain text.
 */
const wantsJsonSummary = (options: GlobalOptions): boolean =>
  options.outputFormat === undefined
    ? options.json
    : options.outputFormat === "json" || options.outputFormat === "stream-json";

/** Does this run write each session event as it happens? */
const wantsEventStream = (options: GlobalOptions): boolean =>
  options.outputFormat === "stream-json";

const IMAGE_EXTENSIONS = new Set([".gif", ".jpeg", ".jpg", ".png", ".webp"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".m4v", ".mov", ".webm", ".mkv", ".avi"]);
const EMPTY_PROMPT_ERROR = "--prompt requires non-empty text.";
const MEMORY_BENCH_DISABLED_ERROR =
  "--memory-bench requires Project Memory to be enabled (features.memory=true and memory.use=true).";
const TARGET_SELECTION_UNAVAILABLE_ERROR =
  "Headless goal commands cannot open an interactive replacement picker. Re-run with --target-replace or use /goal replace <objective>.";

export const runPrompt = async (
  ctx: RunContext,
  prompt: string,
  attachmentPaths: string[],
  options: GlobalOptions,
  deps: RunDependencies,
  version: string,
  mode?: CliPermissionMode,
  resumeRequest: CliResumeRequest = { continueSession: false },
  toolDisallowlist?: readonly string[],
  forceMcs = false,
  toolsearchMode: ToolSearchMode = "off",
  presentationSurface: PresentationSurface = "terminal",
  workflowMode: DynamicWorkflowMode = DEFAULT_CLI_WORKFLOW_MODE,
  totalTokensReminder = false,
  agentAlwaysBackground = true,
): Promise<number> => {
  if (prompt.trim().length === 0) {
    ctx.stderr.write(`${EMPTY_PROMPT_ERROR}\n`);
    return 1;
  }

  const slashCommand = parseSlashCommand(prompt);
  if (slashCommand?.type === "known" && slashCommand.name === "help") {
    ctx.stdout.write(
      `${formatSlashCommandHelp(slashCommand.args, await listCustomCommandsForPrompt(deps), {
        workflowMode,
      })}\n`,
    );
    return 0;
  }
  // When disabled, `/workflow` does not expand (the builtin resolver rules the same); if an app were built and submitted as usual, the original text would go
  // to the model as plain text and exit "successfully", undetectable by scripts. Error out before building the app, the same sentence as the TUI local hint.
  if (
    slashCommand?.type === "known" &&
    slashCommand.name === "workflow" &&
    !isWorkflowModeEnabled(workflowMode)
  ) {
    ctx.stderr.write(`Error: ${WORKFLOW_DISABLED_NOTICE}\n`);
    return 1;
  }
  if (slashCommand?.type === "known" && slashCommand.name === "skill" && !slashCommand.skillName) {
    return await runSkillsCommand(ctx, options, deps, []);
  }
  if (slashCommand?.type === "known" && slashCommand.name === "login") {
    if (slashCommand.args.length > 0) {
      ctx.stderr.write("Usage: /login\n");
      return 1;
    }
    return await runLoginCommand(ctx, options, deps, false);
  }
  if (slashCommand?.type === "known" && slashCommand.name === "logout") {
    const assumeYes = slashCommand.args.trim() === "--yes";
    if (slashCommand.args.trim().length > 0 && !assumeYes) {
      ctx.stderr.write("Usage: /logout [--yes]\n");
      return 1;
    }
    return await runLogoutCommand(ctx, options, deps, assumeYes);
  }

  const runtimePrompt =
    slashCommand?.type === "known" && slashCommand.name === "skill"
      ? buildManualSkillPrompt(slashCommand.skillName, slashCommand.task)
      : prompt;

  let traceId: string | undefined;
  let app:
    | Awaited<ReturnType<Awaited<ReturnType<typeof loadBootstrapModule>>["createSparkApp"]>>
    | undefined;
  let closePromise: Promise<void> | undefined;
  let browserRuntime: ReturnType<typeof createCliHeadlessBrowserRuntime>;
  let shutdownTelemetry: (() => Promise<void>) | undefined;
  // The detach handle of the resident event subscription. Declared here instead of inside try, so finally can also close it -
  // no early exit (command-center path, a throw) may leave a sink still writing stdout.
  let detachEvents: (() => void) | undefined;
  const stopObservingEvents = () => {
    detachEvents?.();
    detachEvents = undefined;
  };
  let providerRegistryRuntime: Awaited<
    ReturnType<NonNullable<RunDependencies["startProcessProviderRegistryRuntime"]>>
  >;
  const abortController = new AbortController();
  const cleanupTimeoutMs = Math.max(
    1,
    Math.trunc(deps.shutdownCleanupTimeoutMs ?? DEFAULT_CLI_CLEANUP_TIMEOUT_MS),
  );
  const closeApp = async (): Promise<void> => {
    const targetApp = app;
    closePromise ??= (async () => {
      await runCliCleanupWithTimeout(async () => targetApp?.close?.(), cleanupTimeoutMs);
      // The Browser process is held by the CLI adapter; Chromium must be reclaimed even when App close hangs or fails.
      await runCliCleanupWithTimeout(async () => browserRuntime?.close(), cleanupTimeoutMs);
      // Bug root cause: App.close only ends the Session and flushes; the shared OTLP Owner had no process-level end state.
      // A single prompt is the outermost lifecycle and must shut down symmetrically with prepare.
      await runCliCleanupWithTimeout(async () => shutdownTelemetry?.(), cleanupTimeoutMs);
      providerRegistryRuntime?.dispose();
    })();
    await closePromise;
  };
  const unregisterShutdownHandlers = registerCliShutdownHandlers({
    abort: (signal) => abortController.abort(new Error(`CLI received ${signal}`)),
    cleanup: closeApp,
    cleanupTimeoutMs: deps.shutdownCleanupTimeoutMs,
    exitProcess: deps.exitProcess,
    process: deps.shutdownProcess,
  });
  try {
    const env = deps.env ?? process.env;
    const workingDirectory = (deps.cwd ?? process.cwd)();
    const dotenvResult = (deps.loadDotenv ?? loadCliDotenv)({
      cwd: workingDirectory,
      env,
    });

    if (dotenvResult.error) {
      throw new Error(`Failed to load environment file: ${dotenvResult.path}`, {
        cause: dotenvResult.error,
      });
    }

    const sessionId = await resolveResumeSession(resumeRequest, workingDirectory, env, deps);
    const bootstrapModule = deps.createSparkApp ? undefined : await loadBootstrapModule();
    const createApp = deps.createSparkApp ?? bootstrapModule?.createSparkApp;
    if (!createApp) throw new Error("Spark app factory is unavailable.");
    const streamsEvents = wantsEventStream(options);
    let mapSessionEvent: NonNullable<RunDependencies["mapSessionEvent"]> | undefined;
    if (streamsEvents) {
      mapSessionEvent = deps.mapSessionEvent ?? bootstrapModule?.mapSessionEvent;
      if (!mapSessionEvent) {
        throw new Error("Event streaming is unavailable: the bootstrap module did not load.");
      }
    }
    const observer = createHeadlessSessionObserver({
      ...(mapSessionEvent ? { mapSessionEvent } : {}),
      options,
      stderr: ctx.stderr,
      stdout: ctx.stdout,
    });
    const prepareTelemetry =
      deps.prepareSparkTelemetryEnv ?? bootstrapModule?.prepareSparkTelemetryEnv;
    if (prepareTelemetry) {
      shutdownTelemetry = deps.shutdownSparkTelemetry ?? bootstrapModule?.shutdownSparkTelemetry;
    }
    const appEnv = prepareTelemetry
      ? await prepareTelemetry(env, {
          cliVersion: version,
          productVersion: env.SPARK_APP_VERSION,
        })
      : env;
    const startProviderRegistryRuntime =
      deps.startProcessProviderRegistryRuntime ??
      bootstrapModule?.startProcessProviderRegistryRuntime;
    if (!startProviderRegistryRuntime) {
      throw new Error("Provider Registry runtime is unavailable.");
    }
    providerRegistryRuntime = await startProviderRegistryRuntime(
      appEnv,
      deps.skipUserConfig
        ? {}
        : {
            standalone: {
              ...createCliProviderRefreshReporter(ctx.stderr),
              ...(deps.userConfigPath ? { legacyCliUserConfigFilePath: deps.userConfigPath } : {}),
            },
          },
    );
    const createProviderEndpointRoutingPort =
      deps.createProviderEndpointRoutingPort ??
      bootstrapModule?.createDefaultProviderEndpointRoutingPort;
    const providerEndpointRoutingPort = createProviderEndpointRoutingPort?.({
      appVersion: version,
      env,
      workingDirectory,
    });
    browserRuntime = createCliHeadlessBrowserRuntime(options, deps);
    app = await createApp({
      modelSelectionMode: "cli-default",
      standaloneSessionControl: true,
      browserControlPort: browserRuntime?.browserControlPort,
      env: appEnv,
      // Headless has no interactive approval surface, so core falls back to the deny broker, and the
      // alwaysAsk gate of CreateWorkflow is **necessarily rejected** under -p ("Spark requested permissions to use …").
      // This minimal broker only passes CreateWorkflow by tool name; all other tools are delegated back to the same deny
      // broker, semantics verbatim unchanged. See the comment in headless-workflow.ts.
      permissionBroker: createHeadlessPermissionBroker(),
      ...(providerEndpointRoutingPort ? { providerEndpointRoutingPort } : {}),
      providerRegistry: providerRegistryRuntime.runtime.registryService,
      configuredDefaultModelSelection: providerRegistryRuntime.configuredDefaultModelSelection,
      ...(providerRegistryRuntime.providerRuntimeHeadersPort
        ? {
            providerRuntimeHeadersPort: providerRegistryRuntime.providerRuntimeHeadersPort,
          }
        : {}),
      resume: sessionId !== undefined,
      runtimeConfig: {
        ...(mode ? { mode } : {}),
        ...(toolDisallowlist ? { toolDisallowlist } : {}),
        toolSearch: { mode: toolsearchMode },
        totalTokensReminder: { enabled: totalTokensReminder },
        subagents: { alwaysBackground: agentAlwaysBackground },
        ...(forceMcs ? { midConversationSystem: { mode: "force" as const } } : {}),
        ...resolveWorkflowModeRuntimeConfig(workflowMode),
        memory: { extractionEnabled: options.memoryBench === true },
        modelStreaming: "on",
        presentationSurface,
        workingDirectory,
      },
      sessionId,
      uiDetectedLocale: options.detectedLocale,
      uiLocale: options.locale,
      version,
    });
    // An exit signal may already have arrived during the async identity import; the existing cleanup cannot reach this App yet.
    // Release the late instance separately, forbid further submission, and do not restart the finished process-level cleanup.
    if (abortController.signal.aborted) {
      const lateApp = app;
      app = undefined;
      await runCliCleanupWithTimeout(async () => lateApp.close?.(), cleanupTimeoutMs);
      throw abortController.signal.reason;
    }
    traceId = app.traceId;
    if (options.memoryBench && !app.runtime.isProjectMemoryEnabled()) {
      throw new Error(MEMORY_BENCH_DISABLED_ERROR);
    }

    // Route by **resolvability**, not by spelling.
    //
    // Custom commands always parse to `type === "unknown"`, so in the past they all early-exited into
    // command-center; that path used to return right after its own submit, so the three mechanisms hanging only on the plain prompt path below
    // were all skipped - the dwf settlement wait, the single writer of the resident event subscription, and `response` taking the last
    // turn. The result was `spark -p "/workflow ..."` exiting after the first turn, orphaning in-flight runs
    // as Interrupted. (command-center later also gained background-work waiting, see runPromptCommandCenterCommand;
    // the latter two still only live on the plain prompt path.) What resolves to a real custom command must land on the plain prompt path, submitting the **original text**:
    // the facade customCommandPromptResolver expands it server-side ($ARGUMENTS, the skills: preamble, rewriting `!`
    // blocks into Bash instructions handed to the model).
    // Names that do not resolve stay on command-center, taking its "Unknown command" copy; reserved names
    // (`/compress` is the only one the CLI parses as unknown while the facade refuses to expand) stay there too,
    // the criterion sharing one source with the facade gate; see isResolvableCustomCommand.
    // `/expert` and `/goal` never reach submitPrompt; the routing is verbatim unchanged.
    if (slashCommand && (await routesToPromptCommandCenter(slashCommand, deps))) {
      return await runPromptCommandCenterCommand(
        ctx,
        options,
        app as ModeCapableApp,
        prompt,
        mode,
        traceId,
        abortController.signal,
        deps,
        workflowMode,
      );
    }

    // The **single writer** of events. The resident subscription survives across turns, so events of completion-notification-driven turns (core self-driven,
    // `runtime-command-queue.ts:336`) are included too; the per-turn `onEvent` is detached in the finally of submitPrompt
    // (`input-facade.ts:361-372`) and cannot see those turns.
    //
    // The two are **never mounted at once**: the same event written once by each of two sinks is one duplicate NDJSON line.
    // An either-or is used here instead of dual-mount + dedup by id, because the former makes exactly-once a structural fact,
    // independent of any sink call order.
    //
    // The mount point is deliberately **after** the command-center branch: `/expert` and `/goal` never reach submitPrompt
    // and never emitted event lines before; mounting here would add NDJSON lines to that path out of nowhere.
    const subscribeEvents = readRuntimeEventSubscriber(app.runtime);
    detachEvents = subscribeEvents?.({ onSessionEvent: observer.observe });
    const runtimeFacts = readHeadlessRuntimeFacts(app.runtime);
    const result = await app.submitPrompt(
      attachmentPaths.length > 0
        ? {
            text: runtimePrompt,
            attachments: attachmentPaths.map((path) => ({
              type: inferAttachmentTypeFromPath(path),
              path,
            })),
          }
        : runtimePrompt,
      {
        abortSignal: abortController.signal,
        // Once the resident subscription is mounted, the per-turn sink is never mounted again (see the single-writer comment above).
        ...(detachEvents ? {} : { onEvent: observer.observe }),
      },
    );
    // Synchronously right after submitPrompt: between this moment and the first await no event can jump the queue, so
    // even the case run-settled-within-the-turn-and-the-notification-turn-already-running does not miss its first event.
    observer.beginWaitPhase(result.turnId ? String(result.turnId) : undefined);
    traceId = result.traceId ?? traceId;
    // Does not exit until background work (Agent, Bash, workflow) ends and notification turns finish; the argument is in the waitForHeadlessSettle comment.
    // Reason for the fix: it used to wait only after observing dwf activity. With the Agent always running in the background, the model dispatches a subagent, and when the first turn
    // ended the process exited, the subagent unfinished, and benchmark validation began right away.
    if (runtimeFacts) {
      await waitForHeadlessSettle({
        runtime: runtimeFacts,
        signal: abortController.signal,
      });
    }
    // Reason for the fix: when a signal arrives during the wait, the wait returns at once; the old code still wrote the result, and the evaluator read a line looking like a normal finish.
    // On interruption no result is written, errors go to stderr via catch, and the exit code is decided by the shutdown handler.
    abortController.signal.throwIfAborted();
    // The normal bench wait must come before close; close cancels Extraction and has its own cleanup deadline.
    if (options.memoryBench) {
      await app.runtime.drainMemoryExtractions(null);
      abortController.signal.throwIfAborted();
    }
    // After the result line, no event line may ever appear again - the result of stream-json is the terminator of the stream.
    stopObservingEvents();
    // `response` takes the text of the **last** turn: the summary after workflow settlement is the answer.
    // When the wait was not entered, the array has one item, so response equals result.response, byte-for-byte unchanged behavior.
    const turnResponses = [result.response, ...observer.waitPhaseTurnResponses()].filter(
      (text) => text.trim().length > 0,
    );
    const response = turnResponses.at(-1) ?? result.response;
    // The array is only attached when there is truly more than one turn - single-turn run json output stays byte-for-byte unchanged.
    // Deliberately inlines this conditional spread in each of the two summaries instead of sharing a variable: spreading a variable of a union type
    // would make TS infer the key as optional (`turnResponses?: string[]`), while formatJson only takes JsonValue.
    const multiTurn = turnResponses.length > 1;
    const hookTrustDiagnostic = await resolveHeadlessWorkspaceHookTrustDiagnostic({
      bootstrapModule,
      deps,
      events: result.events,
      workingDirectory,
    });

    if (streamsEvents) {
      // Closing summary, on its own line and tagged so it can be told apart
      // from the events preceding it. Same fields as --json, so a caller that
      // already parses that keeps working.
      ctx.stdout.write(
        `${JSON.stringify({
          type: "result",
          sessionId: app.sessionId,
          traceId,
          ...(result.turnId ? { turnId: result.turnId } : {}),
          response,
          ...(multiTurn ? { turnResponses } : {}),
          ...(result.usage ? { usage: { ...result.usage } } : {}),
          eventCount: result.events.length,
          projection: {
            status: result.projection.status,
            turnCount: result.projection.turnCount,
            totalTokenCount: result.projection.totalTokenCount,
            contextUsed: result.projection.contextUsed ?? null,
            contextWindow: result.projection.contextWindow ?? null,
          },
        })}\n`,
      );
      return 0;
    }

    if (wantsJsonSummary(options)) {
      ctx.stdout.write(
        formatJson({
          sessionId: app.sessionId,
          traceId,
          ...(result.turnId ? { turnId: result.turnId } : {}),
          response,
          ...(multiTurn ? { turnResponses } : {}),
          ...(result.usage ? { usage: { ...result.usage } } : {}),
          eventCount: result.events.length,
          ...(hookTrustDiagnostic
            ? {
                workspaceHookTrust: {
                  workspacePath: hookTrustDiagnostic.workspacePath,
                  workspaceIdentity: hookTrustDiagnostic.workspaceIdentity,
                  bundleDigest: hookTrustDiagnostic.bundleDigest,
                  reasonCode: hookTrustDiagnostic.reasonCode,
                  items: hookTrustDiagnostic.items.map((item) => ({
                    reviewItemId: item.reviewItemId,
                    event: item.event,
                    matcher: item.matcher,
                    displayCommand: item.displayCommand,
                    sourcePath: item.sourcePath,
                    configuredEnabled: item.configuredEnabled,
                    hookDeclarationDigest: item.hookDeclarationDigest,
                    trustState: item.trustState,
                  })),
                },
              }
            : {}),
          projection: {
            status: result.projection.status,
            turnCount: result.projection.turnCount,
            totalTokenCount: result.projection.totalTokenCount,
            contextUsed: result.projection.contextUsed ?? null,
            contextWindow: result.projection.contextWindow ?? null,
          },
        }),
      );
      return 0;
    }

    if (hookTrustDiagnostic) writeHeadlessWorkspaceHookTrustDiagnostic(ctx, hookTrustDiagnostic);
    // Turn texts print in arrival order, so the last paragraph is naturally the post-settlement summary.
    // With a single turn this is byte-for-byte identical to `${result.response}\n`.
    ctx.stdout.write(`${turnResponses.join("\n\n")}\n`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.stderr.write(`Error: ${message}${traceId ? ` (traceId: ${traceId})` : ""}\n`);
    if (options.verbose) {
      if (error instanceof Error && error.cause) {
        ctx.stderr.write(`Cause: ${error.cause}\n`);
      }
      if (error instanceof Error && error.stack) {
        ctx.stderr.write(`${error.stack}\n`);
      }
    }
    return 1;
  } finally {
    stopObservingEvents();
    unregisterShutdownHandlers();
    await closeApp();
  }
};

function inferAttachmentTypeFromPath(path: string): "file" | "image" | "video" | "pdf" {
  const extension = extname(path).toLowerCase();
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  if (VIDEO_EXTENSIONS.has(extension)) return "video";
  if (extension === ".pdf") return "pdf";
  return "file";
}

const customCommandNotFoundPattern = /not found/i;

/** Under headless, should this slash command go to command-center instead of the plain prompt path? */
async function routesToPromptCommandCenter(
  slashCommand: SlashCommand,
  deps: RunDependencies,
): Promise<boolean> {
  if (slashCommand.type === "known") {
    return slashCommand.name === "expert" || slashCommand.name === "goal";
  }
  return !(await isResolvableCustomCommand(deps, slashCommand.rawName));
}

async function isResolvableCustomCommand(deps: RunDependencies, name: string): Promise<boolean> {
  // Ask reserved names first, then try loading - the same order verbatim as the facade gate (the start of resolveSparkCustomCommandPrompt
  // in `bootstrap/src/custom-command-prompt.ts`). The criterion must be the same one: the facade returns undefined for reserved names
  // without expanding, so if a reserved name were judged "resolvable" here, it would be submitted to the model as the literal text
  // `/compress ...` taken as a plain prompt - silently routed wrong, with no error at all.
  //
  // The probe only uses the reserved-name-check + load pair (load only reads the file); the full expansion is left for the facade to do once.
  if (await isReservedSlashCommandName(deps, name)) return false;
  try {
    await loadCustomCommandForPrompt(deps, name);
    return true;
  } catch (error) {
    // Only "does not exist" counts as unresolvable (the same criterion as buildCustomCommandPrompt). Read failures,
    // illegal frontmatter and the like must keep bubbling: treating them as unknown commands would cover the real failure reason
    // with one "Unknown command" sentence.
    if (error instanceof Error && customCommandNotFoundPattern.test(error.message)) {
      return false;
    }
    throw error;
  }
}

async function isReservedSlashCommandName(deps: RunDependencies, name: string): Promise<boolean> {
  if (deps.isReservedSlashCommandName) return deps.isReservedSlashCommandName(name);
  const bootstrap = await loadBootstrapModule();
  return bootstrap.isReservedSparkSlashCommandName(name);
}

async function runPromptCommandCenterCommand(
  ctx: RunContext,
  options: GlobalOptions,
  app: ModeCapableApp,
  prompt: string,
  mode: CliPermissionMode | undefined,
  traceId: string | undefined,
  abortSignal: AbortSignal,
  deps: RunDependencies,
  workflowMode: DynamicWorkflowMode,
): Promise<number> {
  const commandCenter = createCommandCenter({
    getApp: async () => app as unknown as CommandCenterApp,
    getMode: () => app.getMode?.() ?? mode ?? "build",
    listCustomCommands: () => listCustomCommandsForPrompt(deps),
    loadCustomCommand: (name) => loadCustomCommandForPrompt(deps, name),
    recordInputHistory: async (input, kind) => {
      await app.recordInputHistory?.(input, kind);
    },
    resumeApp: async () => app as unknown as CommandCenterApp,
    workflowMode,
    setLocale: async (locale) => {
      if (!app.setLocale) {
        throw new Error("Locale switching is not available in this client.");
      }
      return await app.setLocale(locale);
    },
    setMode: async (nextMode) => {
      if (app.setMode) {
        const result = await app.setMode(nextMode);
        return result.mode;
      }
      app.runtime.updateConfig({ mode: nextMode });
      return nextMode;
    },
  });
  const result = await commandCenter(prompt, {
    abortSignal,
  });
  const nextTraceId = result.traceId ?? traceId;
  if (result.selection) {
    ctx.stderr.write(
      `Error: ${result.response}\n${TARGET_SELECTION_UNAVAILABLE_ERROR}${nextTraceId ? ` (traceId: ${nextTraceId})` : ""}\n`,
    );
    return 1;
  }

  // Reason for the fix: --target, /goal, /expert go through here; the old code output and exited when the command returned. When a continued target run hit a background subagent, it
  // deferred first, then the process exited, the subagent got killed, and the continuation in the notification turn never happened. Uses the same wait as the plain prompt path:
  // the notification turn continues the target inside the runtime; these all count as turn work.
  const runtimeFacts = readHeadlessRuntimeFacts(app.runtime);
  if (runtimeFacts) {
    await waitForHeadlessSettle({ runtime: runtimeFacts, signal: abortSignal });
  }
  // On interruption no result is written, same reason as the plain prompt path.
  abortSignal.throwIfAborted();

  if (options.memoryBench) {
    await app.runtime.drainMemoryExtractions(null);
    abortSignal.throwIfAborted();
  }

  if (wantsJsonSummary(options)) {
    ctx.stdout.write(
      formatJson({
        sessionId: String(app.sessionId),
        ...(nextTraceId ? { traceId: nextTraceId } : {}),
        response: result.response,
      }),
    );
    return 0;
  }

  ctx.stdout.write(`${result.response}\n`);
  return 0;
}

async function listCustomCommandsForPrompt(deps: RunDependencies) {
  const env = deps.env ?? process.env;
  const workingDirectory = (deps.cwd ?? process.cwd)();
  if (deps.listCustomCommands) {
    return await deps.listCustomCommands({ env, logger: deps.logger, workingDirectory });
  }
  const bootstrap = await loadBootstrapModule();
  return await bootstrap.listSparkCustomCommands({ env, logger: deps.logger, workingDirectory });
}

async function loadCustomCommandForPrompt(deps: RunDependencies, name: string) {
  const env = deps.env ?? process.env;
  const workingDirectory = (deps.cwd ?? process.cwd)();
  if (deps.loadCustomCommand) {
    return await deps.loadCustomCommand({ env, logger: deps.logger, name, workingDirectory });
  }
  const bootstrap = await loadBootstrapModule();
  return await bootstrap.loadSparkCustomCommand({
    env,
    logger: deps.logger,
    name,
    workingDirectory,
  });
}

const HEADLESS_WORKSPACE_HOOK_BLOCK_REASONS = [
  "workspace_hooks_pending_trust",
  "workspace_hooks_require_trust_capable_host",
  "workspace_hooks_feature_disabled",
] as const;
type HeadlessWorkspaceHookBlockReason = (typeof HEADLESS_WORKSPACE_HOOK_BLOCK_REASONS)[number];

async function resolveHeadlessWorkspaceHookTrustDiagnostic(input: {
  bootstrapModule: Awaited<ReturnType<typeof loadBootstrapModule>> | undefined;
  deps: RunDependencies;
  events: readonly unknown[];
  workingDirectory: string;
}) {
  let reasonCode: HeadlessWorkspaceHookBlockReason | undefined;
  for (const event of input.events) {
    if (!event || typeof event !== "object") continue;
    const value = event as {
      type?: string;
      payload?: { errorCode?: string; descriptor?: { sourceKind?: string } };
    };
    if (value.type !== "hook_run_blocked" || value.payload?.descriptor?.sourceKind !== "project") {
      continue;
    }
    const errorCode = value.payload.errorCode;
    if (isHeadlessWorkspaceHookBlockReason(errorCode)) {
      reasonCode = errorCode;
      break;
    }
  }
  if (!reasonCode) return undefined;
  const inspect =
    input.deps.inspectWorkspaceHookTrust ?? input.bootstrapModule?.inspectWorkspaceHookTrust;
  if (!inspect) return undefined;
  const status = await inspect({
    workspacePath: input.workingDirectory,
    ...(input.deps.userConfigPath ? { userConfigPath: input.deps.userConfigPath } : {}),
  });
  return { ...status, reasonCode };
}

function isHeadlessWorkspaceHookBlockReason(
  value: string | undefined,
): value is HeadlessWorkspaceHookBlockReason {
  return HEADLESS_WORKSPACE_HOOK_BLOCK_REASONS.some((candidate) => candidate === value);
}

function writeHeadlessWorkspaceHookTrustDiagnostic(
  ctx: RunContext,
  status: Awaited<ReturnType<NonNullable<RunDependencies["inspectWorkspaceHookTrust"]>>>,
): void {
  ctx.stderr.write(
    [
      `Workspace Hooks skipped: ${status.reasonCode}`,
      `workspace: ${status.workspaceIdentity}`,
      `bundle: ${status.bundleDigest ?? "none"}`,
      ...status.items
        .filter((item) => item.configuredEnabled && item.trustState !== "trusted_persistent")
        .map((item) => `pending digest: ${item.hookDeclarationDigest}`),
      `Review with: zcode hooks trust review --workspace ${JSON.stringify(workspaceTrustCommandArgument(status))}`,
    ].join("\n") + "\n",
  );
}
