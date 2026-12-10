import type { SessionEvent } from "./session.events.js";
import { SessionEventType } from "./session.events.js";

/**
 * Transient events in step with the message stream.
 * They still get a seq from the event store and go to the live sink, but once their turn ends and is replaced by the next turn they can be retired from memory:
 * a finished turn text is re-synthesized from persisted messages, and reducer / rewind / fork / checkpoint do not consume these types.
 */
export const TRANSIENT_SESSION_EVENT_TYPES: ReadonlySet<SessionEventType> = new Set([
  SessionEventType.ModelStreaming,
  SessionEventType.ToolCallProgress,
  SessionEventType.StreamingToolLedgerUpdated,
  SessionEventType.ModelNetworkStatus,
]);

/**
 * The time backstop for a sealed turn with no successor turn.
 * A subagent child session has only one turn and never sees the next turn_started;
 * on a real device one child session left about 10k deltas until the record was reclaimed by the pool;
 * a 60s sampling tick calls `collectExpired`, retiring sealed turns past grace along with it.
 */
export const SEALED_TURN_TRANSIENT_GRACE_MS = 120_000;

export function isTransientSessionEvent(event: Pick<SessionEvent, "type">): boolean {
  return TRANSIENT_SESSION_EVENT_TYPES.has(event.type);
}

/**
 * The metadata slimming of the `model_request` resident copy when a sealed turn retires (spec: the same "model_request metadata slimming" above).
 * The bug root cause: `messages` is the full context of every model request, one per tool iteration, and as a non-transient it resides forever;
 * compaction only truncates later requests, never reclaiming resident events, and a long session measured the event store residency growing linearly with turns to about 150MB.
 * In-memory store readers use only `messages.length`, and the live sink (debug JSONL) takes the full object append returns,
 * so only the resident copy is swapped for `messageCount`; event id / seq / the other payload fields stay unchanged.
 */
export function slimRetainedModelRequest(event: SessionEvent): SessionEvent {
  if (event.type !== SessionEventType.ModelRequest) {
    return event;
  }
  const payload = event.payload as { messages?: unknown } | null | undefined;
  if (!payload || !Array.isArray(payload.messages)) {
    return event;
  }
  const { messages, ...metadata } = payload;
  return { ...event, payload: { ...metadata, messageCount: messages.length } } as SessionEvent;
}

export type SessionEventRetentionMode = "unbounded" | "turn-window";

export interface SessionEventRetentionPolicy {
  /**
   * Called once after each append. The return value is the list of turnIds whose transient events should be retired from memory; an empty array retires nothing.
   * The policy looks at the event sequence itself only, never depending on persistence results.
   */
  onAppend(event: Pick<SessionEvent, "type" | "turnId">, nowMs: number): readonly string[];
  /**
   * The time backstop: returns the list of sealed turnIds that ended before `nowMs - graceMs` and still have no successor turn,
   * and removes them from the to-retire set. Called by a low-frequency tick.
   */
  collectExpired(nowMs: number, graceMs: number): readonly string[];
}

const NO_EVICTION: readonly string[] = [];

function createUnboundedRetention(): SessionEventRetentionPolicy {
  return { onAppend: () => NO_EVICTION, collectExpired: () => NO_EVICTION };
}

/**
 * The turn window policy: `turn_complete` / `turn_error` only marks the turn sealed,
 * and the transient events of every sealed turn are retired in one go when the next `turn_started` arrives (one turn of lag).
 * The lag exists because messages may not be persisted yet right when a turn ends, and a cold restore still needs in-memory transient events to splice text;
 * the next turn starting means the user sent another message, so the previous turn must have been persisted.
 */
function createTurnWindowRetention(): SessionEventRetentionPolicy {
  const openTurns = new Set<string>();
  const sealedAt = new Map<string, number>();
  return {
    onAppend(event, nowMs) {
      const turnId = event.turnId;
      if (!turnId) {
        return NO_EVICTION;
      }
      switch (event.type) {
        case SessionEventType.TurnStarted: {
          const evict = [...sealedAt.keys()].filter((sealed) => sealed !== turnId);
          sealedAt.clear();
          openTurns.add(turnId);
          return evict;
        }
        case SessionEventType.TurnComplete:
        case SessionEventType.TurnError: {
          openTurns.delete(turnId);
          if (!sealedAt.has(turnId)) {
            sealedAt.set(turnId, nowMs);
          }
          return NO_EVICTION;
        }
        default:
          return NO_EVICTION;
      }
    },
    collectExpired(nowMs, graceMs) {
      const expired: string[] = [];
      for (const [turnId, at] of sealedAt) {
        if (nowMs - at >= graceMs) {
          expired.push(turnId);
        }
      }
      for (const turnId of expired) {
        sealedAt.delete(turnId);
      }
      return expired;
    },
  };
}

export function createSessionEventRetentionPolicy(
  mode: SessionEventRetentionMode,
): SessionEventRetentionPolicy {
  return mode === "unbounded" ? createUnboundedRetention() : createTurnWindowRetention();
}
