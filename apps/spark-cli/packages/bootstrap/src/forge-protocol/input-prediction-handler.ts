// The CLI-side handler of v4/conversation/inputPrediction (the phone remote-control ghost hint).
// Spec: docs/web-remote-control/mobile-input-prediction.md.
//
// Responsibilities:
// - Only one in-flight prediction per session: a new request aborts the old one, which answers cancelled;
// - A small LRU caches terminal results by (sessionId, revision, draft); reconnect/resend never hits the model twice;
// - Session not in memory / not enough rounds -> suppress_no_context; no model, timeout, model failure -> unavailable.
// Read-only, no CAS: a prediction is a suggestion, not state.
import type { Logger, MessageWithParts, SessionId, SessionStorePort } from "@spark/contracts";
import {
  decideInputPrediction,
  generateInputPredictionCandidates,
  inputPredictionMinTurns,
  normalizeInputPredictionDraft,
  type InputPredictionModelCall,
  type InputPredictionTurnContext,
} from "@spark/core";
import { isConversationRealUserTurnStarter } from "@spark/shared";
import {
  emptyInputPredictionResult,
  v4ConversationInputPredictionParamsSchema,
  type V4ConversationInputPredictionResult,
} from "@spark/shared/forge-protocol-v4";
import type { ForgeProtocolSessionRecord } from "./server-types.js";

/** Terminal-result cache size (shared across sessions). */
const INPUT_PREDICTION_CACHE_MAX_ENTRIES = 16;

/** The session material a prediction needs; null when the session is not in memory. */
export interface InputPredictionSessionMaterial {
  turns: InputPredictionTurnContext[];
  /** null when the session has no usable model selection. */
  callModel: InputPredictionModelCall | null;
}

export interface ConversationInputPredictionHandlerDeps {
  loadSession(sessionId: string): Promise<InputPredictionSessionMaterial | null>;
  logger?: Logger;
  timeoutMs?: number;
}

type CachedResult = Omit<V4ConversationInputPredictionResult, "requestId">;

export class ConversationInputPredictionHandler {
  private readonly inFlight = new Map<string, AbortController>();
  private readonly cache = new Map<string, CachedResult>();

  constructor(private readonly deps: ConversationInputPredictionHandlerDeps) {}

  async handle(rawParams: unknown): Promise<V4ConversationInputPredictionResult> {
    const params = v4ConversationInputPredictionParamsSchema.parse(rawParams);
    const { sessionId, requestId } = params;
    const draft = normalizeInputPredictionDraft(params.draft);
    const cacheKey = JSON.stringify([sessionId, params.revision, draft]);
    const withRequestId = (result: CachedResult): V4ConversationInputPredictionResult =>
      requestId === undefined ? result : { ...result, requestId };

    const cached = this.cache.get(cacheKey);
    if (cached) {
      // LRU touch.
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, cached);
      return withRequestId(cached);
    }

    // A new request replaces the same-session old one: the phone only cares about the latest draft.
    this.inFlight.get(sessionId)?.abort();
    const controller = new AbortController();
    this.inFlight.set(sessionId, controller);
    try {
      const result = await this.predict(sessionId, draft, controller.signal);
      if (controller.signal.aborted) return emptyInputPredictionResult("cancelled", requestId);
      if (result.decision !== "unavailable") this.remember(cacheKey, result);
      return withRequestId(result);
    } finally {
      if (this.inFlight.get(sessionId) === controller) this.inFlight.delete(sessionId);
    }
  }

  /** Connection dropped / process closing: abort all in-flight predictions. */
  dispose(reason?: unknown): void {
    for (const controller of this.inFlight.values()) controller.abort(reason);
    this.inFlight.clear();
    this.cache.clear();
  }

  private async predict(
    sessionId: string,
    draft: string,
    abortSignal: AbortSignal,
  ): Promise<CachedResult> {
    let material: InputPredictionSessionMaterial | null;
    try {
      material = await this.deps.loadSession(sessionId);
    } catch (error) {
      this.warn("transcript_failed", sessionId, error);
      return emptyInputPredictionResult("unavailable");
    }
    if (!material || material.turns.length < inputPredictionMinTurns(draft)) {
      return emptyInputPredictionResult("suppress_no_context");
    }
    if (!material.callModel) return emptyInputPredictionResult("unavailable");

    let rawCandidates;
    try {
      rawCandidates = await generateInputPredictionCandidates({
        turns: material.turns,
        draft,
        callModel: material.callModel,
        abortSignal,
        ...(this.deps.timeoutMs !== undefined ? { timeoutMs: this.deps.timeoutMs } : {}),
      });
    } catch (error) {
      // Timeout / network / model unavailable: degrade silently, never affecting the phone main chain. Replaced requests are not logged.
      if (!abortSignal.aborted) this.warn("model_failed", sessionId, error);
      return emptyInputPredictionResult("unavailable");
    }
    if (!rawCandidates) return emptyInputPredictionResult("suppress_below_threshold");
    return decideInputPrediction({
      rawCandidates,
      draft,
      recentUserInputs: material.turns.map((turn) => turn.userText),
      turnCount: material.turns.length,
    });
  }

  private remember(cacheKey: string, result: CachedResult): void {
    this.cache.set(cacheKey, result);
    while (this.cache.size > INPUT_PREDICTION_CACHE_MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  private warn(reason: string, sessionId: string, error: unknown): void {
    // Only error type and message are logged, never drafts or session content.
    this.deps.logger?.warn("v4 input prediction degraded", {
      event: `forge_protocol.v4.input_prediction_${reason}`,
      module: "bootstrap.forge_protocol",
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Round pairing: a real user input -> the last non-empty assistant text before the next real user input.
 * Synthetic messages and provider-only context count as no round and truncate no round.
 */
export function collectInputPredictionTurns(
  messages: readonly MessageWithParts[],
): InputPredictionTurnContext[] {
  const turns: InputPredictionTurnContext[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    if (!isConversationRealUserTurnStarter(message)) continue;
    const userText = visibleText(message);
    if (userText.trim().length === 0) continue;
    let assistantText: string | null = null;
    for (let next = index + 1; next < messages.length; next += 1) {
      const candidate = messages[next]!;
      // Fix reason: the scan used to stop at any user row; UserPromptSubmit, Stop context and announcements are all hidden user rows written
      // between the prompt and the answer, so this round would get no answer or only a middle one.
      if (isConversationRealUserTurnStarter(candidate)) break;
      if (candidate.info.role !== "assistant") continue;
      const text = visibleText(candidate);
      if (text.trim().length > 0) assistantText = text;
    }
    turns.push({ userText, assistantText });
  }
  return turns;
}

function visibleText(message: MessageWithParts): string {
  return message.parts
    .filter(
      (part): part is Extract<MessageWithParts["parts"][number], { type: "text" }> =>
        part.type === "text" && part.ignored !== true,
    )
    .map((part) => part.text)
    .join("");
}

/** Production loader: the session must be resident in this process (a session the phone is watching is necessarily resident). */
export function createInputPredictionSessionLoader(input: {
  sessions: ReadonlyMap<string, ForgeProtocolSessionRecord>;
  sessionStore?: SessionStorePort;
}): ConversationInputPredictionHandlerDeps["loadSession"] {
  return async (sessionId) => {
    const record = input.sessions.get(sessionId);
    if (!record || !input.sessionStore) return null;
    const messages = await input.sessionStore.messages({ sessionID: sessionId as SessionId });
    const selection =
      record.app.runtime.getSessionModelSelection() ?? record.restoredModelSelection;
    const callModel: InputPredictionModelCall | null = selection
      ? async (modelMessages, options) => {
          const result = await record.app.generateWorkspaceText(
            { selection, messages: modelMessages, querySource: options.querySource },
            { abortSignal: options.abortSignal },
          );
          return { text: result.text };
        }
      : null;
    return { turns: collectInputPredictionTurns(messages), callModel };
  };
}
