// ============================================================
// Two things about actor-session transcripts: boundary counting and seed truncation copying (amend-resume)
// ============================================================
//
// These two must live in one module, because they share a **load-bearing** invariant:
//
//   boundary N => copy the first N messages of the source session, yielding exactly the complete transcript "up to that ask".
//
// And the only reason it holds: counting messages and copying messages walk **the same access face** ({@link ActorTranscriptStore.messages}),
// the very one core `resumeFromStore` reads on rehydration (core/src/runtime/methods/resume.ts).
// If any one of the three readers switched to another caliber (say, counting only the active branch, or counting by parts), the boundary would be
// two lengths in two readers eyes, and the truncated transcript would have one message too many or too few - which is exactly what "the context the model sees" and "the boundary the journal recorded"
// quietly slipping apart looks like. So: **to change the counting caliber, change all three places together**.
//
// The key property of a count offset (rather than a message-id range) is **invariance under prefix copying**: after copying into the new session the ids all change,
// the count does not, so the boundary value of a copied ask stays valid as-is in the new session - the foundation of chained amendments (B copies from A, C then copies from B)
// is exactly this one.

import {
  createMessageId,
  createPartId,
  type Logger,
  type MessageId,
  type MessageInfo,
  type MessagePart,
  type MessageWithParts,
  type PartId,
  type SessionId,
} from "@spark/contracts";
import { cloneMessageForFork, clonePartForFork } from "@spark/core";
import { WorkflowError, type ActorSessionSeed } from "@spark/dynamic-workflow";

/**
 * The session-transcript access face the driver needs: read all messages of a session, write one message / one part.
 *
 * Structurally a true subset of {@link import("@spark/contracts").SessionStorePort}, so production passes the
 * session store in directly. The narrowing reason is the same pattern as the run-service journal / task-link ports: the driver
 * needs only these three methods, and declaring the whole store would make "the driver depends on every capability of session storage" a true sentence.
 */
export interface ActorTranscriptStore {
  messages(input: { sessionID: SessionId }): Promise<MessageWithParts[]>;
  saveMessage(input: MessageInfo): Promise<void>;
  savePart(input: MessagePart): Promise<void>;
}

/**
 * The count of an actor-session currently **persisted** messages (the value of ask-boundary accounting).
 *
 * Counts only what has landed: the driver asks this number at the end of an exchange, and the runtime message persistence was already awaited
 * inside the turn (core persistMessage / persistPart), so the landed amount at this moment is the whole output of this exchange.
 */
export async function countActorTranscript(
  store: ActorTranscriptStore,
  sessionId: SessionId,
): Promise<number> {
  return (await store.messages({ sessionID: sessionId })).length;
}

/**
 * Copy the first `seed.messageCount` messages of the source session (with their parts) into the target session.
 *
 * Three properties:
 *
 * 1. **The predecessor is read-only**. Every copied message and part gets a fresh id - `message.id` / `part.id` are store-wide primary keys,
 *    and the `saveMessage` upsert would rewrite `session_id` to the new value on an id conflict (messages.ts in adapters).
 *    Moving ids over as-is is not "copying" - it is **moving the predecessor transcript away**. Re-minting ids in turn requires `parentID`
 *    and the part-embedded anchors to remap along, which is exactly what the core fork cloners {@link cloneMessageForFork} /
 *    {@link clonePartForFork} already do right (fork and this function are the same act: copy a stretch of transcript by value into another
 *    session, the child continuing with local ids), so they are reused here instead of writing a second copy.
 * 2. **Idempotent, and never writes into a session that has already started**. Two skip rules, both indispensable:
 *
 *    - When the target already has >= messageCount messages, skip the whole stretch: that is the resume-after-amend-run-crash case - the session id
 *      is minted purely deterministically from (runId, actorRef), so re-attaching gets exactly the session already holding "the copied + the newly produced" content,
 *      and copying again would double the context.
 *    - When the target holds even one message that is **not** this-session seed id (see {@link seededMessageId}), skip likewise.
 *      A session holding only seed messages is a "half-copied" prefix, filled up as usual; a session holding something else has a history of its own,
 *      and not one byte of it may be touched.
 *
 *    The second rule was added on 2026-09-19, and its root cause is not crashes but **the boundary can grow**: `inFlight.messageBoundary` is taken from
 *    the predecessor-session current message count, the only number in the import cache that is not a journal fact (see
 *    the dynamic-workflow-import.ts file header). When it grows between two builds (the predecessor was resumed again and wrote
 *    a few more turns, or a late background-notification message landed), an ordinary "stop -> resume" of the amended run arrives here with
 *    a larger M; if the target by then holds its own live messages but the total is still < M, the old rule would re-copy
 *    0..M-1 - the first N are upserts onto the existing seed ids (harmless), while N..M-1 get **fresh ids**, appending the predecessor messages
 *    **after** this-session own history (`message.sequence` takes `max+1` at insert, messages.ts in adapters).
 *    That is a stretch of context that reads backwards and does not belong to this sub-agent - and it happens silently.
 *    "Touch it only when it is all seed ids" seals this once and for all at the **copy point**, and it holds for any future non-journal fact
 *    without having to prove one by one that they cannot grow.
 * 3. **Missing material fails loudly**. A nonexistent source session (reads back empty) or one shorter than the boundary means the seed the service constructed
 *    from journal facts cannot be honored by this store - corruption-level, not a degradable case (the degradable half lives in the service-side gate:
 *    a candidate whose chain is missing a session is discarded there).
 *
 * @returns the actually copied count; `undefined` means skipped (both rules converge into this one return value, because the caller handles
 *          both the same way: never hydrate a second time - see seedActorSession in workflow-driver-transcript.ts).
 */
export async function seedActorTranscript(input: {
  logger?: Logger;
  seed: ActorSessionSeed;
  store: ActorTranscriptStore;
  targetSessionId: SessionId;
}): Promise<number | undefined> {
  const { logger, seed, store, targetSessionId } = input;
  const existing = await store.messages({ sessionID: targetSessionId });
  if (existing.length >= seed.messageCount) return undefined;
  if (!holdsOnlySeedMessages(existing, targetSessionId)) {
    // Record a line: reaching here means the seed boundary grew since last time, and this is the only place that can see it.
    logger?.warn?.("Dynamic workflow actor session already has its own history; seeding skipped", {
      event: "dynamic_workflow.actor.seed_skipped_live_session",
      existingMessageCount: existing.length,
      messageCount: seed.messageCount,
      module: "bootstrap.app",
      sessionId: targetSessionId,
    });
    return undefined;
  }

  const source = await store.messages({ sessionID: seed.sourceSessionId as SessionId });
  if (source.length < seed.messageCount) {
    throw new WorkflowError(
      "DriverError",
      `Cannot seed the subagent transcript: source session ${seed.sourceSessionId} has only ` +
        `${source.length} messages, but the boundary requires the first ${seed.messageCount}.`,
      { mismatch: { expected: String(seed.messageCount), got: String(source.length) } },
    );
  }

  // old id -> new id: the assistant parentID and the part-embedded anchors both remap by it. The prefix is contiguous,
  // so every earlier message a message references is necessarily already in the table (subscripts strictly increasing).
  const messageIds = new Map<MessageId, MessageId>();
  for (let index = 0; index < seed.messageCount; index++) {
    const message = source[index]!;
    const nextMessageId = seededMessageId(targetSessionId, index);
    const cloned = cloneMessageForFork(message.info, {
      forkedSessionId: targetSessionId,
      messageIdMap: messageIds,
      nextMessageId,
    });
    messageIds.set(message.info.id, nextMessageId);
    await store.saveMessage(cloned);
    for (const [partIndex, part] of message.parts.entries()) {
      await store.savePart(
        clonePartForFork(part, {
          forkedSessionId: targetSessionId,
          messageIdMap: messageIds,
          nextMessageId,
          nextPartId: seededPartId(targetSessionId, index, partIndex),
        }),
      );
    }
  }
  return seed.messageCount;
}

/**
 * Whether the target session holds **only** this-session seed copies (the i-th message is exactly the i-th of {@link seededMessageId}).
 *
 * The criterion uses ids, not counts or times: a seed id is purely determined by (target session, subscript), so "is this message one I copied in
 * " has an answer depending on no clock and nothing beyond read order. An empty session counts as true (nothing copied yet,
 * so copying is fine). `messages()` returns in ascending `sequence`, and seeds are written in subscript order, so the subscript is the position.
 */
function holdsOnlySeedMessages(
  existing: readonly MessageWithParts[],
  targetSessionId: SessionId,
): boolean {
  return existing.every(
    (message, index) => message.info.id === seededMessageId(targetSessionId, index),
  );
}

/**
 * The seed-copy id: purely determined by (target session, prefix subscript).
 *
 * What determinism buys is **the repairability of a half copy**: crash mid-copy, and on re-attach the existing rows are upserted back under the same ids,
 * instead of a second copy growing beside them. The session id already contains runId and actorRef, so copies into two different target sessions never collide.
 */
function seededMessageId(targetSessionId: SessionId, index: number): MessageId {
  return createMessageId(`${targetSessionId}-seed-${index}`);
}

function seededPartId(targetSessionId: SessionId, index: number, partIndex: number): PartId {
  return createPartId(`${targetSessionId}-seed-${index}-${partIndex}`);
}
