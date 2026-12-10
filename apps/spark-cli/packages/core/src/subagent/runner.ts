/* eslint-disable max-lines -- the subagent runner maintains foreground/background lifecycle, registry and notification order in one place; the lifecycle boundary must be stabilized before splitting. */
// ============================================================
// Subagent Runner
// ============================================================

import type { GetAgentDefinitions } from "./definitions.js";
import {
  AgentErrorCode,
  CoreErrorType,
  DEFAULT_MODEL_STREAM_IDLE_TIMEOUT_MS,
  INPUT_PREEMPTION_ABORT_REASON_KIND,
  SessionEventType,
  createChildTraceContext,
  createCoreError,
  createSessionEvent,
  createSessionId,
  createTraceId,
  getModelUsageTotalTokens,
  hasModelUsage,
  isCoreError,
  isInputPreemptionAbortReason,
  traceContextToLogContext,
  withAgentFailureHandback,
  type AgentBackgroundedOutput,
  type BackgroundResultOriginMeta,
  type AgentCompletedOutput,
  type AgentOutput,
  type CoreError,
  type InputPreemptionHandling,
  type Logger,
  type ModelUsage,
  type SessionEvent,
  type SessionId,
  type SubagentLaunchOptions,
  type SubagentLaunchRequest,
  type SubagentPort,
  type SubagentRunOptions,
  type SubagentRunRequest,
  type SubagentSendMessageOptions,
  type SubagentSendMessageRequest,
  type SubagentSendMessageResult,
  type SubagentStartOptions,
  type SubagentStartRequest,
  type SubagentStopOptions,
  type SubagentTaskSnapshot,
  type SubagentWaitOptions,
  type TraceContext,
} from "@spark/contracts";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  isBuiltInExploreAgentProfile,
  normalizeAgentProfiles,
  type AgentProfile,
} from "./profile.js";
import { EXPLORE_AGENT_ALLOWED_TOOLS } from "./explore-tools.js";
import {
  formatLocalAgentTaskNotification,
  localAgentSubagentResult,
  type LocalAgentTaskNotificationInput,
} from "./completion-notification.js";
import { filterSubagentChildToolNames } from "./tool-policy.js";
import {
  ErrorPayloadRole,
  selectExecutionErrorMessage,
  withErrorPayloadRole,
} from "../errors/error-payload.js";
import {
  InMemoryRuntimeTaskRegistry,
  isTerminalRuntimeTask,
  type RuntimeTaskMessageSink,
  type RuntimeTaskPendingMessage,
  type RuntimeTaskRegistry,
  type RuntimeTaskSnapshot,
} from "../runtime-task/registry.js";

/** querySource of the subagent main-loop model step; runtime's querySourceForTask and the report fallback share this one. */
export const SUBAGENT_QUERY_SOURCE = "subagent";

export interface ExploreSubagentRuntimeRequest {
  agentId: string;
  /** This execution; child events are attributed by it, and after SendMessage resumes as a new execution, late events of the old execution no longer count. */
  executionId?: string;
  agentType: string;
  allowedTools: readonly string[];
  /** Every read returns the current foreground/background state of the runtime task registry. */
  background: boolean;
  disallowedTools?: readonly string[];
  sessionId: SessionId;
  description: string;
  maxTurns?: number;
  /** Called after the child session is persisted and readable by projection/query, and before the first model execution. */
  onSessionReady?: () => Promise<void>;
  /** Side-channel notification of every persisted child runtime event; the runner uses it only to collect the model usage events of this run. */
  onEvent?: (event: SessionEvent) => void;
  permissionMode?: AgentProfile["permissionMode"];
  prompt: string;
  profile: AgentProfile;
  registerMessageSink?: (sink: RuntimeTaskMessageSink) => void;
  reportActivity?: () => void;
  resumeFromStore?: boolean;
  systemPrompt?: string;
  workingDirectory: string;
  workspaceRoot: string;
  traceContext: TraceContext;
}

export interface ExploreSubagentRuntimeResult {
  response: string;
  traceId: TraceContext["traceId"];
  events: SessionEvent[];
}

export interface ParentTaskNotificationCommand {
  originMeta: BackgroundResultOriginMeta;
  text: string;
  traceContext: TraceContext;
  taskId: string;
}

export type EnqueueParentTaskNotification = (
  notification: ParentTaskNotificationCommand,
) => undefined;

export interface ExploreSubagentPortOptions {
  /** Child instances kept by the runtime factory (including those whose turn ended but still have helper work) are released by the same owner. */
  closeOwnedRuntimes?: () => Promise<void>;
  runExploreAgent: (
    request: ExploreSubagentRuntimeRequest,
    options?: SubagentRunOptions,
  ) => Promise<ExploreSubagentRuntimeResult>;
  emitParentEvent: (event: SessionEvent, traceContext: TraceContext) => Promise<void>;
  // background completion must be written synchronously into the parent runtime command queue;
  // returning undefined lets TypeScript reject async enqueue, avoiding fake-notified.
  enqueueParentTaskNotification?: EnqueueParentTaskNotification;
  outputRootDir?: string;
  /**
   * The time (ms) the child session was last persisted, or undefined when the session does not exist. After a cold resume, when SendMessage finds the subagent
   * it uses this to judge whether the child still exists and whether the last run was interrupted by process exit; when absent, only subagents that already wrote a final state are resumed.
   */
  readChildSessionUpdatedAt?: (childSessionId: SessionId) => Promise<number | undefined>;
  /**
   * The subagent output file recorded by the Agent part of the parent transcript (an in-memory index built when the parent session resumes). After a cold resume SendMessage uses only it
   * to find metadata.json, and does not derive it from the current storage config; returns undefined when there is no record (old transcript, wrong to).
   */
  findTranscriptAgentOutputFile?: (agentId: string) => string | undefined;
  profiles?: readonly AgentProfile[];
  getAgentDefinitions?: GetAgentDefinitions;
  builtInModelSelectionOverrides?: Partial<
    Record<"general-purpose" | "Explore", import("@spark/shared").ModelSelection>
  >;
  runtimeTaskRegistry?: RuntimeTaskRegistry;
  createAgentId?: () => string;
  getAllowedTools?: (profile: AgentProfile) => readonly string[];
  inactivityTimeoutMs?: number;
  autoBackgroundMs?: number;
  logger?: Logger;
}

export function createExploreSubagentPort(options: ExploreSubagentPortOptions): SubagentPort {
  const pending = new Set<Promise<unknown>>();
  const cleanupErrors: unknown[] = [];
  const shutdown = new AbortController();
  let closed = false;
  let closePromise: Promise<void> | undefined;
  const track = <T>(work: Promise<T>, critical = false): Promise<T> => {
    pending.add(work);
    void work.then(
      () => pending.delete(work),
      (error: unknown) => {
        pending.delete(work);
        if (critical) cleanupErrors.push(error);
      },
    );
    return work;
  };
  const runExploreAgent = options.runExploreAgent;
  // child session -> the child runtime being executed. When a task is recorded as final the child may still be wrapping up (watchdog timeout, after stop),
  // and SendMessage resume trusts only this: remove only after the execution promise settles, and do not infer from registry state or timeouts.
  const liveChildRuns = new Map<SessionId, Promise<ExploreSubagentRuntimeResult>>();
  options = {
    ...options,
    runExploreAgent: (request, runOptions) => {
      const work = runExploreAgent(request, {
        ...runOptions,
        signal: runOptions?.signal
          ? AbortSignal.any([runOptions.signal, shutdown.signal])
          : shutdown.signal,
      });
      liveChildRuns.set(request.sessionId, work);
      const release = (): void => {
        if (liveChildRuns.get(request.sessionId) === work) liveChildRuns.delete(request.sessionId);
      };
      void work.then(release, release);
      return track(work);
    },
  };
  const registry = options.runtimeTaskRegistry ?? new InMemoryRuntimeTaskRegistry();
  const abortControllers = new Map<string, AbortController>();
  const borrowedForegroundAgentIds = new Set<string>();
  const initialProfiles = normalizeAgentProfiles(options.profiles ?? [], {
    builtInModelSelectionOverrides: options.builtInModelSelectionOverrides,
  });
  const getProfiles = () => options.getAgentDefinitions?.().activeAgents ?? initialProfiles;
  const autoBackgroundMs = normalizeAutoBackgroundMs(options.autoBackgroundMs);

  const port: SubagentPort & { start: NonNullable<SubagentPort["start"]> } = {
    async launch(
      rawRequest: SubagentLaunchRequest,
      launchOptions?: SubagentLaunchOptions,
    ): Promise<AgentOutput> {
      const { profile, request } = resolveAgentProfileForRequest(getProfiles(), rawRequest);
      const executionRequest = toSubagentExecutionRequest(request);
      const startBackground = () =>
        port.start(executionRequest, {
          signal: launchOptions?.signal,
          ...(launchOptions?.model ? { model: launchOptions.model } : {}),
          ...(launchOptions?.modelOverride ? { modelOverride: launchOptions.modelOverride } : {}),
          ...(launchOptions?.onChildSessionReady
            ? { onChildSessionReady: launchOptions.onChildSessionReady }
            : {}),
        });
      // The Agent always runs in the background (switch on): when this execution forbids background, run in the foreground instead without an error (07-subagent.md, "Spark current implementation").
      // The error branch below cannot be reused: when always in background, every Agent call "requests background", and all would fail in an execution that forbids background.
      if (rawRequest.alwaysBackground === true) {
        return launchOptions?.modelOverride?.background === "deny"
          ? port.run(executionRequest, launchOptions)
          : startBackground();
      }
      const backgroundRequested =
        rawRequest.runInBackground === true || profile.background === true;
      if (backgroundRequested) {
        if (launchOptions?.modelOverride?.background === "deny") {
          // The model and dynamic auth of a single execution cannot leave the parent loop lifecycle and go to the background.
          throw createCoreError(
            CoreErrorType.ToolExecutionFailed,
            "Idle-time tasks do not support background agents. Run this agent in the foreground.",
            {
              context: {
                code: AgentErrorCode.BACKGROUND_UNAVAILABLE,
                agentType: rawRequest.agentType,
                parentToolCallId: rawRequest.parentToolCallId,
              },
              recoverable: true,
            },
          );
        }
        return startBackground();
      }
      return port.run(executionRequest, launchOptions);
    },

    async run(
      rawRequest: SubagentRunRequest,
      runOptions?: SubagentRunOptions,
    ): Promise<AgentOutput> {
      const { profile, request } = resolveAgentProfileForRequest(getProfiles(), rawRequest);
      const lifecycle = createSubagentLifecycle(options, request, profile);
      const startedAt = new Date(lifecycle.startedAt);

      registry.register(
        createRuntimeTaskSnapshot({
          isBackgrounded: false,
          lifecycle,
          request,
          startedAt,
          status: "running",
        }),
      );
      try {
        await writeAgentMetadataFile(lifecycle, request, "running");
      } catch (error) {
        // When the launch metadata write fails, the child runtime has not started executing;
        // keeping the running task would make the parent runtime think there is still a background task and keep deferring.
        registry.remove(lifecycle.agentId);
        throw error;
      }

      const hasForegroundModelOverride = runOptions?.modelOverride?.background === "deny";
      // The only judgment for immediate-send preemption: the executor calls it; while waiting in the foreground this run also calls it in the same abort, and both results agree.
      // Claim only while waiting in the foreground (during the race): after moving to the background this run returns the launch result within a few microtasks, and the executor can still cancel in time.
      // Cancel as before during the launch phase, the wrap-up phase (child finished, failed or idle timeout), when this execution forbids background, or when the task already ended.
      let claimable = false;
      const decideInputPreemption = (): InputPreemptionHandling => {
        if (!claimable) return "cancel";
        if (registry.get(lifecycle.agentId)?.isBackgrounded === true) return "wait";
        if (!registry.requestBackground(lifecycle.agentId)) return "cancel";
        options.logger?.info("Foreground subagent moved to background", {
          ...traceContextToLogContext(lifecycle.runTraceContext),
          agentId: lifecycle.agentId,
          event: "subagent.foreground.backgrounded",
          module: "core.subagent",
          parentToolCallId: request.parentToolCallId,
          trigger: INPUT_PREEMPTION_ABORT_REASON_KIND,
        });
        return "wait";
      };
      runOptions?.inputPreemption?.register(decideInputPreemption);
      const taskAbort = createSubagentTaskAbortController(
        abortControllers,
        lifecycle.agentId,
        runOptions?.signal,
        // When the caller passes no takeover point, do not take over: a parent abort always cancels the child.
        runOptions?.inputPreemption ? decideInputPreemption : undefined,
      );
      if (hasForegroundModelOverride) {
        borrowedForegroundAgentIds.add(lifecycle.agentId);
      }
      const activityWatchdog = createSubagentActivityWatchdog({
        abort: taskAbort.abort,
        lifecycle,
        logger: options.logger,
        request,
        signal: taskAbort.signal,
        timeoutMs: options.inactivityTimeoutMs ?? DEFAULT_MODEL_STREAM_IDLE_TIMEOUT_MS,
      });
      const readyGate = createSubagentSessionReadyGate();
      // Model usage events of this run (completed steps and failed requests). The success path reads childResult.events; when the child turn
      // errors, events are not returned with the error, and the failure handoff (partial report, usage) and the failure notification after moving to the background can only get them from here.
      const runModelEvents: SessionEvent[] = [];
      // Written once SubagentSpawned has been initiated; the catch in the launch phase uses it to decide whether to write the final state and after which write it goes.
      let spawnedWritten: Promise<void> | undefined;
      // child persistence/resume may hang forever before onSessionReady; the watchdog and
      // abort guard must cover the complete setup, and Ready must not be taken as the installation boundary of cancel capability.
      activityWatchdog.start();
      const completionPromise = runAgentToCompletion(
        options,
        request,
        lifecycle,
        registry,
        {
          signal: taskAbort.signal,
          ...(runOptions?.model ? { model: runOptions.model } : {}),
          ...(runOptions?.modelOverride ? { modelOverride: runOptions.modelOverride } : {}),
        },
        {
          reportActivity: activityWatchdog.reportActivity,
          onEvent: collectRunModelEvents(lifecycle, runModelEvents),
        },
        {
          onSessionReady: async () => {
            // Reason for the fix: after being stopped in the launch phase, the child's persistence still finishes and calls here. It used to look only at whether Spawned had started writing:
            // when stopTask commits killed first and Spawned has not started writing, a foreground task waits for SubagentStopped(stopped) to be written before cancelling the
            // child, and during that time a Spawned ordered after the final state is still written, and the projection turns the subagent back to running. Now read the
            // registry synchronously before initiating the write: if the task was removed by the launch catch, switched execution or is already final, do not write Spawned, and reject so the child wraps up.
            // The rejection error is used only to end the child; the Agent result is decided by the launch catch per the registry.
            const current = registry.get(lifecycle.agentId);
            if (current?.executionId !== lifecycle.executionId || isTerminalRuntimeTask(current)) {
              taskAbort.signal.throwIfAborted();
              throw new Error(`${SUBAGENT_STOPPED_BEFORE_READY_MESSAGE}: ${lifecycle.agentId}`);
            }
            spawnedWritten = emitSubagentEvent(
              options,
              SessionEventType.SubagentSpawned,
              request,
              lifecycle.runTraceContext,
              {
                agentId: lifecycle.agentId,
                taskId: lifecycle.agentId,
                executionId: lifecycle.executionId,
                agentType: request.agentType,
                childSessionId: lifecycle.childSessionId,
                description: request.description,
                prompt: request.prompt,
                parentToolCallId: request.parentToolCallId,
                status: "running",
                allowedTools: [...resolveAllowedTools(profile, options)],
                model: profile.modelSelection
                  ? `${profile.modelSelection.providerId}/${profile.modelSelection.modelId}`
                  : undefined,
              },
            );
            await spawnedWritten;
            runOptions?.onChildSessionReady?.({
              agentId: lifecycle.agentId,
              childSessionId: lifecycle.childSessionId,
              outputFile: lifecycle.outputFile,
            });
            // This task was cancelled during the write (parent cancel, timeout or the stop entry already aborted): the launch wait already ended as an exception, and here we reject so the child
            // wraps up and no longer keeps running; the final state is written by the launch catch or the stop entry per the rule above.
            taskAbort.signal.throwIfAborted();
            readyGate.resolve();
          },
        },
      );
      void completionPromise.catch((error: unknown) => readyGate.reject(error));
      try {
        await guardSubagentPromiseWithAbort(
          readyGate.promise,
          request,
          lifecycle,
          taskAbort.signal,
        );
      } catch (error) {
        activityWatchdog.stop();
        taskAbort.abort(error);
        taskAbort.dispose();
        borrowedForegroundAgentIds.delete(lifecycle.agentId);
        // Parent session events and the Agent result in the launch phase are decided only by the registry, with the same judgment as the main catch after ready.
        const current = registry.get(lifecycle.agentId);
        const ownExecution = current?.executionId === lifecycle.executionId;
        // Reason for the fix: stopTask (capsule single-item stop, owner close) first changes this execution to killed and is responsible for writing
        // SubagentStopped(stopped). It used to still remove the record here: when stopTask finished writing artifacts and read the registry it found nothing, so it wrote no final state,
        // and the subagent was left with only Spawned; the Agent result also became an ordinary failure with the error that arrived first. Now the record is kept, and the result is the same as the main catch.
        if (ownExecution && current.status === "killed") {
          throw createSubagentStoppedByUserError(lifecycle, request);
        }
        // The removal and the spawnedWritten read below are in the same synchronous code: a later onSessionReady cannot read the task and no longer writes Spawned.
        // Do not touch the record when it already belongs to another execution.
        if (ownExecution) registry.remove(lifecycle.agentId);
        // Reason for the fix: when stopped, timed out or failed to launch in the launch phase, the child's persistence still finishes and writes
        // SubagentSpawned, but SubagentStopped was never written here; the V4 projection thus left a subagent running forever
        // with no stop entry. If Spawned was never written, do not write it any more; if it was written, wait for it to finish and then add the final state.
        if (spawnedWritten) {
          const totalDurationMs = Date.now() - lifecycle.startedAt;
          const errorMessage =
            error instanceof Error ? selectExecutionErrorMessage(error) : String(error);
          // Do not wait for the final-state write: the cancel result returns immediately as usual; owner close waits for it to land via track.
          void track(
            spawnedWritten
              .then(
                () =>
                  emitForegroundSubagentFailed(
                    options,
                    request,
                    lifecycle,
                    totalDurationMs,
                    errorMessage,
                  ),
                // SubagentSpawned itself was not written: the parent session has no such line, so no final state is needed.
                () => undefined,
              )
              .catch((emitError: unknown) => {
                options.logger?.warn("Startup-stopped subagent terminal event failed", {
                  ...traceContextToLogContext(lifecycle.runTraceContext),
                  agentId: lifecycle.agentId,
                  errorMessage: emitError instanceof Error ? emitError.message : String(emitError),
                  event: "subagent.startup_stop.terminal_event_failed",
                  module: "core.subagent",
                  parentToolCallId: request.parentToolCallId,
                });
              }),
          );
        }
        throw error;
      }

      options.logger?.info("Explore subagent spawned", {
        ...traceContextToLogContext(lifecycle.runTraceContext),
        agentId: lifecycle.agentId,
        agentType: request.agentType,
        event: "subagent.spawned",
        module: "core.subagent",
        parentToolCallId: request.parentToolCallId,
        status: "started",
      });
      const guardedCompletionPromise = guardSubagentPromiseWithAbort(
        completionPromise,
        request,
        lifecycle,
        taskAbort.signal,
      );

      let autoBackgroundTimer: AutoBackgroundTimer | undefined;
      try {
        autoBackgroundTimer =
          !hasForegroundModelOverride && autoBackgroundMs !== undefined
            ? createAutoBackgroundTimer(
                registry,
                lifecycle.agentId,
                autoBackgroundMs,
                taskAbort.signal,
              )
            : undefined;
        const backgroundRequestPromise = !hasForegroundModelOverride
          ? registry
              .waitForBackgroundRequest(lifecycle.agentId, { signal: taskAbort.signal })
              .then((task) => ({
                kind: task ? ("backgrounded" as const) : ("ignored" as const),
              }))
          : undefined;
        claimable = !hasForegroundModelOverride;
        const foregroundWait = Promise.race([
          guardedCompletionPromise.then((completed) => ({
            completed,
            kind: "completed" as const,
          })),
          ...(backgroundRequestPromise ? [backgroundRequestPromise] : []),
          ...(autoBackgroundTimer ? [autoBackgroundTimer.promise] : []),
        ]);
        let winner: Awaited<typeof foregroundWait> | { error: unknown; kind: "failed" };
        // Reason for the fix: when the child failed or idled out and the wait ended with an exception, it went straight to the failure wrap-up below, with the claim left open
        // and the registry unread: sending immediately during wrap-up would be claimed, and the executor would wait for the failure wrap-up to finish while the registry says background.
        // Exceptions are also a wait result, and all exits close the claim and read the registry in the same synchronous code.
        try {
          winner = await foregroundWait;
        } catch (error) {
          winner = { error, kind: "failed" };
        }
        claimable = false;
        // Reason for the fix: when moving to the background happens almost at the same time as the child completing or failing, the race may pick the child's result first while the registry
        // is already marked background and the executor is already waiting on wait; returning a result in the foreground would contradict the registry. The registry prevails:
        // go to the background branch, and the result comes back via task-notification.
        const movedToBackground =
          winner.kind === "backgrounded" ||
          (!hasForegroundModelOverride && registry.get(lifecycle.agentId)?.isBackgrounded === true);

        if (movedToBackground) {
          taskAbort.detachParent();
          activityWatchdog.stop();
          // When the failure is known, wrap up directly with this error: when the wait ends from an abort such as idle timeout, the child may never return.
          const childOutcome: typeof completionPromise =
            winner.kind === "failed" ? Promise.reject(winner.error) : completionPromise;
          void track(
            childOutcome
              .then((completed) =>
                finalizeBackgroundCompletion(options, request, lifecycle, registry, completed),
              )
              .catch((error) =>
                finalizeBackgroundFailure(
                  options,
                  request,
                  lifecycle,
                  registry,
                  error,
                  runModelEvents,
                ),
              )
              .finally(taskAbort.dispose),
            true,
          );
          return createAgentBackgroundedOutput(request, lifecycle);
        }
        if (winner.kind === "failed") throw winner.error;

        const completed =
          winner.kind === "completed" ? winner.completed : await guardedCompletionPromise;
        if (
          registry.get(lifecycle.agentId)?.executionId === lifecycle.executionId &&
          registry.get(lifecycle.agentId)?.status === "killed"
        ) {
          throw createSubagentStoppedByUserError(lifecycle, request);
        }
        autoBackgroundTimer?.cancel();
        activityWatchdog.stop();
        taskAbort.dispose();
        borrowedForegroundAgentIds.delete(lifecycle.agentId);

        let completedClaimed = false;
        registry.update(lifecycle.agentId, (task) => {
          if (task.executionId !== lifecycle.executionId || isTerminalRuntimeTask(task))
            return task;
          completedClaimed = true;
          return {
            ...withoutRuntimeMessageState(task),
            status: "completed",
            completedAt: new Date(),
            output: completed.output,
            usage: {
              durationMs: completed.output.totalDurationMs,
              modelUsage: completed.output.usage,
              toolUseCount: completed.output.totalToolUseCount,
              totalTokens: completed.output.totalTokens,
            },
          };
        });
        if (!completedClaimed) {
          throw createSubagentStoppedByUserError(lifecycle, request);
        }
        await writeCompletedAgentArtifacts(lifecycle, request, completed.output);

        await emitSubagentEvent(
          options,
          SessionEventType.SubagentStopped,
          request,
          lifecycle.runTraceContext,
          {
            agentId: lifecycle.agentId,
            executionId: lifecycle.executionId,
            agentType: request.agentType,
            childSessionId: lifecycle.childSessionId,
            parentToolCallId: request.parentToolCallId,
            status: "completed",
            totalDurationMs: completed.output.totalDurationMs,
            totalToolUseCount: completed.output.totalToolUseCount,
            totalTokens: completed.output.totalTokens,
          },
        );

        options.logger?.info("Explore subagent completed", {
          ...traceContextToLogContext(lifecycle.runTraceContext),
          agentId: lifecycle.agentId,
          durationMs: completed.output.totalDurationMs,
          event: "subagent.completed",
          module: "core.subagent",
          status: "completed",
          totalToolUseCount: completed.output.totalToolUseCount,
          totalTokens: completed.output.totalTokens,
        });

        return completed.output;
      } catch (error) {
        activityWatchdog.stop();
        taskAbort.dispose();
        borrowedForegroundAgentIds.delete(lifecycle.agentId);
        if (
          registry.get(lifecycle.agentId)?.executionId === lifecycle.executionId &&
          registry.get(lifecycle.agentId)?.status === "killed"
        ) {
          // Root cause of the bug: after a single-item stop committed killed, the late rejection of the abort guard would overwrite it as failed.
          // End only the original Agent tool, do not cancel the parent turn, and do not pass it off as completed.
          throw createSubagentStoppedByUserError(lifecycle, request);
        }
        if (
          registry.get(lifecycle.agentId)?.executionId === lifecycle.executionId &&
          isTerminalRuntimeTask(registry.get(lifecycle.agentId)!)
        ) {
          throw error;
        }
        const totalDurationMs = Date.now() - lifecycle.startedAt;
        // Reason for the fix (2026-11-09): this used to read error.message directly. The child turn throws a Turn failure wrapper,
        // message is "Turn execution failed", and the provider original is in cause; so the task error (read by TaskOutput),
        // metadata.json, the output file and SubagentStopped all had only the wrapper text. As with background failure, take the root-cause original.
        const errorMessage =
          error instanceof Error ? selectExecutionErrorMessage(error) : String(error);
        let failedClaimed = false;
        registry.update(lifecycle.agentId, (task) => {
          if (task.executionId !== lifecycle.executionId || isTerminalRuntimeTask(task))
            return task;
          failedClaimed = true;
          return {
            ...withoutRuntimeMessageState(task),
            status: "failed",
            completedAt: new Date(),
            error: errorMessage,
            usage: { durationMs: totalDurationMs },
          };
        });
        if (!failedClaimed) throw error;
        await writeFailedAgentArtifacts(lifecycle, request, errorMessage);
        await emitForegroundSubagentFailed(
          options,
          request,
          lifecycle,
          totalDurationMs,
          errorMessage,
        );

        // Reason for the fix (2026-11-09): agentId used to be written only in the context of the wrapper below, and the executor does not give context
        // to the model; and when the child turn's error was itself a CoreError it was passed through directly. So the parent model got only the provider original,
        // and could not use SendMessage to continue a subagent that had already run many steps. The task is already recorded as failed, and the handoff data is attached to the thrown error.
        const usage = aggregateModelUsage(runModelEvents);
        const handback = {
          agentId: lifecycle.agentId,
          report: findLatestSubagentStepText(runModelEvents),
          // The handoff schema requires non-negative; when the wall clock is set back the duration is negative, and the whole handoff (including agentId) must not be dropped by validation.
          totalDurationMs: Math.max(0, totalDurationMs),
          totalToolUseCount: countSubagentStepToolCalls(runModelEvents),
          ...(usage?.totalTokens === undefined ? {} : { totalTokens: usage.totalTokens }),
        };
        if (isCoreError(error)) {
          throw withAgentFailureHandback(error, handback);
        }

        throw withAgentFailureHandback(
          createCoreError(CoreErrorType.ToolExecutionFailed, "Explore subagent failed", {
            cause: error instanceof Error ? error : undefined,
            // This layer describes only the lifecycle failure of the parent Agent toolcall; the real provider/model
            // error is in the cause chain, and should be the main summary for the UI hover and the parent model's tool result.
            context: withErrorPayloadRole(
              {
                code: AgentErrorCode.CHILD_RUNTIME_FAILED,
                agentId: lifecycle.agentId,
                agentType: request.agentType,
                parentToolCallId: request.parentToolCallId,
              },
              ErrorPayloadRole.Wrapper,
            ),
            recoverable: true,
          }),
          handback,
        );
      } finally {
        activityWatchdog.stop();
        autoBackgroundTimer?.cancel();
      }
    },

    async start(
      rawRequest: SubagentStartRequest,
      startOptions?: SubagentStartOptions,
    ): Promise<AgentBackgroundedOutput> {
      const { profile, request } = resolveAgentProfileForRequest(getProfiles(), rawRequest);
      const lifecycle = createSubagentLifecycle(options, request, profile);
      const startedAt = new Date(lifecycle.startedAt);
      const output = createAgentBackgroundedOutput(request, lifecycle);

      registry.register(
        createRuntimeTaskSnapshot({
          isBackgrounded: true,
          lifecycle,
          request,
          startedAt,
          status: "running",
        }),
      );
      try {
        await writeAgentMetadataFile(lifecycle, request, "running");
      } catch (error) {
        // On setup failure remove the registry record, to avoid a fake running background task.
        registry.remove(lifecycle.agentId);
        throw error;
      }

      const taskAbort = createSubagentTaskAbortController(abortControllers, lifecycle.agentId);
      if (startOptions?.signal?.aborted) {
        taskAbort.abort(startOptions.signal.reason);
      }
      const readyGate = createSubagentSessionReadyGate();
      void track(
        runBackgroundAgent(
          options,
          request,
          lifecycle,
          registry,
          {
            signal: taskAbort.signal,
            ...(startOptions?.model ? { model: startOptions.model } : {}),
            ...(startOptions?.modelOverride ? { modelOverride: startOptions.modelOverride } : {}),
          },
          {
            onSessionReady: async () => {
              await emitSubagentEvent(
                options,
                SessionEventType.SubagentSpawned,
                request,
                lifecycle.runTraceContext,
                {
                  agentId: lifecycle.agentId,
                  taskId: lifecycle.agentId,
                  executionId: lifecycle.executionId,
                  agentType: request.agentType,
                  background: true,
                  childSessionId: lifecycle.childSessionId,
                  description: request.description,
                  prompt: request.prompt,
                  parentToolCallId: request.parentToolCallId,
                  status: "running",
                  allowedTools: [...resolveAllowedTools(profile, options)],
                  outputFile: lifecycle.outputFile,
                  model: profile.modelSelection
                    ? `${profile.modelSelection.providerId}/${profile.modelSelection.modelId}`
                    : undefined,
                },
              );
              startOptions?.onChildSessionReady?.({
                agentId: lifecycle.agentId,
                childSessionId: lifecycle.childSessionId,
                outputFile: lifecycle.outputFile,
              });
              readyGate.resolve();
            },
            onSessionStartFailed: readyGate.reject,
          },
          taskAbort.dispose,
        ),
        true,
      );
      try {
        await readyGate.promise;
      } catch (error) {
        taskAbort.abort(error);
        registry.remove(lifecycle.agentId);
        throw error;
      }

      options.logger?.info("Explore subagent background task started", {
        ...traceContextToLogContext(lifecycle.runTraceContext),
        agentId: lifecycle.agentId,
        agentType: request.agentType,
        event: "subagent.background.started",
        module: "core.subagent",
        parentToolCallId: request.parentToolCallId,
        status: "started",
      });
      return output;
    },

    async getTask(taskId: string): Promise<SubagentTaskSnapshot | undefined> {
      return registry.get(taskId);
    },

    async backgroundTask(taskId: string): Promise<SubagentTaskSnapshot | undefined> {
      if (borrowedForegroundAgentIds.has(taskId)) {
        return registry.get(taskId);
      }
      registry.requestBackground(taskId);
      return registry.get(taskId);
    },

    async waitForTask(
      taskId: string,
      waitOptions?: SubagentWaitOptions,
    ): Promise<SubagentTaskSnapshot | undefined> {
      return registry.waitForTerminal(taskId, { signal: waitOptions?.signal });
    },

    async stopTask(
      taskId: string,
      stopOptions?: SubagentStopOptions,
    ): Promise<SubagentTaskSnapshot | undefined> {
      if (stopOptions?.signal?.aborted) {
        throw stopOptions.signal.reason ?? new Error("Subagent stop aborted");
      }
      const task = registry.get(taskId);
      if (!task || task.type !== "local_agent") return undefined;
      if (
        stopOptions?.expectedExecutionId !== undefined &&
        task.executionId !== stopOptions.expectedExecutionId
      )
        return undefined;
      if (isTerminalRuntimeTask(task)) return undefined;

      const stopped = createBackgroundStoppedTask(registry, task, stopOptions?.initiator);
      if (!stopped) return undefined;
      // A final-state update wakes waiters and cleans the map, so the controller reference of this execution must be held first.
      const controller = abortControllers.get(taskId);
      let claimed = false;
      registry.update(taskId, (current) => {
        if (current !== stopped.previousTask || isTerminalRuntimeTask(current)) return current;
        claimed = true;
        return stopped.task;
      });
      if (!claimed) return undefined;
      const abortTask = (): void => {
        controller?.abort(new Error(`${BACKGROUND_AGENT_STOPPED_STATE.message}: ${taskId}`));
        if (abortControllers.get(taskId) === controller) abortControllers.delete(taskId);
      };
      try {
        return await finalizeBackgroundStopped(options, registry, stopped, abortTask);
      } finally {
        abortTask();
      }
    },

    async sendMessage(
      request: SubagentSendMessageRequest,
      sendOptions?: SubagentSendMessageOptions,
    ): Promise<SubagentSendMessageResult> {
      return sendMessageToLocalAgent(
        options,
        getProfiles,
        registry,
        abortControllers,
        request,
        sendOptions,
        track,
        (childSessionId) => liveChildRuns.has(childSessionId),
      );
    },
  };

  // Background detaches only from the parent turn; the owner always holds the real execution and wrap-up chain, and the abort guard returning must not be taken as close being complete.
  const admit =
    <A extends unknown[], R>(operation: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> => {
      if (closed) return Promise.reject(new Error("Subagent owner is closed"));
      return track(operation(...args));
    };
  return {
    ...port,
    launch: admit(port.launch),
    run: admit(port.run),
    start: admit(port.start),
    sendMessage: admit(port.sendMessage!),
    close: () => {
      closed = true;
      closePromise ??= (async () => {
        // Along the single-task stop chain, commit the final state first and then cancel, so the abort guard and the stop entry do not race to publish the final state.
        // Initiate all stops in parallel; even if one final-state write fails, the owner cancel must still be broadcast.
        const stopped = await Promise.allSettled(
          Object.values(registry.all())
            .filter((task) => task.type === "local_agent" && !isTerminalRuntimeTask(task))
            .map((task) => port.stopTask!(task.taskId)),
        );
        shutdown.abort(new Error("Session runtime closed"));
        for (const controller of abortControllers.values())
          controller.abort(shutdown.signal.reason);
        while (pending.size > 0) await Promise.allSettled(pending);
        // A release failure belongs to this attempt; it must not be written into the permanent event error ledger, otherwise a successful retry could not close it.
        const errors = [...cleanupErrors];
        try {
          await options.closeOwnedRuntimes?.();
        } catch (error) {
          errors.push(error);
        }
        for (const result of stopped) if (result.status === "rejected") errors.push(result.reason);
        if (errors.length > 0) throw new AggregateError(errors, "Subagent cleanup failed");
      })().catch((error) => {
        closePromise = undefined;
        throw error;
      });
      return closePromise;
    },
  };
}

interface SubagentLifecycle {
  agentId: string;
  executionId: string;
  childSessionId: SessionId;
  metadataFile: string;
  outputFile: string;
  taskOutputFile: string;
  profile: AgentProfile;
  startedAt: number;
  runTraceContext: TraceContext;
  childTraceContext: TraceContext;
}

type AgentProfileResolution =
  | { kind: "matched"; profile: AgentProfile }
  | { availableAgentTypes: readonly string[]; kind: "not_found" }
  | {
      availableAgentTypes: readonly string[];
      kind: "ambiguous";
      matches: readonly string[];
    };

interface AutoBackgroundTimer {
  cancel(): void;
  promise: Promise<{ kind: "backgrounded" | "ignored" }>;
}

interface SubagentTaskAbortHandle {
  abort(reason?: unknown): void;
  detachParent(): void;
  dispose(): void;
  signal: AbortSignal;
}

function createSubagentTaskAbortController(
  abortControllers: Map<string, AbortController>,
  agentId: string,
  parentSignal?: AbortSignal,
  decideInputPreemption?: () => InputPreemptionHandling,
): SubagentTaskAbortHandle {
  const controller = new AbortController();
  abortControllers.set(agentId, controller);
  const onParentAbort = (): void => {
    const reason = parentSignal?.reason;
    // Immediate-send preemption and judged as wait: the child already moved to the background and is not cancelled with the parent.
    if (isInputPreemptionAbortReason(reason) && decideInputPreemption?.() === "wait") return;
    controller.abort(reason ?? new Error(`Subagent task aborted: ${agentId}`));
  };
  if (parentSignal?.aborted) {
    onParentAbort();
  } else {
    parentSignal?.addEventListener("abort", onParentAbort, { once: true });
  }

  const detachParent = (): void => {
    parentSignal?.removeEventListener("abort", onParentAbort);
  };
  const dispose = (): void => {
    detachParent();
    if (abortControllers.get(agentId) === controller) {
      abortControllers.delete(agentId);
    }
  };

  return {
    abort: (reason?: unknown) => controller.abort(reason),
    detachParent,
    dispose,
    signal: controller.signal,
  };
}

function normalizeAutoBackgroundMs(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.trunc(value);
}

function createAutoBackgroundTimer(
  registry: RuntimeTaskRegistry,
  agentId: string,
  timeoutMs: number,
  signal?: AbortSignal,
): AutoBackgroundTimer {
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resolvePromise!: (value: { kind: "backgrounded" | "ignored" }) => void;

  const complete = (value: { kind: "backgrounded" | "ignored" }): void => {
    if (finished) return;
    finished = true;
    if (timer) clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    resolvePromise(value);
  };
  const onAbort = (): void => {
    complete({ kind: "ignored" });
  };
  const promise = new Promise<{ kind: "backgrounded" | "ignored" }>((resolve) => {
    resolvePromise = resolve;
    if (signal?.aborted) {
      complete({ kind: "ignored" });
      return;
    }

    timer = setTimeout(() => {
      complete({
        kind: registry.requestBackground(agentId) ? "backgrounded" : "ignored",
      });
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

  return {
    cancel: () => complete({ kind: "ignored" }),
    promise,
  };
}

function resolveAgentProfileForRequest(
  profiles: readonly AgentProfile[],
  request: SubagentRunRequest,
): { profile: AgentProfile; request: SubagentRunRequest } {
  const resolution = resolveAgentProfileByType(profiles, request.agentType);
  if (resolution.kind === "matched") {
    const { profile } = resolution;
    return {
      profile,
      request:
        profile.name === request.agentType
          ? request
          : {
              ...request,
              // The model may write subagent_type approximately by case/separator; the later
              // toolset, events and metadata all depend on the canonical agentType, which must be converged uniformly at the entry.
              agentType: profile.name,
            },
    };
  }

  if (resolution.kind === "ambiguous") {
    throw createCoreError(
      CoreErrorType.ToolExecutionFailed,
      [
        `Agent type '${request.agentType}' is ambiguous`,
        `matches ${resolution.matches.join(", ")}`,
        `Use the exact name: ${resolution.matches.join(" or ")}`,
      ].join(" — "),
      {
        context: {
          code: AgentErrorCode.UNKNOWN_AGENT_TYPE,
          agentType: request.agentType,
          matches: resolution.matches,
          parentToolCallId: request.parentToolCallId,
        },
        recoverable: true,
      },
    );
  }

  throw createCoreError(
    CoreErrorType.ToolExecutionFailed,
    `Agent type '${request.agentType}' not found. Available agents: ${resolution.availableAgentTypes.join(", ")}`,
    {
      context: {
        code: AgentErrorCode.UNKNOWN_AGENT_TYPE,
        agentType: request.agentType,
        availableAgentTypes: resolution.availableAgentTypes,
        parentToolCallId: request.parentToolCallId,
      },
      recoverable: true,
    },
  );
}

function resolveAgentProfileByType(
  profiles: readonly AgentProfile[],
  requestedAgentType: string,
): AgentProfileResolution {
  const exact = profiles.find((candidate) => candidate.name === requestedAgentType);
  if (exact) return { kind: "matched", profile: exact };

  const availableAgentTypes = profiles.map((profile) => profile.name);

  const requestedNormalized = normalizeAgentTypeForMatch(requestedAgentType);
  if (!requestedNormalized) return { availableAgentTypes, kind: "not_found" };

  const normalizedMatches = profiles.filter(
    (candidate) => normalizeAgentTypeForMatch(candidate.name) === requestedNormalized,
  );
  if (normalizedMatches.length === 1) {
    return { kind: "matched", profile: normalizedMatches[0] };
  }
  if (normalizedMatches.length > 1) {
    return {
      availableAgentTypes,
      kind: "ambiguous",
      matches: normalizedMatches.map((profile) => profile.name),
    };
  }

  return { availableAgentTypes, kind: "not_found" };
}

function normalizeAgentTypeForMatch(agentType: string): string | undefined {
  const normalized = agentType
    .trim()
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{White_Space}\p{Pd}_]+/gu, "");
  return normalized.length > 0 ? normalized : undefined;
}

function toSubagentExecutionRequest(request: SubagentLaunchRequest): SubagentRunRequest {
  const {
    alwaysBackground: _alwaysBackground,
    runInBackground: _runInBackground,
    ...executionRequest
  } = request;
  return executionRequest;
}

function createSubagentLifecycle(
  options: ExploreSubagentPortOptions,
  request: SubagentRunRequest,
  profile: AgentProfile,
): SubagentLifecycle {
  const agentId = options.createAgentId?.() ?? `agent_${crypto.randomUUID()}`;
  const childSessionId = createSessionId(`subagent_${agentId}`);
  const startedAt = Date.now();
  const agentOutputDir = join(
    resolveAgentOutputRootDir(options.outputRootDir),
    request.sessionId,
    agentId,
  );
  const metadataFile = join(agentOutputDir, "metadata.json");
  const outputFile = join(agentOutputDir, "output.txt");
  const taskOutputFile = join(agentOutputDir, "task.output");
  const runTraceContext = createChildTraceContext(request.trace, {
    sessionId: request.sessionId,
    turnId: request.turnId,
    attributes: {
      agentId,
      agentType: request.agentType,
      parentToolCallId: request.parentToolCallId,
    },
  });
  const childTraceContext = createChildTraceContext(runTraceContext, {
    sessionId: childSessionId,
    rootSessionId: runTraceContext.rootSessionId ?? request.sessionId,
    turnId: request.turnId,
    attributes: {
      agentId,
      agentType: request.agentType,
      parentSessionId: request.sessionId,
      parentToolCallId: request.parentToolCallId,
    },
  });

  return {
    agentId,
    executionId: crypto.randomUUID(),
    childSessionId,
    metadataFile,
    outputFile,
    taskOutputFile,
    profile,
    startedAt,
    runTraceContext,
    childTraceContext,
  };
}

function createSubagentLifecycleFromTask(
  options: ExploreSubagentPortOptions,
  request: SubagentRunRequest,
  profile: AgentProfile,
  task: RuntimeTaskSnapshot,
): SubagentLifecycle | undefined {
  if (!task.childSessionId) return undefined;
  const agentId = task.agentId;
  const childSessionId = task.childSessionId;
  const startedAt = Date.now();
  // A continuation reuses the output directory fixed by this run; when the snapshot has no outputFile, derive it by the original rule (keeping the behavior from before the structured field was introduced).
  const agentOutputDir = task.outputFile
    ? dirname(task.outputFile)
    : join(resolveAgentOutputRootDir(options.outputRootDir), request.sessionId, agentId);
  const metadataFile = join(agentOutputDir, "metadata.json");
  const outputFile = join(agentOutputDir, "output.txt");
  const taskOutputFile = join(agentOutputDir, "task.output");
  const runTraceContext = createChildTraceContext(request.trace, {
    sessionId: request.sessionId,
    turnId: request.turnId,
    attributes: {
      agentId,
      agentType: request.agentType,
      parentToolCallId: request.parentToolCallId,
      resumed: true,
    },
  });
  const childTraceContext = createChildTraceContext(runTraceContext, {
    sessionId: childSessionId,
    rootSessionId: runTraceContext.rootSessionId ?? request.sessionId,
    turnId: request.turnId,
    attributes: {
      agentId,
      agentType: request.agentType,
      parentSessionId: request.sessionId,
      parentToolCallId: request.parentToolCallId,
      resumed: true,
    },
  });

  return {
    agentId,
    executionId: crypto.randomUUID(),
    childSessionId,
    metadataFile,
    outputFile,
    taskOutputFile,
    profile,
    startedAt,
    runTraceContext,
    childTraceContext,
  };
}

async function sendMessageToLocalAgent(
  options: ExploreSubagentPortOptions,
  getProfiles: () => readonly AgentProfile[],
  registry: RuntimeTaskRegistry,
  abortControllers: Map<string, AbortController>,
  request: SubagentSendMessageRequest,
  sendOptions: SubagentSendMessageOptions | undefined,
  track: <T>(work: Promise<T>, critical?: boolean) => Promise<T>,
  hasLiveChildRun: (childSessionId: SessionId) => boolean,
): Promise<SubagentSendMessageResult> {
  if (sendOptions?.signal?.aborted) {
    return createSendMessageFailure(request, `SendMessage was aborted for ${request.to}.`);
  }

  let task = registry.get(request.to);
  if (!task) {
    // Reason for the fix (2026-11-10): the registry lives only in process memory, and after a cold resume earlier subagents are not in it; it used to return not found directly,
    // and the parent model could not continue even holding the agentId from the transcript. Rebuild the final-state snapshot from metadata.json and go through the same resume path below.
    const restored = await restoreLocalAgentTaskFromRunMetadata(options, request);
    // During the file read another SendMessage may already have resumed the same target: the registry prevails, and a second runtime is not started.
    // This coordinates only calls within this process. When two processes open the same parent session at the same time, each may resume the same
    // child from the same metadata.json; the current product does not support opening the same session in several processes at once, so no cross-process lock is added (07-subagent.md, "SendMessage current scope").
    task = registry.get(request.to) ?? restored;
  }
  if (!task || task.type !== "local_agent") {
    // Text (2026-11-14, 07-subagent.md): Spark has no tool that lists contactable targets, and the second line points to the agentId in the Agent result.
    return createSendMessageFailure(
      request,
      `No agent named '${request.to}' is reachable.\nUse the agentId returned in the Agent result to message a local agent.`,
    );
  }

  const message = createRuntimeTaskPendingMessage(request);
  if (!isTerminalRuntimeTask(task)) {
    return deliverMessageToRunningAgent(registry, task, message);
  }

  // Reason for the fix (2026-11-10): this used to look only at whether the registry was final. On watchdog timeout or stop, the runner first commits
  // failed / killed, and the child runtime is still wrapping up after receiving the abort; resuming at that time would start another
  // runtime on the same child session, and the two runs would write this child session interleaved. Refuse to resume before the old run ends, and the registry final state stays unchanged.
  if (task.childSessionId !== undefined && hasLiveChildRun(task.childSessionId)) {
    options.logger?.info("Refused to resume a local agent whose previous run is still stopping", {
      ...traceContextToLogContext(request.trace),
      agentId: task.agentId,
      childSessionId: task.childSessionId,
      event: "subagent.send_message.resume_refused",
      module: "core.subagent",
      parentToolCallId: request.parentToolCallId,
      reason: "previous_run_stopping",
    });
    return createSendMessageFailure(
      request,
      `Cannot resume local agent ${task.agentId}: its previous run is still stopping. Wait a moment, then send the message again. If this keeps failing, start a new Agent instead.`,
    );
  }

  return resumeTerminalAgentInBackground(
    options,
    getProfiles(),
    registry,
    abortControllers,
    task,
    request,
    message,
    sendOptions,
    track,
  );
}

async function deliverMessageToRunningAgent(
  registry: RuntimeTaskRegistry,
  task: RuntimeTaskSnapshot,
  message: RuntimeTaskPendingMessage,
): Promise<SubagentSendMessageResult> {
  if (task.messageSink) {
    try {
      const delivery = await task.messageSink.send(message);
      return createSendMessageSuccess(task, message, delivery);
    } catch {
      registry.queueMessage(task.taskId, message);
      return createSendMessageSuccess(task, message, "queued");
    }
  }

  registry.queueMessage(task.taskId, message);
  return createSendMessageSuccess(task, message, "queued");
}

async function resumeTerminalAgentInBackground(
  options: ExploreSubagentPortOptions,
  profiles: readonly AgentProfile[],
  registry: RuntimeTaskRegistry,
  abortControllers: Map<string, AbortController>,
  task: RuntimeTaskSnapshot,
  request: SubagentSendMessageRequest,
  message: RuntimeTaskPendingMessage,
  sendOptions: SubagentSendMessageOptions | undefined,
  track: <T>(work: Promise<T>, critical?: boolean) => Promise<T>,
): Promise<SubagentSendMessageResult> {
  const profile = profiles.find((candidate) => candidate.name === task.agentType);
  if (!profile) {
    return createSendMessageFailure(
      request,
      `Cannot resume local agent ${task.agentId}: profile ${task.agentType} is unavailable.`,
    );
  }

  const resumeRequest: SubagentRunRequest = {
    sessionId: request.sessionId,
    turnId: request.turnId,
    parentToolCallId: request.parentToolCallId,
    agentType: task.agentType,
    // The summary is used only for preview and does not change the task description.
    // Reason for the fix: when resuming used the summary as the description, both the completion notification and the card title became the summary of this message.
    description: task.description,
    prompt: request.message,
    workingDirectory: request.workingDirectory,
    workspaceRoot: request.workspaceRoot,
    trace: request.trace,
  };
  const lifecycle = createSubagentLifecycleFromTask(options, resumeRequest, profile, task);
  if (!lifecycle) {
    return createSendMessageFailure(
      request,
      `Cannot resume local agent ${task.agentId}: missing child session id.`,
    );
  }
  const startedAt = new Date(lifecycle.startedAt);
  const previousTask = task;
  registry.register(
    createRuntimeTaskSnapshot({
      isBackgrounded: true,
      lifecycle,
      request: resumeRequest,
      startedAt,
      status: "running",
    }),
  );
  try {
    await writeAgentMetadataFile(lifecycle, resumeRequest, "running", {
      resumedAt: new Date().toISOString(),
      resumedFromMessageId: message.id,
    });
  } catch (error) {
    // A SendMessage resume setup failure must not overwrite the original terminal task;
    // restore the old snapshot, so a new turn that never started does not get stuck as running.
    registry.register(previousTask);
    throw error;
  }

  const taskAbort = createSubagentTaskAbortController(abortControllers, lifecycle.agentId);
  const readyGate = createSubagentSessionReadyGate();
  void track(
    runBackgroundAgent(
      options,
      resumeRequest,
      lifecycle,
      registry,
      {
        signal: taskAbort.signal,
        model: sendOptions?.model,
        modelOverride: sendOptions?.modelOverride,
      },
      {
        resumeFromStore: true,
        onSessionReady: async () => {
          await emitSubagentEvent(
            options,
            SessionEventType.SubagentSpawned,
            resumeRequest,
            lifecycle.runTraceContext,
            {
              agentId: lifecycle.agentId,
              taskId: lifecycle.agentId,
              executionId: lifecycle.executionId,
              agentType: resumeRequest.agentType,
              background: true,
              childSessionId: lifecycle.childSessionId,
              description: resumeRequest.description,
              outputFile: lifecycle.outputFile,
              parentToolCallId: resumeRequest.parentToolCallId,
              prompt: resumeRequest.prompt,
              resumed: true,
              status: "running",
            },
          );
          readyGate.resolve();
        },
        onSessionStartFailed: readyGate.reject,
      },
      taskAbort.dispose,
    ),
    true,
  );
  try {
    await readyGate.promise;
  } catch (error) {
    taskAbort.abort(error);
    registry.register(previousTask);
    throw error;
  }
  // The terminal state belongs to the old snapshot, but the resume output path belongs to the new lifecycle;
  // the optional outputFile of the old snapshot must not be used for this provider-visible result.
  return createSendMessageSuccess(
    { ...task, outputFile: lifecycle.outputFile },
    message,
    "resumed_background",
  );
}

/**
 * After a cold resume the registry does not have this subagent: from the output file recorded by the parent transcript, read metadata.json in the same directory to rebuild the final-state snapshot,
 * for SendMessage to continue. metadata.json is the only final state kept across processes (see readSubagentRunMetadata); the index comes only from this session's
 * transcript, so only subagents of this session can be found again.
 * The snapshot is not written into the registry first: the resume path registers running synchronously, and on failure writes it back as the old snapshot.
 */
async function restoreLocalAgentTaskFromRunMetadata(
  options: ExploreSubagentPortOptions,
  request: SubagentSendMessageRequest,
): Promise<RuntimeTaskSnapshot | undefined> {
  // Write only one info per recovery: the result or the reason for not resuming. It reaches here only when the registry does not have the target (after a cold resume, wrong to), so the frequency is very low.
  const log = (outcome: string, context: Record<string, unknown> = {}) =>
    options.logger?.info("Local agent cold restore from run metadata", {
      ...traceContextToLogContext(request.trace),
      agentId: request.to,
      event: "subagent.send_message.cold_restore",
      module: "core.subagent",
      outcome,
      parentToolCallId: request.parentToolCallId,
      ...context,
    });
  // Reason for the fix (2026-11-10): it used to derive <outputRootDir>/<parent session>/<agentId> from the current config, and a user who changed the storage config could not find it;
  // now only the output file recorded in the parent transcript is used, and the path has just this one source.
  const outputFile = options.findTranscriptAgentOutputFile?.(request.to);
  if (!outputFile) {
    log("not_in_transcript");
    return undefined;
  }
  const run = await readSubagentRunMetadata({ agentId: request.to, outputFile });
  if (!run) {
    log("no_metadata");
    return undefined;
  }
  if (!run.childSessionId || !run.profileId || run.parentSessionId !== request.sessionId) {
    // Record the field names that do not match: to tell whether metadata.json lacks a field or belongs to another parent session.
    const mismatch = Object.entries({
      childSessionId: !run.childSessionId,
      parentSessionId: run.parentSessionId !== request.sessionId,
      profileId: !run.profileId,
    }).flatMap(([field, wrong]) => (wrong ? [field] : []));
    log("metadata_mismatch", { mismatch });
    return undefined;
  }
  const childUpdatedAt = await options.readChildSessionUpdatedAt?.(run.childSessionId);
  // When the child session does not exist, it cannot be continued from history.
  if (options.readChildSessionUpdatedAt && childUpdatedAt === undefined) {
    log("child_session_missing", { childSessionId: run.childSessionId });
    return undefined;
  }
  const status = restoredTaskStatus(run.status, childUpdatedAt);
  if (!status) {
    log("may_be_running_elsewhere", { childSessionId: run.childSessionId, childUpdatedAt });
    return undefined;
  }
  // This only rebuilds the snapshot: a later resume may still fail (for example the profile is no longer available), so it is not called restored.
  log("snapshot_rebuilt", {
    childSessionId: run.childSessionId,
    metadataStatus: run.status,
    restoredStatus: status,
  });
  // Fill only the fields the resume path reads: resume registers a new running snapshot synchronously, and this one is written back to the registry only when resume fails.
  // outputFile must be carried: the resumed run writes metadata.json by its directory, otherwise it would write to the directory of the current config, and the one recorded in the transcript
  // would stay in the old state, and the next cold resume would read an outdated final state.
  return {
    taskId: request.to,
    agentId: request.to,
    agentType: run.profileId,
    childSessionId: run.childSessionId,
    description: run.description ?? "",
    isBackgrounded: true,
    notified: true,
    outputFile,
    parentSessionId: request.sessionId,
    startedAt: new Date(),
    status,
    taskType: "local_agent",
    type: "local_agent",
  };
}

function restoredTaskStatus(
  status: SubagentRunMetadataStatus,
  childUpdatedAt: number | undefined,
): RuntimeTaskSnapshot["status"] | undefined {
  switch (status) {
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "stopped":
      return "killed";
    case "running":
      // That run did not write a final state. Only a child that stopped writing before this process started was interrupted by process exit (judged with the same write time as
      // the interruption reconciliation at resume, see collectPreviousRuntimeAgentInterruptions); otherwise another process may still be running it, so do not resume.
      // The reconciliation also requires the child to have no final state, which is not required here: when the child already has a last result it is still resumed as failed, and continuation is unaffected,
      // only the success text says stopped (failed).
      return childUpdatedAt !== undefined && childUpdatedAt < performance.timeOrigin
        ? "failed"
        : undefined;
  }
}

function createRuntimeTaskPendingMessage(
  request: SubagentSendMessageRequest,
): RuntimeTaskPendingMessage {
  return {
    id: `msg_${crypto.randomUUID()}`,
    isMeta: true,
    message: request.message,
    origin: {
      kind: "coordinator",
      toolCallId: String(request.parentToolCallId),
    },
    queuedAt: new Date(),
    summary: request.summary,
    traceContext: request.trace,
  };
}

function createSendMessageSuccess(
  task: Pick<RuntimeTaskSnapshot, "agentId" | "outputFile" | "status" | "taskId">,
  message: RuntimeTaskPendingMessage,
  delivery: NonNullable<SubagentSendMessageResult["delivery"]>,
): SubagentSendMessageResult {
  const providerMessage =
    delivery === "queued"
      ? `Message queued for delivery to ${task.agentId} at its next tool round.`
      : delivery === "resumed_background"
        ? `Agent "${task.agentId}" was stopped (${task.status}); resumed it in the background with your message. You'll be notified when it finishes. Output: ${task.outputFile}`
        : `Message ${message.id} was sent to its active turn for local agent ${task.agentId}.`;
  return {
    status: "success",
    messageId: message.id,
    delivery,
    agentId: task.agentId,
    taskId: task.taskId,
    outputFile: task.outputFile,
    message: providerMessage,
  };
}

function createSendMessageFailure(
  request: SubagentSendMessageRequest,
  error: string,
): SubagentSendMessageResult {
  return {
    status: "failed",
    messageId: `msg_${crypto.randomUUID()}`,
    agentId: request.to,
    error,
    message: error,
  };
}

async function runAgentToCompletion(
  options: ExploreSubagentPortOptions,
  request: SubagentRunRequest,
  lifecycle: SubagentLifecycle,
  registry: RuntimeTaskRegistry,
  runOptions?: SubagentRunOptions,
  monitorOptions: { onEvent?: (event: SessionEvent) => void; reportActivity?: () => void } = {},
  executionOptions: SubagentExecutionOptions = {},
): Promise<{ events: SessionEvent[]; output: AgentCompletedOutput }> {
  let sessionReady = false;
  const notifySessionReady = async () => {
    if (sessionReady) return;
    await executionOptions.onSessionReady?.();
    sessionReady = true;
  };
  const childResult = await options.runExploreAgent(
    {
      agentId: lifecycle.agentId,
      executionId: lifecycle.executionId,
      agentType: request.agentType,
      allowedTools: resolveAllowedTools(lifecycle.profile, options),
      // The child tool of an explicit background Agent is mirrored to the parent session;
      // losing this source in the past made the parent turn wrongly close a still-running child tool as a foreground orphan. Here the
      // getter must be kept, so that when a foreground run later moves to the background each mirror event reads the current registry value,
      // instead of continuing to carry the false snapshot from when the child started.
      get background() {
        return registry.get(lifecycle.agentId)?.isBackgrounded === true;
      },
      disallowedTools: lifecycle.profile.disallowedTools,
      sessionId: lifecycle.childSessionId,
      description: request.description,
      maxTurns: lifecycle.profile.maxTurns,
      onEvent: monitorOptions.onEvent,
      onSessionReady: notifySessionReady,
      permissionMode: lifecycle.profile.permissionMode,
      prompt: request.prompt,
      profile: lifecycle.profile,
      registerMessageSink: createMessageSinkRegistration(options, lifecycle, registry),
      reportActivity: monitorOptions.reportActivity,
      resumeFromStore: executionOptions.resumeFromStore,
      systemPrompt: lifecycle.profile.systemPrompt,
      workingDirectory: request.workingDirectory,
      workspaceRoot: request.workspaceRoot,
      traceContext: lifecycle.childTraceContext,
    },
    runOptions,
  );
  // Test stubs and old injected implementations may not actively call the readiness hook yet; the real AgentRuntime calls it after
  // persist. The fallback only guarantees compatibility, and does not change the persist-before-spawn order of the production chain.
  await notifySessionReady();

  const usage = aggregateModelUsage(childResult.events);
  const totalTokens = usage?.totalTokens;
  const totalToolUseCount = resolveSubagentToolUseCount(childResult.events);
  const totalDurationMs = Date.now() - lifecycle.startedAt;

  const output: AgentCompletedOutput = {
    status: "completed",
    agentId: lifecycle.agentId,
    agentType: request.agentType,
    description: request.description,
    prompt: request.prompt,
    content: [
      {
        type: "text",
        text: resolveSubagentReport(childResult),
      },
    ],
    totalToolUseCount,
    totalDurationMs,
    ...(totalTokens === undefined ? {} : { totalTokens }),
    ...(usage === undefined ? {} : { usage }),
  };

  return { events: childResult.events, output };
}

function createSubagentActivityWatchdog(options: {
  abort: (reason?: unknown) => void;
  lifecycle: SubagentLifecycle;
  logger?: Logger;
  request: SubagentRunRequest;
  signal: AbortSignal;
  timeoutMs: number;
}): {
  reportActivity: () => void;
  start: () => void;
  stop: () => void;
} {
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) {
    return {
      reportActivity: () => {},
      start: () => {},
      stop: () => {},
    };
  }

  let lastActivityAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const clear = () => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  // Root cause of the bug: stop() cleared only the current timer, and after moving to the background the child still held reportActivity, and the next child event
  // would reattach the foreground idle abort; a background Agent that then stayed silent for one window was killed as a failure. It is permanently disabled after stop,
  // and background no-progress is reported to the parent session only by background-stall, without aborting.
  const stop = () => {
    stopped = true;
    clear();
  };

  const schedule = () => {
    clear();
    if (stopped || options.signal.aborted) return;
    timer = setTimeout(() => {
      const idleMs = Date.now() - lastActivityAt;
      const error = createCoreError(
        CoreErrorType.ToolTimeout,
        `Subagent was inactive for ${options.timeoutMs}ms`,
        {
          context: {
            code: AgentErrorCode.CHILD_RUNTIME_FAILED,
            agentId: options.lifecycle.agentId,
            agentType: options.request.agentType,
            idleMs,
            parentToolCallId: options.request.parentToolCallId,
            timeoutMs: options.timeoutMs,
          },
          recoverable: true,
          retryable: true,
        },
      );
      options.logger?.warn("Explore subagent activity watchdog fired", {
        ...traceContextToLogContext(options.lifecycle.runTraceContext),
        agentId: options.lifecycle.agentId,
        agentType: options.request.agentType,
        event: "subagent.activity_timeout",
        idleMs,
        module: "core.subagent",
        parentToolCallId: options.request.parentToolCallId,
        status: "failed",
        timeoutMs: options.timeoutMs,
      });
      options.abort(error);
    }, options.timeoutMs);
  };

  const reportActivity = () => {
    lastActivityAt = Date.now();
    schedule();
  };

  return {
    reportActivity,
    start: reportActivity,
    stop,
  };
}

function guardSubagentPromiseWithAbort<T>(
  promise: Promise<T>,
  request: SubagentRunRequest,
  lifecycle: SubagentLifecycle,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return promise;

  // A child runtime or model adapter may never settle after abort; the outer Agent must listen to
  // the parent signal itself, otherwise the `Agent` tool would stay in running until the user manually presses Stop.
  return new Promise<T>((resolve, reject) => {
    let settled = false;

    const settle = (callback: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abortHandler);
      callback();
    };

    const abortHandler = () => {
      if (isCoreError(signal.reason)) {
        settle(() => reject(signal.reason));
        return;
      }
      settle(() =>
        reject(
          createCoreError(
            CoreErrorType.ToolCancelled,
            "Agent was cancelled before the subagent returned findings or background launch completed",
            {
              cause: signal.reason instanceof Error ? signal.reason : undefined,
              context: {
                code: AgentErrorCode.CHILD_RUNTIME_FAILED,
                agentId: lifecycle.agentId,
                taskId: lifecycle.agentId,
                executionId: lifecycle.executionId,
                agentType: request.agentType,
                parentToolCallId: request.parentToolCallId,
              },
              recoverable: true,
            },
          ),
        ),
      );
    };

    promise.then(
      (completed) => settle(() => resolve(completed)),
      (error: unknown) => settle(() => reject(error)),
    );

    if (signal.aborted) {
      abortHandler();
      return;
    }
    signal.addEventListener("abort", abortHandler, { once: true });
  });
}

async function runBackgroundAgent(
  options: ExploreSubagentPortOptions,
  request: SubagentRunRequest,
  lifecycle: SubagentLifecycle,
  registry: RuntimeTaskRegistry,
  runOptions?: SubagentRunOptions,
  executionOptions: SubagentExecutionOptions = {},
  onSettled?: () => void,
): Promise<void> {
  let sessionReady = false;
  const runModelEvents: SessionEvent[] = [];
  try {
    if (isTerminalRuntimeTask(registry.get(lifecycle.agentId) ?? { status: "lost" })) {
      executionOptions.onSessionStartFailed?.(new Error("Subagent stopped during startup"));
      return;
    }
    runOptions?.signal?.throwIfAborted();
    const completed = await runAgentToCompletion(
      options,
      request,
      lifecycle,
      registry,
      runOptions,
      { onEvent: collectRunModelEvents(lifecycle, runModelEvents) },
      {
        ...executionOptions,
        onSessionReady: async () => {
          await executionOptions.onSessionReady?.();
          sessionReady = true;
        },
      },
    );
    await finalizeBackgroundCompletion(options, request, lifecycle, registry, completed);
  } catch (error) {
    if (!sessionReady) {
      executionOptions.onSessionStartFailed?.(error);
      return;
    }
    await finalizeBackgroundFailure(options, request, lifecycle, registry, error, runModelEvents);
  } finally {
    onSettled?.();
  }
}

interface SubagentExecutionOptions {
  resumeFromStore?: boolean;
  onSessionReady?: () => Promise<void>;
  onSessionStartFailed?: (error: unknown) => void;
}

function createSubagentSessionReadyGate(): {
  promise: Promise<void>;
  reject(error: unknown): void;
  resolve(): void;
} {
  let resolvePromise!: () => void;
  let rejectPromise!: (error: unknown) => void;
  const promise = new Promise<void>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  let settled = false;
  return {
    promise,
    reject: (error) => {
      if (settled) return;
      settled = true;
      rejectPromise(error);
    },
    resolve: () => {
      if (settled) return;
      settled = true;
      resolvePromise();
    },
  };
}

function createMessageSinkRegistration(
  options: ExploreSubagentPortOptions,
  lifecycle: SubagentLifecycle,
  registry: RuntimeTaskRegistry,
): (sink: RuntimeTaskMessageSink) => void {
  return (sink) => {
    registry.update(lifecycle.agentId, (task) => ({
      ...task,
      messageSink: sink,
    }));
    void flushPendingMessages(options, lifecycle, registry, sink);
  };
}

async function flushPendingMessages(
  options: ExploreSubagentPortOptions,
  lifecycle: SubagentLifecycle,
  registry: RuntimeTaskRegistry,
  sink: RuntimeTaskMessageSink,
): Promise<void> {
  const pending = registry.drainMessages(lifecycle.agentId);
  for (let index = 0; index < pending.length; index++) {
    const message = pending[index];
    if (!message) continue;
    try {
      await sink.send(message);
    } catch (error) {
      for (const undelivered of pending.slice(index)) {
        registry.queueMessage(lifecycle.agentId, undelivered);
      }
      options.logger?.warn("Failed to flush pending subagent message", {
        ...traceContextToLogContext(lifecycle.runTraceContext),
        agentId: lifecycle.agentId,
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "subagent.message.flush.failed",
        module: "core.subagent",
        status: "failed",
      });
      return;
    }
  }
}

function createRuntimeTaskSnapshot(input: {
  isBackgrounded: boolean;
  lifecycle: SubagentLifecycle;
  request: SubagentRunRequest;
  startedAt: Date;
  status: RuntimeTaskSnapshot["status"];
}): RuntimeTaskSnapshot {
  return {
    taskId: input.lifecycle.agentId,
    executionId: input.lifecycle.executionId,
    agentId: input.lifecycle.agentId,
    agentType: input.request.agentType,
    childSessionId: input.lifecycle.childSessionId,
    description: input.request.description,
    isBackgrounded: input.isBackgrounded,
    outputFile: input.lifecycle.outputFile,
    parentToolCallId: input.request.parentToolCallId,
    parentSessionId: input.request.sessionId,
    prompt: input.request.prompt,
    startedAt: input.startedAt,
    status: input.status,
    taskType: "local_agent",
    traceContext: input.lifecycle.runTraceContext,
    type: "local_agent",
    turnId: input.request.turnId,
  };
}

function withoutRuntimeMessageState(task: RuntimeTaskSnapshot): RuntimeTaskSnapshot {
  const { messageSink: _messageSink, pendingMessages: _pendingMessages, ...snapshot } = task;
  return snapshot;
}

function createAgentBackgroundedOutput(
  request: SubagentRunRequest,
  lifecycle: SubagentLifecycle,
): AgentBackgroundedOutput {
  return {
    status: "async_launched",
    isAsync: true,
    agentId: lifecycle.agentId,
    agentType: request.agentType,
    description: request.description,
    prompt: request.prompt,
    childSessionId: lifecycle.childSessionId,
    backgroundTaskId: lifecycle.agentId,
    outputFile: lifecycle.outputFile,
    canReadOutputFile: request.callerCanReadOutputFile === true,
  };
}

async function finalizeBackgroundCompletion(
  options: ExploreSubagentPortOptions,
  request: SubagentRunRequest,
  lifecycle: SubagentLifecycle,
  registry: RuntimeTaskRegistry,
  completed: { output: AgentCompletedOutput },
): Promise<void> {
  const current = registry.get(lifecycle.agentId);
  if (!current || current.executionId !== lifecycle.executionId || isTerminalRuntimeTask(current))
    return;

  await writeCompletedAgentArtifacts(lifecycle, request, completed.output);
  const notification: LocalAgentTaskNotificationInput = {
    agentId: completed.output.agentId,
    description: completed.output.description,
    outputFile: lifecycle.outputFile,
    parentToolCallId: String(request.parentToolCallId),
    result: completed.output.content.map((block) => block.text).join("\n\n"),
    status: "completed",
    totalDurationMs: completed.output.totalDurationMs,
    totalTokens: completed.output.totalTokens,
    totalToolUseCount: completed.output.totalToolUseCount,
    usage: completed.output.usage,
  };
  const completedAt = new Date();
  let claimed = false;
  const task = registry.update(lifecycle.agentId, (current) => {
    if (current.executionId !== lifecycle.executionId || isTerminalRuntimeTask(current))
      return current;
    claimed = true;
    return {
      ...withoutRuntimeMessageState(current),
      status: "completed",
      completedAt,
      output: completed.output,
      usage: {
        durationMs: completed.output.totalDurationMs,
        modelUsage: completed.output.usage,
        toolUseCount: completed.output.totalToolUseCount,
        totalTokens: completed.output.totalTokens,
      },
    };
  });
  if (!claimed) return;
  // Claim the final state first and then write artifacts (same order as the stop path): close()/stop gives up on seeing the final state,
  // and will not overwrite this completion result with a stopped artifact. An artifact write failure does not change the final state back: runModel already succeeded, so only a warning is recorded.
  try {
    await writeCompletedAgentArtifacts(lifecycle, request, completed.output);
  } catch (artifactError) {
    options.logger?.warn("Failed to write completed subagent artifacts", {
      agentId: lifecycle.agentId,
      errorMessage: artifactError instanceof Error ? artifactError.message : String(artifactError),
      event: "subagent.complete.artifacts.failed",
      module: "core.subagent",
    });
  }
  enqueueBackgroundNotification(
    options,
    registry,
    lifecycle.agentId,
    notification,
    lifecycle.runTraceContext,
  );
  if (task) {
    await emitBackgroundTaskCompletedEvent(options, request, lifecycle.runTraceContext, task);
  }

  await emitSubagentEvent(
    options,
    SessionEventType.SubagentStopped,
    request,
    lifecycle.runTraceContext,
    {
      agentId: lifecycle.agentId,
      executionId: lifecycle.executionId,
      agentType: request.agentType,
      background: true,
      childSessionId: lifecycle.childSessionId,
      parentToolCallId: request.parentToolCallId,
      status: "completed",
      outputFile: lifecycle.outputFile,
      totalDurationMs: completed.output.totalDurationMs,
      totalToolUseCount: completed.output.totalToolUseCount,
      totalTokens: completed.output.totalTokens,
    },
  );

  options.logger?.info("Subagent background task completed", {
    ...traceContextToLogContext(lifecycle.runTraceContext),
    agentId: lifecycle.agentId,
    durationMs: completed.output.totalDurationMs,
    event: "subagent.background.completed",
    module: "core.subagent",
    status: "completed",
    totalToolUseCount: completed.output.totalToolUseCount,
    totalTokens: completed.output.totalTokens,
  });
}

async function finalizeBackgroundFailure(
  options: ExploreSubagentPortOptions,
  request: SubagentRunRequest,
  lifecycle: SubagentLifecycle,
  registry: RuntimeTaskRegistry,
  error: unknown,
  runModelEvents: readonly SessionEvent[],
): Promise<void> {
  const current = registry.get(lifecycle.agentId);
  if (!current || current.executionId !== lifecycle.executionId || isTerminalRuntimeTask(current))
    return;

  // What the background runner receives is usually a Turn failure wrapper, and reading message directly
  // would replace the provider's 429 original with the generic "Turn execution failed"; here only the root-cause message under the
  // wrapper is selected, without compressing whitespace or truncating the provider original.
  const errorMessage = error instanceof Error ? selectExecutionErrorMessage(error) : String(error);
  const completedAt = new Date();
  const totalDurationMs = Date.now() - lifecycle.startedAt;
  const notification: LocalAgentTaskNotificationInput = {
    agentId: lifecycle.agentId,
    description: request.description,
    error: errorMessage,
    outputFile: lifecycle.outputFile,
    parentToolCallId: String(request.parentToolCallId),
    // Reason for the fix (2026-11-09): the failure notification used to carry no <result>; when a background subagent failed after many steps, the parent model could not get
    // the body already written and could only rerun from scratch. Take the same partial report as a synchronous failure; carry nothing when there is no body.
    result: findLatestSubagentStepText(runModelEvents),
    status: "failed",
    totalDurationMs,
  };
  let claimed = false;
  const task = registry.update(lifecycle.agentId, (current) => {
    if (current.executionId !== lifecycle.executionId || isTerminalRuntimeTask(current))
      return current;
    claimed = true;
    return {
      ...withoutRuntimeMessageState(current),
      status: "failed",
      completedAt,
      error: errorMessage,
      usage: { durationMs: totalDurationMs },
    };
  });
  if (!claimed) return;
  // Claim the final state first and then write artifacts (same order as the stop path): close()/stop gives up on seeing the final state,
  // and will not overwrite this failure record with a stopped artifact. An artifact write failure does not change the final state back, and only a warning is recorded.
  try {
    await writeFailedAgentArtifacts(lifecycle, request, errorMessage);
  } catch (artifactError) {
    options.logger?.warn("Failed to write failed subagent artifacts", {
      agentId: lifecycle.agentId,
      errorMessage: artifactError instanceof Error ? artifactError.message : String(artifactError),
      event: "subagent.fail.artifacts.failed",
      module: "core.subagent",
    });
  }
  enqueueBackgroundNotification(
    options,
    registry,
    lifecycle.agentId,
    notification,
    lifecycle.runTraceContext,
  );
  if (task) {
    await emitBackgroundTaskCompletedEvent(options, request, lifecycle.runTraceContext, task);
  }

  await emitSubagentEvent(
    options,
    SessionEventType.SubagentStopped,
    request,
    lifecycle.runTraceContext,
    {
      agentId: lifecycle.agentId,
      executionId: lifecycle.executionId,
      agentType: request.agentType,
      background: true,
      childSessionId: lifecycle.childSessionId,
      parentToolCallId: request.parentToolCallId,
      status: "failed",
      outputFile: lifecycle.outputFile,
      totalDurationMs,
      error: errorMessage,
    },
  );

  options.logger?.warn("Subagent background task failed", {
    ...traceContextToLogContext(lifecycle.runTraceContext),
    agentId: lifecycle.agentId,
    errorMessage,
    event: "subagent.background.failed",
    module: "core.subagent",
    status: "failed",
  });
}

interface StoppedBackgroundAgentTask {
  initiator: SubagentStopOptions["initiator"];
  previousTask: RuntimeTaskSnapshot;
  task: RuntimeTaskSnapshot;
  totalDurationMs: number;
  traceContext: TraceContext;
}

const BACKGROUND_AGENT_STOPPED_STATE = {
  backgroundEventStatus: "cancelled",
  message: "Background agent task stopped.",
  notificationStatus: "killed",
  registryStatus: "killed",
  subagentEventStatus: "stopped",
} as const;

const SUBAGENT_STOPPED_BEFORE_READY_MESSAGE = "Subagent stopped before its session was ready";

function createBackgroundStoppedTask(
  registry: RuntimeTaskRegistry,
  task: RuntimeTaskSnapshot,
  initiator: SubagentStopOptions["initiator"],
): StoppedBackgroundAgentTask | undefined {
  const current = registry.get(task.taskId);
  if (!current || isTerminalRuntimeTask(current)) return undefined;

  const completedAt = new Date();
  const totalDurationMs = Math.max(0, completedAt.getTime() - current.startedAt.getTime());
  const stopped: RuntimeTaskSnapshot = {
    ...withoutRuntimeMessageState(current),
    status: BACKGROUND_AGENT_STOPPED_STATE.registryStatus,
    completedAt,
    error: BACKGROUND_AGENT_STOPPED_STATE.message,
    usage: {
      durationMs: totalDurationMs,
    },
  };

  const traceContext = traceContextFromRuntimeTask(stopped);
  return { initiator, previousTask: current, task: stopped, totalDurationMs, traceContext };
}

async function finalizeBackgroundStopped(
  options: ExploreSubagentPortOptions,
  registry: RuntimeTaskRegistry,
  stopped: StoppedBackgroundAgentTask,
  abortTask: () => void,
): Promise<RuntimeTaskSnapshot | undefined> {
  const notification: LocalAgentTaskNotificationInput = {
    agentId: stopped.task.agentId,
    description: stopped.task.description,
    outputFile: stopped.task.outputFile ?? "",
    parentToolCallId: String(stopped.task.parentToolCallId ?? stopped.task.taskId),
    status: BACKGROUND_AGENT_STOPPED_STATE.notificationStatus,
    stoppedBy: stopped.initiator,
    totalDurationMs: stopped.totalDurationMs,
  };
  let notificationFailed = false;
  let artifactFailure: { error: unknown } | undefined;
  try {
    await writeStoppedAgentArtifacts(stopped.task);
  } catch (error) {
    // killed is committed; an artifact write failure must not block the end event, otherwise after a later Stop is refused the capsule would remain forever.
    // Finish the cancel and final-state publish first, then report the original file error to the caller.
    artifactFailure = { error };
    options.logger?.warn("Failed to write stopped subagent artifacts", {
      ...traceContextToLogContext(stopped.traceContext),
      event: "subagent.stop.artifacts.failed",
      module: "core.subagent",
      taskId: stopped.task.taskId,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
  }
  if (stopped.previousTask.isBackgrounded) {
    // The background keeps the order of cancelling the execution first, then notifying the parent session and publishing the completion event.
    abortTask();
    const enqueued = enqueueBackgroundNotification(
      options,
      registry,
      stopped.task.taskId,
      notification,
      stopped.traceContext,
    );
    // killed is committed, and a notification failure must not block the final-state projection, otherwise the capsule would keep a running row that cannot be stopped.
    notificationFailed = !enqueued;
  }

  const committed = registry.get(stopped.task.taskId);
  if (
    !committed ||
    committed.executionId !== stopped.task.executionId ||
    committed.status !== "killed"
  ) {
    if (artifactFailure) throw artifactFailure.error;
    return stopped.task;
  }
  if (stopped.previousTask.isBackgrounded) {
    await emitRuntimeTaskBackgroundCompletedEvent(options, committed, stopped.traceContext);
  }
  await emitRuntimeTaskSubagentStoppedEvent(
    options,
    committed,
    stopped.traceContext,
    stopped.totalDurationMs,
  );
  options.logger?.info("Subagent background task stopped", {
    ...traceContextToLogContext(stopped.traceContext),
    agentId: stopped.task.agentId,
    event: "subagent.background.stopped",
    module: "core.subagent",
    status: BACKGROUND_AGENT_STOPPED_STATE.backgroundEventStatus,
  });
  if (artifactFailure) throw artifactFailure.error;
  if (notificationFailed) {
    throw new Error(
      `Background agent task stopped notification was not enqueued: ${stopped.task.taskId}`,
    );
  }
  return committed;
}

async function emitBackgroundTaskCompletedEvent(
  options: ExploreSubagentPortOptions,
  request: SubagentRunRequest,
  traceContext: TraceContext,
  task: RuntimeTaskSnapshot,
): Promise<void> {
  if (!isTerminalRuntimeTask(task)) return;
  await emitSubagentEvent(
    options,
    SessionEventType.BackgroundTaskCompleted,
    request,
    traceContext,
    {
      taskId: task.taskId,
      toolCallId: String(request.parentToolCallId),
      toolName: "Agent",
      taskKind: "subagent",
      childSessionId: task.childSessionId,
      cancellable: false,
      description: task.description,
      status: task.status,
      startedAt: task.startedAt,
      completedAt: task.completedAt ?? new Date(),
      outputPath: task.outputFile,
      terminalId: task.taskId,
    },
  );
}

async function emitRuntimeTaskBackgroundCompletedEvent(
  options: ExploreSubagentPortOptions,
  task: RuntimeTaskSnapshot,
  traceContext: TraceContext,
): Promise<void> {
  if (!task.parentSessionId) return;
  const event = createSessionEvent(
    SessionEventType.BackgroundTaskCompleted,
    task.parentSessionId,
    {
      taskId: task.taskId,
      toolCallId: String(task.parentToolCallId ?? task.taskId),
      toolName: "Agent",
      taskKind: "subagent",
      childSessionId: task.childSessionId,
      cancellable: false,
      description: task.description,
      status: BACKGROUND_AGENT_STOPPED_STATE.backgroundEventStatus,
      startedAt: task.startedAt,
      completedAt: task.completedAt ?? new Date(),
      outputPath: task.outputFile,
      terminalId: task.taskId,
    },
    {
      turnId: task.turnId,
      traceId: traceContext.traceId,
    },
  );
  await options.emitParentEvent(event, traceContext);
}

async function emitRuntimeTaskSubagentStoppedEvent(
  options: ExploreSubagentPortOptions,
  task: RuntimeTaskSnapshot,
  traceContext: TraceContext,
  totalDurationMs: number,
): Promise<void> {
  if (!task.parentSessionId) return;
  const event = createSessionEvent(
    SessionEventType.SubagentStopped,
    task.parentSessionId,
    {
      agentId: task.agentId,
      executionId: task.executionId,
      agentType: task.agentType,
      background: task.isBackgrounded === true,
      childSessionId: task.childSessionId,
      parentToolCallId: task.parentToolCallId,
      status: BACKGROUND_AGENT_STOPPED_STATE.subagentEventStatus,
      outputFile: task.outputFile,
      totalDurationMs,
      error: task.error,
    },
    {
      turnId: task.turnId,
      traceId: traceContext.traceId,
    },
  );
  await options.emitParentEvent(event, traceContext);
}

function enqueueBackgroundNotification(
  options: ExploreSubagentPortOptions,
  registry: RuntimeTaskRegistry,
  taskId: string,
  notification: LocalAgentTaskNotificationInput,
  traceContext: TraceContext,
): boolean {
  if (!options.enqueueParentTaskNotification) {
    options.logger?.warn("Skipped subagent background notification without parent queue", {
      ...traceContextToLogContext(traceContext),
      event: "subagent.background.notification.skipped",
      module: "core.subagent",
      taskId,
    });
    return false;
  }

  const task = registry.get(taskId);
  if (!task || task.notified) {
    options.logger?.debug("Skipped duplicate subagent background notification", {
      ...traceContextToLogContext(traceContext),
      event: "subagent.background.notification.duplicate",
      module: "core.subagent",
      reason: task ? "already_notified" : "task_missing",
      taskId,
    });
    return false;
  }

  try {
    options.enqueueParentTaskNotification({
      originMeta: {
        backgroundSource: "subagent",
        title: task.description.trim() || taskId,
        workId: taskId,
        // The notification text and the structured final state come from the same input, and the App does not parse the text.
        subagentResult: localAgentSubagentResult(notification),
      },
      taskId,
      text: formatLocalAgentTaskNotification(notification),
      traceContext,
    });
  } catch (error) {
    options.logger?.warn("Failed to enqueue subagent background notification", {
      ...traceContextToLogContext(traceContext),
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "subagent.background.notification.failed",
      module: "core.subagent",
      taskId,
    });
    return false;
  }

  registry.update(taskId, (current) =>
    current.notified
      ? current
      : {
          ...current,
          notified: true,
        },
  );
  options.logger?.info?.("Subagent background notification enqueued", {
    ...traceContextToLogContext(traceContext),
    event: "subagent.background.notification.enqueued",
    module: "core.subagent",
    taskId,
  });
  return true;
}

function traceContextFromRuntimeTask(task: RuntimeTaskSnapshot): TraceContext {
  return (
    task.traceContext ?? {
      traceId: createTraceId(),
      spanId: `span_${task.taskId}`,
      sessionId: task.parentSessionId,
      turnId: task.turnId,
    }
  );
}

async function emitSubagentEvent(
  options: ExploreSubagentPortOptions,
  type: SessionEventType,
  request: SubagentRunRequest,
  traceContext: TraceContext,
  payload: Record<string, unknown>,
): Promise<void> {
  const event = createSessionEvent(type, request.sessionId, payload, {
    turnId: request.turnId,
    traceId: traceContext.traceId,
  });
  await options.emitParentEvent(event, traceContext);
}

/** The final-state event of a foreground Agent failure; failures after ready and the launch-phase backfill share this one payload. */
function emitForegroundSubagentFailed(
  options: ExploreSubagentPortOptions,
  request: SubagentRunRequest,
  lifecycle: SubagentLifecycle,
  totalDurationMs: number,
  errorMessage: string,
): Promise<void> {
  return emitSubagentEvent(
    options,
    SessionEventType.SubagentStopped,
    request,
    lifecycle.runTraceContext,
    {
      agentId: lifecycle.agentId,
      executionId: lifecycle.executionId,
      agentType: request.agentType,
      childSessionId: lifecycle.childSessionId,
      parentToolCallId: request.parentToolCallId,
      status: "failed",
      totalDurationMs,
      error: errorMessage,
    },
  );
}

/** The unified result of the foreground Agent tool when this execution was already closed out as killed by stopTask. */
function createSubagentStoppedByUserError(
  lifecycle: SubagentLifecycle,
  request: SubagentRunRequest,
): CoreError {
  return createCoreError(CoreErrorType.ToolCancelled, "Subagent was stopped by user", {
    context: { agentId: lifecycle.agentId, parentToolCallId: request.parentToolCallId },
    recoverable: true,
  });
}

async function writeCompletedAgentArtifacts(
  lifecycle: SubagentLifecycle,
  request: SubagentRunRequest,
  output: AgentCompletedOutput,
): Promise<void> {
  const text = output.content.map((block) => block.text).join("\n\n");
  await writeAgentOutputFiles(lifecycle, text);
  // Subagent events are already persisted by the session event store, and are not written again to the transcript sidecar.
  await writeAgentMetadataFile(lifecycle, request, "completed", {
    completedAt: new Date().toISOString(),
    totalDurationMs: output.totalDurationMs,
    totalTokens: output.totalTokens,
    totalToolUseCount: output.totalToolUseCount,
    usage: output.usage,
  });
}

async function writeFailedAgentArtifacts(
  lifecycle: SubagentLifecycle,
  request: SubagentRunRequest,
  errorMessage: string,
): Promise<void> {
  await writeAgentOutputFiles(lifecycle, errorMessage);
  await writeAgentMetadataFile(lifecycle, request, "failed", {
    completedAt: new Date().toISOString(),
    error: errorMessage,
  });
}

async function writeStoppedAgentArtifacts(task: RuntimeTaskSnapshot): Promise<void> {
  if (!task.outputFile) return;
  const outputDir = dirname(task.outputFile);
  const content = `${BACKGROUND_AGENT_STOPPED_STATE.message}\n`;
  await writeTextFile(task.outputFile, content);
  await writeTextFile(join(outputDir, "task.output"), content);
  await writeTextFile(
    join(outputDir, "metadata.json"),
    `${JSON.stringify(
      {
        agentId: task.agentId,
        childSessionId: task.childSessionId,
        completedAt: new Date().toISOString(),
        description: task.description,
        outputFile: task.outputFile,
        parentSessionId: task.parentSessionId,
        parentToolUseId: task.parentToolCallId,
        profileId: task.agentType,
        prompt: task.prompt,
        status: BACKGROUND_AGENT_STOPPED_STATE.subagentEventStatus,
        taskOutputFile: join(outputDir, "task.output"),
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
  );
}

async function writeAgentOutputFiles(
  lifecycle: Pick<SubagentLifecycle, "outputFile" | "taskOutputFile">,
  content: string,
): Promise<void> {
  await writeTextFile(lifecycle.outputFile, content);
  await writeTextFile(lifecycle.taskOutputFile, content);
}

function resolveAgentOutputRootDir(outputRootDir: string | undefined): string {
  return outputRootDir ?? join(tmpdir(), "spark-agents");
}

export type SubagentRunMetadataStatus = "running" | "completed" | "failed" | "stopped";
const SUBAGENT_RUN_METADATA_STATUSES = new Set<string>([
  "running",
  "completed",
  "failed",
  "stopped",
]);

export interface SubagentRunMetadata {
  status: SubagentRunMetadataStatus;
  /** The time (ms) of the most recent SendMessage resume; notifications of the earlier run of the same agentId are older than it. */
  resumedAt?: number;
  /** The time (ms) the final state was written. */
  completedAt?: number;
  /** The following fields are for SendMessage to rebuild the task snapshot after a cold resume; omitted for old files or a wrong format. */
  childSessionId?: SessionId;
  description?: string;
  parentSessionId?: string;
  profileId?: string;
}

/** Structured facts written into part.metadata when the Agent tool settles (a background launch has a separate background). */
export type StructuredSubagentFacts = Record<string, unknown> & {
  agentId: string;
  childSessionId: string;
  outputFile: string;
};

/**
 * Whether the Agent part carries the structured facts written when the Agent tool settled: it is a new part only if agentId, childSessionId and outputFile are all present,
 * and only these fields are read; otherwise it is an old part written before the upgrade, and the launch receipt text is read by the original logic. The child session directory query (bootstrap) and the
 * crash reconciliation at resume share this one criterion, so the same part is not read as new in the UI projection and as old in the reminder given to the model.
 */
export function hasStructuredSubagentFacts(
  partMetadata: unknown,
): partMetadata is StructuredSubagentFacts {
  if (!partMetadata || typeof partMetadata !== "object") return false;
  const metadata = partMetadata as Record<string, unknown>;
  return (
    typeof metadata.agentId === "string" &&
    typeof metadata.childSessionId === "string" &&
    typeof metadata.outputFile === "string"
  );
}

/**
 * Reads the latest execution state recorded in metadata.json in the Agent output directory. It is the only final state kept across processes: running is written at launch and
 * SendMessage resume, and rewritten on completion, failure, stop (including the unified stop when the runtime closes normally);
 * it stays at running when the process exits unexpectedly. Events such as SubagentStopped live only in the in-memory event store of a process, and a new process cannot read them.
 * The read entry for new parts (with a structured outputFile recorded on the Agent part): reconciliation during resume (core), subagent projection (bootstrap's
 * sessions query, TUI observation) and SendMessage after a cold resume share it. The path uses only the output file recorded on the part (metadata.json is in
 * the same directory), and is not derived from the current storage config: it can be found even if the user changed the storage config later. Old parts without structured fields use
 * readLegacySubagentRunMetadata。
 * Returns undefined when it cannot be read, the format is wrong or it does not belong to this Agent, and the caller judges by other facts.
 */
export async function readSubagentRunMetadata(input: {
  agentId: string;
  outputFile: string;
}): Promise<SubagentRunMetadata | undefined> {
  return readMetadataIn(dirname(input.outputFile), input.agentId);
}

/**
 * The read entry used by old Agent parts without structured fields (written before the upgrade), with logic exactly the same as before the structured fields were introduced:
 * output_file in the launch receipt first, and when it cannot be read, find by the runner's directory layout `<outputRootDir>/<parent session>/<agentId>`.
 * Reason for the fix (2026-11-11, !3624 review CR-01): when reading only by the structured outputFile, background Agents from before the upgrade could not read
 * metadata.json, and old Agents stopped normally no longer showed as cancelled in cold queries. New parts do not go through here.
 */
export async function readLegacySubagentRunMetadata(input: {
  agentId: string;
  outputFile?: string;
  outputRootDir?: string;
  parentSessionId: string;
}): Promise<SubagentRunMetadata | undefined> {
  const conventionalDir = join(
    resolveAgentOutputRootDir(input.outputRootDir),
    input.parentSessionId,
    input.agentId,
  );
  const outputDirs = input.outputFile
    ? [dirname(input.outputFile), conventionalDir]
    : [conventionalDir];
  for (const outputDir of new Set(outputDirs)) {
    const metadata = await readMetadataIn(outputDir, input.agentId);
    if (metadata) return metadata;
  }
  return undefined;
}

async function readMetadataIn(
  outputDir: string,
  agentId: string,
): Promise<SubagentRunMetadata | undefined> {
  try {
    const metadata = JSON.parse(await readFile(join(outputDir, "metadata.json"), "utf8")) as Record<
      string,
      unknown
    >;
    if (metadata.agentId !== agentId || typeof metadata.status !== "string") {
      return undefined;
    }
    if (!SUBAGENT_RUN_METADATA_STATUSES.has(metadata.status)) return undefined;
    const resumedAt = isoTimeMs(metadata.resumedAt);
    const completedAt = isoTimeMs(metadata.completedAt);
    const childSessionId = nonEmptyString(metadata.childSessionId);
    const description = nonEmptyString(metadata.description);
    const parentSessionId = nonEmptyString(metadata.parentSessionId);
    const profileId = nonEmptyString(metadata.profileId);
    return {
      status: metadata.status as SubagentRunMetadataStatus,
      ...(resumedAt !== undefined ? { resumedAt } : {}),
      ...(completedAt !== undefined ? { completedAt } : {}),
      ...(childSessionId ? { childSessionId: childSessionId as SessionId } : {}),
      ...(description ? { description } : {}),
      ...(parentSessionId ? { parentSessionId } : {}),
      ...(profileId ? { profileId } : {}),
    };
  } catch {
    return undefined;
  }
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function isoTimeMs(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : time;
}

async function writeAgentMetadataFile(
  lifecycle: SubagentLifecycle,
  request: SubagentRunRequest,
  status: "running" | "completed" | "failed" | "stopped",
  extra: Record<string, unknown> = {},
): Promise<void> {
  await writeTextFile(
    lifecycle.metadataFile,
    `${JSON.stringify(
      {
        agentId: lifecycle.agentId,
        childSessionId: lifecycle.childSessionId,
        createdAt: new Date(lifecycle.startedAt).toISOString(),
        cwd: request.workingDirectory,
        description: request.description,
        metadataFile: lifecycle.metadataFile,
        outputFile: lifecycle.outputFile,
        parentSessionId: request.sessionId,
        parentToolUseId: request.parentToolCallId,
        profileId: request.agentType,
        profileSnapshot: lifecycle.profile,
        prompt: request.prompt,
        status,
        taskOutputFile: lifecycle.taskOutputFile,
        updatedAt: new Date().toISOString(),
        workspaceRoot: request.workspaceRoot,
        ...extra,
      },
      null,
      2,
    )}\n`,
  );
}

function aggregateModelUsage(events: SessionEvent[]): ModelUsage | undefined {
  let usage: ModelUsage | undefined;

  for (const event of events) {
    if (!isModelUsageEvent(event)) continue;
    const payload = event.payload;
    if (!isRecord(payload) || !isRecord(payload.usage)) {
      continue;
    }

    const modelUsage = payload.usage as ModelUsage;
    if (!hasModelUsage(modelUsage)) continue;
    usage ??= {};
    addUsage(usage, modelUsage);
  }

  return usage;
}

// Share the usage facts of failure events with the main turn, without adding a separate aggregate state: both completed steps and billed failed requests count.
function isModelUsageEvent(event: SessionEvent): boolean {
  return (
    event.type === SessionEventType.ModelComplete ||
    (event.type === SessionEventType.ModelNetworkStatus &&
      isRecord(event.payload) &&
      event.payload.type === "model_request_failed")
  );
}

/**
 * Collects the model usage events of this run, for the failure handoff and the background failure notification to take the partial report and usage.
 * The event sink also forwards events of other sessions, and only those of this child session are taken; streaming deltas are not cached,
 * the array holds only event references, and the events themselves are still held by the event store.
 */
function collectRunModelEvents(
  lifecycle: SubagentLifecycle,
  events: SessionEvent[],
): (event: SessionEvent) => void {
  return (event) => {
    if (event.sessionId === lifecycle.childSessionId && isModelUsageEvent(event)) {
      events.push(event);
    }
  };
}

function resolveSubagentToolUseCount(events: SessionEvent[]): number {
  let turnCompleteToolCallCount = 0;
  let sawTurnCompleteToolCallCount = false;

  for (const event of events) {
    if (event.type !== SessionEventType.TurnComplete || !isRecord(event.payload)) {
      continue;
    }
    const toolCallCount = event.payload.toolCallCount;
    if (typeof toolCallCount !== "number" || !Number.isFinite(toolCallCount)) {
      continue;
    }
    sawTurnCompleteToolCallCount = true;
    turnCompleteToolCallCount += toolCallCount;
  }

  if (sawTurnCompleteToolCallCount) {
    return turnCompleteToolCallCount;
  }

  // ToolCallResult/ToolCallError are appended directly to the event store,
  // and not necessarily backfilled into the child TurnResult.events; the toolCallCount in the child TurnComplete
  // is the authoritative subagent tool call count accumulated by the runtime loopState.
  return events.filter(
    (event) =>
      event.type === SessionEventType.ToolCallResult ||
      event.type === SessionEventType.ToolCallError,
  ).length;
}

// Reason for the fix (ZCT-2119028473032097792): TurnResult.response is only the body of the last model step. A subagent often writes the report
// in the step with tool calls and the last step replies with an empty body, so the parent session received an empty report and could only be woken again to resend. When the last step is empty,
// take in reverse the most recent non-empty ModelComplete body of this run; only the body, not reasoning.
// Recognize only steps of the subagent main loop: sidecar requests such as mid-turn compaction also write ModelComplete into this round's events,
// and without filtering by querySource it would hit the compaction summary first, and hand the whole session summary to the parent session as the report.
function resolveSubagentReport(childResult: ExploreSubagentRuntimeResult): string {
  if (childResult.response.trim().length > 0) {
    return childResult.response;
  }
  return findLatestSubagentStepText(childResult.events) ?? childResult.response;
}

/** Take in reverse the most recent non-empty subagent step body of this run; the synchronous report and the partial report of a synchronous failure share this rule. */
function findLatestSubagentStepText(events: readonly SessionEvent[]): string | undefined {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (!event || !isSubagentModelStep(event)) continue;
    const content = event.payload.content;
    if (typeof content === "string" && content.trim().length > 0) {
      return content;
    }
  }
  return undefined;
}

// A failed turn has no TurnComplete.toolCallCount, so sum the tool call counts requested by each step of this run.
function countSubagentStepToolCalls(events: readonly SessionEvent[]): number {
  let count = 0;
  for (const event of events) {
    if (!isSubagentModelStep(event)) continue;
    const toolCallCount = event.payload.toolCallCount;
    if (typeof toolCallCount === "number" && Number.isFinite(toolCallCount)) {
      count += toolCallCount;
    }
  }
  return count;
}

function isSubagentModelStep(
  event: SessionEvent,
): event is SessionEvent & { payload: Record<string, unknown> } {
  return (
    event.type === SessionEventType.ModelComplete &&
    isRecord(event.payload) &&
    event.payload.querySource === SUBAGENT_QUERY_SOURCE
  );
}

function addUsage(target: ModelUsage, next: ModelUsage): void {
  addOptionalUsageNumber(target, "inputTokens", next.inputTokens);
  addOptionalUsageNumber(target, "outputTokens", next.outputTokens);
  addOptionalUsageNumber(target, "totalTokens", resolveTotalTokens(next));
  addOptionalUsageNumber(target, "cacheReadTokens", next.cacheReadTokens);
  addOptionalUsageNumber(target, "cacheWriteTokens", next.cacheWriteTokens);
  addOptionalUsageNumber(target, "reasoningTokens", next.reasoningTokens);
  const webSearchRequests = next.serverToolUse?.webSearchRequests ?? 0;
  const webFetchRequests = next.serverToolUse?.webFetchRequests ?? 0;
  if (webSearchRequests > 0 || webFetchRequests > 0) {
    target.serverToolUse ??= {};
    target.serverToolUse.webSearchRequests =
      (target.serverToolUse.webSearchRequests ?? 0) + webSearchRequests;
    target.serverToolUse.webFetchRequests =
      (target.serverToolUse.webFetchRequests ?? 0) + webFetchRequests;
  }
}

function addOptionalUsageNumber(
  target: ModelUsage,
  key: keyof Pick<
    ModelUsage,
    | "inputTokens"
    | "outputTokens"
    | "totalTokens"
    | "cacheReadTokens"
    | "cacheWriteTokens"
    | "reasoningTokens"
  >,
  value: number | undefined,
): void {
  if (value === undefined) return;
  target[key] = (target[key] ?? 0) + value;
}

function resolveTotalTokens(usage: ModelUsage): number | undefined {
  if (usage.totalTokens !== undefined) return usage.totalTokens;
  if (
    usage.inputTokens === undefined &&
    usage.outputTokens === undefined &&
    usage.cacheReadTokens === undefined &&
    usage.cacheWriteTokens === undefined
  ) {
    return undefined;
  }
  return getModelUsageTotalTokens(usage);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveAllowedTools(
  profile: AgentProfile,
  options: ExploreSubagentPortOptions,
): readonly string[] {
  const profileTools = isBuiltInExploreAgentProfile(profile)
    ? (options.getAllowedTools?.(profile) ?? EXPLORE_AGENT_ALLOWED_TOOLS)
    : profile.tools;
  const baseTools = [...(profileTools ?? [])];
  const disallowed = new Set(profile.disallowedTools ?? []);
  if (profile.skills && profile.skills.length > 0 && !disallowed.has("Skill")) {
    baseTools.push("Skill");
  }
  return filterSubagentChildToolNames(baseTools, profile.disallowedTools);
}

async function writeTextFile(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  // Temp file in the same directory + rename: metadata.json is JSON.parsed by cold resume, and a non-atomic write that races with
  // stop/settle would leave a torn file, making the whole agent unreachable from then on. rename guarantees readers see only the complete old file or the complete new file.
  const temporaryPath = `${path}.${crypto.randomUUID()}.tmp`;
  await writeFile(temporaryPath, content, "utf8");
  await rename(temporaryPath, path);
}
