import type {
  DynamicWorkflowRunError,
  DynamicWorkflowRunLifecycleStatus,
  DynamicWorkflowRunStopReason,
  ModelUsage,
} from "@spark/contracts";
import type { RuntimeTaskType } from "./registry.js";
import { formatWorkflowProviderStopError } from "./workflow-notification-copy.js";

export {
  formatWorkflowEscalationNotification,
  formatWorkflowProviderStopError,
  formatWorkflowStallNotification,
  type WorkflowEscalationNotificationInput,
  type WorkflowStallNotificationInput,
} from "./workflow-notification-copy.js";

const TASK_NOTIFICATION_MAX_CHARS = 120_000;

export interface TaskNotificationInput {
  agentId?: string;
  description?: string;
  error?: string;
  outputFile?: string;
  /**
   * The progressive artifacts of a workflow run (`report(item)`), always carried in completed / failed / cancelled.
   * `count` is the **real total number**, and `shown` is the number in the preview - if they differ the preview is partial, and the full set is available through the run id.
   * When absent, the whole `<reports>` section does not appear (no empty section is sent for zero items).
   */
  reports?: { count: number; preview: string; shown: number };
  /**
   * The **user-facing artifacts** of a workflow run, always
   * carried in completed / failed / cancelled. Field semantics follow the same rule as `reports`: `count` is the real total number, and `shown` is the number of rows in the list.
   * When absent, the whole `<artifacts>` section does not appear (no empty section is sent for zero items).
   *
   * WARNING, terminology: the artifact here is the output the script publishes for the user to see, unrelated to this structure's `result` (the script's top-level return value,
   * which the engine internally also calls an artifact) - the two appear side by side in the same notification.
   */
  artifacts?: { count: number; preview: string; shown: number };
  /**
   * Specific to workflow runs: append the deliverable presentation guidance after the XML.
   * The legacy `Workflow` and dwf share the `local_workflow` notification shape, but its notification is byte-for-byte unchanged, so the caller
   * turns this on explicitly by dispatch name, rather than inferring it from taskType.
   */
  deliveryGuidance?: boolean;
  result?: string;
  status: string;
  /**
   * The real terminal word of a dwf run: `status` is the generic vocabulary of the background task tracker
   * (stopped folded into killed, errored folded into failed); to tell the truth, the `<status>` line and the presentation guidance
   * read this one; when absent it is the legacy `Workflow` / a non-terminal state, and goes through `status` as before.
   */
  runStatus?: Extract<DynamicWorkflowRunLifecycleStatus, "completed" | "errored" | "stopped">;
  /**
   * Why a workflow run stopped (present only when `runStatus === "stopped"`). `user` makes the presentation guidance say plainly
   * "this is the user's decision, do not resume it on your own"; `model` means the model stopped it itself with TaskStop; `provider` is a deterministic
   * model-side error (`failure.providerStop` carries the details); `interrupted` means the holding process died.
   */
  stopReason?: DynamicWorkflowRunStopReason;
  /**
   * The script file of a workflow run, **already written the way the model side should see it** (workspace-relative or absolute,
   * `describeWorkflowScriptPath`). When present,
   * the presentation guidance for `errored` and `stopped(model)` changes the next step from "fix the script and submit it inline again" to "edit
   * that file in place, then amend with `path`" - a script of twenty thousand tokens should not be streamed through again just to change one line.
   *
   * When absent, this run has no editable file (a project where the draft could not be written, or a run started before this feature), and the guidance falls back byte for byte
   * to the old wording. Relativization is done once by the caller: this module is a pure formatter and does not know the working directory.
   */
  scriptPath?: string;
  /**
   * The structured failure of a workflow run (always present for errored; for stopped only present for provider / interrupted). With
   * `providerStop` the `<error>` block is minted from the copy table (reason -> action -> fact line -> original line), rather than
   * pasting only one line of the provider's original text - the main agent must know what to do after reading it.
   */
  failure?: DynamicWorkflowRunError;
  stderrFile?: string;
  stdoutFile?: string;
  subagentType?: string;
  summary: string;
  taskId: string;
  taskType: RuntimeTaskType;
  toolUseId?: string;
  usage?: {
    durationMs?: number;
    modelUsage?: ModelUsage;
    toolUseCount?: number;
    totalTokens?: number;
  };
}

export function formatTaskNotification(input: TaskNotificationInput): string {
  if (input.taskType === "local_agent") {
    return formatLocalAgentTaskNotification(input);
  }
  if (input.taskType === "local_bash") {
    return formatLocalBashTaskNotification(input);
  }
  if (input.taskType === "local_workflow") {
    return formatLocalWorkflowTaskNotification(input);
  }

  const lines = ["<task-notification>", `  <task-id>${escapeXml(input.taskId)}</task-id>`];

  if (input.toolUseId) lines.push(`  <tool-use-id>${escapeXml(input.toolUseId)}</tool-use-id>`);
  lines.push(`  <task-type>${escapeXml(input.taskType)}</task-type>`);
  if (input.agentId) lines.push(`  <agent-id>${escapeXml(input.agentId)}</agent-id>`);
  if (input.subagentType) {
    lines.push(`  <subagent-type>${escapeXml(input.subagentType)}</subagent-type>`);
  }
  if (input.outputFile) lines.push(`  <output-file>${escapeXml(input.outputFile)}</output-file>`);
  if (input.stdoutFile) lines.push(`  <stdout-file>${escapeXml(input.stdoutFile)}</stdout-file>`);
  if (input.stderrFile) lines.push(`  <stderr-file>${escapeXml(input.stderrFile)}</stderr-file>`);
  lines.push(`  <status>${escapeXml(input.status)}</status>`);
  if (input.description) {
    lines.push(`  <description>${escapeXml(input.description)}</description>`);
  }
  lines.push(`  <summary>${escapeXml(input.summary)}</summary>`);
  if (input.result !== undefined) lines.push(`  <result>${escapeXml(input.result)}</result>`);
  if (input.error !== undefined) lines.push(`  <error>${escapeXml(input.error)}</error>`);
  const usage = formatUsage(input.usage);
  if (usage.length > 0) {
    lines.push("  <usage>", ...usage.map((line) => `    ${line}`), "  </usage>");
  }
  lines.push("</task-notification>");

  return truncateTaskNotification(lines.join("\n"));
}

function formatLocalBashTaskNotification(input: TaskNotificationInput): string {
  const lines = ["<task-notification>", `<task-id>${escapeXmlText(input.taskId)}</task-id>`];
  if (input.toolUseId) {
    lines.push(`<tool-use-id>${escapeXmlText(input.toolUseId)}</tool-use-id>`);
  }
  if (input.outputFile) {
    lines.push(`<output-file>${escapeXmlText(input.outputFile)}</output-file>`);
  }
  lines.push(`<status>${escapeXmlText(input.status)}</status>`);
  lines.push(`<summary>${escapeXmlText(input.summary)}</summary>`);
  lines.push("</task-notification>");

  return lines.join("\n");
}

// Every background agent notification carries this <note>. A child seals its own background notifications when it ends and does not resume by itself,
// so this one sentence is also used when it is completed and still has background subtasks.
const LOCAL_AGENT_NOTIFICATION_NOTE =
  "A task-notification fires each time this agent stops with no live background children of its own. The user can send it another message and resume it, so the same task-id may notify more than once.";

// Only & < > are escaped (quotes as-is), the summary is always followed by <note>, and no <error> is output -
// the failure reason is already after the summary's "failed: ".
function formatLocalAgentTaskNotification(input: TaskNotificationInput): string {
  const lines = ["<task-notification>", `<task-id>${escapeXmlText(input.taskId)}</task-id>`];
  if (input.toolUseId) lines.push(`<tool-use-id>${escapeXmlText(input.toolUseId)}</tool-use-id>`);
  if (input.outputFile) lines.push(`<output-file>${escapeXmlText(input.outputFile)}</output-file>`);
  lines.push(`<status>${escapeXmlText(input.status)}</status>`);
  lines.push(`<summary>${escapeXmlText(input.summary)}</summary>`);
  lines.push(`<note>${LOCAL_AGENT_NOTIFICATION_NOTE}</note>`);
  if (input.result !== undefined) lines.push(`<result>${escapeXmlText(input.result)}</result>`);

  const usage = formatLocalAgentUsage(input.usage);
  if (usage) lines.push(usage);
  lines.push("</task-notification>");

  return truncateTaskNotification(lines.join("\n"));
}

function formatLocalWorkflowTaskNotification(input: TaskNotificationInput): string {
  const lines = ["<task-notification>", `<task-id>${escapeXml(input.taskId)}</task-id>`];
  if (input.toolUseId) lines.push(`<tool-use-id>${escapeXml(input.toolUseId)}</tool-use-id>`);
  if (input.outputFile) lines.push(`<output-file>${escapeXml(input.outputFile)}</output-file>`);
  // dwf's three terminal words take priority over the tracker's generic words (the legacy `Workflow` carries no runStatus, byte for byte unchanged).
  lines.push(`<status>${escapeXml(input.runStatus ?? input.status)}</status>`);
  if (input.stopReason !== undefined) {
    lines.push(`<stop-reason>${escapeXml(input.stopReason)}</stop-reason>`);
  }
  if (input.description) {
    lines.push(`<description>${escapeXml(input.description)}</description>`);
  }
  lines.push(`<summary>${escapeXml(input.summary)}</summary>`);
  if (input.result !== undefined) lines.push(`<result>${escapeXml(input.result)}</result>`);
  // Provider stop: the `<error>` is a whole table-driven block of copy (multi-line); the other terminal states still use a one-line message as before.
  const providerStopError =
    input.failure?.providerStop === undefined
      ? undefined
      : formatWorkflowProviderStopError(input.failure, input.taskId);
  if (providerStopError !== undefined) {
    // The block has a `run_id="…"` that the model should copy verbatim: only <>& are escaped, quotes as-is (the same policy as the bash notification).
    lines.push(`<error>\n${escapeXmlText(providerStopError)}\n</error>`);
  } else if (input.error !== undefined) {
    lines.push(`<error>${escapeXml(input.error)}</error>`);
  }
  // Progressive artifacts go **after** result / error: how the run ended is what the model must read first, and artifacts are supplementary material.
  // The order also decides who the 120k total truncation cuts first - what gets cut should be this section, not the run's result.
  if (input.reports !== undefined) {
    const shown = input.reports.shown < input.reports.count ? ` shown="${input.reports.shown}"` : "";
    lines.push(
      `<reports count="${input.reports.count}"${shown}>`,
      escapeXml(input.reports.preview),
      "</reports>",
    );
  }
  // Artifacts go **after** `<reports>`:
  // process artifacts are the body and the deliverable list is an index - the user already sees the cards on screen, and the model only needs to know which there are and
  // what they are called. This order also decides who the 120k total truncation cuts first: this section goes first.
  if (input.artifacts !== undefined) {
    const shown =
      input.artifacts.shown < input.artifacts.count ? ` shown="${input.artifacts.shown}"` : "";
    lines.push(
      `<artifacts count="${input.artifacts.count}"${shown}>`,
      escapeXml(input.artifacts.preview),
      "</artifacts>",
    );
  }
  lines.push("</task-notification>");
  // The presentation guidance goes last: the 120k total truncation cuts the guidance first and then the
  // artifacts - the guidance is supplementary material and the artifacts are the body.
  if (input.deliveryGuidance) {
    lines.push(
      "",
      workflowDeliveryGuidance({
        status: input.runStatus ?? input.status,
        stopReason: input.stopReason,
        hasArtifacts: input.artifacts !== undefined,
        runId: input.taskId,
        scriptPath: input.scriptPath,
        autoResumesAfterReset:
          input.failure?.providerStop?.kind === "quota" &&
          input.failure.providerStop.resetAt !== undefined,
      }),
    );
  }

  return truncateTaskNotification(lines.join("\n"));
}

/**
 * The presentation guidance at the end of a terminal notification: it tells the main agent to present the run's result as a deliverable, not to paraphrase the JSON. completed follows
 * the order "conclusion -> findings and evidence -> verified / judgment only -> not covered"; the other terminal states first present the salvaged reports, then talk about
 * the failure and next steps. The order is a requirement on presentation, not on the structure of result - the guidance still holds when the script returns another shape.
 *
 * Three terminal states x the five reasons of stopped, one branch each:
 * The next action is hard-written in every branch - in `stopped`, `user` is "do not touch" and `superseded` is "wait for the successor",
 * the other three branches all point to `ResumeWorkflowRun`; `errored` points to `AmendWorkflow`.
 */
function workflowDeliveryGuidance(input: {
  status: string;
  stopReason: DynamicWorkflowRunStopReason | undefined;
  hasArtifacts: boolean;
  runId: string;
  scriptPath: string | undefined;
  /** A quota stop with a reset time: the host resumes automatically (bootstrap's dynamic-workflow-quota-resume.ts).*/
  autoResumesAfterReset: boolean;
}): string {
  const { status, stopReason, hasArtifacts, scriptPath } = input;
  // The sentence about artifacts is appended only when the `<artifacts>` section is really present: the wording speaks of "the artifacts listed above", and a run with no
  // artifacts that received it would be told to cite a list that does not exist.
  const artifactsSentence = hasArtifacts
    ? [
        "Artifacts listed above are already in front of the user as cards; refer to them by title and do not paste their contents. The one marked primary is the deliverable: point the user to it first.",
      ]
    : [];
  const artifactsShort = hasArtifacts
    ? ["Artifacts listed above are already in front of the user."]
    : [];
  if (status === "completed") {
    return [
      "The workflow completed. Present its outcome to the user as a deliverable, in this order: the conclusion; each finding with its evidence (path and line, or the command and output that showed it); which findings were confirmed by a deterministic check or an independent subagent and which are judged only; what the run did not cover.",
      "The reported items above are individual findings: present them individually and keep their evidence. When the preview is partial (count greater than shown), say so and read the rest with GetWorkflowRun.",
      ...artifactsSentence,
      "Do not restate the phase graph or the script.",
    ].join("\n");
  }
  // A run the user stopped: this is a decision, not an
  // accident. Saying "resumable as-is" for every unfinished state would make the model
  // resume the run the user had just stopped.
  if (stopReason === "user") {
    return [
      "The user stopped this workflow on purpose. Do not resume it with ResumeWorkflowRun and do not amend or rebuild it unless the user asks you to.",
      "Present what it finished before it was stopped: the reported items above are finished findings — show them individually with their evidence. Then stop and wait for the user to say what happens next.",
      ...artifactsShort,
    ].join("\n");
  }
  if (stopReason === "model") {
    return [
      // A run stopped for a script edit should be amended and resumed on the spot: this sentence must not just say
      // "wait for the user to speak before resuming" - the model would shelve even the run it stopped to fix, and under the cache shutdown rule, the earlier the stop, the less is paid again.
      // When there is a file, add one more sentence "edit it, pass `path`": the whole argument of this branch is "you stopped it in order to change the script",
      // and the cheapest way to change a script is to Edit that file, not to paste the whole script again.
      `You stopped this workflow with TaskStop. If you stopped it to fix the script, do that now: call AmendWorkflow with this run's ID and the corrected script — everything that settled before the stop is imported as cache, and the sooner the fix runs the less it re-pays. (Next time, amend the running run directly: AmendWorkflow stops it for you.)${
        scriptPath === undefined ? "" : ` Its script is at ${scriptPath}: edit that file and pass \`path\`.`
      }`,
      "Otherwise present what it finished: the reported items above are finished findings — show them individually with their evidence. Resume it unchanged only if that is what the user wants.",
      ...artifactsShort,
    ].join("\n");
  }
  if (stopReason === "provider") {
    return [
      "A provider-side error stopped this run; the <error> block above names the cause and the fix. Present what the run finished: the reported items above are finished findings — show them individually with their evidence.",
      input.autoResumesAfterReset
        ? "The run resumes by itself after the usage cap resets (the <error> block says when): tell the user, and do not call ResumeWorkflowRun or rebuild the workflow before then."
        : `Then resolve the cause with the user before calling ResumeWorkflowRun with run_id="${input.runId}" — finished steps replay from the journal. Do not rebuild the workflow.`,
      ...artifactsShort,
    ].join("\n");
  }
  if (stopReason === "interrupted") {
    return [
      "The process that owned this run exited before it finished. Present what it finished: the reported items above are finished findings — show them individually with their evidence.",
      `Then call ResumeWorkflowRun with run_id="${input.runId}" — finished steps replay from the journal and only the unfinished ones run again.`,
      ...artifactsShort,
    ].join("\n");
  }
  if (stopReason === "superseded") {
    // Normally unreachable: the terminal notification of superseded is suppressed at the coordinator. This branch is kept so that an old port /
    // stub that happens to deliver it does not say the wrong thing - above all it must not say "resume it".
    return [
      "This run was stopped because you amended it: a newer run supersedes it and is already running. Do not resume this run and do not amend it again; wait for the successor's notification.",
      ...artifactsShort,
    ].join("\n");
  }
  if (status === "stopped") {
    // Reason absent (old port / stub): only say "stopped, resumable", without guessing who stopped it.
    return [
      "This workflow was stopped before it finished. Present what it salvaged first: the reported items above are finished findings — show them individually with their evidence.",
      `It can be continued with ResumeWorkflowRun (run_id="${input.runId}"); ask the user before resuming a run you did not stop yourself.`,
      ...artifactsShort,
    ].join("\n");
  }
  if (status === "errored") {
    return [
      "The workflow script failed. Present what it salvaged first: the reported items above are finished findings — show them individually with their evidence. Then explain the failure and what it means for the user's request.",
      ...artifactsShort,
      // When there is a file, state that edit plainly (path + the `path` parameter + do not inline), and only without a file fall back to the old wording.
      // The two sentences share the same explanation of the ResumeWorkflowRun rejection - it has nothing to do with whether there is a file.
      scriptPath === undefined
        ? `Fix the script and submit it with AmendWorkflow (run_id="${input.runId}") so finished work is reused. ResumeWorkflowRun will refuse this run: replaying the same script would fail the same way.`
        : `The run's script is at ${scriptPath}. Edit that file in place, then call AmendWorkflow (run_id="${input.runId}", path="${scriptPath}") so finished work is reused — do not paste the script inline. ResumeWorkflowRun will refuse this run: replaying the same script would fail the same way.`,
    ].join("\n");
  }
  // Fallback (failed / killed of the legacy `Workflow` tool, or an unknown word): keep the old generic guidance.
  return [
    "The workflow did not complete. Present what it salvaged first: the reported items above are finished findings — show them individually with their evidence. Then explain the failure and what it means for the user's request.",
    ...artifactsShort,
    "If the script itself was wrong, a corrected script submitted with AmendWorkflow re-uses the finished work; if the process died (error code Interrupted), the run is resumable as-is.",
  ].join("\n");
}

function formatLocalAgentUsage(input: TaskNotificationInput["usage"]): string | undefined {
  if (!input) return undefined;
  const segments: string[] = [];
  const totalTokens = input.totalTokens ?? input.modelUsage?.totalTokens;
  if (totalTokens !== undefined) {
    segments.push(`<subagent_tokens>${totalTokens}</subagent_tokens>`);
  }
  if (input.toolUseCount !== undefined) {
    segments.push(`<tool_uses>${input.toolUseCount}</tool_uses>`);
  }
  if (input.durationMs !== undefined) {
    segments.push(`<duration_ms>${input.durationMs}</duration_ms>`);
  }
  if (segments.length === 0) return undefined;
  return `<usage>${segments.join("")}</usage>`;
}

function formatUsage(input: TaskNotificationInput["usage"]): string[] {
  if (!input) return [];
  const lines: string[] = [];
  if (input.totalTokens !== undefined) {
    lines.push(`<total-tokens>${input.totalTokens}</total-tokens>`);
  }
  if (input.toolUseCount !== undefined) {
    lines.push(`<tool-uses>${input.toolUseCount}</tool-uses>`);
  }
  if (input.durationMs !== undefined) {
    lines.push(`<duration-ms>${input.durationMs}</duration-ms>`);
  }
  if (input.modelUsage?.inputTokens !== undefined) {
    lines.push(`<input-tokens>${input.modelUsage.inputTokens}</input-tokens>`);
  }
  if (input.modelUsage?.outputTokens !== undefined) {
    lines.push(`<output-tokens>${input.modelUsage.outputTokens}</output-tokens>`);
  }
  if (input.modelUsage?.cacheReadTokens !== undefined) {
    lines.push(`<cache-read-tokens>${input.modelUsage.cacheReadTokens}</cache-read-tokens>`);
  }
  if (input.modelUsage?.cacheWriteTokens !== undefined) {
    lines.push(`<cache-write-tokens>${input.modelUsage.cacheWriteTokens}</cache-write-tokens>`);
  }
  if (input.modelUsage?.reasoningTokens !== undefined) {
    lines.push(`<reasoning-tokens>${input.modelUsage.reasoningTokens}</reasoning-tokens>`);
  }
  return lines;
}

// The separator when a batch of notifications forms one round of input text. In the model context each notification is one text block, which does not rely on it for splitting.
const TASK_NOTIFICATION_BATCH_SEPARATOR = "\n\n";

export function joinTaskNotificationBatch(notifications: readonly string[]): string {
  return notifications.join(TASK_NOTIFICATION_BATCH_SEPARATOR);
}

export function truncateTaskNotification(value: string): string {
  if (value.length <= TASK_NOTIFICATION_MAX_CHARS) return value;
  return `${value.slice(0, TASK_NOTIFICATION_MAX_CHARS)}\n[truncated]`;
}

export function escapeXml(value: string): string {
  return value.replace(/[<>&'"]/gu, (char) => {
    switch (char) {
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case "&":
        return "&amp;";
      case "'":
        return "&apos;";
      case '"':
        return "&quot;";
      default:
        return char;
    }
  });
}

// Only & < > are escaped; shared by bash, background agent notifications and the workflow provider-stop block.
function escapeXmlText(value: string): string {
  return value.replace(/[<>&]/gu, (char) => {
    switch (char) {
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case "&":
        return "&amp;";
      default:
        return char;
    }
  });
}
