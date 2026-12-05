// ============================================================
// The runtime guard of the submit profile
// ============================================================
// A file of its own: workflow-driver.ts long passed max-lines, and this piece reads only driver deps / sink / session state,
// unrelated to the rest of the state machine.
//
// The static profile is a derivation over the site-graph may-set; a typed ask landing on a session that disagrees with it can only mean imprecise analysis
// - not a script fault, and the run must not fail silently:
//   - `mono` but a different schema: swap this session submit_result back to the generic declaration and have the runtime recompute the tool face,
//     then walk the session as generic (the epilogue carries the full schema). The cost is one cache-prefix invalidation; correctness is unaffected.
//   - `untyped`: this runtime has no submit port at all (the factory injected none by profile), no tool to swap back -
//     fail **this ask** with DriverError and name the site, instead of letting it exhaust nudges and fail with
//     ResultNotSubmitted, disguising an analysis problem as a model problem.

import { submitResultToolEntry } from "@spark/core";
import {
  GENERIC_SUBMIT_PROFILE,
  canonicalJson,
  refToString,
  WorkflowError,
  type AskMessage,
  type InstanceRef,
  type WorkflowReportSink,
} from "@spark/dynamic-workflow";
import type { AgentRuntimeWorkflowDriverDeps, SessionState } from "./workflow-driver-types.js";

/** The log event name when the static profile disagrees with the ask. */
const SUBMIT_PROFILE_MISMATCH_EVENT = "dynamic_workflow.submit_profile.mismatch";

/**
 * Bring the session submit_result shape in line with this typed ask. Returning false means the ask has already failed and the caller must not dispatch
 * a turn. A generic session and a mono session with the same schema pass through unchanged.
 */
export function ensureSubmitProfileFits(
  deps: AgentRuntimeWorkflowDriverDeps,
  sink: WorkflowReportSink,
  state: SessionState,
  instance: InstanceRef,
  message: AskMessage,
): boolean {
  const profile = state.submitProfile;
  if (profile.kind === "generic") return true;
  if (profile.kind === "mono" && canonicalJson(profile.schema) === canonicalJson(message.schema)) {
    return true;
  }
  if (profile.kind === "untyped") {
    sink.askFailed(
      instance,
      new WorkflowError(
        "DriverError",
        `Typed ask ${refToString(instance)} reached subagent session ${state.sessionId} whose static ` +
          `submit profile is "untyped" (no submit_result registered): the ask→actor analysis missed this ask.`,
      ),
    );
    return false;
  }
  deps.logger?.warn?.(
    "Dynamic workflow submit profile mismatch: falling back to the generic submit_result",
    {
      event: SUBMIT_PROFILE_MISMATCH_EVENT,
      module: "bootstrap.app",
      instance: refToString(instance),
      runId: deps.runId ?? "run",
      sessionId: state.sessionId,
    },
  );
  // The same registry, the same name: register overwrites the typed entry; silent, because overwriting is exactly the intent. The cache must be invalidated,
  // or getTools would keep sending the old typed declaration to the model.
  state.runtime.getToolRegistry().register(submitResultToolEntry, { silentDuplicateWarning: true });
  state.runtime.invalidateToolCache();
  state.submitProfile = GENERIC_SUBMIT_PROFILE;
  return true;
}
