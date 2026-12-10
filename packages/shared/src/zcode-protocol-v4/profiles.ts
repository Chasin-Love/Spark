// Delivery profile filter pure function.
// The first step of the channel-layer flush pipeline: filter -> coalesce -> frame. Recovery replay goes through the same function
// ("first pass the subscriber's profile filter, then coalesce"), guaranteeing deterministic re-delivery after a disconnect and reconnect.
//
// Closing invariant (goes into the golden tests): an event filtered by a profile must eventually be closed by some unfilterable event:
// after row.delta(inputText) is filtered out, the row.upserted when the tool input is finalized must carry the full inputText,
// otherwise a replayable subscriber ends up missing data in the terminal state. Any reducer change that breaks this invariant hits the
// "the terminal states of the two profiles are byte for byte identical" test.
import type { DeliveryProfile } from "./core.js";
import type { ConversationDelta } from "./delta.js";
import type { ConversationRow } from "./rows.js";

export function filterConversationRowsForProfile(
  rows: readonly ConversationRow[],
  _profile: DeliveryProfile,
): ConversationRow[] {
  // HookInvocationRow has converged to a client-safe summary shared by desktop/mobile; there is currently no
  // profile-specific full row, and the pure function boundary is still kept for future controlled rows.
  return [...rows];
}

/**
 * Filter the delta sequence by the profile's streamPaths switches.
 * row.delta is filtered by streaming capability; structural full rows keep the same product fact in both profiles.
 * A pure function, does not modify its arguments; the output keeps the authoritative log order.
 */
export function filterConversationDeltasForProfile(
  deltas: readonly ConversationDelta[],
  profile: DeliveryProfile,
): ConversationDelta[] {
  return deltas.filter((delta) => {
    if (delta.op === "row.delta") return profile.streamPaths[delta.path];
    return true;
  });
}
