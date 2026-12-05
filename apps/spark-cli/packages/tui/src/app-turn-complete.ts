// turn_complete handling: usage/cache statistics + result fallback.
//
// The two things are together because they come from the same event; it also keeps the switch of app-events.ts within max-lines.
import type React from "react";
import type { ModelUsageSummary } from "@spark/contracts";
import type { CacheStats, Message } from "./app-model.js";
import { cacheStatsFromPayload, usageFromPayload } from "./app-event-data.js";
import { projectedTranscriptHasResponse } from "./app-transcript-stream.js";
import { stringField } from "./state.js";

/**
 * turn_complete carries the authoritative `response`; only added when the transcript does **not** have this text yet.
 *
 * Why needed: notification-driven turns have no submitPrompt, hence no applyResult to append the result. In most
 * cases streaming events have already drawn the text, but turns with only tool calls, or with the stream
 * breaking midway on error, leave not a single character - then this fallback is the only source of the answer.
 *
 * Why no double-write: the criterion is **content**, not timing. `projectedTranscriptHasResponse` already exists on
 * the same guard of appendAgentResult, so no matter which side adds first, the other sees
 * the content present and skips - the same idea as event-id dedup (idempotent by content/identity, no betting on order).
 *
 * But this symmetry has a premise: the guard only scans messages with `streamProjected`, so the message added here
 * must **carry `streamProjected: true` itself** - otherwise the user-turn scenario where the stream broke but turn_complete carries
 * a response would first get a plain message added here, then the guard of applyResult would not see it and add another,
 * showing the same answer twice. `transcriptText` falls back to `content` for messages without parts, so no synthesized parts are needed.
 */
export function applyTurnCompleteFallbackResponse(
  payload: Record<string, unknown>,
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>,
): void {
  const response = stringField(payload, "response");
  if (!response || response.trim().length === 0) return;
  setMessages((current) =>
    projectedTranscriptHasResponse(current, response)
      ? current
      : [...current, { content: response, role: "agent", streamProjected: true }],
  );
}

export function applyTurnCompleteEvent(
  payload: Record<string, unknown>,
  setUsage: React.Dispatch<React.SetStateAction<ModelUsageSummary | undefined>>,
  setCacheStats: React.Dispatch<React.SetStateAction<CacheStats | undefined>>,
): void {
  const turnUsage = usageFromPayload(payload);
  if (turnUsage) setUsage(turnUsage);

  const cacheStats = cacheStatsFromPayload(payload);
  if (cacheStats) setCacheStats(cacheStats);
}
