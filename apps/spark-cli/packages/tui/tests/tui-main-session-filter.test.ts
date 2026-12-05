// Main-session gate (WP-F, user directive 2026-08-23).
//
// Raw events of actors / child sessions are delivered via notifyExternalChildSessionEvent into **the same external sink set
// of the parent runtime**, keeping the own sessionId of the child. Both the resident subscription and per-turn onEvent of the TUI hang on that set,
// so without filtering, the streaming deltas, tool calls, submit_result and turn_complete of the actor would be drawn into the main transcript.
//
// It must also prove **no over-filtering**: dwf progress is a parent-session event; tool cards and settled completion turns must stay alive as usual.
import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, createSessionEvent, type SessionEvent } from "@spark/contracts";
import { isMainSessionEvent } from "../src/app-session-event-handler.js";

const MAIN = "session-main";
const ACTOR = "session-actor-1";

function eventFrom(sessionId: string, type: SessionEventType = SessionEventType.AssistantMessage) {
  return { ...createSessionEvent(type, sessionId as never, {}), sessionId } as SessionEvent;
}

test("every noisy actor event kind is dropped, not just some", () => {
  // The noise the user sees is exactly these kinds: streaming deltas, tool calls (submit_result goes through tool_call_*), turn endings.
  for (const type of [
    SessionEventType.ModelStreaming,
    SessionEventType.AssistantMessage,
    SessionEventType.ToolCallScheduled,
    SessionEventType.ToolCallResult,
    SessionEventType.ToolCallError,
    SessionEventType.TurnStarted,
    SessionEventType.TurnComplete,
  ]) {
    assert.equal(isMainSessionEvent(eventFrom(ACTOR, type), MAIN), false, `${type} leaked`);
    assert.equal(isMainSessionEvent(eventFrom(MAIN, type), MAIN), true, `${type} wrongly dropped`);
  }
});

test("dwf progress from the parent session survives the gate (the card must keep working)", () => {
  // Progress events are appended to the **parent session** (session.events.ts:134). Over-filtering would turn tool cards back into dead text projections.
  const progress = eventFrom(MAIN, SessionEventType.DynamicWorkflowRunProgress);
  assert.equal(isMainSessionEvent(progress, MAIN), true);
});

test("an unknown main session id fails open rather than blanking the transcript", () => {
  // In the window where the id is unavailable (app not built yet), rather over-render than blank the whole transcript.
  assert.equal(isMainSessionEvent(eventFrom(ACTOR), undefined), true);
  assert.equal(isMainSessionEvent(eventFrom(MAIN), ""), true);
});

test("an event with no sessionId fails open", () => {
  const anonymous = { ...eventFrom(MAIN), sessionId: undefined } as unknown as SessionEvent;
  assert.equal(isMainSessionEvent(anonymous, MAIN), true);
});

test("the gate follows the session across a swap rather than pinning the first id", () => {
  // After /new /resume /fork the main session changed; the gate reads the id of the moment, so events of the new session pass as usual,
  // while events of the old session (possibly with in-flight tails) are judged foreign.
  const afterSwap = "session-main-2";
  assert.equal(isMainSessionEvent(eventFrom(afterSwap), afterSwap), true);
  assert.equal(isMainSessionEvent(eventFrom(MAIN), afterSwap), false);
});
