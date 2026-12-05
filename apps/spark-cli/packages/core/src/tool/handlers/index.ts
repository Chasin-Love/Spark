// import { replyToChannelToolEntry } from "./reply-to-channel.js";
import {
  SESSION_CONTROL_TOOL_NAMES,
  sessionControlTools,
  sessionControlToolsByKind,
} from "../session-control/index.js";
// ============================================================
// Built-in Tool Handlers
// ============================================================

import {
  AMEND_WORKFLOW_TOOL_NAME,
  CREATE_WORKFLOW_TOOL_NAME,
  EVAL_WORKFLOW_SNIPPET_TOOL_NAME,
  FILL_WORKFLOW_HOLE_TOOL_NAME,
  GET_WORKFLOW_RUN_TOOL_NAME,
  LIST_MODELS_TOOL_NAME,
  LIST_SAVED_WORKFLOWS_TOOL_NAME,
  LIST_WORKFLOW_RUNS_TOOL_NAME,
  RESOLVE_WORKFLOW_QUESTION_TOOL_NAME,
  RESUME_WORKFLOW_RUN_TOOL_NAME,
  SAVE_WORKFLOW_TOOL_NAME,
  SUBMIT_RESULT_TOOL_NAME,
  WAIT_FOR_MCP_SERVERS_TOOL_NAME,
  type JsonSchema,
} from "@spark/contracts";
import type { ToolEntry } from "../types.js";
import { deferredToolCallEntry } from "./deferred-tool-call.js";
import { toolSearchToolEntry } from "./tool-search.js";
import { readToolEntry } from "./read.js";
import { writeToolEntry } from "./write.js";
import { editToolEntry } from "./edit.js";
import { bashToolEntry, createBashToolEntry } from "./bash.js";
import type { BashTimeoutPolicy } from "../bash-timeout-policy.js";
import { createJsToolEntry, jsToolEntry } from "./node-repl.js";
import { globToolEntry } from "./glob.js";
import { grepToolEntry } from "./grep.js";
import { webFetchToolEntry } from "./webfetch.js";
import { webSearchToolEntry } from "./websearch.js";
import {
  agentToolEntry,
  createAgentToolEntry,
  createTaskToolEntry,
  taskToolEntry,
} from "./agent.js";
import { isSubagentDispatchToolName } from "../compat.js";
import { skillToolEntry } from "./skill.js";
import { todoReadToolEntry, todoWriteToolEntry } from "./todo.js";
import {
  cronCreateToolEntry,
  cronDeleteToolEntry,
  cronListToolEntry,
  cronPauseSelfToolEntry,
  cronUpdateToolEntry,
} from "./cron.js";
import { offPeakCreateToolEntry, offPeakListToolEntry } from "./off-peak.js";
import { searchPluginsToolEntry, suggestPluginInstallToolEntry } from "./plugin-discovery.js";
import {
  createEnterPlanModeToolEntry,
  enterPlanModeToolEntry,
  exitPlanModeToolEntry,
} from "./plan-mode.js";
import { askUserQuestionToolEntry } from "./ask-user-question.js";
import { sendMessageToolEntry } from "./send-message.js";
import { respondToCoordinatorToolEntry } from "./respond-to-coordinator.js";
import { createSubmitResultToolEntry, submitResultToolEntry } from "./submit-result.js";
import { escalateToolEntry } from "./escalate.js";
import { resolveWorkflowQuestionToolEntry } from "./resolve-workflow-question.js";
import { fillWorkflowHoleToolEntry } from "./fill-workflow-hole.js";
import { taskOutputToolEntry } from "./task-output.js";
import { taskStopToolEntry } from "./task-stop.js";
import { readTopicResourceToolEntry } from "./read-topic-resource.js";
import { amendWorkflowToolEntry } from "./amend-workflow.js";
import { createWorkflowToolEntry } from "./create-workflow.js";
import { saveWorkflowToolEntry } from "./save-workflow.js";
import { listSavedWorkflowsToolEntry } from "./list-saved-workflows.js";
import { listModelsToolEntry } from "./list-models.js";
import { waitForMcpServersToolEntry } from "./wait-for-mcp-servers.js";
import { evalWorkflowSnippetToolEntry } from "./eval-workflow-snippet.js";
import { listWorkflowRunsToolEntry } from "./list-workflow-runs.js";
import { getWorkflowRunToolEntry } from "./get-workflow-run.js";
import { resumeWorkflowRunToolEntry } from "./resume-workflow-run.js";
// import { workflowToolEntry } from "./workflow.js";
import { createToolRuleNameSet } from "../tool-visibility.js";

// The direct branch keeps the Glob/Grep tool implementations; the embedded search branch has registerBuiltInTools
// uniformly hide Glob/Grep and take searching over through Bash find/grep.

export const builtInTools: ToolEntry[] = [
  searchPluginsToolEntry,
  suggestPluginInstallToolEntry,
  ...sessionControlTools,
  toolSearchToolEntry,
  deferredToolCallEntry,
  readToolEntry,
  writeToolEntry,
  editToolEntry,
  // applyPatchToolEntry,
  bashToolEntry,
  globToolEntry,
  grepToolEntry,
  webFetchToolEntry,
  webSearchToolEntry,
  todoReadToolEntry,
  todoWriteToolEntry,
  cronCreateToolEntry,
  cronListToolEntry,
  cronUpdateToolEntry,
  cronDeleteToolEntry,
  cronPauseSelfToolEntry,
  offPeakCreateToolEntry,
  offPeakListToolEntry,
  enterPlanModeToolEntry,
  exitPlanModeToolEntry,
  askUserQuestionToolEntry,
  sendMessageToolEntry,
  respondToCoordinatorToolEntry,
  submitResultToolEntry,
  // The actor's escalation channel. Fully isomorphic to submit_result:
  // register whenever the port is present (includeEscalate), rescued under `tools:"none"` by workflow_child's allowlist
  // backfill logic. Not in the actor's default disallow - the actor most likely to hit an unforeseen wall is the one
  // its author forgot to mark.
  escalateToolEntry,
  taskOutputToolEntry,
  taskStopToolEntry,
  readTopicResourceToolEntry,
  // The channel reply waits for the plugin entry to wire in; only commented out of default registration, the full implementation kept.
  // replyToChannelToolEntry,
  agentToolEntry,
  taskToolEntry,
  skillToolEntry,
  jsToolEntry,
  createWorkflowToolEntry,
  amendWorkflowToolEntry,
  // Saved definitions: the write-side gate ranks with CreateWorkflow (alwaysAsk); the read side has no gate.
  saveWorkflowToolEntry,
  // The workflow authoring experimental channel: synchronous, read-only (v1), fully transient.
  evalWorkflowSnippetToolEntry,
  // The two read-only run introspection tools: always-on in the main session, no gate. They are not in WORKFLOW_CHILD_DISALLOWED_TOOLS -
  // that ban's reason is CreateWorkflow's alwaysAsk having no window to pop in a child runtime, which read-only queries do not implicate; but a child
  // runtime holds no run port, so they necessarily fail there, and they are removed from child runtimes by another rule
  // (runtime/helpers/tool-allowlist.ts's RUN_INTROSPECTION_TOOLS).
  listWorkflowRunsToolEntry,
  getWorkflowRunToolEntry,
  // The run's resume entry: same family as the two read-only introspection tools above (run_id key, same typeof-probe failure), but it is
  // execution semantics - alwaysAsk, non-yolo (cancelled is the user's explicit stop decision, and reviving must ask first),
  // so it must enter WORKFLOW_CHILD_DISALLOWED_TOOLS (child yolo has no window to pop). Inserted after GetWorkflowRun: the run tool cluster list/get/resume stays adjacent.
  resumeWorkflowRunToolEntry,
  // The main-agent side of escalation Q&A: same family as the three run tools above -
  // the same dwf run port, the same typeof-probe failure. The difference is downstream: it enters actor sessions'
  // disallow list (bootstrap's workflowActorToolPolicy); a subagent must not answer for the main agent.
  resolveWorkflowQuestionToolEntry,
  // The main-agent side of hole filling (docs/dynamic-workflow/launch.md 'The `FillWorkflowHole` tool'): same family as
  // ResolveWorkflowQuestion (run port, same typeof-probe failure), but it writes a script - the same alwaysAsk gate as AmendWorkflow,
  // the same owner confirmation-free rule, and with it, into the workflow child's disallow list.
  fillWorkflowHoleToolEntry,
  // The definition list (a different thing from the two run tools above: that is history, this is runnable). Likewise read-only, no gate.
  listSavedWorkflowsToolEntry,
  // The model catalog: likewise a read-only, gate-free discovery surface, serving CreateWorkflow / AmendWorkflow's
  // `subagent_model`. Not in WORKFLOW_CHILD_DISALLOWED_TOOLS
  // - that ban's reason is alwaysAsk having no window to pop in a child, which read-only queries do not implicate.
  listModelsToolEntry,
  // The waiting entry during an MCP connection; registered only while the runtime holds an MCP session, and this turn's visibility is decided by getTools(model).
  waitForMcpServersToolEntry,
  // workflowToolEntry,
];

/**
 * The ten tools not registered when the dynamic-workflow rollout gate is off
 * (including FillWorkflowHole from 2026-09-28: with the gate off, no run ever reaches a hole).
 * Gate-off semantics is 'there is no way to start a workflow', so creation, amendment, saving, the snapshot experiment and the four
 * run-side tools are all delisted; the read-only run introspection tools are listed too, because with the gate off they would only point at history the user can no longer operate.
 * `ListModels` is **not** on this list: the list doubles as the cold-recovery activation criterion (isDynamicWorkflowToolName), and a single ListModels call
 * just to pick a model for `CreateSession.model` does not mean the session used workflows. Its registration has its own condition, see
 * the 'registered only with a consumer' passage in registerBuiltInTools (spec 0.15).
 * The old `Workflow` tool (the `/expert` script channel) is another feature and is **not** on this list.
 */
const DYNAMIC_WORKFLOW_TOOL_NAMES: ReadonlySet<string> = new Set([
  CREATE_WORKFLOW_TOOL_NAME,
  AMEND_WORKFLOW_TOOL_NAME,
  SAVE_WORKFLOW_TOOL_NAME,
  LIST_SAVED_WORKFLOWS_TOOL_NAME,
  EVAL_WORKFLOW_SNIPPET_TOOL_NAME,
  LIST_WORKFLOW_RUNS_TOOL_NAME,
  GET_WORKFLOW_RUN_TOOL_NAME,
  RESUME_WORKFLOW_RUN_TOOL_NAME,
  RESOLVE_WORKFLOW_QUESTION_TOOL_NAME,
  FILL_WORKFLOW_HOLE_TOOL_NAME,
]);

/** One of the ten workflow tools under the rollout gate? Used when cold recovery judges activation from history (launch.md 'On demand: activation').*/
export function isDynamicWorkflowToolName(toolName: string): boolean {
  return DYNAMIC_WORKFLOW_TOOL_NAMES.has(toolName);
}

interface RegisterBuiltInToolsOptions {
  includePluginDiscovery?: boolean;
  bashTimeoutPolicy?: BashTimeoutPolicy;
  includeSkill?: boolean;
  includeAgent?: boolean;
  includeSendMessage?: boolean;
  includeRespondToCoordinator?: boolean;
  includeSubmitResult?: boolean;
  /**
   * When present, submit_result registers with a typed declaration (`{ result: <schema> }`, strict-eligible), for dwf mono
   * subagents; absent means the generic declaration. Meaningful only when includeSubmitResult is true.
   */
  submitResultSchema?: JsonSchema;
  /** The actor's escalation channel; same kind of gate as includeSubmitResult (registered only with WorkflowEscalatePort injected).*/
  includeEscalate?: boolean;
  includeWorkflow?: boolean;
  /** Specified only by trusted startup binding: chooses the variant of the same-named session tools; unspecified, these tools do not register.*/
  sessionControlKind?: "cli" | "app";
  includeAutomation?: boolean;
  /** The Off-Peak in-session creation tool surface; driven by the host's offPeakToolEnabled flag (rollout/remote gate).*/
  includeOffPeak?: boolean;
  /** ReadTopicResource registers only with topicResourcePort injected (App-managed sessions); bot authorization is validated at call time.*/
  includeTopicResource?: boolean;
  /**
   * The dynamic-workflow rollout gate. **Only an explicit false
   * delists** DYNAMIC_WORKFLOW_TOOL_NAMES: absence means the caller does not participate in rollout (TUI, headless,
   * workflow_child), and those must keep the full tool surface; the fail-closed default lands in the protocol service's
   * appRuntimePreferences, not this layer.
   */
  includeDynamicWorkflow?: boolean;
  /**
   * Whether Agent / Task always run in the background (see createAgentToolEntry). Same polarity as the dynamic-workflow rollout gate:
   * **absent means on**, and only an explicit false returns to the old optional run_in_background form.
   */
  agentAlwaysBackground?: boolean;
  /** WaitForMcpServers: registered only while the runtime holds a waitable MCP session.*/
  includeMcpServerWait?: boolean;
  /** node_repl (js) is off by default, enabled by the official browser-use plugin.*/
  includeNodeRepl?: boolean;
  /** The browser-use documentation and agent.browsers injection are enabled jointly by the official browser-use plugin + the host browser bridge.*/
  includeBrowserUse?: boolean;
  embeddedSearchEnabled?: boolean;
  allowedTools?: readonly string[];
  disallowedTools?: readonly string[];
  silentDuplicateWarnings?: boolean;
}

export function registerBuiltInTools(
  registry: {
    register(entry: ToolEntry, options?: { silentDuplicateWarning?: boolean }): void;
  },
  options: RegisterBuiltInToolsOptions = {},
): void {
  const allowedTools = options.allowedTools ? new Set(options.allowedTools) : undefined;
  const disallowedTools = createToolRuleNameSet(options.disallowedTools);

  const sessionControlEntries = options.sessionControlKind
    ? new Map(
        sessionControlToolsByKind[options.sessionControlKind].map((entry) => [
          entry.metadata.name,
          entry,
        ]),
      )
    : undefined;
  for (const builtIn of builtInTools) {
    // Two implementations of the same-named session tools: the standalone CLI has only the shared 8, the App has 4 more; absent means unregistered.
    let entry = builtIn;
    if (SESSION_CONTROL_TOOL_NAMES.has(builtIn.metadata.name)) {
      const selected = sessionControlEntries?.get(builtIn.metadata.name);
      if (!selected) continue;
      entry = selected;
    }
    if (
      options.embeddedSearchEnabled === true &&
      (entry.metadata.name === "Glob" || entry.metadata.name === "Grep")
    ) {
      continue;
    }
    if (allowedTools && !allowedTools.has(entry.metadata.name)) {
      continue;
    }
    if (disallowedTools?.has(entry.metadata.name)) {
      continue;
    }
    if (isSubagentDispatchToolName(entry.metadata.name) && options.includeAgent !== true) {
      continue;
    }
    if (entry.metadata.name === "Skill" && options.includeSkill === false) {
      continue;
    }
    if (entry.metadata.name === "SendMessage" && options.includeSendMessage !== true) {
      continue;
    }
    if (
      entry.metadata.name === "RespondToCoordinator" &&
      options.includeRespondToCoordinator !== true
    ) {
      continue;
    }
    if (entry.metadata.name === "submit_result" && options.includeSubmitResult !== true) {
      continue;
    }
    if (entry.metadata.name === "escalate" && options.includeEscalate !== true) {
      continue;
    }
    if (
      (entry.metadata.name === "SearchPlugins" || entry.metadata.name === "SuggestPluginInstall") &&
      options.includePluginDiscovery !== true
    )
      continue;
    if (entry.metadata.name === "Workflow" && options.includeWorkflow !== true) {
      continue;
    }
    if (
      (entry.metadata.name === "CronCreate" ||
        entry.metadata.name === "CronList" ||
        entry.metadata.name === "CronUpdate" ||
        entry.metadata.name === "CronDelete" ||
        entry.metadata.name === "CronPauseSelf") &&
      options.includeAutomation !== true
    ) {
      continue;
    }
    if (
      (entry.metadata.name === "OffPeakCreate" || entry.metadata.name === "OffPeakList") &&
      options.includeOffPeak !== true
    ) {
      continue;
    }
    if (
      entry.metadata.name === readTopicResourceToolEntry.metadata.name &&
      options.includeTopicResource !== true
    ) {
      continue;
    }
    if (
      options.includeDynamicWorkflow === false &&
      DYNAMIC_WORKFLOW_TOOL_NAMES.has(entry.metadata.name)
    ) {
      continue;
    }
    // Spec 0.15: ListModels registers only with a consumer. Its two consumers are CreateWorkflow (rollout on) and
    // CreateSession (session control present); with neither (e.g. a rollout-off subagent), keeping it would only send the model to fill in
    // a nonexistent tool. It is not in DYNAMIC_WORKFLOW_TOOL_NAMES, because that list doubles as the cold-recovery activation criterion,
    // and a single ListModels call just to pick a model does not mean the session used workflows - the two uses answer differently for it, so they judge apart.
    if (
      entry.metadata.name === LIST_MODELS_TOOL_NAME &&
      options.includeDynamicWorkflow === false &&
      options.sessionControlKind === undefined
    ) {
      continue;
    }
    if (
      entry.metadata.name === WAIT_FOR_MCP_SERVERS_TOOL_NAME &&
      options.includeMcpServerWait !== true
    ) {
      continue;
    }
    if (entry.metadata.name === "js" && options.includeNodeRepl !== true) {
      continue;
    }
    registry.register(resolveBuiltInToolEntryForBranch(entry, options), {
      silentDuplicateWarning: options.silentDuplicateWarnings,
    });
  }
}

function resolveBuiltInToolEntryForBranch(
  entry: ToolEntry,
  options: RegisterBuiltInToolsOptions,
): ToolEntry {
  if (entry.metadata.name === "Bash") {
    return createBashToolEntry({
      bashTimeoutPolicy: options.bashTimeoutPolicy,
      embeddedSearchEnabled: options.embeddedSearchEnabled,
    });
  }
  if (entry.metadata.name === SUBMIT_RESULT_TOOL_NAME && options.submitResultSchema !== undefined) {
    return createSubmitResultToolEntry(options.submitResultSchema);
  }
  // The rollout gate governs both the tool surface and the **descriptions**: Agent / Task's description carries a 'workflow requests must use
  // CreateWorkflow instead' line, and with the gate off that tool does not exist - keeping the line would only point the model at a nonexistent tool. It uses the same
  // options.includeDynamicWorkflow as the registration filter, so first assembly and branch refresh necessarily produce identical descriptions.
  if (entry.metadata.name === "Agent") {
    return createAgentToolEntry({
      alwaysBackground: options.agentAlwaysBackground !== false,
      dynamicWorkflowEnabled: options.includeDynamicWorkflow !== false,
    });
  }
  if (entry.metadata.name === "Task") {
    return createTaskToolEntry({
      alwaysBackground: options.agentAlwaysBackground !== false,
      dynamicWorkflowEnabled: options.includeDynamicWorkflow !== false,
    });
  }
  if (entry.metadata.name === "EnterPlanMode") {
    return createEnterPlanModeToolEntry({
      embeddedSearchEnabled: options.embeddedSearchEnabled,
    });
  }
  if (entry.metadata.name === "js") {
    return createJsToolEntry({
      browserUseEnabled: options.includeBrowserUse === true,
    });
  }
  return entry;
}
