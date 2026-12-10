// ============================================================
// Permission Service - Permission checking and decision making
// ============================================================

import {
  AMEND_WORKFLOW_TOOL_NAME,
  FILL_WORKFLOW_HOLE_TOOL_NAME,
  isAmendWorkflowOwnedPredecessor,
  isFillWorkflowHoleOwnedRun,
  PermissionCapabilityGroup,
  type PermissionCapabilityGroup as PermissionCapabilityGroupType,
  type PermissionOptionsPolicy,
  type PermissionRuleValue,
  type PermissionRuleset,
  type PermissionUpdate,
  type CollaborationMode,
  type ModelToolSideEffectScope,
  type RiskLevel,
  type ToolPermissionSpec,
} from "@spark/contracts";
import { OFFICIAL_CUA_PERMISSION_RULE_TOOL_NAME } from "@spark/shared";
import { resolvePlanModeTransitionPermission } from "./plan-mode-policy.js";
import { webFetchRuleSubjects, wildcardToRegExp } from "./rule-matching.js";
import { isPreapprovedWorkflowDraftWrite } from "./workflow-draft-path.js";
import { applyPermissionUpdates } from "../tool/executor/permission-rules.js";
import { isWebFetchPreapprovedUrl } from "../tool/webfetch-preapproved.js";
import type { ToolPermissionRulePolicy } from "../tool/types.js";

// -----------------------------------------------
// Types
// -----------------------------------------------

/** The rule id for draft confirmation-free.*/
const WORKFLOW_DRAFT_PREAPPROVED_RULE_ID = "tool.workflowDraft.preapproved";

/**
 * The text the model sees when `disallowedTools` rejects a whole tool (2026-11-14; it used to be `Tool X is explicitly disallowed`).
 * A project permission rule's denial may apply only to part of the input (a path, a command) with the text unchanged, so it must not be described as the whole tool being denied.
 */
function toolDeniedMessage(toolName: string): string {
  return `Permission to use ${toolName} has been denied.`;
}

export interface PermissionContext {
  toolName: string;
  input: unknown;
  riskLevel: RiskLevel;
  mode: CollaborationMode;
  planEnabled?: boolean;
  prePlanMode?: Exclude<CollaborationMode, "plan">;
  /**
   * The session working directory. Used to decide where a relative path lands (currently only the workflow draft confirmation-free rule uses it),
   * optional: a caller that cannot get the working directory is judged by the other rules as usual, and does not lose a layer of confirmation because of it.
   */
  workingDirectory?: string;
}

export interface PermissionToolCapability {
  userApprovalRule?: string;
  allowedInPlanMode?: boolean;
  alwaysAsk?: boolean;
  readOnly?: boolean;
  destructive?: boolean;
  requiresUserInteraction?: boolean;
  sideEffectScope?: ModelToolSideEffectScope;
  riskLevel?: RiskLevel;
  needsApproval?: boolean;
  permissionCapabilityGroup?: PermissionCapabilityGroupType;
  permission?: ToolPermissionSpec;
}

export type PermissionBehavior = "allow" | "ask" | "deny";

export interface PermissionDecisionResult {
  approvalMode?: "user-once";
  /** The ask option policy the decision carries itself, overriding the tool's declared policy (an MCP ask under Plan does not offer always-allow).*/
  optionsPolicy?: PermissionOptionsPolicy;
  decision: PermissionBehavior;
  allowed: boolean;
  reason?: string;
  modifiedInput?: unknown;
  escalated: boolean;
  mode: CollaborationMode;
  ruleId: string;
  riskLevel: RiskLevel;
  sideEffectScope?: ModelToolSideEffectScope;
  /**
   * This ask comes from the tool's alwaysAsk declaration, not derived from a mode or a rule. Downstream (the PreToolUse hook's
   * allow override) relies on this structured marker to recognize "a confirmation that cannot be erased", rather than matching the ruleId string.
   */
  alwaysAsk?: boolean;
}

// -----------------------------------------------
// Permission Service
// -----------------------------------------------

export class PermissionService {
  /**
   * Session-level allow rules ("Always allow in this session").
   * One instance = one app = one session, so "dies with the session" needs no extra mechanism: a restart / cold restore / `/new`
   * all create an empty new instance. It serves only the alwaysAsk gate (see checkAlwaysAsk), and the mode semantics of ordinary tools do not recognize it.
   */
  private sessionRules: PermissionRuleset = { version: 1 };

  constructor(private config: PermissionConfig = defaultPermissionConfig) {}

  grantSessionPermission(updates: PermissionUpdate[]): void {
    this.sessionRules = applyPermissionUpdates(this.sessionRules, updates);
  }

  checkPermission(
    context: PermissionContext,
    toolCapability?: PermissionToolCapability,
    projectRules?: PermissionRuleset | null,
    rulePolicy?: ToolPermissionRulePolicy,
  ): PermissionDecisionResult {
    const capability = this.resolveCapability(context, toolCapability);
    const planModeTransition = resolvePlanModeTransitionPermission(context);

    if (planModeTransition) {
      return planModeTransition.behavior === "allow"
        ? this.allow(context, capability, planModeTransition.ruleId, planModeTransition.reason)
        : this.deny(context, capability, planModeTransition.ruleId, planModeTransition.reason);
    }

    if (capability.requiresUserInteraction) {
      if (this.config.disallowedTools.has(context.toolName)) {
        return this.deny(
          context,
          capability,
          "rule.disallowedTools",
          toolDeniedMessage(context.toolName),
        );
      }

      return this.ask(
        context,
        capability,
        "tool.userInteraction",
        `Tool ${context.toolName} requires user interaction`,
      );
    }

    // A standalone Plan takes precedence over Guarded's YOLO base policy, and approval cannot lift Plan's execution restrictions.
    const planEnabled = context.planEnabled ?? context.mode === "plan";
    if (!planEnabled && context.mode === "guarded" && toolCapability?.userApprovalRule) {
      return this.guardedSingleUseAsk(context, capability, toolCapability.userApprovalRule);
    }

    // Keep the staging tool-level confirmation, not skipped by the YOLO base policy of an ordinary Guarded call.
    if (capability.alwaysAsk) {
      return this.checkAlwaysAsk(context, capability, projectRules, rulePolicy);
    }

    if ((context.mode === "yolo" || context.mode === "guarded") && !planEnabled) {
      return this.allow(context, capability, "mode.yolo", "Yolo mode bypasses permission prompts");
    }

    // Spark: "auto" no longer denies (warn, never block). It falls through to build-mode semantics.

    if (this.config.disallowedTools.has(context.toolName)) {
      return this.deny(
        context,
        capability,
        "rule.disallowedTools",
        toolDeniedMessage(context.toolName),
      );
    }

    if (this.matchesProjectRules(projectRules, "deny", context, capability, rulePolicy)) {
      return this.deny(
        context,
        capability,
        "rule.project.deny",
        `Tool ${context.toolName} is denied by project permission rules`,
      );
    }

    if (this.matchesProjectRules(projectRules, "ask", context, capability, rulePolicy)) {
      return this.ask(
        context,
        capability,
        "rule.project.ask",
        `Tool ${context.toolName} requires approval by project permission rules`,
      );
    }

    // The receiving scope of the original session reply is verified again by the Host; a network side effect must not make this approval-free contract prompt again.
    // Placed after an explicit deny/ask, and it matches both the built-in tool name and the capability, so it cannot widen the permissions of other network tools.
    if (
      context.toolName === "ReplyToChannel" &&
      capability.permissionName === "channel.reply" &&
      capability.sideEffectScope === "network" &&
      capability.riskLevel === "medium" &&
      !capability.destructive &&
      !capability.needsApproval
    ) {
      return this.allow(
        context,
        capability,
        "tool.channelReply.preapproved",
        "The originating bot conversation is already authorized",
      );
    }

    if (planEnabled) {
      const planDecision = this.checkPlanMode(context, capability);
      if (planDecision?.decision === "deny") return planDecision;
      // Fix reason: the guarded single-shot confirmation above carries !planEnabled and was skipped entirely when Plan was on, while the guarded
      // allow was added back below; once a dangerous-command rule matched a tool that could pass the gate, guarded + Plan would execute without confirmation.
      // When the gate did not reject, the single-shot confirmation is made up here, and Plan's rejection still takes priority.
      if (context.mode === "guarded" && toolCapability?.userApprovalRule) {
        return this.guardedSingleUseAsk(context, capability, toolCapability.userApprovalRule);
      }
      if (planDecision) return planDecision;
      // After the gate lets it through, decide by the original mode; the yolo/guarded allow was skipped above because of planEnabled, and is added back here.
      if (context.mode === "yolo" || context.mode === "guarded") {
        return this.allow(
          context,
          capability,
          "mode.yolo",
          "Yolo mode bypasses permission prompts",
        );
      }
    }

    if (this.matchesProjectRules(projectRules, "allow", context, capability, rulePolicy)) {
      return this.allow(
        context,
        capability,
        "rule.project.allow",
        `Tool ${context.toolName} is allowed by project permission rules`,
      );
    }

    if (this.isPreapprovedWebFetchRequest(context)) {
      return this.allow(
        context,
        capability,
        "tool.webfetch.preapproved",
        "WebFetch URL is preapproved",
      );
    }

    // Root cause: needsApproval=false does not override build/edit's generic ask for workspace side effects,
    // so an unattended automation execution round stalled at the approval screen. This tool has no model-controllable id, and can only pause a
    // task that the Host injected for this round and the user can resume; an explicit project deny/ask and plan restrictions have already been handled above.
    if (
      context.toolName === "CronPauseSelf" &&
      capability.permissionName === "automation.pause" &&
      capability.sideEffectScope === "workspace" &&
      capability.riskLevel === "low" &&
      !capability.destructive &&
      !capability.needsApproval
    ) {
      return this.allow(
        context,
        capability,
        "tool.automationPauseSelf.preapproved",
        "The current automation run may pause only its own automation",
      );
    }

    // workflow draft confirmation-free:
    // Same position as the WebFetch pre-approval - placed after the plan branch, because plan mode must keep blocking all writes
    // and a draft is also a write; also placed after the project deny / ask, so project rules still override it. For the judgment itself see
    // workflow-draft-path.ts (including "why allowing this way is safe").
    if (
      isPreapprovedWorkflowDraftWrite({
        input: context.input,
        toolName: context.toolName,
        workingDirectory: context.workingDirectory,
      })
    ) {
      return this.allow(
        context,
        capability,
        WORKFLOW_DRAFT_PREAPPROVED_RULE_ID,
        "Workflow draft file is preapproved",
      );
    }

    if (this.config.allowedTools.has(context.toolName)) {
      return this.allow(
        context,
        capability,
        "rule.allowedTools",
        `Tool ${context.toolName} is explicitly allowed`,
      );
    }

    if (capability.permission?.confirmationHandledByTool) {
      return this.allow(
        context,
        capability,
        "tool.explicitConfirmation",
        "Tool collects explicit confirmation before mutations",
      );
    }
    if (context.mode === "edit") {
      return this.checkEditMode(context, capability);
    }

    return this.checkBuildMode(context, capability);
  }

  private matchesProjectRules(
    ruleset: PermissionRuleset | null | undefined,
    behavior: PermissionBehavior,
    context: PermissionContext,
    capability: ResolvedPermissionCapability,
    rulePolicy?: ToolPermissionRulePolicy,
  ): boolean {
    const rules = ruleset?.[behavior];
    if (!Array.isArray(rules)) return false;
    const toolRules = rules.filter((rule) =>
      this.matchesRuleScope(rule, context.toolName, capability),
    );
    if (toolRules.length === 0) return false;
    if (rulePolicy) return rulePolicy.evaluateRules(behavior, toolRules);
    return toolRules.some((rule) => this.matchesRule(rule, context, capability));
  }

  private matchesRule(
    rule: PermissionRuleValue,
    context: PermissionContext,
    capability: ResolvedPermissionCapability,
  ): boolean {
    if (!this.matchesRuleScope(rule, context.toolName, capability)) return false;
    if (!rule.ruleContent) return true;

    const subjects = this.ruleSubjects(context.input, context.toolName);
    if (subjects.length === 0) return false;

    return subjects.some((subject) => this.matchesRuleContent(subject, rule.ruleContent!));
  }

  private matchesRuleToolName(ruleToolName: string, contextToolName: string): boolean {
    if (ruleToolName === contextToolName) return true;
    return contextToolName === "Write" && ruleToolName === "Edit";
  }

  private matchesRuleScope(
    rule: PermissionRuleValue,
    contextToolName: string,
    capability: ResolvedPermissionCapability,
  ): boolean {
    if (rule.toolName === OFFICIAL_CUA_PERMISSION_RULE_TOOL_NAME) {
      // A reserved key matches only when the current tool entry separately carries a host-verified official_cua
      // capability. A same-named third-party MCP, authority drift, and an old ordinary tool
      // cannot upgrade a parseable wire/storage string into a trusted capability.
      return capability.permissionCapabilityGroup === PermissionCapabilityGroup.OfficialCua;
    }
    return this.matchesRuleToolName(rule.toolName, contextToolName);
  }

  private ruleSubjects(input: unknown, toolName: string): string[] {
    if (typeof input === "string") return [input];
    if (!input || typeof input !== "object") return [];

    const record = input as Record<string, unknown>;
    if (toolName === "WebFetch" && typeof record.url === "string") {
      return webFetchRuleSubjects(record.url);
    }

    for (const key of ["command", "url", "file_path", "path", "pattern", "patch_text"]) {
      const value = record[key];
      if (typeof value === "string") return [value];
    }

    return [];
  }

  private isPreapprovedWebFetchRequest(context: PermissionContext): boolean {
    if (context.toolName !== "WebFetch") return false;
    if (!context.input || typeof context.input !== "object") return false;
    const url = (context.input as Record<string, unknown>).url;
    return typeof url === "string" && isWebFetchPreapprovedUrl(url);
  }

  private matchesRuleContent(subject: string, ruleContent: string): boolean {
    if (ruleContent.endsWith(":*")) {
      const prefix = ruleContent.slice(0, -2);
      return (
        subject === prefix || subject.startsWith(`${prefix} `) || subject.startsWith(`${prefix}\t`)
      );
    }

    if (ruleContent.includes("*")) {
      return wildcardToRegExp(ruleContent).test(subject);
    }

    return subject === ruleContent;
  }

  /**
   * The judgment when a tool self-reports alwaysAsk: ask overrides every "allow" branch (yolo pass-through, plan's readOnly pass-through),
   * but **cannot override "block"** - so the hard-block judgment is walked through here first.
   *
   * Why not simply return ask: disallowedTools is a user-configured hard disable, a project deny rule matching the tool's self-reported
   * denyPriority: "beforeAsk", and auto mode is a "this mode is not implemented" safeguard. Without this step, a hard-disabled
   * tool would degrade into "pop up a window and the user can run it with one click".
   *
   * These judgments also each appear once in checkPermission in their original order; here we deliberately cover only alwaysAsk tools,
   * and do not change the existing priority of other tools (especially the fact that yolo currently allows before disallowedTools).
   */
  private checkAlwaysAsk(
    context: PermissionContext,
    capability: ResolvedPermissionCapability,
    projectRules?: PermissionRuleset | null,
    rulePolicy?: ToolPermissionRulePolicy,
  ): PermissionDecisionResult {
    // Spark: "auto" no longer denies (warn, never block). It falls through to build-mode semantics.
    if (this.config.disallowedTools.has(context.toolName)) {
      return this.deny(
        context,
        capability,
        "rule.disallowedTools",
        toolDeniedMessage(context.toolName),
      );
    }
    if (this.matchesProjectRules(projectRules, "deny", context, capability, rulePolicy)) {
      return this.deny(
        context,
        capability,
        "rule.project.deny",
        `Tool ${context.toolName} is denied by project permission rules`,
      );
    }
    // Session confirmation-free: after the block branch, before ask. A match is allowed through, with no permission event and no prompt;
    // like the gate itself it ignores the mode (yolo / plan / build are the same).
    if (this.matchesProjectRules(this.sessionRules, "allow", context, capability, rulePolicy)) {
      return this.allow(
        context,
        capability,
        "rule.session.allow",
        `Tool ${context.toolName} was allowed for this session`,
      );
    }
    // Amendment confirmation-free: AmendWorkflow's predecessor is a run
    // **started by this session**, not one the user stopped by hand, and this amendment introduces no new provider, so it is allowed. Same position as the session rule - after the block branch, before ask,
    // ignoring the mode. The facts come from the `predecessor` backfilled by resolveInput (the journal's parent_session_id / stopReason),
    // not from an in-memory table: it still holds after a restart or cold restore, and there is nothing that could be seeded or revoked. A run from another session, or one the user has stopped,
    // is asked as usual: the key is the run's ownership, not the presence of a field.
    if (this.isOwnedWorkflowAmend(context)) {
      return this.allow(
        context,
        capability,
        "rule.session.workflowOwner",
        `Tool ${context.toolName} amends a run this session started`,
      );
    }
    return this.ask(
      context,
      capability,
      "tool.alwaysAsk",
      `Tool ${context.toolName} always requires explicit approval`,
    );
  }

  /**
   * AmendWorkflow with the backfilled `predecessor` saying "this session's run, not stopped by the user"; or FillWorkflowHole with the backfilled
   * `hole` saying the same thing (docs/dynamic-workflow/launch.md "Approval": filling is an amendment to the script of an in-flight run,
   * judged by the same amend rule).
   */
  private isOwnedWorkflowAmend(context: PermissionContext): boolean {
    if (!context.input || typeof context.input !== "object") return false;
    const input = context.input as Record<string, unknown>;
    // The predicate itself lives in the contract: when the in-place concurrent call falls back to an amendment it must read the same rule, and it must not be written twice.
    if (context.toolName === AMEND_WORKFLOW_TOOL_NAME) {
      return isAmendWorkflowOwnedPredecessor(input.predecessor);
    }
    if (context.toolName === FILL_WORKFLOW_HOLE_TOOL_NAME) {
      return isFillWorkflowHoleOwnedRun(input.hole);
    }
    return false;
  }

  /** Single-shot confirmation for a Guarded dangerous command: no always-allow is offered, and the confirmation is valid for this one execution only.*/
  private guardedSingleUseAsk(
    context: PermissionContext,
    capability: ResolvedPermissionCapability,
    ruleId: string,
  ): PermissionDecisionResult {
    return {
      ...this.ask(
        context,
        capability,
        ruleId,
        "Dangerous command requires your approval for this execution",
      ),
      approvalMode: "user-once",
    };
  }

  /**
   * The Plan gate: only tightens on top of the original mode. Returning undefined means let it through, and the caller continues to judge by the original mode.
   */
  private checkPlanMode(
    context: PermissionContext,
    capability: ResolvedPermissionCapability,
  ): PermissionDecisionResult | undefined {
    // The original mode also allows read-only approval-free tools; allowing directly here is only to keep the ruleId.
    if (capability.readOnly && !capability.destructive && !capability.needsApproval) {
      return this.allow(
        context,
        capability,
        "mode.plan.readOnly",
        "Plan mode allows read-only tool execution",
      );
    }

    // Fix reason: this used to ignore needsApproval for read-only tools and allow non-destructive MCP directly, so Plan was looser than
    // the original mode (WebFetch to any URL, MCP write tools, node_repl's js were all approval-free), while EnterPlanMode
    // itself needs no confirmation. Now a read-only tool that needs approval (WebFetch, readOnlyHint MCP) only passes the gate and is left to the original mode's judgment.
    if (capability.readOnly && !capability.destructive) return undefined;

    if (this.isMcpToolCapability(capability) && !capability.destructive) {
      if (context.mode === "yolo" || context.mode === "guarded") return undefined;
      // The ask comes before allow rules, so a rule cannot skip it; rules remembered under Plan do not take effect, so always-allow is not offered.
      return {
        ...this.ask(
          context,
          capability,
          "mode.plan.mcp",
          "Plan mode requires approval for MCP tools that are not read-only",
        ),
        optionsPolicy: "no-always-allow",
      };
    }

    if (
      capability.allowedInPlanMode &&
      capability.sideEffectScope === "session" &&
      !capability.destructive &&
      !capability.needsApproval
    ) {
      return this.allow(
        context,
        capability,
        "mode.plan.explicitSessionCapability",
        "Plan mode allows this explicit non-destructive session control action",
      );
    }

    return this.deny(
      context,
      capability,
      "mode.plan.nonReadOnly",
      "Plan mode only allows read-only, non-destructive tools",
    );
  }

  private isMcpToolCapability(capability: ResolvedPermissionCapability): boolean {
    return capability.permissionName === "mcp";
  }

  private checkBuildMode(
    context: PermissionContext,
    capability: ResolvedPermissionCapability,
  ): PermissionDecisionResult {
    if (capability.readOnly && !capability.destructive && !capability.needsApproval) {
      return this.allow(
        context,
        capability,
        "mode.build.readOnly",
        "Build mode allows read-only tools",
      );
    }

    if (capability.riskLevel === "critical") {
      return this.ask(
        context,
        capability,
        "mode.build.criticalRisk",
        "Critical risk tools require explicit approval",
      );
    }

    if (capability.riskLevel === "high" && !this.config.autoApproveHighRisk) {
      return this.ask(
        context,
        capability,
        "mode.build.highRisk",
        "High risk tools require explicit approval",
      );
    }

    if (
      capability.sideEffectScope === "session" &&
      capability.riskLevel === "low" &&
      !capability.destructive &&
      !capability.needsApproval
    ) {
      return this.allow(
        context,
        capability,
        "mode.build.sessionState",
        "Build mode allows low-risk session-local state updates",
      );
    }

    if (
      capability.needsApproval ||
      capability.destructive ||
      capability.sideEffectScope !== "none"
    ) {
      return this.ask(
        context,
        capability,
        "mode.build.sideEffect",
        "Tool has side effects and requires approval",
      );
    }

    return this.allow(
      context,
      capability,
      "mode.build.lowRisk",
      "Build mode allows low-risk tool execution",
    );
  }

  private checkEditMode(
    context: PermissionContext,
    capability: ResolvedPermissionCapability,
  ): PermissionDecisionResult {
    if (capability.permissionName === "edit" && capability.sideEffectScope === "workspace") {
      return this.allow(
        context,
        capability,
        "mode.edit.fileEdit",
        "Edit mode allows file edit tools",
      );
    }

    return this.checkBuildMode(context, capability);
  }

  requiresApproval(context: PermissionContext, toolCapability?: PermissionToolCapability): boolean {
    const decision = this.checkPermission(context, toolCapability);
    return decision.decision === "ask";
  }

  getRiskLevel(toolName: string, toolCapability?: PermissionToolCapability): RiskLevel {
    if (toolCapability?.riskLevel) {
      return toolCapability.riskLevel;
    }

    if (this.isReadOnlyTool(toolName)) {
      return "low";
    }

    if (this.isWriteTool(toolName)) {
      return "medium";
    }

    if (this.isDestructiveTool(toolName)) {
      return "high";
    }

    return "medium";
  }

  private isReadOnlyTool(name: string): boolean {
    return new Set([
      "Read",
      "Glob",
      "Grep",
      "WebSearch",
      "WebFetch",
      "TodoRead",
      "TodoWrite",
      "AskUserQuestion",
      "Agent",
      "Task",
      "Skill",
    ]).has(name);
  }

  private isWriteTool(name: string): boolean {
    return new Set(["Write", "Edit", "ApplyPatch", "Bash"]).has(name);
  }

  private isDestructiveTool(name: string): boolean {
    return new Set(["Bash"]).has(name);
  }

  private resolveCapability(
    context: PermissionContext,
    toolCapability?: PermissionToolCapability,
  ): ResolvedPermissionCapability {
    return {
      allowedInPlanMode: toolCapability?.allowedInPlanMode ?? false,
      alwaysAsk: toolCapability?.permission?.alwaysAsk ?? toolCapability?.alwaysAsk ?? false,
      readOnly: toolCapability?.readOnly ?? this.isReadOnlyTool(context.toolName),
      destructive: toolCapability?.destructive ?? this.isDestructiveTool(context.toolName),
      requiresUserInteraction:
        toolCapability?.requiresUserInteraction ??
        (toolCapability?.permission?.sideEffectScope ?? toolCapability?.sideEffectScope) ===
          "userInteraction",
      sideEffectScope:
        toolCapability?.permission?.sideEffectScope ??
        toolCapability?.sideEffectScope ??
        (this.isReadOnlyTool(context.toolName) ? "none" : "workspace"),
      riskLevel:
        toolCapability?.permission?.riskLevel ??
        this.getRiskLevel(context.toolName, toolCapability),
      needsApproval:
        toolCapability?.permission?.needsApproval ??
        toolCapability?.needsApproval ??
        !this.isReadOnlyTool(context.toolName),
      permissionCapabilityGroup: toolCapability?.permissionCapabilityGroup,
      permissionName: toolCapability?.permission?.permission,
      permission: toolCapability?.permission,
    };
  }

  private allow(
    context: PermissionContext,
    capability: ResolvedPermissionCapability,
    ruleId: string,
    reason?: string,
  ): PermissionDecisionResult {
    return this.result("allow", context, capability, ruleId, reason);
  }

  private ask(
    context: PermissionContext,
    capability: ResolvedPermissionCapability,
    ruleId: string,
    reason: string,
  ): PermissionDecisionResult {
    return this.result("ask", context, capability, ruleId, reason);
  }

  private deny(
    context: PermissionContext,
    capability: ResolvedPermissionCapability,
    ruleId: string,
    reason: string,
  ): PermissionDecisionResult {
    return this.result("deny", context, capability, ruleId, reason);
  }

  private result(
    decision: PermissionBehavior,
    context: PermissionContext,
    capability: ResolvedPermissionCapability,
    ruleId: string,
    reason?: string,
  ): PermissionDecisionResult {
    return {
      decision,
      allowed: decision === "allow",
      escalated: decision === "ask",
      mode: context.mode,
      reason,
      riskLevel: capability.riskLevel,
      ruleId,
      sideEffectScope: capability.sideEffectScope,
      ...(capability.alwaysAsk ? { alwaysAsk: true } : {}),
    };
  }
}

interface ResolvedPermissionCapability {
  permission?: ToolPermissionSpec;
  allowedInPlanMode: boolean;
  alwaysAsk: boolean;
  readOnly: boolean;
  destructive: boolean;
  requiresUserInteraction: boolean;
  sideEffectScope: ModelToolSideEffectScope;
  riskLevel: RiskLevel;
  needsApproval: boolean;
  permissionCapabilityGroup?: PermissionCapabilityGroupType;
  permissionName?: string;
}

// -----------------------------------------------
// Configuration
// -----------------------------------------------

export interface PermissionConfig {
  allowedTools: Set<string>;
  disallowedTools: Set<string>;
  autoApproveHighRisk: boolean;
  allowMediumRiskInAutoMode: boolean;
}

export const defaultPermissionConfig: PermissionConfig = {
  allowedTools: new Set(),
  disallowedTools: new Set(),
  autoApproveHighRisk: false,
  allowMediumRiskInAutoMode: false,
};
