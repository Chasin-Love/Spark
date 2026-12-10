import { HookEventName, traceContextToLogContext } from "../deps.js";
import type { HookRunResult, Model, TraceContext, TurnState } from "../deps.js";
import type { HookEventName as HookEventNameType } from "@spark/contracts";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  isRuntimeAttachmentEntry,
  systemReminderAttachmentEntry,
  type RuntimeAttachmentEntry,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import { buildProjectionAnchor } from "./projection-anchor.js";
import { persistRuntimeReminderMessage } from "./runtime-reminder-persistence.js";

const MAX_STOP_HOOK_CONTINUATIONS = 3;

const EMPTY_HOOK_RESULT: HookRunResult = {
  additionalContexts: [],
};
const HOOK_CONTEXT_MAX_CHARS = 24_000;
const HOOK_PREVIEW_MAX_CHARS = 4_000;

type SessionStartSource = "startup" | "resume" | "fork" | "clear" | "compact";

/**
 * The pending-write slot of the SessionStart result: when startup runs the session row is not yet created; resume only opens the session,
 * and writing to the store would add a row on every open. Commit after the next round's session write. Discarded together when the runtime is released.
 */
const pendingSessionStartContexts = new WeakMap<AgentRuntimeInternal, RuntimeAttachmentEntry>();

export async function runSessionStartHooks(
  this: AgentRuntimeInternal,
  source: SessionStartSource,
  traceContext: TraceContext,
  signal?: AbortSignal,
  model?: Pick<Model, "providerId" | "modelId">,
): Promise<HookRunResult> {
  // compact runs after every compaction; other sources run only once per runtime.
  const oncePerRuntime = source !== "compact";
  if (oncePerRuntime && this.sessionStartHookRan) return EMPTY_HOOK_RESULT;
  await this.workspaceHookAdmission?.activate(source, signal);
  if (oncePerRuntime) this.sessionStartHookRan = true;
  if (!this.hookRunner) return EMPTY_HOOK_RESULT;

  const selectedModel = model ?? this.getSessionModelSelection();
  return this.hookRunner.run(
    {
      agentName: this.config.agentName,
      cwd: this.workingDirectory,
      hookEventName: HookEventName.SessionStart,
      mode: this.getMode(),
      model: selectedModel ? `${selectedModel.providerId}/${selectedModel.modelId}` : undefined,
      sessionId: this.sessionId,
      source,
      timestamp: new Date().toISOString(),
      traceId: traceContext.traceId,
      turnId: traceContext.turnId,
    },
    { matchValue: source, signal },
  );
}

export async function runUserPromptSubmitHooks(
  this: AgentRuntimeInternal,
  prompt: string,
  attachments: TurnState["attachments"] | undefined,
  traceContext: TraceContext,
  signal?: AbortSignal,
): Promise<HookRunResult> {
  if (!this.hookRunner) return EMPTY_HOOK_RESULT;

  return this.hookRunner.run(
    {
      agentName: this.config.agentName,
      attachmentsSummary: summarizeTurnAttachments(attachments),
      cwd: this.workingDirectory,
      hookEventName: HookEventName.UserPromptSubmit,
      mode: this.getMode(),
      prompt,
      sessionId: this.sessionId,
      timestamp: new Date().toISOString(),
      traceId: traceContext.traceId,
      turnId: traceContext.turnId,
    },
    { signal },
  );
}

export async function runStopHooks(
  this: AgentRuntimeInternal,
  response: string,
  toolCallCount: number,
  traceContext: TraceContext,
  signal?: AbortSignal,
  stopHookActive = false,
): Promise<HookRunResult> {
  if (!this.hookRunner) return EMPTY_HOOK_RESULT;
  const responsePreview = truncateForHook(response, HOOK_PREVIEW_MAX_CHARS);

  return this.hookRunner.run(
    {
      agentName: this.config.agentName,
      cwd: this.workingDirectory,
      hookEventName: HookEventName.Stop,
      mode: this.getMode(),
      responsePreview,
      responseText: response,
      sessionId: this.sessionId,
      stopHookActive,
      timestamp: new Date().toISOString(),
      toolCallCount,
      traceId: traceContext.traceId,
      turnId: traceContext.turnId,
    },
    { signal },
  );
}

/** Combine multiple context entries of a lifecycle Hook into one `hook_context`; returns undefined when there is no context. */
export function buildLifecycleHookContextEntry(
  eventName: HookEventNameType,
  additionalContexts: readonly string[],
): RuntimeAttachmentEntry | undefined {
  if (additionalContexts.length === 0) return undefined;
  return systemReminderAttachmentEntry(
    "hook_context",
    formatLifecycleHookAdditionalContextBody(eventName, additionalContexts),
  );
}

/** Put the SessionStart (startup / resume / fork) result into the pending-write slot; keep only the latest non-empty result. */
export function stageSessionStartContext(
  runtime: AgentRuntimeInternal,
  additionalContexts: readonly string[],
): void {
  const entry = buildLifecycleHookContextEntry(HookEventName.SessionStart, additionalContexts);
  if (entry) pendingSessionStartContexts.set(runtime, entry);
}

/**
 * Called after the session is written and before this round's input: the pending-write slot is written to the store first, then goes into history.
 * Dropped when the body is verbatim identical to the most recent SessionStart context in history, neither written to the store nor entering history.
 * Reason for dedupe: after the resident pool releases an idle session, every reopen runs resume, and if a hook with unchanged output were written every time, the context would keep accumulating.
 * The comparison is done at commit time rather than staging time: a rewind after reopening may cut off the most recent one, and the history at commit time is the history sent to the model this round.
 */
export async function commitPendingSessionStartContext(
  runtime: AgentRuntimeInternal,
  traceContext: TraceContext,
): Promise<void> {
  const entry = pendingSessionStartContexts.get(runtime);
  if (!entry) return;
  const duplicate =
    entry.content ===
    latestSessionStartContext(runtime.messageHistory.borrowReadOnlyRuntimeEntries());
  if (!duplicate) {
    const persisted = await persistRuntimeReminderMessage.call(runtime, entry, traceContext, {
      anchor: buildProjectionAnchor(traceContext, "synthetic"),
    });
    runtime.messageHistory.addEntries([persisted]);
  }
  pendingSessionStartContexts.delete(runtime);
  logSessionStartContext(
    runtime,
    traceContext,
    "pending",
    duplicate ? "skipped_duplicate" : "written",
  );
}

/**
 * For compaction: after the summary is generated and before commit, rerun SessionStart as compact (not subject to the once-per-runtime limit).
 * The returned entry serves as the last item of the compaction attachments, committed together with the boundary and summary and counted in the post-compaction tokens.
 * It cannot be written separately after commit: an error at that step would treat the already committed compaction as failed, and the post-compaction tokens would not count it either.
 * In the compacted history only the kept part may contain SessionStart context, and it is not written when the body equals the most recent one in it.
 * hasContext means the hook has a result (including not written due to dedupe), and the caller uses it to discard the pending-write slot after a successful commit.
 */
export async function runCompactSessionStartHooks(
  runtime: AgentRuntimeInternal,
  preservedEntries: readonly RuntimeMessageEntry[],
  traceContext: TraceContext,
  signal?: AbortSignal,
  model?: Pick<Model, "providerId" | "modelId">,
): Promise<{ entry?: RuntimeAttachmentEntry; hasContext: boolean }> {
  const result = await runtime.runSessionStartHooks("compact", traceContext, signal, model);
  const entry = buildLifecycleHookContextEntry(
    HookEventName.SessionStart,
    result.additionalContexts,
  );
  if (!entry) return { hasContext: false };
  const duplicate = entry.content === latestSessionStartContext(preservedEntries);
  // Not yet committed here, and included only means put into the compaction attachments.
  logSessionStartContext(
    runtime,
    traceContext,
    "compact",
    duplicate ? "skipped_duplicate" : "included",
  );
  return duplicate ? { hasContext: true } : { entry, hasContext: true };
}

/** Called when the compaction commit succeeds and compact has a result: the uncommitted startup / resume result is replaced by this result. */
export function discardPendingSessionStartContext(runtime: AgentRuntimeInternal): void {
  pendingSessionStartContexts.delete(runtime);
}

function latestSessionStartContext(entries: readonly RuntimeMessageEntry[]): string | undefined {
  const prefix = lifecycleHookContextPrefix(HookEventName.SessionStart);
  return entries.findLast(
    (entry): entry is RuntimeAttachmentEntry =>
      isRuntimeAttachmentEntry(entry) &&
      entry.metadata.source === "hook_context" &&
      entry.content.startsWith(prefix),
  )?.content;
}

function logSessionStartContext(
  runtime: AgentRuntimeInternal,
  traceContext: TraceContext,
  phase: "pending" | "compact",
  result: "written" | "included" | "skipped_duplicate",
): void {
  // At most one per session open and per compaction; when troubleshooting cache invalidation after cold resume one needs to see written vs skipped by dedupe, so use info.
  runtime.logger?.info("SessionStart hook context resolved", {
    ...traceContextToLogContext(traceContext),
    event: "hook.session_start_context.resolved",
    module: "core.runtime",
    phase,
    result,
    status: "completed",
  });
}

export function shouldContinueAfterStopHooks(
  result: HookRunResult,
  continuationCount: number,
): boolean {
  return (
    result.stopShouldContinue === true &&
    result.additionalContexts.length > 0 &&
    continuationCount < MAX_STOP_HOOK_CONTINUATIONS
  );
}

function lifecycleHookContextPrefix(eventName: HookEventNameType): string {
  return `${eventName} hook additional context: `;
}

function formatLifecycleHookAdditionalContextBody(
  eventName: HookEventNameType,
  additionalContexts: readonly string[],
): string {
  const body = additionalContexts.map((context, index) => `#${index + 1}\n${context}`).join("\n\n");
  return truncateForHook(
    [lifecycleHookContextPrefix(eventName), body].join("\n"),
    HOOK_CONTEXT_MAX_CHARS,
  );
}

function summarizeTurnAttachments(
  attachments: TurnState["attachments"] | undefined,
): string | undefined {
  if (!attachments || attachments.length === 0) return undefined;

  return attachments
    .map((attachment, index) => {
      if (attachment.path) return `${index + 1}:${attachment.type}:${attachment.path}`;
      if (attachment.content)
        return `${index + 1}:${attachment.type}:inline:${attachment.content.length} chars`;
      return `${index + 1}:${attachment.type}`;
    })
    .join("\n");
}

function truncateForHook(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}...`;
}
