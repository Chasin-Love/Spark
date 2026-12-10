/**
 * The **birth facts** of an ask: the few carried on `node-queued`, and the same copy re-emitted on a cache-hit `node-settled`
 * (`node-settled` of types.ts; docs/execution-engine.md "Events").
 *
 * Split out of scheduler.ts (oxlint max-lines limit 400 lines). The task-summary rule moved here too: the two birth events
 * must carry verbatim the same string, and one function computing it never drifts.
 */

import type { ImportedActorState } from "./imported-cache.js";
import { INSTRUCTIONS_HEAD_MAX_CHARS, type ActorRef } from "./types.js";

/** The extra keys a cache-hit ask settlement carries beyond `{type, instance, outcome, cached, error?}`. */
export interface CachedAskFacts {
  kind: "ask";
  actor: ActorRef;
  actorSeq: number;
  instructionsHead?: string;
  sourceSessionId?: string;
}

/**
 * The birth facts of one cache hit. **Taken at the moment of the hit judgment**: `sourceSessionId` reads the import-consumption state
 * of that moment ({@link ImportedActorState.sourceSessionAt}), while the event itself may be deferred by the settle-order gate.
 */
export function cachedAskFacts(
  actor: ActorRef,
  seq: number,
  instructions: string,
  imported: ImportedActorState | undefined,
): CachedAskFacts {
  const instructionsHead = headOfInstructions(instructions);
  const sourceSessionId = imported?.sourceSessionAt(seq);
  return {
    kind: "ask",
    actor,
    actorSeq: seq,
    ...(instructionsHead === undefined ? {} : { instructionsHead }),
    ...(sourceSessionId === undefined ? {} : { sourceSessionId }),
  };
}

/**
 * The head of the author instructions ({@link INSTRUCTIONS_HEAD_MAX_CHARS} characters, trimmed, **no ellipsis appended**).
 * Empty instructions return undefined: an absent key is more honest than an empty string - the read side falls back to "unknown what it was told".
 */
export function headOfInstructions(instructions: string): string | undefined {
  const trimmed = instructions.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.length <= INSTRUCTIONS_HEAD_MAX_CHARS
    ? trimmed
    : trimmed.slice(0, INSTRUCTIONS_HEAD_MAX_CHARS);
}
