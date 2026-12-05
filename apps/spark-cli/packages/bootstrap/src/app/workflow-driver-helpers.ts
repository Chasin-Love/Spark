// ============================================================
// AgentRuntime-backed WorkflowDriver: pure helpers
// ============================================================
// workflow-driver.ts hit the oxlint max-lines cap (400 lines), so the pure functions and constants that touch no driver state
// (deferred, actor session id minting, escalation budget and qid fragments, nudge / schema epilogue, adjudication and stats
// mapping, turn-failure normalization) were split into this file; the public surface (mintActorSessionId) is still exported from workflow-driver.ts.

import {
  CoreErrorType,
  createSessionId,
  type SessionId,
  type SubmitVerdict as ContractsSubmitVerdict,
  type SubmitViolation,
} from "@spark/contracts";
import type { TurnResult } from "@spark/core";
import {
  refToString,
  WorkflowError,
  type ActorRef,
  type AskStats,
  type InstanceRef,
  type PersonaSpec,
  type Violation,
  type WorkflowReportSink,
} from "@spark/dynamic-workflow";
import type { ActorToolCounts } from "./workflow-driver-tool-activity.js";
import type { Deferred, SessionState } from "./workflow-driver-types.js";

export function defer<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * The actor session id: run-scoped + charset-safe.
 *
 * The old scheme `createSessionId("wf-actor-" + refToString(actor))` had two flaws: no runId, so two concurrent runs collided the same
 * site x ordinal actor into one id; and it carried `#`/`@` (refToString shapes
 * `actor#1@1`), while a session id goes into URLs, file paths and logs.
 */
/**
 * The actor session id: run-scoped and charset-safe.
 *
 * **Exported on purpose**: the progress projection must carry the session id on the `actor-created` event (Boundary C does not carry it),
 * and "computing a session id from (runId, actorRef)" must have exactly one implementation - computed in two places, they would someday disagree,
 * surfacing as a details page opening a session that does not exist. The run service calls this very function (a test pins both sides equal).
 */
export function mintActorSessionId(runId: string, actor: ActorRef): SessionId {
  return createSessionId(
    `dwf-${sanitizeIdSegment(runId)}-${sanitizeIdSegment(refToString(actor))}`,
  );
}

/**
 * Fold any string into `[A-Za-z0-9.\-_]`, where `_` appears only as escape output.
 *
 * **Two steps, order is contract**: escape a literal `_` into `__` first, then map characters outside `[A-Za-z0-9.-]` to a single `_`.
 * Reversed, the escaping breaks (the `_` produced by step two would get translated again by step one). The `_` produced by step one lands
 * on the step-two mapping as an identity, so the two steps chain safely.
 *
 * Why the escape step: without it, `my_actor#1` and `my#actor#1` both fold into `my_actor_1` - a real collision.
 * A bare whitelist is collision-free only on the premise "the site id vocabulary has no `_`", and that vocabulary is owned by the analyzer,
 * not by this file. Escaping swaps "depending on someone elses vocabulary keeping a shape" for a locally provable property.
 *
 * The remaining (smaller) assumption: two **different** special characters still both map to `_`, so the hypothetical `a#b` and `a@b` would collide.
 * In todays and foreseeable site ids, special characters sit in fixed positions (`actor#N@M`, the site-specialized `kind#N/M`) -
 * no such same-shape pair exists; truly eliminating it means giving every special character its own encoding.
 */
function sanitizeIdSegment(value: string): string {
  return value.replace(/_/g, "__").replace(/[^A-Za-z0-9.-]/g, "_");
}

/**
 * The ceiling on escalations within one ask (same family as the nudge budget).
 *
 * Beyond the ceiling is **not an error but a discipline**: the 4th call gets the ordinary result "proceed on your best judgment".
 * An escalation writes no dwf_node line (waiting is not work), so this counter is the only bound.
 */
export const MAX_ESCALATIONS_PER_ASK = 3;

/** The tool-result text handed back to the model on budget exhaustion (an ordinary result, not an error). */
export const ESCALATION_BUDGET_EXHAUSTED =
  `Escalation budget exhausted: at most ${MAX_ESCALATIONS_PER_ASK} escalations per task. ` +
  "Do not call escalate again. Proceed on your best judgement with the information you have, " +
  "and state in your final result the assumptions you relied on and the doubts that remain.";

/** Past the actor session id fragment, the candidate sequence of qid fragments (short to long, the last one the full runId). */
export function questionIdFragments(runId: string): string[] {
  // The `dwfrun-` prefix is the same for every run; keeping it only lengthens the qid without adding recognizability.
  const body = runId.startsWith("dwfrun-") ? runId.slice("dwfrun-".length) : runId;
  const full = sanitizeIdSegment(body);
  const candidates = [full.slice(0, 8), full.slice(0, 16), full];
  // On a short runId the three candidates degenerate into the same string; dedupe only spares pointless repeat lookups.
  return [...new Set(candidates)];
}

/**
 * The actors **effective name**: `persona.name` taken directly; absent or empty means anonymous.
 *
 * No re-normalization here - the persona the driver receives is already the product of the engine `normalizePersona`
 * (the scheduler passes `actor.persona` verbatim into `createActorSession`), so `spec.name` is
 * the effective name the engine itself recognizes: the name on the `actor-created` event, the amend-resume cache identity key,
 * the DuplicateActorName dedupe key - all of them are it.
 *
 * **Deliberately not trimmed**, opposite of {@link normalizeEscalationContext}: the engine anonymity test is
 * `name !== undefined && name !== ""` (createActor in engine.ts), so an actor named `"  "`
 * is **named** to the engine and holds a cache identity key. Trimmed to anonymous here, the same actor would give two answers on
 * "has a name" - and that is exactly what the escalation record identifies the asker by. Follow the engine.
 */
export function effectiveActorName(persona: PersonaSpec): string | undefined {
  const name = persona.name;
  return name === undefined || name === "" ? undefined : name;
}

/** The optional context of `escalate`: blank equals absent (the model often passes an empty string, and in the event it is only noise). */
export function normalizeEscalationContext(context: string | undefined): string | undefined {
  const trimmed = context?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
}

/** The nudge prompt urging the model to submit when a turn ends uncommitted. */
export const NUDGE_PROMPT =
  "You ended your turn without submitting a result. Call the submit_result tool now with a payload conforming to the required schema.";

/**
 * The schema epilogue of a typed ask: appended to the instruction body, telling the model to submit a schema-conforming result with submit_result.
 * The format (this comment is the contract): separator + one sentence asking for the tool call + the JSON Schema indented 2 spaces + one result-constraint sentence.
 * The wording does not say "exactly once" - in a repair round the model may legitimately call submit_result several times.
 */
export function schemaEpilogue(schema: unknown): string {
  const rendered = schema === undefined ? "(any JSON value)" : JSON.stringify(schema, null, 2);
  return [
    "",
    "",
    "---",
    "When you have finished, call the `submit_result` tool to submit your final result. Its `result` argument must be a JSON value conforming to this JSON Schema:",
    "",
    rendered,
    "",
    "Pass the conforming JSON as the `result` argument — do not wrap it or add commentary.",
  ].join("\n");
}

/**
 * The typed-ask epilogue of a mono sub-agent: the schema is already in the tool declaration, leaving one sentence "call the tool when done". Same format skeleton as {@link schemaEpilogue}
 * (two blank lines + separator); the GUI epilogue fold indexes by boundary, not text, and is unaffected.
 */
export const TYPED_TOOL_EPILOGUE = [
  "",
  "",
  "---",
  "When you have finished, call the `submit_result` tool to submit your final result. Its `result` argument must match the tool's declared schema — pass the conforming JSON directly, do not wrap it or add commentary.",
].join("\n");

/** Engine Violation -> contracts SubmitViolation (structurally isomorphic, 1:1). */
export function mapViolations(violations: readonly Violation[]): SubmitViolation[] {
  return violations.map((v) => ({ path: v.path, expected: v.expected, got: v.got }));
}

/** Synthesize a binary rejection (driver-local interception, not via the engine). */
export function rejectWith(message: string): ContractsSubmitVerdict {
  return {
    accept: false,
    violations: [{ path: "$", expected: message, got: "submit_result call" }],
  };
}

/**
 * Distill AskStats from TurnResult + tool-activity observation. tokens is the only field the engine hard-depends on (budget deduction); turns and the two
 * tool counts feed the journal, where `toolCalls === 0` makes this ask a **pure** ask still hittable after the import cache closes, and `worldToolCalls`
 * is the ledger of "it saw or touched the outside world" - protocol tools (`submit_result` / `escalate`) do not count, or every typed ask
 * would stop being pure just for handing in a result.
 *
 * The counts once counted `ToolCallStarted` inside `result.events`, but the TurnResult event array
 * carries no tool events - all 2097 ask lines of a production journal had `toolCalls` 0, including sub-agents that plainly wrote files. Had pure-ask
 * adjudication rested on that 0, every cache entry would have been treated as pure and hit as usual after closing - exactly the class closing exists to stop. The counts therefore
 * come from the driver tool-activity face reading the **session event stream** (where tool calls actually appear), accumulated per ask and passed in.
 */
export function statsFromTurn(result: TurnResult, toolCounts: ActorToolCounts): AskStats {
  const usage = result.usage;
  return {
    tokens: usage?.totalTokens ?? 0,
    toolCalls: toolCounts.toolCalls,
    turns: usage?.modelRequestCount ?? 1,
    worldToolCalls: toolCounts.worldToolCalls,
  };
}

/** Whether an executeTurn reject is "user/engine cancel" (a normal ending, not a driver failure). */
export function isTurnCancelled(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { type?: unknown }).type === CoreErrorType.TurnCancelled
  );
}

/** Normalize any (non-model-layer) turn failure into a node-level WorkflowError (DriverError), preserving the original cause. */
export function toWorkflowError(error: unknown): WorkflowError {
  if (error instanceof WorkflowError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new WorkflowError("DriverError", `Subagent turn failed: ${message}`, { cause: error });
}

// ---- model-side failure containment: constants and pure helpers ----

/** The bound on provider verbatim text in a ProviderStop detail (the notification and the journal both carry it, so it cannot be unbounded). */
export const PROVIDER_STOP_RAW_MESSAGE_MAX_CHARS = 2000;

/** The continuation prompt of a transient re-drive (same mechanism as a nudge: a fresh turn on the same persistent runtime). */
export const TRANSIENT_CONTINUE_PROMPT =
  "The previous model request failed transiently and was abandoned; continue from where you left off.";

const TRANSIENT_BACKOFF_BASE_MS = 2_000;
const TRANSIENT_BACKOFF_MAX_MS = 60_000;

/** Same curve as the runner: start at 2s, double up to a 60s cap, multiply by jitter in [0.5, 1]. */
export function transientBackoffMs(attempt: number, random: () => number = Math.random): number {
  const raw = Math.min(TRANSIENT_BACKOFF_MAX_MS, TRANSIENT_BACKOFF_BASE_MS * 2 ** (attempt - 1));
  return Math.round(raw * (0.5 + 0.5 * random()));
}

/** Retry-After on an adapter error (`context.retryAfterMs`, within one cause layer), read by shape. */
export function readRetryAfterMs(error: unknown): number | undefined {
  for (const candidate of [error, (error as { cause?: unknown } | undefined)?.cause]) {
    const context = (candidate as { context?: { retryAfterMs?: unknown } } | undefined)?.context;
    const value = context?.retryAfterMs;
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  }
  return undefined;
}

/** How the sub-agent is called in notification text: its name if it has one, else `site@ordinal`. */
export function subagentLabel(state: Pick<SessionState, "actor" | "actorName">): string {
  return state.actorName ?? refToString(state.actor);
}

export const defaultSchedule = (callback: () => void, delayMs: number): (() => void) => {
  const timer = setTimeout(callback, delayMs);
  if (typeof timer === "object" && timer !== null && "unref" in timer) timer.unref();
  return () => clearTimeout(timer);
};

/**
 * The two facts one turn resolution reports to the engine, in a payload-bearing order:
 *   1. `askProgress` -> `node-progress`: which round this ask is on, how many tools it used, what it touched most recently;
 *   2. `askStats` -> `usage-updated`: how many tokens this round spent (reported once whether accept / text / nudge).
 * Progress first, so whoever reads new usage has already read the progress that earned it. Both live in one function precisely so
 * the order has one place you can point at, instead of two lines scattered across call sites.
 */
export function reportTurnObservations(
  sink: WorkflowReportSink,
  state: SessionState,
  instance: InstanceRef,
  result: TurnResult,
): void {
  sink.askProgress(instance, state.modelActivity.noteTurnResolved());
  sink.askStats(instance, statsFromTurn(result, state.modelActivity.toolCounts()));
}
