import {
  AMEND_WORKFLOW_TOOL_NAME,
  CREATE_WORKFLOW_TOOL_NAME,
  RESUME_WORKFLOW_RUN_TOOL_NAME,
} from "@spark/contracts";
import type {
  ExecutionPort,
  DynamicWorkflowRunSnapshot,
  SubagentTaskSnapshot,
  WorkflowTaskSnapshot,
} from "@spark/contracts";
import {
  isTerminalRuntimeTask,
  type RuntimeTaskSnapshot,
  type RuntimeTaskType,
} from "../../runtime-task/registry.js";
import type { ExecutableToolCall } from "../types.js";
import type { ToolExecutorDeps } from "./types.js";
import { isRecord } from "./utils.js";
import { backgroundTaskOutputMetadata } from "./background-task-output.js";
import { serializeWorkflowArtifact } from "./workflow-artifact.js";

type BackgroundTaskSnapshot =
  | NonNullable<Awaited<ReturnType<NonNullable<ExecutionPort["getBackgroundTask"]>>>>
  | SubagentTaskSnapshot
  | WorkflowTaskSnapshot
  // A workflow run's snapshot follows the shape of WorkflowTaskSnapshot but loosens output to unknown (the artifact is decided by the script's
  // top-level return value), so it is not a subtype of WorkflowTaskSnapshot and needs a separate branch.
  | DynamicWorkflowRunSnapshot;

/**
 * Name dispatch predicate for a dwf run: CreateWorkflow = newly started / ResumeWorkflowRun = resumed, the two entry points of the same run
 * lifecycle, with snapshot/wait/cancel/notification/registry all isomorphic.
 *
 * Note: the Refine special case of the CreateWorkflow confirmation window (product-projection.ts / turn-control.ts)
 * deliberately does **not** switch to this predicate - the ResumeWorkflowRun confirmation window has no causalityGraph and no graph refinement, and goes through the
 * default ask; adding the name to those special cases would make the confirmation window grow a Refine option with no graph.
 */
export function isDynamicWorkflowRunDispatchToolName(name: string): boolean {
  return (
    name === CREATE_WORKFLOW_TOOL_NAME ||
    name === AMEND_WORKFLOW_TOOL_NAME ||
    name === RESUME_WORKFLOW_RUN_TOOL_NAME
  );
}

export function registerRuntimeBackgroundTask(
  deps: ToolExecutorDeps,
  toolCall: ExecutableToolCall,
  taskId: string,
  output: Record<string, unknown>,
  turnId?: RuntimeTaskSnapshot["turnId"],
): void {
  const taskType = runtimeTaskTypeForToolCall(toolCall);
  if (!taskType || !deps.runtimeTaskRegistry) return;
  const existing = deps.runtimeTaskRegistry.get(taskId);
  const description = runtimeTaskDescription(toolCall, output) ?? defaultRuntimeTaskDescription(taskType);
  const outputFile = backgroundTaskOutputMetadata(output).outputFile;
  // Same-process cancel terminal state -> resume without a restart (dwf's resume re-arm,
  // where the v4 command path and the tool path meet in trackBackgroundTask with the same defect): the existing entry carries the previous round's claim
  // notified:true, and if the rebuild keeps it as-is, claimRuntimeBackgroundTaskNotification would reject on that basis -
  // the resumed run's terminal model notification is swallowed. Leftover fields of the same family, error/completedAt/resultText, would also leave a running-phase
  // entry hanging on the old failure / old completion time / old artifact through updateRuntimeBackgroundTask's `?? current.*` chain.
  // So on re-arm the whole **settlement surface** is reset (notified/completedAt/error/exitCode/resultText/pid);
  // the **identity surface** keeps existing??new unchanged (agentId/agentType/parentToolCallId/turnId/description/
  // startedAt) - parentToolCallId is the anchor for "the tool card -> detail page link stays intact across resume", and swapping it for this
  // re-arm's descriptor id would break the join.
  //
  // The reset must be **bounded by re-arm**: only the dwf dispatch names reuse the same
  // runId across a resume to start a new lifecycle on a terminal entry (re-arm), and then the previous round's notified belongs to the old lifecycle
  // and must be voided. The task ids of single-lifecycle tasks such as Bash/Agent are discarded after one round, but when the tracker mounts late,
  // register likewise runs into an already-claimed (notified:true) terminal entry - that is the claim
  // token of the **same** lifecycle, and an indiscriminate reset would let the same terminal state's model notification be enqueued twice. "The defect is name-independent" refers to the reachable path
  // (the v4 command path also re-arms through the CreateWorkflow name), not that every register should reset.
  //
  // outputFile is deliberately **not** reset with the settlement surface: a workflow run never writes outputFile, and the existing fallback is only a pass-through reserved for artifact
  // externalization; when externalization lands, re-decide it along with its semantics (do not clear it in passing, and do not widen the semantics in passing).
  const rearm = isDynamicWorkflowRunDispatchToolName(toolCall.name);
  // A new life = re-arming on a **terminal** entry. It must go through register() rather than update(): register restamps branchGeneration with the current
  // activeBranchGeneration, while update's {...existing} would carry the previous lifecycle's branch generation into the new life
  // - on cancel -> rewind (branch generation +1) -> resume, the new life's task events would be dropped wholesale by runtime-command-generation's stale-branch fencing
  // as old-branch leftovers (the terminal notification goes missing again).
  // An existing entry still running is not a new life, and keeps update's merge semantics and its own branch generation.
  const newLife = rearm && existing !== undefined && isTerminalRuntimeTask(existing);
  const next: RuntimeTaskSnapshot = {
    ...existing,
    agentId: existing?.agentId ?? taskId,
    agentType: existing?.agentType ?? taskType,
    // The original text of a background command: used when compaction restores a running background command (rewind-compact.md "background task state").
    ...(taskType === "local_bash" &&
    isRecord(toolCall.input) &&
    typeof toolCall.input.command === "string"
      ? { command: existing?.command ?? toolCall.input.command }
      : {}),
    description: existing?.description ?? description,
    isBackgrounded: true,
    outputFile: outputFile ?? existing?.outputFile,
    parentToolCallId: existing?.parentToolCallId ?? toolCall.id,
    startedAt: existing?.startedAt ?? new Date(),
    status: "running",
    taskId,
    taskType,
    type: taskType,
    turnId: existing?.turnId ?? turnId,
    // -- Settlement-surface reset (only a re-arm = a new round of lifecycle; a remount that is not a re-arm keeps the existing settlement surface) --
    notified: rearm ? false : (existing?.notified ?? false),
    completedAt: rearm ? undefined : existing?.completedAt,
    error: rearm ? undefined : existing?.error,
    exitCode: rearm ? undefined : existing?.exitCode,
    resultText: rearm ? undefined : existing?.resultText,
    pid: rearm ? undefined : existing?.pid,
    // Who stopped the previous round has nothing to do with the new life.
    stopInitiator: rearm ? undefined : existing?.stopInitiator,
  };
  if (existing && !newLife) {
    deps.runtimeTaskRegistry.update(taskId, () => next);
    return;
  }
  // First registration or a new life: strip the inherited branchGeneration and let register stamp it with the current active branch.
  const { branchGeneration: _previousLife, ...fresh } = next;
  deps.runtimeTaskRegistry.register(fresh);
}

export function updateRuntimeBackgroundTask(
  deps: ToolExecutorDeps,
  toolCall: ExecutableToolCall,
  taskId: string,
  status: string,
  snapshot?: BackgroundTaskSnapshot,
): void {
  const taskType = runtimeTaskTypeForToolCall(toolCall);
  if (!taskType || !deps.runtimeTaskRegistry) return;
  deps.runtimeTaskRegistry.update(taskId, (current) => ({
    ...(isTerminalRuntimeTask(current)
      ? current
      : {
          ...current,
          completedAt: runtimeTaskCompletedAt(status, snapshot) ?? current.completedAt,
          description:
            runtimeTaskDescription(toolCall, undefined, snapshot) ?? current.description,
          error: runtimeTaskError(snapshot) ?? current.error,
          exitCode: runtimeTaskExitCode(snapshot) ?? current.exitCode,
          isBackgrounded: true,
          outputFile: backgroundTaskOutputMetadata(snapshot).outputFile ?? current.outputFile,
          pid: runtimeTaskPid(snapshot) ?? current.pid,
          // `?? current.resultText`: undefined never clears an artifact that was already stored; a mid-run running snapshot
          // and terminal states with no artifact all end up here).
          resultText: runtimeTaskResultText(toolCall, status, snapshot) ?? current.resultText,
          status: normalizeRuntimeTaskStatus(status),
          taskType,
          type: taskType,
        }),
  }));
}

/**
 * The artifact text of a workflow run. Taken only from the **terminal** snapshot of the dwf dispatch names (CreateWorkflow / ResumeWorkflowRun):
 * TaskOutput's projection can read only the registry entry (dwf never writes outputFile), and if the artifact is not on the
 * entry it becomes completely unreachable after a restart.
 *
 * The legacy `Workflow` deliberately does not take part - its result goes through `output.response` on the existing notification path, and the contract is unchanged.
 */
function runtimeTaskResultText(
  toolCall: ExecutableToolCall,
  status: string,
  snapshot: BackgroundTaskSnapshot | undefined,
): string | undefined {
  if (!isDynamicWorkflowRunDispatchToolName(toolCall.name)) return undefined;
  if (status === "running") return undefined;
  if (!snapshot || !("output" in snapshot)) return undefined;
  return serializeWorkflowArtifact(snapshot.output);
}

export function claimRuntimeBackgroundTaskNotification(
  deps: ToolExecutorDeps,
  toolCall: ExecutableToolCall,
  taskId: string,
): boolean {
  if (!runtimeTaskTypeForToolCall(toolCall) || !deps.runtimeTaskRegistry) return true;
  let claimed = false;
  const task = deps.runtimeTaskRegistry.update(taskId, (current) => {
    if (current.notified) return current;
    claimed = true;
    return { ...current, notified: true };
  });
  return task === undefined ? true : claimed;
}

export function releaseRuntimeBackgroundTaskNotification(
  deps: ToolExecutorDeps,
  toolCall: ExecutableToolCall,
  taskId: string,
): void {
  if (!runtimeTaskTypeForToolCall(toolCall) || !deps.runtimeTaskRegistry) return;
  deps.runtimeTaskRegistry.update(taskId, (current) =>
    current.notified ? { ...current, notified: false } : current,
  );
}

export function removeRuntimeBackgroundTask(
  deps: ToolExecutorDeps,
  toolCall: ExecutableToolCall,
  taskId: string,
): void {
  if (!runtimeTaskTypeForToolCall(toolCall) || !deps.runtimeTaskRegistry) return;
  deps.runtimeTaskRegistry.remove(taskId);
}

function runtimeTaskTypeForToolCall(toolCall: ExecutableToolCall): RuntimeTaskType | undefined {
  switch (toolCall.name) {
    case "Bash":
      return "local_bash";
    case "Workflow":
      return "local_workflow";
    default:
      // dwf's two entry points (CreateWorkflow / ResumeWorkflowRun) share one taskType: if it is absent,
      // registerRuntimeBackgroundTask just returns - and both the session recycling guard and TaskOutput visibility are lost.
      return isDynamicWorkflowRunDispatchToolName(toolCall.name)
        ? "local_dynamic_workflow"
        : undefined;
  }
}

function defaultRuntimeTaskDescription(taskType: RuntimeTaskType): string {
  switch (taskType) {
    case "local_bash":
      return "Bash background command";
    case "local_workflow":
      return "Workflow background task";
    case "local_dynamic_workflow":
      return "Dynamic workflow run";
    case "local_agent":
      return "Agent background task";
    case "monitor_mcp":
      return "Monitor background task";
  }
}

function normalizeRuntimeTaskStatus(status: string): RuntimeTaskSnapshot["status"] {
  switch (status) {
    case "running":
      return "running";
    case "completed":
      return "completed";
    case "cancelled":
    case "timed_out":
      return "killed";
    case "lost":
      return "lost";
    default:
      return "failed";
  }
}

function runtimeTaskDescription(
  toolCall: ExecutableToolCall,
  output?: Record<string, unknown>,
  snapshot?: BackgroundTaskSnapshot,
): string | undefined {
  const input = isRecord(toolCall.input) ? toolCall.input : {};
  if (snapshot && "description" in snapshot && typeof snapshot.description === "string") {
    return snapshot.description;
  }
  if (snapshot && "name" in snapshot && typeof snapshot.name === "string") return snapshot.name;
  if (output && typeof output.name === "string") return output.name;
  if (typeof input.description === "string") return input.description;
  if (typeof input.command === "string") return input.command;
  if (typeof input.name === "string") return input.name;
  if (typeof input.scriptPath === "string") return input.scriptPath;
  return undefined;
}

function runtimeTaskCompletedAt(
  status: string,
  snapshot: BackgroundTaskSnapshot | undefined,
): Date | undefined {
  if (status === "running") return undefined;
  return snapshot?.completedAt ?? new Date();
}

function runtimeTaskError(snapshot: BackgroundTaskSnapshot | undefined): string | undefined {
  if (!snapshot || !("error" in snapshot)) return undefined;
  const error = snapshot.error;
  return typeof error === "string" ? error : error?.message;
}

function runtimeTaskExitCode(snapshot: BackgroundTaskSnapshot | undefined): number | undefined {
  if (!snapshot || !("result" in snapshot)) return undefined;
  return snapshot.result?.exitCode;
}

function runtimeTaskPid(snapshot: BackgroundTaskSnapshot | undefined): number | undefined {
  if (!snapshot || !("pid" in snapshot)) return undefined;
  return snapshot.pid;
}
