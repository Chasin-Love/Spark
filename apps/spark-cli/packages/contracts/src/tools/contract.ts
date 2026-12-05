// ============================================================
// Tool Contract - shared tool declaration surface
// ============================================================

import type { RiskLevel } from "../interfaces/session.port.js";

export type ToolSideEffectScope =
  | "none"
  | "workspace"
  | "git"
  | "network"
  | "system"
  | "session"
  | "userInteraction";

/**
 * The side-effect scope that can rewrite the workspace: the file system, git,
 * and shell / host execution not provably read-only. `network`, `session`, `userInteraction`, `none` do not touch the workspace.
 * The dynamic-workflow import cache judges "the first write" from this - a tool call with `readOnly !== true` on the resolved capability
 * and the scope falls in this set, it is a write. The judgment lives in contracts because both the executor that produces the mark (core) and the
 * driver that consumes it (bootstrap) need the same rule.
 */
export const WORKSPACE_MUTATING_SIDE_EFFECT_SCOPES: ReadonlySet<ToolSideEffectScope> = new Set<ToolSideEffectScope>([
  "workspace",
  "git",
  "system",
]);

/** Whether one tool call (by its resolved capability) rewrites the workspace. An absent scope is treated as rewriting (conservative: undeclared is untrusted). */
export function isWorkspaceMutatingToolCall(capability: {
  readOnly?: boolean | undefined;
  sideEffectScope?: ToolSideEffectScope | undefined;
}): boolean {
  if (capability.readOnly === true) return false;
  return capability.sideEffectScope === undefined
    ? true
    : WORKSPACE_MUTATING_SIDE_EFFECT_SCOPES.has(capability.sideEffectScope);
}

/**
 * The side-effect scope that serves only the protocol itself, neither seeing nor touching the outside world: `session` hands a result / question back to the caller
 * (dynamic-workflow `submit_result` and `escalate` are in this tier); `userInteraction` asks the user.
 */
const PROTOCOL_ONLY_SIDE_EFFECT_SCOPES: ReadonlySet<ToolSideEffectScope> = new Set<ToolSideEffectScope>([
  "session",
  "userInteraction",
]);

/**
 * Whether one tool call **sees or touches the outside world** (reads files, runs commands, reaches the network...).
 *
 * The division of labor with `isWorkspaceMutatingToolCall`: that one judges "write", deciding when to close the amend-resume import cache;
 * this one judges "touch", deciding whether a cache entry is **pure** (pure = answers only from the instructions and the transcript prefix, still hittable after the gate closes).
 * A read counts as a touch: `Read` declares scope `none` (it produces no side effect), yet its answer depends on the workspace. So the judgment is by exclusion
 * - only the protocol tiers (`session` / `userInteraction`) are excluded; everything else counts as a touch, and an absent scope counts as a touch too.
 */
export function isWorldTouchingToolCall(capability: {
  sideEffectScope?: ToolSideEffectScope | undefined;
}): boolean {
  return capability.sideEffectScope === undefined
    ? true
    : !PROTOCOL_ONLY_SIDE_EFFECT_SCOPES.has(capability.sideEffectScope);
}

export type ToolPermissionPatternSource =
  | "none"
  | "toolName"
  | "input"
  | "path"
  | "command"
  | "network"
  | "custom";

export type ToolResultBudgetStrategy = "inline" | "truncate" | "artifact";

export type ToolExecutionMode = "client" | "providerNative";

export interface ProviderNativeToolSpec {
  kind: "provider_native";
  logicalName: string;
  providerToolName: string;
  providerIds?: string[];
  args?: Record<string, unknown>;
  fallback: "disabled";
}

export interface ToolPermissionSpec {
  /** Built-in tools collect their dedicated confirmation inside the handler; permission rules and plan limits still run first. */
  confirmationHandledByTool?: boolean;
  permission: string;
  reason: string;
  riskLevel: RiskLevel;
  sideEffectScope: ToolSideEffectScope;
  needsApproval: boolean;
  patternSources: ToolPermissionPatternSource[];
  alwaysAllowPatternSources?: ToolPermissionPatternSource[];
  denyPriority: "beforeAsk" | "afterStaticAllow";
  /**
   * Requires explicit user approval in every permission mode. Unlike `needsApproval`, which
   * the permissive modes are allowed to short-circuit, this survives yolo's pass-through and
   * plan mode's read-only pass-through: the tool's unit of work is large enough that no
   * permissiveness setting should be able to run it unattended.
   *
   * It overrides allow-granting branches only, never deny-granting ones — an explicitly
   * disallowed tool stays denied.
   */
  alwaysAsk?: true;
  /**
   * Narrows the options offered when this tool asks. `allowAlways: false` suppresses the
   * persistent project rule: a tool whose input is different code on every call cannot
   * have a decision remembered without permanently disabling its gate. `"session"` swaps
   * the persistent rule for an in-memory, session-scoped one ("Always allow in this
   * session"): the gate stays closed for the rest of this runtime only, and every new
   * session (restart, cold resume, `/new`) asks again first.
   */
  askOptions?: { allowAlways: false | "session" };
}

export interface ToolResultBudget {
  /** Inline UI/event threshold before a result should be summarized, truncated, or redirected. */
  maxInlineBytes: number;
  /**
   * Provider-visible inline threshold. For artifact strategy this is the threshold that triggers
   * artifact persistence; the successful <persisted-output> preview uses its own preview budget.
   */
  maxModelBytes: number;
  strategy: ToolResultBudgetStrategy;
  preview?: {
    maxBytes?: number;
    maxLines?: number;
    direction?: "head" | "tail";
  };
  artifact?: {
    enabled: boolean;
    retention?: "session" | "project" | "temporary";
  };
}

export interface NoToolTimeoutPolicy {
  kind: "none";
}

export interface TimedToolTimeoutPolicy {
  kind?: "timed";
  defaultMs: number;
  maxMs?: number;
  allowCallOverride: boolean;
  /**
   * Extra wall-clock budget reserved for cancellation and adapter cleanup after the
   * tool's own timeout. The user-facing timeout still comes from defaultMs/input.
   */
  cleanupGraceMs?: number;
}

export type ToolTimeoutPolicy = NoToolTimeoutPolicy | TimedToolTimeoutPolicy;

export interface ToolCancellationPolicy {
  supported: boolean;
  cleanup: "none" | "bestEffort" | "required";
  userVisibleMessage: string;
}

/**
 * How one tool call is handled when an immediate-send preemption (`InputPreemptionAbortReason`) arrives:
 * `cancel` cancels immediately as usual; `wait` has the tool give its own result at once without touching I/O (e.g. a foreground Agent going background
 * returns `async_launched`), and the executor waits for it.
 */
export type InputPreemptionHandling = "cancel" | "wait";

/**
 * The input-preemption takeover point the executor offers each tool call. The tool (or a port it calls) registers a judgment function;
 * when a preemption arrives the executor calls it, and the tool itself may call it inside the same abort - both sides act on the same result.
 * With none registered the executor cancels as usual. The judgment function must return synchronously, and repeated calls inside one abort must agree.
 */
export interface InputPreemptionControl {
  register(decide: () => InputPreemptionHandling): void;
}

export interface ToolTracePolicy {
  required: true;
  propagateToAdapters: boolean;
  recordInput: "summary" | "full" | "none";
  recordOutput: "summary" | "full" | "none";
}

export interface ToolContractDeclaration {
  capability: string;
  executionMode?: ToolExecutionMode;
  providerNative?: ProviderNativeToolSpec;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  /**
   * Declares `inputSchema` **eligible** for the provider strict mode (Anthropic `strict: true`: constrained
   * decoding guarantees tool_use.input satisfies the schema exactly). Eligibility only, not a command: the adapter decides by provider /
   * model whether to actually send it, and folds the keywords the strict subset cannot express into the description. Absent means not strict.
   * The first user is the dwf mono subagent typed `submit_result`.
   */
  strict?: boolean;
  requiresUserInteraction?: boolean;
  permission: ToolPermissionSpec;
  resultBudget: ToolResultBudget;
  timeout: ToolTimeoutPolicy;
  cancellation: ToolCancellationPolicy;
  trace: ToolTracePolicy;
}
