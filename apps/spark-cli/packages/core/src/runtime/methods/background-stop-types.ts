// ============================================================
// Shared types for background-stop dispatch
// ============================================================
// Extracted from background.ts so it and the stop-branch modules dispatched by RuntimeTaskType can share them
// (see background-stop-dynamic-workflow.ts). A separate file keeps the branch modules from having to import
// background.ts, avoids the two importing each other's types, and bounds the size of background.ts.
//
// background.ts keeps re-exporting these names, so agent-runtime.ts /
// internal-turn-methods.ts keep their existing import paths.

import type { BackgroundTaskInfo, BackgroundTaskInfoStatus } from "../deps.js";
import type { RuntimeTaskSnapshot, RuntimeTaskType } from "../../runtime-task/registry.js";
import type { TraceContext } from "../deps.js";

export type RuntimeBackgroundStopFailureReason =
  | "background_task_cancel_not_supported"
  | "background_task_not_found"
  | "background_task_not_running";

export type RuntimeBackgroundStopStatus = BackgroundTaskInfoStatus | RuntimeTaskSnapshot["status"];

export type RuntimeBackgroundStopResult =
  | {
      alreadyTerminal?: boolean;
      command?: string;
      ok: true;
      status: RuntimeBackgroundStopStatus;
      taskId: string;
      type: RuntimeTaskType;
    }
  | {
      reason: RuntimeBackgroundStopFailureReason;
      ok: false;
      status?: RuntimeBackgroundStopStatus;
      taskId: string;
      type?: RuntimeTaskType;
    };

/**
 * What comes in from the GUI / background panel via
 * `runtime.cancelBackgroundTask` is `"user"`, and the model's `TaskStop` is `"model"`; runtime
 * sweeps and other system paths leave it blank. The dwf branch records it on the registry entry, and the terminal-state notification uses it to tell the model 'this is the user's
 * decision; do not resume on your own'.
 */
export type RuntimeBackgroundStopInitiator = "user" | "model";

export interface RuntimeBackgroundStopOptions {
  expectedExecutionId?: string;
  initiator?: RuntimeBackgroundStopInitiator;
  strict?: boolean;
  traceContext?: TraceContext;
}

export interface RuntimeBackgroundStopTarget {
  currentStatus: RuntimeBackgroundStopStatus | undefined;
  existing: BackgroundTaskInfo | undefined;
  registryTask: RuntimeTaskSnapshot | undefined;
  taskId: string;
  taskType: RuntimeTaskType | undefined;
}

/** A stop target whose taskType is known; each branch module accepts only this shape.*/
export type TypedRuntimeBackgroundStopTarget = RuntimeBackgroundStopTarget & {
  taskType: RuntimeTaskType;
};
