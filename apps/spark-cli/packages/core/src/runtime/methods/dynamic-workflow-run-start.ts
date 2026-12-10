import { randomUUID } from "node:crypto";
import {
  CREATE_WORKFLOW_TOOL_NAME,
  boundWorkflowLaunchMeta,
  createWorkflowPhaseAlongside,
  createWorkflowPhaseNames,
  type SavedWorkflowScope,
  type TraceContext,
} from "@spark/contracts";
import type { CompileDiagnostic } from "@spark/dynamic-workflow";
import {
  resolveSavedWorkflow,
  validateWorkflowArgs,
} from "../../tool/handlers/saved-workflows/index.js";
import {
  boundGraphOfAnalysis,
  displayOfAnalysis,
} from "../../tool/handlers/workflow-analysis-display.js";
import { writeWorkflowDraft } from "../../tool/handlers/workflow-drafts.js";
import { analyzeScript } from "../../tool/handlers/workflow-script-analysis.js";
import { bindScriptModels } from "../../tool/handlers/workflow-script-models.js";
import type { ExecutableToolCall } from "../../tool/types.js";
import { uuidv7 } from "@spark/shared";
import { createMessageId, traceContextToLogContext } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { emitControlOnlyUserTurn, persistWorkflowLaunchUserMessage } from "./control-only-turn.js";
import { activateDynamicWorkflowTools } from "./dynamic-workflow-activation.js";

/**
 * `startSavedWorkflowRun`'s structured result. Success gives the run's two join keys (`runId` = backgroundTaskId =
 * cancelBackgroundWork's workId; `toolCallId` joins the tool card to the details page); failure takes the `reason` discriminator
 * (house rule: flow decisions use error codes, not text), and `message` carries the human-readable cause for inline GUI display.
 */
export type StartSavedWorkflowRunResult =
  | { ok: true; runId: string; toolCallId: string }
  | {
      ok: false;
      reason:
        | "invalid_name"
        | "not_found"
        | "invalid_args"
        | "compile_failed"
        | "session_busy"
        | "start_failed";
      message?: string;
    };

/** The cap on merged compilation diagnostics (about 2KB): diagnostics travel the protocol in the ACK's `message`, and an overlong stack has no reading value.*/
const COMPILE_DIAGNOSTICS_MAX_CHARS = 2_000;

/**
 * Launch a saved workflow directly from the hub.
 *
 * It is the **second caller** of `port.submit`, isomorphic to the `CreateWorkflow` tool path: the same saved normalization
 * (`resolveSavedWorkflow` + `validateWorkflowArgs`, not copied), the same background tracker
 * (`trackExternalBackgroundTask` fed a synthetic CreateWorkflow descriptor); the produced run is indistinguishable to notifications / cancel /
 * recovery / the details side panel. The only differences: it does not go through `ToolExecutor.execute` (skipping the permission verdict + `alwaysAsk` -
 * which is the entire point of this feature: the user's click in the hub is the consent), and a controlOnly 'launch turn' persists the user's
 * real action into the session (the model first hears of this run when the completion / question notification arrives).
 *
 * Fixed order, with steps 1-2 failing **before any persistence** (no run, no message, no event, no task); failures after step 4 are only
 * logged, not rolled back (the run is already in flight and can be cancelled in the side panel), and still return ok.
 */
export async function startSavedWorkflowRun(
  this: AgentRuntimeInternal,
  input: {
    name: string;
    scope?: SavedWorkflowScope;
    args?: Record<string, unknown>;
    traceContext?: TraceContext;
  },
): Promise<StartSavedWorkflowRunResult> {
  const traceContext = input.traceContext ?? this.rootTraceContext;

  // (0) A busy session is rejected. This method only makes sense for a freshly created empty session; queueing a launch into an active turn needs controlOnly
  // turn and provider grammar coordination (future work under 'join the current session'). The GUI sends it only for empty sessions, so it normally does not fire.
  if (this.hasActiveOrQueuedTurnWork()) {
    return { ok: false, reason: "session_busy" };
  }

  const cwd = this.workingDirectory;

  // (1) Resolution + argument validation: reuses create-workflow-source's same normalization (second caller, not copied).
  const found = resolveSavedWorkflow({ cwd, name: input.name, scope: input.scope });
  if (!found.ok) {
    if (found.reason === "invalid_name") {
      return {
        ok: false,
        reason: "invalid_name",
        message: `'${input.name}' is not a usable workflow name: ${found.detail}`,
      };
    }
    if (found.reason === "not_found") {
      return {
        ok: false,
        reason: "not_found",
        message:
          input.scope === undefined
            ? `No saved workflow named '${input.name}' in this project or globally.`
            : `No ${input.scope} workflow named '${input.name}'.`,
      };
    }
    // parse_error / read_error: the file exists but is broken. For the GUI that is the same next step as 'not found' (this name cannot
    // run), so it is filed under not_found; but the message says it is a file problem, not a name problem, so the user fixes the file rather than renaming.
    return {
      ok: false,
      reason: "not_found",
      message: `The saved workflow '${input.name}' at ${found.path} could not be read: ${found.detail}`,
    };
  }

  const validated = validateWorkflowArgs(found.meta.args, input.args);
  if (!validated.ok) {
    return {
      ok: false,
      reason: "invalid_args",
      message: [
        `The arguments for saved workflow '${found.name}' are not valid:`,
        ...validated.errors.map((error) => `- ${error}`),
      ].join("\n"),
    };
  }

  // (2) Compilation. Any diagnostic rejects - the same principle as CreateWorkflow's handling of an uncompilable script (launching a doomed
  // run only delays the same error). Diagnostics go into message, bounded.
  const analysis = analyzeScript(found.script);
  // Models the script names resolve through the same code as CreateWorkflow (docs/dynamic-workflow/launch.md 'Models the script
  // names'); an unbound name is 9011, rejected as compile_failed together with the compilation diagnostics.
  const models = analysis.ok ? bindScriptModels(analysis, this.modelCatalogPort) : undefined;
  const diagnostics = [...analysis.diagnostics, ...(models?.unbound ?? [])];
  if (!analysis.ok || diagnostics.length > 0) {
    return {
      ok: false,
      reason: "compile_failed",
      message: boundedCompileDiagnostics(
        `The saved workflow '${found.name}' has errors:`,
        diagnostics,
      ),
    };
  }
  const modelSelections = models?.selections;

  // -- Zero side effects up to this point: no run, no message, no event, no task. --

  const port = this.dynamicWorkflowRunPort;
  if (port === undefined) {
    // Port absent (stub / unit-test host): the GUI gets the capability-unsupported surface. Deliberately not degraded into 'pretend it launched'.
    return { ok: false, reason: "start_failed", message: "dynamic workflow port unavailable" };
  }

  // Initialize context and persist the parent session before submitting. An actor's session_task_link references the parent session via
  // parent_session_id; when the parent row does not exist, creating the first actor fails on the foreign-key constraint.
  // The parent session takes the workflow name as its first-input title, which later launch turns reuse idempotently. On submit failure the GUI
  // reclaims the empty session via deleteSession after the rejected ACK.
  await this.ensureContextInitialized(traceContext);
  await this.ensureSessionPersisted(found.name, traceContext);
  // A direct launch activates the tool surface (launch.md 'On demand: activation'): notifications after the launch turn make the model call
  // GetWorkflowRun; placed after persistence so the entry has a session to attach to.
  await activateDynamicWorkflowTools.call(this, { source: "run_control", traceContext });

  // (3) toolCallId: the `launch-` prefix, so logs and tool cards can tell it from model tool-call ids (`tool_*`) and resume re-arms.
  const toolCallId = `launch-${randomUUID()}`;
  const hasArgs = Object.keys(validated.args).length > 0;
  // Launch anchor: a direct launch has no user turn, so mint one UUID v7 that doubles as the run's
  // `run-launched.inputId` and the controlOnly launch turn's inputId below - the launch turn's run card and the child agent's
  // agent_step therefore hangs under the same message.
  const launchInputId = uuidv7();
  // The submitted phase table reads the same 'analysis result -> bounded display graph' projection as the launch turn's display (phases come from the control-flow layer;
  // passing only the causality graph yields no phases), then goes through the same createWorkflowPhaseNames - both paths draw the same sidebar track for the same script.
  const launchGraph = boundGraphOfAnalysis(analysis);
  const phaseNames = createWorkflowPhaseNames(launchGraph);
  // The 'also running' table indexes into `phaseNames`, so it must come from the same graph and the same projection.
  const phaseAlongside =
    phaseNames === undefined ? undefined : createWorkflowPhaseAlongside(launchGraph);

  // (3b) The working copy. A hub direct launch and `CreateWorkflow`'s saved source are the same thing, so the copy is written by the same
  // rule: byte for byte (metadata block included), with not a character of the saved definition itself touched. Unwritable means no `scriptPath` - the run starts anyway,
  // the terminal-state notification just has no editable file to point at.
  const draft = await writeWorkflowDraft({ cwd, name: found.name, source: found.source });

  // (4) Submit the launch. A submit failure (rejection / throw) exits before the launch turn - never swallowed into a success carrying a runId.
  let runId: string;
  try {
    const submitted = await port.submit({
      scriptText: found.script,
      cwd,
      name: found.name,
      ...(hasArgs ? { args: validated.args } : {}),
      parentSessionId: this.sessionId,
      toolCallId,
      launchInputId,
      ...(phaseNames === undefined ? {} : { phaseNames }),
      ...(phaseAlongside === undefined ? {} : { phaseAlongside }),
      ...(modelSelections === undefined ? {} : { modelBindings: modelSelections }),
      ...(draft === undefined ? {} : { scriptPath: draft.path }),
      trace: traceContext,
    });
    runId = submitted.runId;
  } catch (error) {
    return { ok: false, reason: "start_failed", message: describeError(error) };
  }

  const launchText = buildLaunchMessageText(found.name, found.scope, runId, validated.args);
  // The graph and script travel with the launch turn: the run details side panel and the turn-tail run card find the 'launching row' by toolCallId to take display.causalityGraph
  // and input.script; a direct launch has no tool row, so the same display and script are hung on the launch metadata
  // (otherwise a directly launched run's side panel has no graph and no script). display takes the same 'analysis result -> display graph'
  // projection as CreateWorkflow, all three layers (sites / phases / sub-agent cards) present - this once hand-assembled the args and passed only the causality graph,
  // so the graph had sites but no phases or sub-agent cards, and the side panel was left with one bare spine.
  const display = displayOfAnalysis(analysis);
  const meta = boundWorkflowLaunchMeta({
    runId,
    toolCallId,
    name: found.name,
    scope: found.scope,
    path: found.path,
    ...(hasArgs ? { args: validated.args } : {}),
    description: found.meta.description,
    ...(display?.kind === "create_workflow" ? { display } : {}),
    script: found.script,
  });

  // Failures after step 4 are only logged, not rolled back: the run is already in flight and can be cancelled in the side panel; retracting it would create an ownerless orphan run.
  try {
    // (5) The launch turn: a user-visible message (synthetic + workflowLaunch metadata) + history + controlOnly turn
    // boundaries; the session title = the workflow name (ensureSessionPersisted takes the name as the first-input title).
    const messageId = createMessageId();
    await emitControlOnlyUserTurn.call(this, {
      messageId,
      titleInput: found.name,
      historyText: launchText,
      turnInput: launchText,
      traceContext,
      inputId: launchInputId,
      inputSource: "workflow_launch",
      workflowLaunch: meta,
      persistMessage: () =>
        persistWorkflowLaunchUserMessage.call(this, {
          messageID: messageId,
          text: launchText,
          meta,
          traceContext,
        }),
    });

    // (6) Background tracking: synthesize a CreateWorkflow descriptor and take the executor's same trackBackgroundTask
    // (runtime-task registry registration = the session reclamation guardrail, BackgroundTaskStarted, terminal-state waiter, settlement notification).
    // `input.name` feeds the notification subject (workflowTaskSubject), and `name: CreateWorkflow` files per-tool lifecycle
    // dispatch under "workflow" - completion notification / cancel / recovery / details side panel need zero changes.
    const toolCall: ExecutableToolCall = {
      id: toolCallId,
      name: CREATE_WORKFLOW_TOOL_NAME,
      input: {
        name: found.name,
        saved: {
          name: found.name,
          scope: found.scope,
          ...(hasArgs ? { args: validated.args } : {}),
        },
      },
    };
    await this.executor.trackExternalBackgroundTask(
      toolCall,
      { backgroundTaskId: runId, status: "backgrounded" },
      traceContext,
      undefined,
    );
  } catch (error) {
    this.logger?.error(
      "Saved workflow launched but post-submit bookkeeping failed",
      error instanceof Error ? error : new Error(String(error)),
      {
        ...traceContextToLogContext(traceContext),
        event: "dynamic_workflow.launch.post_submit_failed",
        module: "core.runtime",
        runId,
        toolCallId,
      },
    );
  }

  return { ok: true, runId, toolCallId };
}

/**
 * The launch turn's model-facing canonical sentences (English, not localized - they enter the provider transcript, what the model reads next turn).
 * With arguments, attach them as a JSON block; the closing sentence unconditionally discourages a duplicate launch (the run is already in flight; progress comes back as notifications).
 */
function buildLaunchMessageText(
  name: string,
  scope: SavedWorkflowScope,
  runId: string,
  args: Record<string, unknown>,
): string {
  const lines = [
    `Started the saved workflow "${name}" (${scope}) from the workflows hub as run ${runId}.`,
  ];
  if (Object.keys(args).length > 0) {
    lines.push("", "Arguments:", "```json", JSON.stringify(args, null, 2), "```");
  }
  lines.push("", "Progress and results arrive as background notifications; do not start it again.");
  return lines.join("\n");
}

/**
 * Compilation diagnostics merged into one bounded text (`L{line}:C{column} {message}` per item). Shared by hub launch and GUI 'configure':
 * both hand diagnostics to the GUI's bounded monospace block via the ACK's `message`.
 */
export function boundedCompileDiagnostics(
  heading: string,
  diagnostics: readonly CompileDiagnostic[],
): string {
  const body = [
    heading,
    ...diagnostics.map(
      (diagnostic) => `L${diagnostic.line}:C${diagnostic.column} ${diagnostic.message}`,
    ),
  ].join("\n");
  return body.length > COMPILE_DIAGNOSTICS_MAX_CHARS
    ? `${body.slice(0, COMPILE_DIAGNOSTICS_MAX_CHARS - 1)}…`
    : body;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
