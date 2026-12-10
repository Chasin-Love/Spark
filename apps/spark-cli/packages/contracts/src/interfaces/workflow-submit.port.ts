// ============================================================
// Workflow Submit Port - actor terminal-result verdict boundary
// ============================================================

import type { TraceContext } from "../tracing/tracer.js";
import type { ToolCallId } from "./shared.js";

/**
 * One violation from the validator, shaped to go straight into a fixing tool_result: one per line, carrying the
 * JSON path, the expected and the got.
 *
 * Structurally identical to the Violation on the dynamic-workflow synthesis side; the driver maps the engine
 * Violation verbatim onto this port, and contracts does not depend back on dynamic-workflow.
 */
export interface SubmitViolation {
  /** The JSON path of the violation, like `$`, `$.foo`, `$.items[0]`. */
  path: string;
  /** A short description of the expected shape/value. */
  expected: string;
  /** A short description of the value actually got. */
  got: string;
}

export interface SubmitResultRequest {
  /** The tool call id inside the actor sub-session that initiated the submit_result call. */
  toolCallId: ToolCallId | string;
  /** The raw structured result the model submitted (arbitrary JSON not yet validated by this port). */
  result: unknown;
  trace: TraceContext;
}

/** The engine accepts this submission: the actor turn should terminate after the result returns. */
export interface SubmitAccepted {
  accept: true;
}

/** The engine rejects this submission: returns the violation list for the model to fix and retry within the same session. */
export interface SubmitRejected {
  accept: false;
  violations: readonly SubmitViolation[];
}

export type SubmitVerdict = SubmitAccepted | SubmitRejected;

export interface WorkflowSubmitPort {
  /**
   * Submits the actor structured terminal result and waits for the engine verdict.
   *
   * Unlike CoordinatorResponsePort, this **blocks** until the engine finishes validation: the engine may run
   * several out-of-band fixing/budget rounds, so resolve may take arbitrarily long. Cancellation is not expressed on this port - aborting
   * the tool call (abort) handles it, and the driver turns the out-of-band ask cancellation into a turn abort.
   *
   * Routing identity (instance/actor/session) is bound by the port closure; the model cannot override it.
   */
  respond(request: SubmitResultRequest): Promise<SubmitVerdict>;
}
