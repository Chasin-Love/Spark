// Classification of V4 physical assembly faults: **content-deterministic failure** vs transient failure.
// spec: docs/v4-refactor/04-sync-and-recovery.md closed rule 11,
// docs/v4-refactor/05-transport-and-backpressure.md "Client rules".
//
// The recovery ladder treats a fault as transient by default: first a same-sub resync (the server may reply resume), and if there is still a gap then escalate to
// forceSnapshot, and if that still fails, fail closed. This escalation is right for lost fragments, timeouts and checksum mismatches: re-delivering once most likely
// fixes it. For a **schema rejection** it is wrong: the bytes have passed the four gates of length/checksum/UTF-8/JSON, and being rejected means
// this end cannot understand the **content** the peer sent, while the resume tier only re-delivers the same batch of deltas, which are surely rejected the same way.
//
// The incident of 2026-09-21 (sess_4142de31) was exactly this: a tool card payload carried two extra keys, and the recovery ladder
// burned three frames on the same content and then failed closed; the user manually "reconnected" twice, each time burning three more frames, and the session could never be opened again.
//
// This module only answers "is this reason code a content-deterministic failure", and does not decide how to handle it: handling is in the two stores
// （conversationProjectionStore / sessionsIndexStore）。

/**
 * The reason code for frame content that passed checksum/JSON but failed the zod schema.
 *
 * Made a constant rather than writing literals in various places: the judging side and the producing side (wire-assembler, wire-reassembly) must always
 * be the same word: a fork between the two places has exactly the symptom of silent mismatch this module is meant to fix.
 */
export const WIRE_FAULT_INVALID_PAYLOAD = "proto.frameAssemblyInvalidPayload";

/**
 * Is this fault a deterministic failure of "the same content re-delivered is surely rejected again".
 *
 * At present only schema rejection. Deliberately **not** counting `proto.frameAssemblyInvalidJson` in: invalid JSON
 * may also come from the assembly path itself (fragment concatenation, encoding boundaries), where re-delivery may indeed differ; misjudging transient as deterministic would leave a gap that should
 * self-heal stuck in place, which is a worse failure than one more useless retry. Add one by one on evidence, and do not expand on guesses.
 */
export function isDeterministicContentFault(reasonCode: string | undefined): boolean {
  return reasonCode === WIRE_FAULT_INVALID_PAYLOAD;
}

/**
 * The client terminal code a content-deterministic failure runs down to (`fault.subscription.*` is the vocabulary of 04-sync).
 *
 * Keeping it separate from `fault.subscription.recoveryFailed` is a useful distinction, not naming fastidiousness: the latter means "the link did not recover",
 * and reconnecting makes sense; this code means "this end cannot understand the content the peer sent", and reconnecting surely gets the same result. Telemetry aggregates by
 * code, and mixing the two would read a version mismatch as a patch of network jitter.
 */
export const SUBSCRIPTION_CONTENT_REJECTED = "fault.subscription.contentRejected";
