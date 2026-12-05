// ============================================================
// Subagent Port - child agent execution boundary
// ============================================================

import type { AgentBackgroundedOutput, AgentOutput } from "../tools/agent.js";
import type { InputPreemptionControl } from "../tools/contract.js";
import type { Model, ModelSelection } from "../model/index.js";
import type { ModelRequestDependencies } from "../model/invocation-context.js";
import type { SessionId, ToolCallId, TurnId } from "./shared.js";
import type { TraceContext } from "../tracing/tracer.js";

export interface SubagentRunRequest {
  sessionId: SessionId;
  turnId?: TurnId;
  parentToolCallId: ToolCallId | string;
  agentType: string;
  description: string;
  prompt: string;
  callerCanReadOutputFile?: boolean;
  workingDirectory: string;
  workspaceRoot: string;
  trace: TraceContext;
}

/** The subagent identity derived from one Agent call; `agentId`, `childSessionId` and the same-named fields in the `SubagentSpawned` payload are one value. */
export interface SubagentIdentity {
  agentId: string;
  childSessionId: SessionId;
  /** The output file the runner fixed for this run; `metadata.json` sits in the same directory. A cold restore finds it by this, never re-derives from current storage config. */
  outputFile: string;
}

export interface SubagentRunOptions {
  signal?: AbortSignal;
  /** The immutable Model a child with no explicit model selection inherits from the parent Agent Loop. */
  model?: Model;
  /** The Core Server highest-priority Selection for a foreground child; each child still creates its own Model. */
  modelOverride?: {
    selection: ModelSelection;
    requestDependencies?: ModelRequestDependencies;
    background: "deny" | "allow";
  };
  /**
   * Reports the identity synchronously once the child session is ready and `SubagentSpawned` is sent; the call moment always precedes launch returning or throwing.
   * Not called when the failure comes before the child session is ready. The Agent tool uses it to write the identity structured into the parent transcript tool part;
   * for a part carrying this record, cold-restored SendMessage, startup reconciliation, cold load and subagent session queries read only it, never parsing model-visible text.
   * Old parts written before the upgrade lack this record, and cold load, subagent session queries and startup reconciliation read the receipt text the old way.
   */
  onChildSessionReady?: (identity: SubagentIdentity) => void;
  /**
   * The input preemption takeover point of the caller tool. Only when it is passed does an immediate send turn the foreground waiting run to background;
   * when absent, a parent abort always cancels the child.
   */
  inputPreemption?: InputPreemptionControl;
}

export interface SubagentLaunchRequest extends SubagentRunRequest {
  /** The model explicitly requests background (run_in_background) while the switch is off. */
  runInBackground?: boolean;
  /**
   * Agent always runs in background (switch on, 07-subagent.md "Current Spark implementation"): ignores runInBackground and profile;
   * when this execution forbids background, it runs in the foreground instead, without an error.
   */
  alwaysBackground?: boolean;
}

export type SubagentLaunchOptions = SubagentRunOptions;

export type SubagentStartRequest = SubagentRunRequest;

export type SubagentStartOptions = SubagentRunOptions;

export interface SubagentWaitOptions {
  signal?: AbortSignal;
}

export interface SubagentStopOptions {
  /** The capsule may only stop executions it observed itself; old identities lapse after SendMessage resume. */
  expectedExecutionId?: string;
  /**
   * Who is stopping: TaskStop passes "model", an App stop passes "user", system paths (rewind, off-peak task wrap-up) pass nothing.
   * The background agent killed notification is written accordingly: "was stopped by Spark" / "by user" / "was stopped".
   */
  initiator?: "user" | "model";
  signal?: AbortSignal;
}

export interface SubagentSendMessageRequest {
  sessionId: SessionId;
  turnId?: TurnId;
  parentToolCallId: ToolCallId | string;
  to: string;
  /** Optional: for UI preview only; defaults to the first line of message. Only message is delivered to the child. */
  summary?: string;
  message: string;
  workingDirectory: string;
  workspaceRoot: string;
  trace: TraceContext;
}

export type SubagentSendMessageOptions = SubagentRunOptions;

export type SubagentSendMessageDelivery = "queued" | "steered" | "resumed_background";

export interface SubagentSendMessageResult {
  status: "success" | "failed";
  messageId: string;
  delivery?: SubagentSendMessageDelivery;
  message?: string;
  error?: string;
  agentId?: string;
  taskId?: string;
  outputFile?: string;
}

export type SubagentTaskStatus =
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "killed"
  | "stopped"
  | "lost";

export interface SubagentTaskSnapshot {
  taskId: string;
  executionId?: string;
  agentId: string;
  agentType: string;
  description: string;
  status: SubagentTaskStatus;
  startedAt: Date;
  completedAt?: Date;
  childSessionId?: SessionId;
  parentToolCallId?: ToolCallId | string;
  pid?: number;
  error?: string;
  output?: AgentOutput;
  outputFile?: string;
  notified?: boolean;
}

export interface SubagentPort {
  /** Closes admission, cancels owned executions and waits for real execution and resource cleanup; history is not deleted. */
  close?(): Promise<void>;
  launch(request: SubagentLaunchRequest, options?: SubagentLaunchOptions): Promise<AgentOutput>;
  run(request: SubagentRunRequest, options?: SubagentRunOptions): Promise<AgentOutput>;
  start?(
    request: SubagentStartRequest,
    options?: SubagentStartOptions,
  ): Promise<AgentBackgroundedOutput>;
  backgroundTask?(taskId: string): Promise<SubagentTaskSnapshot | undefined>;
  getTask?(taskId: string): Promise<SubagentTaskSnapshot | undefined>;
  waitForTask?(
    taskId: string,
    options?: SubagentWaitOptions,
  ): Promise<SubagentTaskSnapshot | undefined>;
  stopTask?(
    taskId: string,
    options?: SubagentStopOptions,
  ): Promise<SubagentTaskSnapshot | undefined>;
  sendMessage?(
    request: SubagentSendMessageRequest,
    options?: SubagentSendMessageOptions,
  ): Promise<SubagentSendMessageResult>;
}
