/**
 * scheduler.ts hit the oxlint max-lines limit (400 lines); the two Boundary B upward reports
 * (submit_result arrival, turn ended) together with their repair / nudge budgets and submit normalization are split into this file;
 * the public surface is still exported from scheduler.ts.
 *
 * The free functions get the scheduler live-node table and the two settlement entries via {@link SubmitSeam}; the
 * submitAttempted / turnEnded on AskScheduler are only thin delegates.
 */

import type { AskNode, SchedulerHost } from "./scheduler-types.js";
import type { InstanceRef, Violation } from "./types.js";
import { REPAIR_ATTEMPTS, WorkflowError } from "./types.js";

/** The minimal seam the scheduler exposes to report handling: look up live nodes, settle by result. */
export interface SubmitSeam {
  readonly host: SchedulerHost;
  /** Looks up a live node by instance (one that has left liveNodes returns undefined). */
  liveNode(instance: InstanceRef): AskNode | undefined;
  settleOk(node: AskNode, artifact: unknown): void;
  settleFailed(node: AskNode, error: WorkflowError): void;
}

export function handleSubmitAttempted(
  seam: SubmitSeam,
  instance: InstanceRef,
  payload: unknown,
): void {
  const node = seam.liveNode(instance);
  if (node === undefined || node.settled) return;
  // An untyped ask provides no submit_result; even if one arrives, no settlement follows from it.
  if (!node.spec.typed) return;

  const { value, violations } = normalizeSubmit(seam.host, node.spec.schema, payload);
  if (violations.length === 0) {
    seam.host.driver.respondToSubmit(instance, { kind: "accept" });
    seam.settleOk(node, value);
    return;
  }
  if (node.repairsRemaining > 0) {
    node.repairsRemaining--;
    const attempt = REPAIR_ATTEMPTS - node.repairsRemaining;
    seam.host.driver.respondToSubmit(instance, { kind: "reject", violations });
    seam.host.record({ type: "node-repairing", instance, attempt, violations });
    return;
  }
  seam.host.driver.cancelAsk(instance);
  seam.settleFailed(
    node,
    new WorkflowError(
      "ValidationFailed",
      "submit_result failed schema validation repeatedly and the repair budget is exhausted.",
      { violations },
    ),
  );
}

/**
 * Loosely normalizes a submit payload: validates the original value first; only when the original fails and is a string, does one JSON.parse
 * and validates again, the parsed value winning on success (both for the returned verdict and the journal).
 *
 * Found on the live floor (GLM-5.3 via the Anthropic-compatible endpoint): real models often serialize the `result` parameter of submit_result into a
 * JSON string (like `"{\"title\":...}"`) rather than a JSON object, making the validator correctly report "expected object, got string",
 * and the run fail after 3 repairs. The legacy script-workflow parseStructuredResponse long tolerated this
 * case with lenient JSON parsing; here the same tolerance is added, but schema-aware:
 *   1. The original value passes -> use the original, never parse (keeping legal string results, e.g. a `string | null` schema, `"42"` must stay `"42"`).
 *   2. The original fails and is a string -> one JSON.parse (no recursion, no double parsing, following the legacy single-extraction precedent), then validate; on success the parsed value wins.
 *   3. Otherwise -> return the original value + the original violation, handed to the model for repair.
 * The engine is a pure package; JSON.parse is purely deterministic and I/O-free, safe here.
 */
function normalizeSubmit(
  host: SchedulerHost,
  schema: unknown,
  payload: unknown,
): { value: unknown; violations: Violation[] } {
  const direct = host.validate(schema, payload);
  if (direct.length === 0) return { value: payload, violations: [] };
  if (typeof payload === "string") {
    try {
      const parsed = JSON.parse(payload);
      const after = host.validate(schema, parsed);
      if (after.length === 0) return { value: parsed, violations: [] };
      // Bug: when parsing succeeded but the parsed value still failed, the pre-parse
      // `direct` violation used to be reported ("$: expected object, got string"), while the model was actually facing the decoded object, with nothing to fix,
      // only able to re-quote / double-encode / degenerate into "{}" again and again, exhausting the repair budget. A repair violation must describe a value the model can modify,
      // so this returns `after` (the path-level violation on the parsed object); the single-parse contract is unchanged.
      return { value: parsed, violations: after };
    } catch {
      // A non-JSON string: JSON.parse throws, falling back to the original-value violation, handed to the model for repair.
    }
  }
  return { value: payload, violations: direct };
}

export function handleTurnEnded(seam: SubmitSeam, instance: InstanceRef, finalText: string): void {
  const node = seam.liveNode(instance);
  if (node === undefined || node.settled) return;
  if (!node.spec.typed) {
    seam.settleOk(node, finalText);
    return;
  }
  if (node.nudgesRemaining > 0) {
    node.nudgesRemaining--;
    seam.host.driver.respondToSubmit(instance, { kind: "nudge" });
    seam.host.record({ type: "node-nudged", instance });
    return;
  }
  seam.host.driver.cancelAsk(instance);
  seam.settleFailed(
    node,
    new WorkflowError(
      "ResultNotSubmitted",
      "The typed ask ended without a submit_result call, so there is no result.",
      { finalText },
    ),
  );
}
