// ============================================================
// The driver-side tool-activity observation: a sub-agent about to rewrite the workspace -> the engine closes the import cache
// ============================================================
// Same posture as the model-activity face in workflow-driver-concurrency.ts: read only the actor runtime session event stream, touch no turn
// orchestration. Only one event kind is recognized here - `ToolCallStarted`, fired by the executor after permission adjudication and before the handler acts, carrying
// the input-resolved `readOnly` / `sideEffectScope` (the read-only judgment of a Bash command is settled by then). Judgment uses contracts
// `isWorkspaceMutatingToolCall`; the same payload is also counted by `isWorldTouchingToolCall` into the number of calls that "touched the outside world",
// and that number decides whether a cache entry is pure (see below).
//
// The same subscription also **counts** this asks tool calls (the total and the writes among them), because AskStats needs them and
// `TurnResult.events` has no tool events - counted there, `toolCalls` is always 0 (measured: all 2097
// ask lines of a production journal, including sub-agents that plainly wrote files). The counts zero at startAsk and accumulate across repair / nudge rounds,
// so the last askStats reports this asks full totals.
//
// The two counters do different jobs: `toolCalls` is every call (honest on the audit face), `worldToolCalls` counts only those that saw or touched the outside world
// - protocol tools (`submit_result`, `escalate`) do not count, or every typed ask would look "world-touching" for handing in a result,
// and the pure-ask exemption would never apply.
//
// The closing is reported at most once per ask: engine-side closing is idempotent anyway, reporting fewer times only saves event traffic; reset on ask switch.
//
// The same subscription also records the **most recent** tool call name and one bounded target clue (`lastTool` of `node-progress`). The name is on `ToolCallStarted`, the input is not -
// it lives only on the earlier `ToolCallScheduled`, so both are subscribed: scheduled stashes the input by toolCallId,
// started retrieves it, compresses it into a clue, then deletes the stash. `lastTool` lands only on started, at the same moment as the two counters,
// so a call denied by permission and never actually run cannot impersonate "what it is doing".

import {
  isWorkspaceMutatingToolCall,
  isWorldTouchingToolCall,
  SessionEventType,
  type SessionEvent,
  type SessionId,
  type ToolCallScheduledPayload,
  type ToolCallStartedPayload,
} from "@spark/contracts";
import type { AgentRuntime } from "@spark/core";
import type { AskLastTool } from "@spark/dynamic-workflow";
import { summarizeToolCall } from "./workflow-driver-tool-target.js";

/**
 * Pending scheduled inputs are stashed at most this many hands. Normally each hand is taken by the following started, but calls denied
 * by permission, cancelled, or skipped wholesale are not - with no ceiling, one long ask could accumulate them into a memory leak.
 * On overflow the oldest hand is dropped (the Map iterates in insertion order): the newest call is the answer to "what it is doing".
 */
const MAX_PENDING_SCHEDULED_CALLS = 64;

/** The tool-call counts observed within one ask (the two `AskStats` fields are exactly these). */
export interface ActorToolCounts {
  /** Every call, including protocol tools such as `submit_result` / `escalate`. */
  toolCalls: number;
  /** Among them, those that saw or touched the outside world (reading files, running commands, hitting the network); 0 means this ask is pure. */
  worldToolCalls: number;
}

interface ActorToolActivity {
  /** Zeroed on ask switch: the counts start over, and the next asks first write is reported anew once. */
  reset(): void;
  /** The tool-call counts observed so far in this ask. */
  counts(): ActorToolCounts;
  /**
   * The tool calls **still running** right now (started minus result / error, deduped by toolCallId, so four WebSearches fired
   * in parallel within one round count as 4).
   *
   * The only reader is the seat gate (workflow-seat-gate.ts): an admission call carries only `{model}` and cannot tell whether a model request
   * is this sub-agents next turn step or fired inside one of its tools, and **tool-side requests never park**. A tool
   * running means tool-side; none running means the next turn step. Pair started/end instead of asking "what the last event was":
   * under parallel calls the latter would misjudge idle at the first tool return.
   */
  inFlight(): number;
  /** The most recent tool call in this ask that actually started running; absent when there has been none. */
  lastTool(): AskLastTool | undefined;
  /** Subscribe to the runtime `ToolCallStarted` session events; a no-op when a minimal stub runtime has no subscribeEvents. */
  observe(runtime: AgentRuntime, sessionId: SessionId): void;
  unsubscribe(): void;
}

export function createActorToolActivity(handlers: {
  /** The sub-agent of the current ask is about to execute a workspace-rewriting tool (at most once per ask). */
  onMutating(): void;
}): ActorToolActivity {
  let reported = false;
  let toolCalls = 0;
  let worldToolCalls = 0;
  let lastTool: AskLastTool | undefined;
  /** toolCallId -> the name and input stashed at scheduled, waiting for the started to claim. */
  const scheduled = new Map<string, ToolCallSummaryHold>();
  /** The toolCallIds already started but not yet paired with result / error (see {@link ActorToolActivity.inFlight}). */
  const running = new Set<string>();
  let unsubscribeEvents: (() => void) | undefined;
  return {
    reset: () => {
      reported = false;
      toolCalls = 0;
      worldToolCalls = 0;
      lastTool = undefined;
      scheduled.clear();
      // No tool should still be running at an ask boundary (the previous asks turn has landed or been aborted); zeroing only keeps
      // one abnormal path from carrying residue into the next ask - the gate would then pass it forever as a tool-side request.
      running.clear();
    },
    counts: () => ({ toolCalls, worldToolCalls }),
    inFlight: () => running.size,
    lastTool: () => lastTool,
    observe: (runtime, sessionId) => {
      if (typeof (runtime as Partial<AgentRuntime>).subscribeEvents !== "function") return;
      unsubscribeEvents = runtime.subscribeEvents({
        onSessionEvent: (event: SessionEvent) => {
          if (event.sessionId !== sessionId) return;
          if (event.type === SessionEventType.ToolCallScheduled) {
            holdScheduled(scheduled, event.payload as ToolCallScheduledPayload);
            return;
          }
          // The end of one call: the executor fires one on each of the two try/catch branches after started, so every started has a pair
          // (permission denial, schema failure, registry miss all happen **before** started and fire only error, not affecting the pairing).
          if (
            event.type === SessionEventType.ToolCallResult ||
            event.type === SessionEventType.ToolCallError
          ) {
            running.delete(String((event.payload as { toolCallId: unknown }).toolCallId));
            return;
          }
          if (event.type !== SessionEventType.ToolCallStarted) return;
          const capability = event.payload as ToolCallStartedPayload;
          running.add(String(capability.toolCallId));
          const hold = scheduled.get(String(capability.toolCallId));
          scheduled.delete(String(capability.toolCallId));
          lastTool =
            summarizeToolCall({
              ...(hold === undefined ? {} : { input: hold.input }),
              toolName: capability.toolName ?? hold?.toolName,
            }) ?? lastTool;
          toolCalls++;
          if (isWorldTouchingToolCall(capability)) worldToolCalls++;
          if (!isWorkspaceMutatingToolCall(capability)) return;
          if (reported) return;
          reported = true;
          handlers.onMutating();
        },
      });
    },
    unsubscribe: () => {
      unsubscribeEvents?.();
      unsubscribeEvents = undefined;
    },
  };
}

/** One hand stashed from a scheduled event (name + input), waiting for the matching started to take it. */
interface ToolCallSummaryHold {
  toolName?: string;
  input?: unknown;
}

/** Stash one scheduled input, keeping the table within {@link MAX_PENDING_SCHEDULED_CALLS} (dropping the oldest). */
function holdScheduled(
  scheduled: Map<string, ToolCallSummaryHold>,
  payload: ToolCallScheduledPayload,
): void {
  scheduled.set(String(payload.toolCallId), { toolName: payload.toolName, input: payload.input });
  while (scheduled.size > MAX_PENDING_SCHEDULED_CALLS) {
    const oldest = scheduled.keys().next();
    if (oldest.done === true) return;
    scheduled.delete(oldest.value);
  }
}
