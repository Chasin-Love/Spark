// ============================================================
// GetWorkflowRun Tool Handler
// ============================================================
// A single workflow run's adaptive detail: running -> progress summary + log tail; terminal -> artifact / failure.
//
// The handler does only the four things the port cannot:
//   1. **Artifact serialization**. What the port hands over is the script return value's **raw value**; the model-facing text projection has its sole
//      implementation in core (`serializeWorkflowArtifact`, shared by the completion notification and TaskOutput). Doing it once more port-side
//      would produce 'the same run's artifact looks different in the notification and in this tool'.
//   2. **Normalizing the unknown runId**. The port returns `undefined`; the model needs a structured failure.
//   3. **Reading the clock once**. `generatedAt` is taken once here, and every model-facing 'how long ago' computes against it -
//      the formatter is thus a pure function, and two ages in one output are always comparable.
//   4. **Assembling the summary**. `summary` is deterministically assembled from structured fields (get-workflow-run-summary.ts),
//      with no model involved.
//
// Deliberately **no** wait/block semantics: waiting is TaskOutput's job; here is an instant snapshot.

import {
  GET_WORKFLOW_RUN_MAX_HOLES,
  GET_WORKFLOW_RUN_TOOL_NAME,
  GetWorkflowRunInputJsonSchema,
  GetWorkflowRunInputSchema,
  GetWorkflowRunOutputJsonSchema,
  GetWorkflowRunOutputSchema,
  type GetWorkflowRunInput,
  type GetWorkflowRunOutput,
} from "@spark/contracts";
import { serializeWorkflowArtifact } from "../executor/workflow-artifact.js";
// Warning: two artifacts: the one serialized above is the script's **top-level return value** (into `<result>`), the one described below is
// the output the script **publishes for the user to see** via `artifact.*` (into `<artifacts>`). One word, two meanings; both appear in this file.
import { WORKFLOW_ARTIFACTS_INTROSPECTION_MAX_LINES } from "../executor/workflow-published-artifacts.js";
import type { ToolEntry, ToolHandler } from "../types.js";
import { formatGetWorkflowRunModelContent } from "./get-workflow-run-format.js";
import {
  toGetWorkflowRunHealth,
  toGetWorkflowRunPhases,
  toGetWorkflowRunSubagents,
} from "./get-workflow-run-roster-output.js";
import { buildWorkflowRunSummary } from "./get-workflow-run-summary.js";
import { describeWorkflowScriptPath } from "./workflow-script-path.js";
import {
  WORKFLOW_RUN_INTROSPECTION_STEERING,
  workflowIntrospectionUnavailableFailure,
  workflowRunNotFoundFailure,
} from "./workflow-run-introspection.js";

const GET_WORKFLOW_RUN_TIMEOUT_MS = 10_000;
/** Like TaskOutput: an artifact is exactly the kind of payload that may grow big enough to need an artifact.*/
const GET_WORKFLOW_RUN_RESULT_BUDGET_BYTES = 400_000;
const GET_WORKFLOW_RUN_PERSIST_THRESHOLD_CHARS = 100_000;

const GET_WORKFLOW_RUN_DESCRIPTION = [
  "Returns the current state of one dynamic-workflow run: progress, token usage and the tail of its log() narration while it runs; the final result once it completed; the structured failure if it errored or was stopped.",
  "",
  WORKFLOW_RUN_INTROSPECTION_STEERING,
  "",
  "- Takes run_id — from CreateWorkflow's or AmendWorkflow's result, from a completion notification, or from ListWorkflowRuns.",
  "- This is an instant snapshot and never waits. To block until a run THIS session started finishes, use TaskOutput instead: that is the waiting tool. GetWorkflowRun is the right tool when you must not wait, or when the run belongs to another session (TaskOutput cannot see those).",
  "- The `artifacts` section lists what the run published for the user — files, documents and live dashboards that are ALREADY shown to them as cards. Refer to one by its title; do not paste its contents back. The one marked `primary` is the deliverable: point the user to it first.",
  "- Three terminal states: `completed`; `errored` (the script itself failed — not resumable, amend it); `stopped` with a stop reason — `user` (cancelled on purpose: resume only when the user asks), `model` (your own TaskStop), `provider` (a provider-side error such as an expired sign-in, a model missing from the plan or a quota cap — the `<error>` block names the cause and the fix; resolve it with the user, then resume), `interrupted` (the process that owned the run exited — continuing it is usually what the user wants), `superseded` (an AmendWorkflow replaced it; `<superseded_by>` names the successor — read that run instead, never resume this one).",
  "- A stopped run (other than a superseded one) can be continued with ResumeWorkflowRun — no rebuild needed, same run ID, same script.",
  "- ANY run — completed, stopped, errored, or still running — can instead be revised with AmendWorkflow: pass its run ID and the corrected script, and the finished work is imported as cache. When the script itself errored, that is the move — fix the script and keep the work that already succeeded, rather than rewriting from scratch.",
].join("\n");

const getWorkflowRunHandler: ToolHandler = async (input, context) => {
  const parsed = GetWorkflowRunInputSchema.parse(input) as GetWorkflowRunInput;

  const port = context.dynamicWorkflowRunPort;
  if (port === undefined || typeof port.getRunDetail !== "function") {
    return workflowIntrospectionUnavailableFailure();
  }

  const detail = await port.getRunDetail(parsed.run_id);
  // An empty object would make the model think the run exists but has no content; an unknown runId is a first-class failure.
  if (detail === undefined) return workflowRunNotFoundFailure(parsed.run_id);

  // An `undefined` artifact -> the whole field absent (same rule as the completion notification). `null` is a legal artifact, serialized as "null".
  const result = serializeWorkflowArtifact(detail.result);
  // One call, one ruler: every 'how long ago' computes against this single reading, so two ages are always comparable.
  const generatedAt = Date.now();
  const roster = toGetWorkflowRunSubagents(detail.subagents);
  const phases = toGetWorkflowRunPhases(detail.phases);

  const base = {
    runId: detail.runId,
    label: detail.label,
    labelSource: detail.labelSource,
    status: detail.status,
    ...(detail.stopReason === undefined ? {} : { stopReason: detail.stopReason }),
    ...(detail.resumedFrom === undefined ? {} : { resumedFrom: detail.resumedFrom }),
    // The port gives this field only when it differs from the default concurrency (a run at the default has nothing to say), so forwarding it as-is
    // is already 'absent when none'.
    ...(detail.maxConcurrency === undefined ? {} : { maxConcurrency: detail.maxConcurrency }),
    // Same rule, 'absent when none': a run on the session model has nothing to say. An AmendWorkflow omitting `subagent_model`
    // inherits exactly this string, so it must be readable on the model surface.
    ...(detail.subagentModel === undefined ? {} : { subagentModel: detail.subagentModel }),
    // Same rule, 'absent when none': a run whose script named no model has nothing to say. A same-named model in an amendment inherits these bindings.
    ...(detail.modelBindings === undefined ? {} : { modelBindings: detail.modelBindings }),
    // Same rule, 'absent when none': a run with no script file has nothing to say. The port gives the absolute path (part of the run identity);
    // the model surface gets the workspace-relative spelling - it will Edit this file next, and that is the kind of path it uses elsewhere.
    ...(detail.scriptPath === undefined
      ? {}
      : { scriptPath: describeWorkflowScriptPath(detail.scriptPath, context.workingDirectory) }),
    ...(detail.supersededBy === undefined ? {} : { supersededBy: detail.supersededBy }),
    ownedByThisSession: detail.ownedByThisSession,
    ...(detail.possiblyInterrupted ? { possiblyInterrupted: true } : {}),
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
    generatedAt,
    usage: {
      spentTokens: detail.usage.spentTokens,
      nodesObserved: detail.usage.nodesObserved,
      nodesRunning: detail.usage.nodesRunning,
      nodesCompleted: detail.usage.nodesCompleted,
      nodesFailed: detail.usage.nodesFailed,
    },
    actors: detail.actors.map((actor) => ({
      siteId: actor.siteId,
      ordinal: actor.ordinal,
      ...(actor.name === undefined ? {} : { name: actor.name }),
    })),
    logTail: detail.logTail.map((entry) => ({
      sequence: entry.sequence,
      message: entry.message,
      // The event's persisted time; absent on old journals without this column, and such rows carry no age prefix.
      ...(entry.at === undefined ? {} : { at: entry.at }),
    })),
    // The situation section (stages / roster / health): turns the counts above into a report of 'where this run is, who is doing what,
    // is it still moving'. The field-by-field move lives in get-workflow-run-roster-output.ts.
    ...(phases === undefined ? {} : { phases }),
    subagents: roster.subagents,
    ...(roster.truncated ? { subagentsTruncated: true as const } : {}),
    health: toGetWorkflowRunHealth(detail.health),
    ...(result === undefined ? {} : { result }),
    ...(detail.error === undefined
      ? {}
      : {
          error: {
            code: detail.error.code,
            message: detail.error.message,
            ...(detail.error.providerStop === undefined
              ? {}
              : { providerStop: detail.error.providerStop }),
          },
        }),
    // With zero entries the whole field is absent (the port itself never sends an empty array; confirmed here once more rather than `?? []`): an empty
    // pending area reads like 'asked and answered', while absence reads as 'nobody is waiting'.
    ...(detail.pendingQuestions === undefined || detail.pendingQuestions.length === 0
      ? {}
      : {
          pendingQuestions: detail.pendingQuestions.map((pending) => ({
            qid: pending.qid,
            actor: pending.actor,
            ...(pending.actorName === undefined ? {} : { actorName: pending.actorName }),
            question: pending.question,
            ...(pending.context === undefined ? {} : { context: pending.context }),
            askedAt: pending.askedAt,
          })),
        }),
    // Holes (docs/dynamic-workflow/launch.md 'The `FillWorkflowHole` tool'): same rule as pendingQuestions,
    // the whole field absent at zero entries; the cap 32 equals the display contract's hole cap.
    ...(detail.holes === undefined || detail.holes.length === 0
      ? {}
      : {
          holes: detail.holes.slice(0, GET_WORKFLOW_RUN_MAX_HOLES).map((hole) => ({
            siteId: hole.siteId,
            ordinal: hole.ordinal,
            name: hole.name,
            type: hole.type,
            state: hole.state,
            ...(hole.since === undefined ? {} : { since: hole.since }),
            ...(hole.filledAt === undefined ? {} : { filledAt: hole.filledAt }),
            ...(hole.filledBy === undefined ? {} : { filledBy: hole.filledBy }),
          })),
        }),
    // User-facing artifacts. The whole field absent at zero entries; the cap 32 equals
    // `ARTIFACT_CAPS.maxArtifactsPerRun` - the port itself gives no more either; this only pins the bound on
    // the model surface. `bytes` hangs only on version entries port-side; the newest version's entry is taken (the list describes the newest version).
    ...(detail.artifacts === undefined || detail.artifacts.length === 0
      ? {}
      : {
          artifacts: detail.artifacts
            .slice(0, WORKFLOW_ARTIFACTS_INTROSPECTION_MAX_LINES)
            .map((artifact) => {
              const latest = artifact.versions[artifact.versions.length - 1];
              return {
                id: artifact.id,
                kind: artifact.kind,
                ...(artifact.title === undefined ? {} : { title: artifact.title }),
                version: artifact.version,
                ...(artifact.contentType === undefined
                  ? {}
                  : { contentType: artifact.contentType }),
                ...(latest?.bytes === undefined ? {} : { bytes: latest.bytes }),
                ...(artifact.sourcePath === undefined
                  ? {}
                  : { sourcePath: artifact.sourcePath }),
                itemCount: artifact.itemCount,
                ...(artifact.primary === true ? { primary: true as const } : {}),
              };
            }),
        }),
  } satisfies Omit<GetWorkflowRunOutput, "summary">;

  // The summary is assembled last: it reads exactly the fields above, so facts first, then that one sentence.
  return { ...base, summary: buildWorkflowRunSummary(base) } satisfies GetWorkflowRunOutput;
};

export const getWorkflowRunToolEntry: ToolEntry = {
  capability: "Read one dynamic-workflow run's progress, final result, or failure",
  maxModelChars: GET_WORKFLOW_RUN_PERSIST_THRESHOLD_CHARS,
  metadata: {
    shouldDefer: true,
    name: GET_WORKFLOW_RUN_TOOL_NAME,
    description: GET_WORKFLOW_RUN_DESCRIPTION,
    readOnly: true,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: GET_WORKFLOW_RUN_TIMEOUT_MS,
    maxOutputBytes: GET_WORKFLOW_RUN_RESULT_BUDGET_BYTES,
    sideEffectScope: "none",
    riskLevel: "low",
    needsApproval: false,
  },
  handler: getWorkflowRunHandler,
  inputSchema: GetWorkflowRunInputJsonSchema,
  outputSchema: GetWorkflowRunOutputJsonSchema,
  runtimeInputSchema: GetWorkflowRunInputSchema,
  runtimeOutputSchema: GetWorkflowRunOutputSchema,
  formatModelContent: formatGetWorkflowRunModelContent,
  permission: {
    permission: "getWorkflowRun",
    reason: "GetWorkflowRun reads one run's record from the project's run journal",
    riskLevel: "low",
    sideEffectScope: "none",
    needsApproval: false,
    // run_id enters the pattern-matching surface (like TaskOutput's task_id), so project rules can constrain a concrete run.
    patternSources: ["toolName", "input"],
    alwaysAllowPatternSources: ["toolName"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: GET_WORKFLOW_RUN_RESULT_BUDGET_BYTES,
    maxModelBytes: GET_WORKFLOW_RUN_RESULT_BUDGET_BYTES,
    strategy: "artifact",
    preview: {
      maxBytes: GET_WORKFLOW_RUN_RESULT_BUDGET_BYTES,
      direction: "head",
    },
    artifact: {
      enabled: true,
      retention: "session",
    },
  },
  resultArtifactContentType: "text/plain",
  timeout: {
    kind: "timed",
    defaultMs: GET_WORKFLOW_RUN_TIMEOUT_MS,
    maxMs: GET_WORKFLOW_RUN_TIMEOUT_MS,
    allowCallOverride: false,
  },
  cancellation: {
    supported: false,
    cleanup: "none",
    userVisibleMessage: "GetWorkflowRun reads the run journal synchronously and cannot be cancelled",
  },
  trace: {
    required: true,
    propagateToAdapters: false,
    recordInput: "summary",
    recordOutput: "summary",
  },
};
