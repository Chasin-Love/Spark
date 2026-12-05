import {
  HookEventName,
  HookOnError,
  HookOutcome,
  SessionEventType,
  isCoreError,
  traceContextToLogContext,
  type HookExecutionDescriptor,
  type HookInput,
  type HookJSONOutput,
  type Logger,
  type SessionEvent,
} from "@spark/contracts";
import { mergeHookRunResult, processHookOutput } from "./output.js";
import { sanitizeHookDisplayText } from "./display-metadata.js";
import {
  HOOK_TIMEOUT_ABORT_REASON,
  createHookCancelledError,
  createHookTimeoutError,
  linkAbortSignal,
  matchesAnyHookMatcher,
  readHookErrorMessage,
  resolveHookDescriptor,
  resolveHookFailureOutcome,
  resolveHookRunAdmission,
  verifyHookBeforeDispatch,
} from "./runner-helpers.js";
import type {
  HookRegistration,
  HookCallbackDiagnostics,
  HookCallbackResult,
  HookRunOptions,
  HookRunResult,
  HookRunner,
  HookRunnerOptions,
} from "./types.js";

export class InMemoryHookRunner implements HookRunner {
  private readonly defaultTimeoutMs: number;
  private readonly emitEvent?: (event: SessionEvent) => Promise<void>;
  private readonly hooks: HookRegistration[];
  private readonly logger?: Logger;

  constructor(options: HookRunnerOptions = {}) {
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 60000;
    this.emitEvent = options.emitEvent;
    this.hooks = [...(options.hooks ?? [])];
    this.logger = options.logger;
  }

  register(hook: HookRegistration): void {
    this.hooks.push(hook);
  }

  async run(input: HookInput, options: HookRunOptions = {}): Promise<HookRunResult> {
    const matchingHooks = this.hooks.filter(
      (hook) => hook.event === input.hookEventName && matchesAnyHookMatcher(options, hook.matcher),
    );
    const result: HookRunResult = {
      additionalContexts: [],
    };
    const hookInvocationId = crypto.randomUUID();

    // A hook with skipLifecycle sends no event, and must not be counted in the hookCount that the client waits on for completion.
    // Fix: first resolve the admission of all matchingHooks, remove those with skipLifecycle from the participating list,
    // and then compute clientVisibleHookCount, ensuring hookCount === the number of hooks that will actually send events.
    //
    // Note: the admission result here is used only for removing skipLifecycle and computing hookCount -
    // both depend on the stable attribute of "whether the configuration is enabled". An allowed authorization decision must never reuse this stage's
    // cache: when one event matches several Hooks executed in order, a
    // revoke / policy tightening / trust store reload that happens while an earlier Hook runs must take effect at once for a Hook that has not started,
    // so inside the loop resolveHookRunAdmission is called again just before each Hook is actually dispatched.
    const participatingHooks: { hook: HookRegistration }[] = [];
    for (const hook of matchingHooks) {
      const admission = resolveHookRunAdmission(hook, input, this.logger);
      if (admission.skipLifecycle) continue;
      participatingHooks.push({ hook });
    }

    const clientVisibleHookCount = participatingHooks.filter(
      ({ hook }) => resolveHookDescriptor(hook, this.defaultTimeoutMs, input).clientVisible,
    ).length;
    let clientVisibleHookIndex = 0;

    for (const [runtimeIndex, { hook }] of participatingHooks.entries()) {
      const descriptor = resolveHookDescriptor(hook, this.defaultTimeoutMs, input);
      const hookIndex = descriptor.clientVisible ? clientVisibleHookIndex++ : runtimeIndex;
      const hookRunId = crypto.randomUUID();
      const startedAt = Date.now();
      // Re-resolve the authorization decision before dispatch. The pre-scan result may be stale - while an earlier Hook
      // executes, a user revoke, an administrator tightening policy or a trust store reload can all change
      // the conclusion. The value of the security revision lies in re-verifying at the execution boundary, and the authorization decision must not be cached.
      let admission = resolveHookRunAdmission(hook, input, this.logger);
      let verifyFailed = false;
      if (admission.allowed && hook.verifyBeforeDispatch) {
        // Project Hook entry script re-check (D24): a revoke / policy tightening may happen during the wait, and after the re-check passes it must be verified once more.
        admission = await verifyHookBeforeDispatch(
          hook,
          input,
          hook.timeoutMs ?? this.defaultTimeoutMs,
          options.signal,
          this.logger,
        );
        if (admission.allowed) admission = resolveHookRunAdmission(hook, input, this.logger);
        else verifyFailed = true;
      }
      if (!admission.allowed) {
        // A failed entry-script re-check of an already trusted Hook (deleted, unreadable, content changed, timed out) is handled as a Hook error:
        // before the fix a missing script would trigger onError: deny through a non-zero exit, and after the re-check moved earlier it must not become a silent allow (second-round CR item to confirm).
        // Untrusted, revoked or user-interrupted does not count as an error and does not block.
        const denyReason =
          verifyFailed && !hook.async && !options.signal?.aborted
            ? resolveDenyOnErrorReason(
                hook,
                input,
                HookOutcome.Failed,
                admission.reasonCode ?? "workspace_hook_script_unavailable",
              )
            : undefined;
        if (denyReason !== undefined) {
          mergeHookRunResult(
            result,
            processHookOutput(input.hookEventName, preToolUseDenyOutput(denyReason)),
          );
        }
        await this.emitHookEvent(
          SessionEventType.HookRunBlocked,
          input,
          hookInvocationId,
          hookRunId,
          hookIndex,
          clientVisibleHookCount,
          hook,
          descriptor,
          startedAt,
          {
            durationMs: 0,
            errorCode: admission.reasonCode,
            outcome: HookOutcome.Blocked,
            ...(denyReason !== undefined
              ? { blockReason: denyReason }
              : admission.reasonCode
                ? { blockReason: sanitizeHookDisplayText(admission.reasonCode) }
                : {}),
          },
        );
        continue;
      }
      await this.emitHookEvent(
        SessionEventType.HookRunStarted,
        input,
        hookInvocationId,
        hookRunId,
        hookIndex,
        clientVisibleHookCount,
        hook,
        descriptor,
        startedAt,
      );

      if (hook.async) {
        // The lifecycle of an async command is independent of the current turn; its output must not retroactively change an action that has already continued.
        void this.runBackgroundHook({
          clientVisibleHookCount,
          descriptor,
          hook,
          hookIndex,
          hookInvocationId,
          hookRunId,
          input,
          parentSignal: options.signal,
          runtimeIndex,
          startedAt,
        }).catch((error) => {
          this.logger?.warn("Async hook lifecycle reporting failed", {
            ...traceContextToLogContext({
              traceId: input.traceId,
              sessionId: input.sessionId,
              turnId: input.turnId,
            }),
            error: error instanceof Error ? error.message : String(error),
            event: "hook.run.async_reporting_failed",
            hookEventName: input.hookEventName,
            hookIndex,
            module: "core.hooks",
            source: hook.source,
          });
        });
        continue;
      }

      try {
        const callbackResult = await this.runCallbackWithTimeout(
          hook,
          input,
          runtimeIndex,
          options.signal,
        );
        const { output, diagnostics } = unwrapHookCallbackResult(callbackResult);
        const durationMs = Date.now() - startedAt;
        const processed = processHookOutput(input.hookEventName, output);
        mergeHookRunResult(result, processed);
        const blocked =
          processed.permissionBehavior === "deny" ||
          processed.permissionRequestResult?.behavior === "deny" ||
          processed.preventContinuation ||
          processed.blockRequested;
        // The block reason must enter the persisted projection with the terminal-state event; if it were only in the TurnResult/tooltip it would be lost on
        // replay or mobile restore, and the user could not tell from the Hooks details which Hook blocked the request.
        const blockReason = blocked
          ? sanitizeHookDisplayText(
              processed.stopReason ??
                processed.hookPermissionDecisionReason ??
                (processed.permissionRequestResult?.behavior === "deny"
                  ? processed.permissionRequestResult.message
                  : undefined) ??
                "Hook blocked execution",
            )
          : undefined;
        const safeDiagnostics = blocked ? sanitizeHookDiagnostics(diagnostics) : undefined;
        if (!blocked) this.logAllowedToolCall(input, hook, hookIndex, durationMs);

        await this.emitHookEvent(
          blocked ? SessionEventType.HookRunBlocked : SessionEventType.HookRunCompleted,
          input,
          hookInvocationId,
          hookRunId,
          hookIndex,
          clientVisibleHookCount,
          hook,
          descriptor,
          startedAt,
          {
            durationMs,
            outcome: blocked ? HookOutcome.Blocked : HookOutcome.Success,
            ...(blockReason ? { blockReason } : {}),
            ...(safeDiagnostics?.errorMessage
              ? { errorMessage: safeDiagnostics.errorMessage }
              : {}),
            ...(safeDiagnostics?.stderrPreview
              ? { stderrPreview: safeDiagnostics.stderrPreview }
              : {}),
            ...(safeDiagnostics?.stdoutPreview
              ? { stdoutPreview: safeDiagnostics.stdoutPreview }
              : {}),
          },
        );
      } catch (error) {
        const durationMs = Date.now() - startedAt;
        const outcome = resolveHookFailureOutcome(error);
        const errorMessage = sanitizeHookDisplayText(readHookErrorMessage(error));
        // When the hook itself errored, it used to always allow (fail-open): a guard that crashed by reading the wrong field is the same as not existing, and nobody knows.
        // `onError: "deny"` makes this error take the same shape as "the hook blocked with exit code 2", handing it to the same downstream deny path.
        const denyReason = resolveDenyOnErrorReason(hook, input, outcome, errorMessage);
        if (denyReason !== undefined) {
          mergeHookRunResult(
            result,
            processHookOutput(input.hookEventName, preToolUseDenyOutput(denyReason)),
          );
        }
        await this.emitHookEvent(
          denyReason === undefined
            ? SessionEventType.HookRunFailed
            : SessionEventType.HookRunBlocked,
          input,
          hookInvocationId,
          hookRunId,
          hookIndex,
          clientVisibleHookCount,
          hook,
          descriptor,
          startedAt,
          {
            durationMs,
            errorCode: isCoreError(error) ? error.code : undefined,
            errorMessage,
            outcome: denyReason === undefined ? outcome : HookOutcome.Blocked,
            stderrPreview: errorMessage,
            ...(denyReason === undefined ? {} : { blockReason: denyReason }),
          },
        );

        this.logger?.warn("Hook execution failed", {
          ...traceContextToLogContext({
            traceId: input.traceId,
            sessionId: input.sessionId,
            turnId: input.turnId,
          }),
          durationMs,
          event: "hook.run.failed",
          hookEventName: input.hookEventName,
          hookIndex,
          matcher: hook.matcher,
          module: "core.hooks",
          ...(denyReason === undefined ? {} : { onError: HookOnError.Deny }),
          outcome,
          source: hook.source,
        });
      }
    }

    return result;
  }

  /**
   * An allow also leaves a trace: when a user, project or plugin configured PreToolUse hook allows a tool call, one info is logged. Before, only
   * blocks and failures were written to disk, and a guard that silently allows everything was indistinguishable in the logs from "no guard installed". Built-in hooks do not log
   * (they hang on other events and are of the same magnitude as the message stream); it is produced only on tool calls that have a configured PreToolUse hook.
   */
  private logAllowedToolCall(
    input: HookInput,
    hook: HookRegistration,
    hookIndex: number,
    durationMs: number,
  ): void {
    if (input.hookEventName !== HookEventName.PreToolUse) return;
    if (hook.sourceKind === undefined || hook.sourceKind === "internal") return;
    this.logger?.info("PreToolUse hook allowed tool call", {
      ...traceContextToLogContext({
        traceId: input.traceId,
        sessionId: input.sessionId,
        turnId: input.turnId,
      }),
      durationMs,
      event: "hook.run.allowed",
      hookIndex,
      matcher: hook.matcher,
      module: "core.hooks",
      source: hook.source,
      sourceKind: hook.sourceKind,
      toolCallId: input.toolCallId,
      toolName: input.toolName,
    });
  }

  private async runBackgroundHook(options: {
    clientVisibleHookCount: number;
    descriptor: HookExecutionDescriptor;
    hook: HookRegistration;
    hookIndex: number;
    hookInvocationId: string;
    hookRunId: string;
    input: HookInput;
    parentSignal: AbortSignal | undefined;
    runtimeIndex: number;
    startedAt: number;
  }): Promise<void> {
    const {
      clientVisibleHookCount,
      descriptor,
      hook,
      hookIndex,
      hookInvocationId,
      hookRunId,
      input,
      parentSignal,
      runtimeIndex,
      startedAt,
    } = options;
    try {
      await this.runCallbackWithTimeout(hook, input, runtimeIndex, parentSignal);
      await this.emitHookEvent(
        SessionEventType.HookRunCompleted,
        input,
        hookInvocationId,
        hookRunId,
        hookIndex,
        clientVisibleHookCount,
        hook,
        descriptor,
        startedAt,
        {
          durationMs: Date.now() - startedAt,
          outcome: HookOutcome.Success,
        },
      );
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      const outcome = resolveHookFailureOutcome(error);
      const errorMessage = sanitizeHookDisplayText(readHookErrorMessage(error));
      await this.emitHookEvent(
        SessionEventType.HookRunFailed,
        input,
        hookInvocationId,
        hookRunId,
        hookIndex,
        clientVisibleHookCount,
        hook,
        descriptor,
        startedAt,
        {
          durationMs,
          errorCode: isCoreError(error) ? error.code : undefined,
          errorMessage,
          outcome,
          stderrPreview: errorMessage,
        },
      );
      this.logger?.warn("Async hook execution failed", {
        ...traceContextToLogContext({
          traceId: input.traceId,
          sessionId: input.sessionId,
          turnId: input.turnId,
        }),
        durationMs,
        event: "hook.run.async_failed",
        hookEventName: input.hookEventName,
        hookIndex,
        matcher: hook.matcher,
        module: "core.hooks",
        source: hook.source,
      });
    }
  }

  private async runCallbackWithTimeout(
    hook: HookRegistration,
    input: HookInput,
    hookIndex: number,
    parentSignal?: AbortSignal,
  ): Promise<HookJSONOutput | HookCallbackResult | void> {
    const timeoutMs = hook.timeoutMs ?? this.defaultTimeoutMs;
    const controller = new AbortController();
    const unlink = linkAbortSignal(parentSignal, controller);
    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      return await new Promise<HookJSONOutput | HookCallbackResult | void>((resolve, reject) => {
        if (controller.signal.aborted) {
          reject(createHookCancelledError());
          return;
        }

        timer = setTimeout(() => {
          controller.abort(HOOK_TIMEOUT_ABORT_REASON);
          reject(createHookTimeoutError(timeoutMs));
        }, timeoutMs);
        timer.unref?.();

        controller.signal.addEventListener(
          "abort",
          () => {
            reject(
              controller.signal.reason === HOOK_TIMEOUT_ABORT_REASON
                ? createHookTimeoutError(timeoutMs)
                : createHookCancelledError(),
            );
          },
          { once: true },
        );

        Promise.resolve(hook.callback(input, { hookIndex, signal: controller.signal })).then(
          resolve,
          reject,
        );
      });
    } finally {
      if (timer) clearTimeout(timer);
      unlink();
    }
  }

  private async emitHookEvent(
    type: SessionEventType,
    input: HookInput,
    hookInvocationId: string,
    hookRunId: string,
    hookIndex: number,
    hookCount: number,
    hook: HookRegistration,
    descriptor: HookExecutionDescriptor,
    startedAt: number,
    extra: Partial<SessionEvent["payload"] & Record<string, unknown>> = {},
  ): Promise<void> {
    if (!this.emitEvent) return;
    await this.emitEvent({
      id: crypto.randomUUID() as any,
      sessionId: input.sessionId,
      turnId: input.turnId,
      type,
      timestamp: type === SessionEventType.HookRunStarted ? new Date(startedAt) : new Date(),
      traceId: input.traceId,
      sequenceNumber: 0,
      payload: {
        agentName: input.agentName,
        descriptor,
        hookEventName: input.hookEventName,
        hookIndex,
        hookCount,
        hookInvocationId,
        hookRunId,
        hookSource: hook.source,
        matcher: hook.matcher,
        requestId: "requestId" in input ? input.requestId : undefined,
        startedAt,
        toolCallId: "toolCallId" in input ? input.toolCallId : undefined,
        toolName: "toolName" in input ? input.toolName : undefined,
        ...extra,
      },
    });
  }
}

function unwrapHookCallbackResult(result: HookJSONOutput | HookCallbackResult | void): {
  output: HookJSONOutput | undefined;
  diagnostics: HookCallbackDiagnostics | undefined;
} {
  if (isHookCallbackResult(result)) {
    return { output: result.output, diagnostics: result.diagnostics };
  }
  return { output: result as HookJSONOutput | undefined, diagnostics: undefined };
}

function isHookCallbackResult(value: unknown): value is HookCallbackResult {
  return Boolean(
    value &&
    typeof value === "object" &&
    "kind" in value &&
    (value as { kind?: unknown }).kind === "hookCallbackResult",
  );
}

function sanitizeHookDiagnostics(
  diagnostics: HookCallbackDiagnostics | undefined,
): HookCallbackDiagnostics | undefined {
  if (!diagnostics) return undefined;
  const sanitize = (value: string | undefined): string | undefined => {
    const trimmed = value?.trim();
    return trimmed ? sanitizeHookDisplayText(trimmed).slice(0, 4000) : undefined;
  };
  const errorMessage = sanitize(diagnostics.errorMessage);
  const stderrPreview = sanitize(diagnostics.stderrPreview);
  const stdoutPreview = sanitize(diagnostics.stdoutPreview);
  if (!errorMessage && !stderrPreview && !stdoutPreview) return undefined;
  return {
    ...(errorMessage ? { errorMessage } : {}),
    ...(stderrPreview ? { stderrPreview } : {}),
    ...(stdoutPreview ? { stdoutPreview } : {}),
  };
}

export function createInMemoryHookRunner(options?: HookRunnerOptions): InMemoryHookRunner {
  return new InMemoryHookRunner(options);
}

/**
 * `onError: "deny"` takes effect only on PreToolUse, and only when the hook really ran and errored. A user interruption does not count as an error:
 * turning it into a block would make "cancel" look like a policy rejection. Returns the block reason; returns undefined when not blocking.
 */
function resolveDenyOnErrorReason(
  hook: HookRegistration,
  input: HookInput,
  outcome: HookOutcome,
  errorMessage: string,
): string | undefined {
  if (hook.onError !== HookOnError.Deny) return undefined;
  if (input.hookEventName !== HookEventName.PreToolUse) return undefined;
  if (outcome === HookOutcome.Cancelled) return undefined;
  return sanitizeHookDisplayText(
    `PreToolUse hook failed and its onError is "deny", so the tool call is blocked: ${errorMessage}`,
  );
}

/** The same shape as the exit-code-2 block (createExitCodeBlockOutput in configured-runner-callback.ts).*/
function preToolUseDenyOutput(reason: string): HookJSONOutput {
  return {
    continue: false,
    reason,
    hookSpecificOutput: {
      hookEventName: HookEventName.PreToolUse,
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  };
}
