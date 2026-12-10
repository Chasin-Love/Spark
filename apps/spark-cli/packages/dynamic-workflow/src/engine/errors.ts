/**
 * The engine structured errors (docs/execution-engine.md "Errors are first-class"): the stable error codes,
 * their serializable form, and the {@link WorkflowError} itself, thrown across Boundary A.
 *
 * Its own file for the same reason as run-terminal.ts: types.ts already hit the oxlint 400-line gate, and this family
 * is highly self-contained - it depends only on the schema `Violation` and the terminal-state details, nothing else in the vocabulary.
 * Consumers conventionally still take them from types.ts (re-exported verbatim there), so not one import path has to change.
 */

import type { Violation } from "../schema/types.js";
import type { ProviderStopDetails } from "./run-terminal.js";

/**
 * The stable error codes. Node-level (rejecting the promise of a single ask) vs run-level (failing the whole run):
 * - node-level: ValidationFailed / ResultNotSubmitted / DriverError / Cancelled / ContextLimit /
 *   WorldReadCapExceeded - one world read exceeding the cap of its op (`files.grep`: 2000 hits or
 *   256KB serialized, whichever rejects first; `git.diff`: 512KB; see `facade/world-read-caps.ts`). It is node-level
 *   rather than run-level by virtue of the **rejection channel**, not severity: a world read returns a promise the script can `catch`,
 *   so "narrow the pattern or add a glob" is a path the script can truly walk. Deliberately **not** folded into
 *   DriverError - a cap is a contract the script can rewrite itself against, and telling the two apart by matching message text
 *   is exactly what this union type exists to prevent.
 * - run-level: InputHashMismatch / UnknownActor / MissingAskSpec /
 *   DuplicateActorName - two createActor calls within one run yielding the same **non-empty** effective name
 *   (effective name = the `spec.name` after normalizePersona; persona.name overrides the name argument). The rule holds for
 *   **all** runs, not only revision runs: a named actor is the identity key of amend-resume cache import, and any
 *   run is a potential predecessor of a future revision, and duplicate names in the predecessor make import matching ambiguous (the
 *   "name uniqueness (engine)" row of docs/execution-engine.md). Anonymous (name absent or empty) is neither checked nor banned - the cost is no cache eligibility.
 *   Literal duplicates additionally get the compile-time courtesy diagnostic (analysis/actor-names.ts), but a dynamic name can only be checked at runtime,
 *   so this one is the real gate.
 *   ReportCapExceeded - a run exceeding 65,536 reports, one item serializing over 1 MiB, or all items over 1 GiB
 *   (see `facade/report-caps.ts`). It is run-level rather than node-level, the same boundary reasoning as WorldReadCapExceeded above
 *   with the opposite conclusion: `report` returns `void`, the script has **no** channel to catch, and there is nowhere but the run to put it.
 *   And precisely because of that, these two numbers must be wide enough that a reasonable script never touches them - the script author cannot write a recovery path.
 *   Likewise deliberately not folded into DriverError: a cap is a contract the script can rewrite itself against.
 * - Construction-time (the run not yet started, thrown synchronously by the engine constructor): ScriptHashMismatch
 * - Host-level (**never produced by the engine**): Interrupted - the process owning the run died before settlement, and the host sweeps
 *   the row forever stuck at running at the next construction (the orphan sweep of `bootstrap/src/app/dynamic-workflow-run-service.ts`,
 *   desktop live-run bug 2026-08-19). It must be its **own code** rather than reusing DriverError: a script
 *   throwing by itself also encodes as DriverError (`dynamic-workflow-runtime/src/harness.ts:311`), and sharing one code would leave
 *   "the process was killed" and "the script truly failed" distinguishable only by message text - exactly what this union type exists to avoid.
 *   ProviderStop - a subagent (or tool-side) model request hitting a **deterministic** model-side error (authentication expired,
 *   the model not in the plan, quota exhausted, etc.; the policy table of docs/execution-engine.md); the driver
 *   stops the run as `stopped(provider)` rather than failing the node; the structured details live in `providerStop`. It is the other
 *   host-level one: the engine only persists it verbatim in `stop("provider", error)`.
 * Flow judgment always uses these codes, never matching error text.
 */
export type WorkflowErrorCode =
  | "ValidationFailed"
  | "ResultNotSubmitted"
  | "DriverError"
  | "WorldReadCapExceeded"
  | "Cancelled"
  | "ContextLimit"
  | "ReportCapExceeded"
  | "InputHashMismatch"
  | "UnknownActor"
  | "MissingAskSpec"
  | "DuplicateActorName"
  | "ScriptHashMismatch"
  | "Interrupted"
  | "ProviderStop"
  // ----- User-facing artifacts (docs/dynamic-workflow/authoring.md "Publishing content") -----
  // Note on terminology: this batch of artifacts are all **user-facing products** (the output the script publishes for the user to see), unrelated to
  // `RunSettlement.artifact` (the top-level return value).
  //
  // The channels split by **member family**, the same argument as the WorldReadCapExceeded / ReportCapExceeded boundary:
  // content members (`file`/`markdown`) return a promise the script can catch, so theirs is a node-level rejection; preset members
  // return void, with nowhere to reject into, so the same fact is a failRun in that family. The three driver-side
  // codes (Missing/Outside/TooLarge/StoreUnavailable) can only come from content members, hence always node-level.
  | "ArtifactSourceMissing"
  | "ArtifactPathOutsideWorkspace"
  | "ArtifactTooLarge"
  | "ArtifactStoreUnavailable"
  | "ArtifactVersionCapExceeded"
  | "ArtifactKindMismatch"
  | "ArtifactCapExceeded"
  | "ArtifactSpecInvalid"
  | "ArtifactRedeclared"
  | "ArtifactUndeclared"
  // A second id wanting to be primary (docs/dynamic-workflow/authoring.md "Ids, tags and versions"): a node-level rejection for content members,
  // a failRun for preset members - the same boundary as the entries above.
  | "ArtifactPrimaryConflict";

/**
 * The structured comparison of a value mismatch (which side changed). The value on record is `expected`, the one passed in this time is `got`.
 * Whoever troubleshoots a rejected resume needs these two values, not a regex over the message - neither flow judgment nor display
 * should depend on error text.
 */
export interface WorkflowErrorMismatch {
  expected: string;
  got: string;
}

/** The serializable form of an error, persisted into the journal (dwf_node.error_json / dwf_run.failure_json). */
export interface WorkflowErrorJson {
  code: WorkflowErrorCode;
  message: string;
  violations?: Violation[];
  finalText?: string;
  mismatch?: WorkflowErrorMismatch;
  /** Present only when `code === "ProviderStop"`. */
  providerStop?: ProviderStopDetails;
}

/**
 * The structured error thrown across Boundary A. Carries a stable code and optional violations / finalText / mismatch,
 * so both the script-side try/catch and upper layers can handle it structurally without string matching.
 */
export class WorkflowError extends Error {
  readonly code: WorkflowErrorCode;
  readonly violations?: Violation[];
  readonly finalText?: string;
  readonly mismatch?: WorkflowErrorMismatch;
  readonly providerStop?: ProviderStopDetails;

  constructor(
    code: WorkflowErrorCode,
    message: string,
    extra?: {
      violations?: Violation[];
      finalText?: string;
      mismatch?: WorkflowErrorMismatch;
      providerStop?: ProviderStopDetails;
      cause?: unknown;
    },
  ) {
    super(message);
    this.name = "WorkflowError";
    this.code = code;
    if (extra?.violations !== undefined) this.violations = extra.violations;
    if (extra?.finalText !== undefined) this.finalText = extra.finalText;
    if (extra?.mismatch !== undefined) this.mismatch = extra.mismatch;
    if (extra?.providerStop !== undefined) this.providerStop = extra.providerStop;
    if (extra?.cause !== undefined) (this as { cause?: unknown }).cause = extra.cause;
  }

  /** Converts to the serializable form for the journal. */
  toJSON(): WorkflowErrorJson {
    const json: WorkflowErrorJson = { code: this.code, message: this.message };
    if (this.violations !== undefined) json.violations = this.violations;
    if (this.finalText !== undefined) json.finalText = this.finalText;
    if (this.mismatch !== undefined) json.mismatch = this.mismatch;
    if (this.providerStop !== undefined) json.providerStop = this.providerStop;
    return json;
  }

  /** Rebuilds from a journal record (used when replay hits a failed node). */
  static fromJSON(json: WorkflowErrorJson): WorkflowError {
    return new WorkflowError(json.code, json.message, {
      violations: json.violations,
      finalText: json.finalText,
      mismatch: json.mismatch,
      providerStop: json.providerStop,
    });
  }
}
