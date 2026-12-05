// ============================================================
// The launch anchor of a dwf run
// ============================================================
// A sub-agent agent_step must be filed under "the turn that launched this run". The anchor is an inputId,
// living with zero SQL in the journal event `run-launched` (recorded once, only in the run-creating incarnation):
//   - at submit, resolved by this file (active turn / direct-start minted value / the predecessor run anchor / fallback minted value)
//     and handed to the engine for persistence;
//   - resume and progress-event derived fields read it back from the journal, so the anchor of the same run is unique across lifecycles.
//
// The same event also carries a few host metadata of the same rule: the script-declared phase table (`phaseNames`), this-run sub-agent
// model choice (`subagentModel`) and permission mode (`subagentPermissionMode`, docs/dynamic-workflow/launch.md
// "Permissions inside a run"), the binding table of script-named models (`modelBindings`), and which file the script came from
// (`scriptPath`, docs/dynamic-workflow/launch.md "Script files"). All are written once in the run-creating incarnation only,
// never read by the engine, all zero SQL - `dwf_run` has
// no corresponding columns.

import type { TraceContext } from "@spark/contracts";
import type { JournalStorePort, RunEvent } from "@spark/dynamic-workflow";
import { uuidv7 } from "@spark/shared";
import {
  parseWorkflowSubagentPermissionMode,
  type WorkflowSubagentPermissionMode,
} from "./workflow-actor-permission.js";

export interface RunLaunchAnchor {
  /** The inputId of the turn that launched the run (a minted UUID v7 for a hub direct start). */
  inputId: string;
}

/**
 * Everything handed to the engine to record into `run-launched`: anchor + script-declared phase table + this-run sub-agent model choice (`subagentModel`, canonical picker string
 * `providerId/modelId[$reasoningLevel]`）。
 *
 * The latter two are **not** part of the anchor: an amendment continuation reuses the predecessor inputId but uses the new-script phase table, and never reuses
 * the predecessor model ("omitted means reuse the predecessor" is a three-state of the tool face, normalized by AmendWorkflow resolveInput) -
 * so they merge alongside the anchor in submit, instead of being stuffed into {@link resolveLaunchAnchor}.
 */
export interface RunLaunch extends RunLaunchAnchor {
  phaseNames?: string[];
  subagentModel?: string;
  /**
   * Script-named models -> canonical strings (docs/dynamic-workflow/launch.md "Models the script names"). Same rule as the sub-agent
   * choice, not part of the anchor: an amendment binding table is normalized by AmendWorkflow resolveInput (same name reuses the predecessor); the port does not inherit.
   */
  modelBindings?: Record<string, string>;
  /**
   * The absolute path of this-run script file. Same rule as the phase table and
   * the sub-agent choice, not part of the anchor: an amendment records which file **this amendment** script came from, never reusing the predecessor.
   */
  scriptPath?: string;
  /**
   * The permission mode of this-run sub-agents (docs/dynamic-workflow/launch.md "Permissions inside a run"):
   * the launching-session permission mode (plan is not carried in). Also not part of the anchor: an amendment is a new run and takes the
   * session mode at the amendment moment, never reusing the predecessor.
   */
  subagentPermissionMode?: WorkflowSubagentPermissionMode;
  /** The "also running" table positionally aligned with `phaseNames` (indices point at the same table); likewise persisted to the journal only in the run-creating incarnation. */
  phaseAlongside?: number[][];
}

/**
 * This-run first `run-launched` (persisted to the journal only in the run-creating incarnation). Type filter and `limit: 1` both push down to
 * the storage layer (docs/execution-engine.md "Reading the journal"): one query, one row, instead of reading
 * the journal first 8 entries and searching in memory as before.
 */
function firstRunLaunched(
  journal: JournalStorePort,
  runId: string,
): Extract<RunEvent, { type: "run-launched" }> | undefined {
  const [stored] = journal.listEvents(runId, {
    types: ["run-launched"],
    reportItems: { limit: 0 },
    limit: 1,
  });
  return stored?.event.type === "run-launched" ? stored.event : undefined;
}

/**
 * Reads the run anchor back from the journal: the first `run-launched`. A run launched before the upgrade has no such event -> `undefined`,
 * and the caller accordingly does not derive `launchInputId` (the fact layer then does not emit `workflow.lifecycle`, the sub-agent does not report, nothing is back-fabricated).
 */
export function readRunLaunchAnchor(
  journal: JournalStorePort,
  runId: string,
): RunLaunchAnchor | undefined {
  const launched = firstRunLaunched(journal, runId);
  return launched === undefined ? undefined : { inputId: launched.inputId };
}

/**
 * Reads this-run sub-agent model choice back from the journal: `subagentModel` on the same `run-launched`. resume, both read faces and cold replay all restore the same canonical string from it -
 * zero SQL, `dwf_run` has no such column. Absent means sub-agents run on the session model (most runs, including
 * runs launched before the upgrade).
 *
 * The same read as the anchor, yet **deliberately not hung on** {@link RunLaunchAnchor}:
 * {@link resolveLaunchAnchor} makes an amendment continuation reuse the predecessor anchor, while a model must never be inherited that way - that is
 * a three-state of the tool face (omitted = reuse the predecessor, null = back to the session model, string = set), normalized inside
 * `AmendWorkflow` resolveInput, the same argument as `max_concurrency`.
 */
export function readRunSubagentModel(journal: JournalStorePort, runId: string): string | undefined {
  return firstRunLaunched(journal, runId)?.subagentModel;
}

/**
 * Reads the script-named models of this run back from the journal: `modelBindings` on the same `run-launched`
 * (docs/dynamic-workflow/launch.md "Models the script names"). Sub-agent session creation (including resume), both read faces and
 * cold replay all map the persona model names to canonical strings from it - names were resolved once at launch and are never re-resolved against the catalog afterwards,
 * so a resumed run still runs the models the user approved. Absent means the script named no model.
 *
 * The same read as {@link readRunSubagentModel}, and the same reason not to hang on the anchor.
 */
export function readRunModelBindings(
  journal: JournalStorePort,
  runId: string,
): Record<string, string> | undefined {
  return firstRunLaunched(journal, runId)?.modelBindings;
}

/**
 * Reads this-run sub-agent permission mode back from the journal: `subagentPermissionMode` on the same `run-launched`
 * (docs/dynamic-workflow/launch.md "Permissions inside a run"). resume uses it to keep sub-agents running in the
 * run-creation mode, unrelated to the session current mode. Absent or unknown value means the strictest build (decision 42, runs launched before
 * this feature tighten as well: unrecorded does not mean risk-free).
 */
export function readRunSubagentPermissionMode(
  journal: JournalStorePort,
  runId: string,
): WorkflowSubagentPermissionMode | undefined {
  const launched = firstRunLaunched(journal, runId);
  return launched === undefined
    ? undefined
    : parseWorkflowSubagentPermissionMode(launched.subagentPermissionMode);
}

/**
 * Reads this-run script file back from the journal: `scriptPath` on the same `run-launched`
 * (Provenance in docs/dynamic-workflow/launch.md "Script files"). The cold paths of both read faces restore
 * the same absolute path from it - zero SQL, `dwf_run` has no such column. Absent means this run has no editable script file
 * (projects where the draft cannot be written, runs launched before this feature).
 *
 * The same read as {@link readRunSubagentModel}, likewise **deliberately not hung on**
 * {@link RunLaunchAnchor}: the anchor is reused by an amendment continuation, while the predecessor script path points at the old script,
 * and reusing it would send the model to edit a file that is no longer running next time.
 */
export function readRunScriptPath(journal: JournalStorePort, runId: string): string | undefined {
  // A fill can mint a draft for a run that has none (docs/dynamic-workflow/launch.md "The draft after a fill"),
  // its path landing in the journal with that `hole-filled`; the last one present wins over the run-creating-incarnation record. One narrow read
  // with a type filter: most runs have no hole-filled at all.
  let minted: string | undefined;
  for (const { event } of journal.listEvents(runId, {
    types: ["hole-filled"],
    reportItems: { limit: 0 },
  })) {
    if (event.type === "hole-filled" && event.scriptPath !== undefined) minted = event.scriptPath;
  }
  return minted ?? firstRunLaunched(journal, runId)?.scriptPath;
}

/**
 * Resolves the anchor at submit. Priority:
 *   1. An amendment continuation (`resume_from`) reuses the **predecessor** anchor - every step of the same work hangs on the same message;
 *   2. The caller-given explicit `launchInputId` (hub direct start: shares one UUID v7 with the controlOnly launch turn);
 *   3. The parent-runtime active-turn inputId (chat CreateWorkflow: the tool executes inside that turn);
 *   4. Fallback: mint a UUID v7 (CLI, a host without an active turn, an amendment whose predecessor has no anchor).
 */
export function resolveLaunchAnchor(input: {
  requested?: string;
  trace: TraceContext;
  resolveLaunchInputId?: (trace: TraceContext) => string | undefined;
  predecessor?: RunLaunchAnchor;
  mint?: () => string;
}): RunLaunchAnchor {
  if (input.predecessor !== undefined) return input.predecessor;
  const inputId =
    input.requested ?? input.resolveLaunchInputId?.(input.trace) ?? (input.mint ?? uuidv7)();
  return { inputId };
}
