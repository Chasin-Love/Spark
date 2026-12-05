// ============================================================
// run-launched: the host metadata of the round that initiated the run -> event
// ============================================================
// The engine never reads this metadata (anchor, phase table, alongside table, subagent selection); it only transcribes it verbatim once
// right after the first `run-started` of the run lifetime (engine.ts). Construction is its own module so engine.ts and types.ts both stay within
// the 400-line lint limit - they are files growing on both sides at once.

import type { RunEvent } from "./types.js";

/**
 * The host metadata riding along with `run-launched` in the round that initiated the run (EngineConfig.launch): the anchor `inputId`,
 * the script-declared phase table `phaseNames`, the positionally aligned `phaseAlongside`, the subagent selection
 * `subagentModel` and permission mode `subagentPermissionMode` of this run, the script-named model-binding table `modelBindings`, which file the
 * script comes from `scriptPath`, and the hole-index table `holes`. The engine reads none of the eight - field semantics in the
 * `run-launched` comment of types.ts.
 */
export interface RunLaunchConfig {
  inputId: string;
  phaseNames?: string[];
  subagentModel?: string;
  /** Script-named model name (verbatim) -> canonical string (docs/dynamic-workflow/launch.md "Models the script names"). */
  modelBindings?: Record<string, string>;
  /**
   * The permission mode of this run subagents (docs/dynamic-workflow/launch.md "Permissions inside a run"):
   * the permission-mode name of the initiating session. The engine never reads it, recording it as an opaque string; the host validates on read-back.
   */
  subagentPermissionMode?: string;
  /** The absolute path of this run script file (docs/dynamic-workflow/launch.md "Script files"). */
  scriptPath?: string;
  phaseAlongside?: number[][];
  /** The `phaseNames` indexes left as unfilled holes (docs/execution-engine.md "Holes"), riding along under the same rules. */
  holes?: number[];
}

/**
 * Transcribes the launch metadata into `run-launched`. Unset keys are **absent** rather than persisted as undefined values: readers
 * (the AmendWorkflow three-state, projections) treat "not set" and "set to empty" as two different things.
 */
export function runLaunchedEvent(
  launch: RunLaunchConfig,
  origin: { toolCallId?: string | undefined; parentSessionId?: string | undefined },
): RunEvent {
  const {
    inputId,
    phaseNames,
    subagentModel,
    subagentPermissionMode,
    modelBindings,
    scriptPath,
    phaseAlongside,
    holes,
  } = launch;
  return {
    type: "run-launched",
    inputId,
    ...(origin.toolCallId === undefined ? {} : { toolCallId: origin.toolCallId }),
    ...(origin.parentSessionId === undefined ? {} : { parentSessionId: origin.parentSessionId }),
    ...(phaseNames === undefined ? {} : { phaseNames }),
    ...(subagentModel === undefined ? {} : { subagentModel }),
    ...(subagentPermissionMode === undefined ? {} : { subagentPermissionMode }),
    ...(modelBindings === undefined ? {} : { modelBindings }),
    ...(scriptPath === undefined ? {} : { scriptPath }),
    ...(phaseAlongside === undefined ? {} : { phaseAlongside }),
    ...(holes === undefined ? {} : { holes }),
  };
}
