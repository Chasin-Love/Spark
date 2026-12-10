// ============================================================
// GetWorkflowRun's model surface: TaskOutput-style XML-ish blocks
// ============================================================
// Split out of the handler (that file had reached the 400-line
// cap), and the situation blocks split further from here into get-workflow-run-format-roster.ts.
//
// This is a **pure function** `(output) => text`: every clock reading was already placed into `generatedAt` by the handler,
// and the formatter never touches `Date.now()` itself. One output thus has a single ruler - two 'how long ago' in the same output
// are always comparable, and a test can pin the whole text verbatim.
//
// The block order is contractual (fixed): first one sentence stating the situation, then identity and lifecycle, then
// **what waits for the model to do right now** (parked questions), and only then how the run is faring, the narrative, the close and routing.

import {
  GetWorkflowRunOutputSchema,
  type GetWorkflowRunOutput,
  type ModelMessageContent,
} from "@spark/contracts";
import { formatWorkflowProviderStopError } from "../../runtime-task/notification.js";
import { formatPublishedArtifactLine } from "../executor/workflow-published-artifacts.js";
import {
  formatWorkflowRunHealthBlock,
  formatWorkflowRunLogTailBlock,
  formatWorkflowRunPhasesBlock,
  formatWorkflowRunSubagentsBlock,
} from "./get-workflow-run-format-roster.js";
import {
  escapeWorkflowRunText,
  formatRelativeAge,
  formatWorkflowRunInstant,
  formatWorkflowRunTimestamp,
  workflowRunAttribute,
} from "./workflow-run-introspection.js";

/** The three terminal words: the run has no next action (same set as the summary side).*/
const TERMINAL_STATUSES: ReadonlySet<string> = new Set(["completed", "errored", "stopped"]);

/**
 * The sentence for when a parked question **cannot be found**. This is one of this tool's only two places that 'say the unknown aloud':
 * silence would be read as 'nobody is waiting', and that is the most dangerous misreading - an actor stands parked with no timeout backing it up.
 */
const PENDING_QUESTIONS_UNKNOWN =
  "Unknown: pending questions are tracked only by the process that owns the run, and this session does not. Resuming the run will re-ask any question its subagent still needs answered.";

const PENDING_QUESTIONS_INSTRUCTION =
  "Each of these subagents is parked waiting for an answer and nothing times out on its behalf. Answer one with ResolveWorkflowQuestion using the ID in brackets. The rest of the run keeps running meanwhile.";

export function formatGetWorkflowRunModelContent(output: unknown): ModelMessageContent {
  const parsed = GetWorkflowRunOutputSchema.safeParse(output);
  if (!parsed.success) return "GetWorkflowRun returned an invalid result.";
  const run = parsed.data;
  const terminal = TERMINAL_STATUSES.has(run.status);

  const blocks = [
    // The situation sentence ranks first: every block after it is its expansion, and the reader must first know what they are looking at.
    `<summary>${escapeWorkflowRunText(run.summary)}</summary>`,
    ...identityBlocks(run),
    ...pendingQuestionBlocks(run),
    ...holeBlocks(run),
    formatWorkflowRunHealthBlock(run, terminal),
    ...optionalBlock(formatWorkflowRunPhasesBlock(run, terminal)),
    formatWorkflowRunSubagentsBlock(run),
    formatWorkflowRunLogTailBlock(run),
    usageBlock(run),
    ...outcomeBlocks(run),
    ...routingBlocks(run),
  ];
  return blocks.join("\n\n");
}

function optionalBlock(block: string | undefined): string[] {
  return block === undefined ? [] : [block];
}

/** Identity and lifecycle: one fact one label, an absent fact leaving no empty label.*/
function identityBlocks(run: GetWorkflowRunOutput): string[] {
  const blocks = [
    `<run_id>${escapeWorkflowRunText(run.runId)}</run_id>`,
    `<label ${workflowRunAttribute("source", run.labelSource)}>${escapeWorkflowRunText(run.label)}</label>`,
    `<status>${escapeWorkflowRunText(run.status)}</status>`,
    ...(run.stopReason === undefined
      ? []
      : [`<stop_reason>${escapeWorkflowRunText(run.stopReason)}</stop_reason>`]),
    ...(run.resumedFrom === undefined
      ? []
      : [`<resumed_from>${escapeWorkflowRunText(run.resumedFrom)}</resumed_from>`]),
    // Present only when this run lowered its own concurrency (the port's 'absent when none'). An AmendWorkflow omitting
    // `max_concurrency` inherits exactly this number - from it the model learns what an amendment will inherit.
    ...(run.maxConcurrency === undefined
      ? []
      : [`<max_concurrency>${run.maxConcurrency}</max_concurrency>`]),
    // The same family as the previous row, a run-level setting: present only when this run chose its own subagent model.
    ...(run.subagentModel === undefined
      ? []
      : [`<subagent_model>${escapeWorkflowRunText(run.subagentModel)}</subagent_model>`]),
    // Same family: models the script names, one `"name" = canonical string` per line, present only when the script named models.
    ...(run.modelBindings === undefined || Object.keys(run.modelBindings).length === 0
      ? []
      : [
          `<script_models>\n${Object.entries(run.modelBindings)
            .map(
              ([name, canonical]) =>
                `"${escapeWorkflowRunText(name)}" = ${escapeWorkflowRunText(canonical)}`,
            )
            .join("\n")}\n</script_models>`,
        ]),
    ...(run.supersededBy === undefined
      ? []
      : [`<superseded_by>${escapeWorkflowRunText(run.supersededBy)}</superseded_by>`]),
    `<owned_by_this_session>${run.ownedByThisSession}</owned_by_this_session>`,
  ];
  if (run.possiblyInterrupted) {
    blocks.push(
      "<possibly_interrupted>true — this session cannot confirm the run is still alive</possibly_interrupted>",
    );
  }
  // ISO + age: the former is a checkable fact, the latter the quantity the reader truly wants.
  blocks.push(
    `<created_at>${formatWorkflowRunInstant(run.generatedAt, run.createdAt)}</created_at>`,
  );
  blocks.push(
    `<updated_at>${formatWorkflowRunInstant(run.generatedAt, run.updatedAt)}</updated_at>`,
  );
  return blocks;
}

/**
 * Parked escalation questions, ranked before health / roster / narrative: every other block is 'how this run is faring',
 * while this block is **one thing waiting for the model to do right now** - buried behind twenty lines of narrative, it would hide the only unblocking path.
 */
function pendingQuestionBlocks(run: GetWorkflowRunOutput): string[] {
  if (!run.health.pendingQuestionsKnown) {
    return [`<pending_questions>${PENDING_QUESTIONS_UNKNOWN}</pending_questions>`];
  }
  const questions = run.pendingQuestions ?? [];
  if (questions.length === 0) return [];
  const rendered = questions.map((question) => {
    const who = question.actorName ?? question.actor;
    const age = formatRelativeAge(run.generatedAt, question.askedAt);
    const asked =
      age === undefined
        ? `asked at ${formatWorkflowRunTimestamp(question.askedAt)}`
        : `asked ${age}`;
    const lines = [
      `[${escapeWorkflowRunText(question.qid)}] ${escapeWorkflowRunText(who)} ${asked}`,
      escapeWorkflowRunText(question.question),
    ];
    if (question.context !== undefined)
      lines.push(`context: ${escapeWorkflowRunText(question.context)}`);
    return lines.join("\n");
  });
  return [
    `<pending_questions>\n${rendered.join("\n\n")}\n\n${PENDING_QUESTIONS_INSTRUCTION}\n</pending_questions>`,
  ];
}

/**
 * Holes (docs/dynamic-workflow/launch.md 'The `FillWorkflowHole` tool'), right after parked questions: a waiting hole
 * and a pending question are the same kind of 'waiting for the model right now'; filled holes list behind only so the model knows that branch resumed.
 * The same routing posture as `<amendable>`: the block tail names FillWorkflowHole and the hole_id to pass.
 */
function holeBlocks(run: GetWorkflowRunOutput): string[] {
  const holes = run.holes ?? [];
  if (holes.length === 0) return [];
  const rendered = holes.map((hole) => {
    const head = `[${escapeWorkflowRunText(hole.siteId)}] "${escapeWorkflowRunText(hole.name)}": ${escapeWorkflowRunText(hole.type)}`;
    if (hole.state === "waiting") {
      const age = formatRelativeAge(run.generatedAt, hole.since);
      return `${head} — waiting${age === undefined ? "" : ` ${age.replace(/ ago$/u, "")}`}`;
    }
    const age = formatRelativeAge(run.generatedAt, hole.filledAt);
    const by = hole.filledBy === undefined ? "" : ` by ${escapeWorkflowRunText(hole.filledBy)}`;
    return `${head} — filled${age === undefined ? "" : ` ${age}`}${by}`;
  });
  const waiting = holes.filter((hole) => hole.state === "waiting").length;
  const instruction =
    waiting === 0
      ? "Every hole above has been filled; its body is part of the run's script now (see <amendable> to change it)."
      : `Each waiting hole parks one branch of the script until you supply its body, and nothing times out on its behalf. Read the run's draft for context, write only the statements of the hole's function returning its type, and call FillWorkflowHole with run_id="${escapeWorkflowRunText(run.runId)}" and the hole id in brackets as hole_id. The rest of the run keeps running meanwhile.`;
  return [`<holes>\n${rendered.join("\n")}\n\n${instruction}\n</holes>`];
}

/** nodes_observed is the row count of persisted nodes, never masquerading as 'total steps': a dynamic workflow has no static total.*/
function usageBlock(run: GetWorkflowRunOutput): string {
  const usage = [
    `spent_tokens=${run.usage.spentTokens}`,
    `nodes_observed=${run.usage.nodesObserved}`,
    `nodes_running=${run.usage.nodesRunning}`,
    `nodes_completed=${run.usage.nodesCompleted}`,
    `nodes_failed=${run.usage.nodesFailed}`,
  ].join(" ");
  return `<usage>${usage}</usage>`;
}

/** The run's close: artifact -> failure -> user-facing artifact list (same order as the completion notification).*/
function outcomeBlocks(run: GetWorkflowRunOutput): string[] {
  const blocks: string[] = [];
  if (run.result !== undefined) {
    // The artifact enters the block as-is (unescaped): it may be a whole stretch of JSON or code, and escaping would make the model read something other than the real artifact.
    blocks.push(`<result>\n${run.result}\n</result>`);
  }
  if (run.error !== undefined) {
    // A provider stop: `<error>` is the whole copy minted by the same function as the terminal notification (cause -> action -> facts -> original text),
    // so the model reads the same passage on both surfaces; following `<result>`'s precedent it enters the block as-is - it contains fragments like `run_id="..."`
    // the model is meant to copy, and escaping into &quot; would make it copy them wrong. Other failures keep the single message line.
    const body =
      run.error.providerStop === undefined
        ? escapeWorkflowRunText(run.error.message)
        : `\n${formatWorkflowProviderStopError(run.error, run.runId)}\n`;
    blocks.push(`<error ${workflowRunAttribute("code", run.error.code)}>${body}</error>`);
  }
  // User-facing artifacts rank **after** result / error (the completion notification's order): the run's close is what the model reads first,
  // and the deliverable list is an index. The row format shares one formatter verbatim with the completion notification.
  if (run.artifacts !== undefined && run.artifacts.length > 0) {
    const lines = run.artifacts.map((artifact) =>
      escapeWorkflowRunText(formatPublishedArtifactLine(artifact)),
    );
    blocks.push(`<artifacts count="${run.artifacts.length}">\n${lines.join("\n")}\n</artifacts>`);
  }
  return blocks;
}

/** Routing: superseded -> points only at the successor; otherwise resumable and amendable each get a block, each speaking for itself.*/
function routingBlocks(run: GetWorkflowRunOutput): string[] {
  const blocks: string[] = [];
  if (run.stopReason === "superseded") {
    // A superseded run cannot resume (the living one is the successor) and should not be amended again - the successor is the one to amend.
    const successor =
      run.supersededBy === undefined
        ? "its successor"
        : `run ${escapeWorkflowRunText(run.supersededBy)}`;
    blocks.push(
      `<superseded>This run was stopped by an AmendWorkflow and superseded by ${successor}, which owns its unfinished work. Do not resume it (ResumeWorkflowRun will refuse) and do not amend it again; read or amend ${successor} instead.</superseded>`,
    );
    return blocks;
  }
  if (isWorkflowRunResumableOutput(run)) blocks.push(formatResumableHint(run));
  blocks.push(formatAmendableHint(run));
  return blocks;
}

/**
 * All four stop reasons are equally resumable, but the next step differs: user means someone stopped it deliberately (resume only when the user asks); provider means fix the cause first;
 * model / interrupted resume directly. The hint block carries this sentence, or the model would resume a run the user just cancelled as if it were an accident.
 */
function formatResumableHint(run: GetWorkflowRunOutput): string {
  const reasonSentence =
    run.stopReason === "user"
      ? " This run was stopped on purpose by the user: resume it only when the user asks."
      : run.stopReason === "model"
        ? " You stopped this run yourself with TaskStop: resume it unchanged only if that is what the user wants. If you stopped it to fix the script, do not wait — amend it now, see <amendable>."
        : run.stopReason === "provider"
          ? " A provider-side error stopped it: resolve the cause named in <error> with the user before resuming, or it will stop again the same way."
          : "";
  return `<resumable>This run can be continued with ResumeWorkflowRun — it will resume under the same run ID, replaying finished steps and re-dispatching the unfinished ones.${reasonSentence} The script must be byte-for-byte the one this run was started with; to change it, see <amendable>.</resumable>`;
}

/**
 * The routing hint for amend-resume. **Beside, not replacing**, `<resumable>`: the two predicates differ and
 * so do the actions, so each deliberately gets a block, each spelling out the difference (same run same script vs new run new script).
 *
 * The tail sentence forks by state: a genuinely failed script is amendment's highest-value scene (fix the bug, keep the cache), while the model's default reflex is
 * rewriting from scratch - voiding all the work whose tokens were already paid.
 *
 * **A healthily running run gets one sentence only**: then no decision awaits the model, and a full routing argument would only crowd
 * its attention reading the roster; stalled, not yet lifted off, or terminal - that is when the complete argument comes out.
 */
function formatAmendableHint(run: GetWorkflowRunOutput): string {
  // The script-file sentence rides both branches: the healthy-running branch
  // gets one sentence only, but that sentence is exactly 'how to amend' - without the file, the model would re-paste the whole script inline.
  const scriptSentence =
    run.scriptPath === undefined
      ? ""
      : ` Its script is at ${escapeWorkflowRunText(run.scriptPath)}: edit that file in place and pass \`path: "${escapeWorkflowRunText(run.scriptPath)}"\` to AmendWorkflow instead of a script.`;
  if (run.status === "running" && run.health.stalledSince === undefined) {
    return `<amendable>AmendWorkflow with run_id "${escapeWorkflowRunText(run.runId)}" supersedes this run with a revised script and imports its finished work as cache.${scriptSentence}</amendable>`;
  }
  const tail =
    run.status === "errored"
      ? "This is the highest-value case for it: the script itself failed, so fix the script and re-run — every step that already succeeded is imported instead of being paid for a second time. Do NOT rewrite from scratch."
      : run.status === "completed"
        ? "Use it to extend or refine a finished workflow — added steps run live, unchanged ones cost nothing."
        : run.status === "stopped"
          ? "Use it when the script or a setting needs to change; use ResumeWorkflowRun to continue it unchanged. A run stopped because its script was wrong is amended now, not after the user asks: the cache holds everything that settled before the stop, and waiting buys nothing."
          : "It is still running: if the script is visibly wrong, amend it now — AmendWorkflow stops this run, imports everything that settled so far, and starts the revision in one call. Do not TaskStop it first and do not wait for it to finish.";
  const body = [
    `This run can be superseded by a revised script: call AmendWorkflow with \`run_id: "${escapeWorkflowRunText(run.runId)}"\` and your new script.`,
    "That mints a NEW run and imports this one's finished work as a warm cache — matched per named subagent along its conversation prefix — so steps you did not change settle from cache at zero tokens and only the revised part runs live.",
    // Omitted means inherited: left unsaid,
    // the model would re-copy the entire script just to change one number.
    "To change only its settings (max_concurrency, subagent_model, name), omit both `script` and `path`: the new run keeps this run's script.",
    tail,
  ].join(" ");
  return `<amendable>${body}${scriptSentence}</amendable>`;
}

/**
 * The judgment predicate for resumable terminal states, **same semantics** as `port.resume`'s gate:
 * `stopped`, whatever the reason. **Never** loosened to `errored`: a genuinely failed script's run replay would reproduce the failure verbatim.
 * This is only a routing preview, not a release promise; the gate remains server-side in port.resume.
 */
function isWorkflowRunResumableOutput(run: GetWorkflowRunOutput): boolean {
  return run.status === "stopped";
}
