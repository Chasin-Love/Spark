// Replay export barrel.
//
// Downstream replay pages rebuild persisted MessageWithParts in the browser with the CLI own three-stage reducers into
// ConversationSnapshot：synthesizeEventsFromMessages → mergeColdConversationEvents →
// ProductProjection (hydration replay). All three are pure functions/pure classes with no node dependency - this discipline is
// mechanically checked by the `vite build` of the browser replay bundle (once a node builtin import slips into the barrel, the browser bundle build fails immediately).
//
// Only re-export, define nothing.
export { ProductProjection } from "./product-projection.js";
export { synthesizeEventsFromMessages } from "./transcript-hydration.js";
export { mergeColdConversationEvents, type ColdEventMergeResult } from "./cold-event-merge.js";
export { HYDRATION_TRACE_ID } from "./projection-state.js";
