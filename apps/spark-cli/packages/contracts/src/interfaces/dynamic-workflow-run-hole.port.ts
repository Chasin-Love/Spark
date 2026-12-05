// ============================================================
// Dynamic Workflow Run Port - the read and fill faces of holes
// ============================================================
// Split out of dynamic-workflow-run.port.ts (the oxlint max-lines 400 gate), following the retune precedent
// (dynamic-workflow-run-retune.port.ts): the hole entries on the snapshot and the `fillHole` request and result live here; the port
// method itself stays on DynamicWorkflowRunPort; no public name changes, and the main port file re-exports with `export type *`.
// spec：docs/dynamic-workflow/launch.md「The `FillWorkflowHole` tool」；
// apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md「Holes」。

import type { SessionId, ToolCallId } from "./shared.js";
import type { TraceContext } from "../tracing/tracer.js";

/**
 * The projection of one hole on the snapshot (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "The run snapshot"):
 * projected from `hole-reached` / `hole-filled` events plus the engine in-memory parking table - **`waiting` holds only while the engine says it is waiting**
 * (after process death no promise is waiting, and events alone would report an unasked hole as waiting); `filled` comes from events.
 * The whole field is absent at zero entries; capped at <= 32.
 *
 * `line` / `before` / `after` are the three things the hole notification (core progress emitter) reads aloud: the line of the hole call in the draft,
 * and the phase names before and after it, all from the compile product; absent when unreadable, and the notification omits that sentence. The draft path is not here - it is
 * the snapshot `scriptPath`.
 */
export interface DynamicWorkflowRunHole {
  /** The site id of the hole (`hole#21b40fca`, the name key); `fillHole` accepts only it. */
  siteId: string;
  /** The ordinal of this occurrence (the same site can be reached many times in a loop). */
  ordinal: number;
  /** The literal name of the hole. */
  name: string;
  /** The type-argument source text (`Verdict`), as written in the script. */
  type: string;
  state: "waiting" | "filled";
  /** The arrival moment (epoch ms); present while `waiting`. */
  since?: number;
  /** The fill moment (epoch ms); present when `filled`. */
  filledAt?: number;
  /** The session that filled it (the `fillHole` request `parentSessionId`). */
  filledBy?: string;
  /** The line number (1-based) of the hole call in the run draft. */
  line?: number;
  /** The phase name before the hole. */
  before?: string;
  /** The phase name after the hole. */
  after?: string;
}

/**
 * The request of {@link DynamicWorkflowRunPort.fillHole} (docs/dynamic-workflow/launch.md "The `FillWorkflowHole`
 * tool"; the engine doc "The fill service checks"). `body` is the **statements** of the hole function body, byte for byte; splicing, compiling,
 * the site-stability check and the draft rewrite all live on the port implementation side.
 */
export interface DynamicWorkflowRunFillHoleRequest {
  runId: string;
  /** The site id of the hole (`hole#21b40fca`, the name key). */
  holeId: string;
  body: string;
  /** The filling session, recorded into `hole-filled.filledBy`. */
  parentSessionId?: SessionId | string;
  /** The FillWorkflowHole tool call that started this fill. */
  toolCallId?: ToolCallId | string;
  trace: TraceContext;
}

/**
 * The structured reasons a fill is refused. The four are four different next steps for the model: change the run id / look at the run state (ResumeWorkflowRun first
 * when stopped) / fix the fill file and resubmit `path` / change nothing - this one is a host fault.
 */
export type DynamicWorkflowRunFillHoleRefusalReason =
  /** The journal has no such run. */
  | "run_not_found"
  /** The run is not live, or this hole is not the one it is waiting on (already filled, not reached yet, unknown id); message says which. */
  | "hole_not_waiting"
  /** The effective script fails to compile; `diagnostics` present. Nothing spliced, nothing recorded, the hole keeps waiting. */
  | "compile_failed"
  /** The compiled effective script renumbered some existing site: the analyzer numbering rule broke - a host fault, not the model; the hole keeps waiting. */
  | "fill_ids_unstable";

/**
 * One fill diagnostic. When `inFill` is true, `line` / `column` are coordinates **inside the function body** (the spliced-in segment); otherwise they are
 * script coordinates - the tool layer anchors them to the fill file or the run draft accordingly.
 */
export interface DynamicWorkflowRunFillHoleDiagnostic {
  line: number;
  column: number;
  message: string;
  code: number;
  inFill: boolean;
}

/**
 * The structured result of `fillHole`. On success `scriptText` is the **effective script** (the copy with the function body spliced in, already persisted),
 * and the tool layer mints the display from it; `scriptPath` is the run draft (rewritten in place into the effective script; when the run had no draft,
 * the implementation mints one); `phasesAdded` are the phase names the function body brought.
 */
export type FillWorkflowHoleResult =
  | { ok: true; phasesAdded: string[]; scriptPath?: string; scriptText: string }
  | {
      ok: false;
      reason: DynamicWorkflowRunFillHoleRefusalReason;
      message: string;
      diagnostics?: DynamicWorkflowRunFillHoleDiagnostic[];
    };
