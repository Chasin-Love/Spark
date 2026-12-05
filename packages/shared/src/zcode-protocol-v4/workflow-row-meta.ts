// ============================================================
// Row-level metadata of workflow turns (the turnHeader / userInput members of rows.ts)
// ============================================================
// Split out of rows.ts: the three schema segments, notification manifest, background result attribution and direct launch, pushed rows.ts over the
// max-lines limit (the same precedent as create-workflow-display.ts: a feature-level schema becomes its own module).
// External names unchanged: rows.ts re-exports as is, and both the @spark/shared barrel and relative imports work as before.

import { z } from "zod";
import { toolCallCreateWorkflowDisplaySchema } from "./create-workflow-display.js";
import { WORKFLOW_RUNS_LIMITS } from "./workflow-runs.js";

// The structured payload of workflow notifications.
// Minted and bounded on the emitting side; reverse-parsing from model-facing notification text is forbidden. Principle of upper bounds: the payload rides with the turnHeader row
// through protocol + snapshot, and truncation is honest (resultTruncated / count != shown => the preview is partial,
// and the full amount is fetchable via run id). Batch turns deliberately do not carry it (one manifest per turn does not hold under batching).
export const workflowNotificationMetaSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("terminal"),
    status: z.enum(["completed", "errored", "stopped"]),
    // Present only when `status === "stopped"`.
    stopReason: z.enum(["user", "model", "provider", "interrupted", "superseded"]).optional(),
    summary: z.string().min(1).max(500),
    result: z.string().max(4000).optional(),
    resultForm: z.enum(["prose", "json"]).optional(),
    resultTruncated: z.literal(true).optional(),
    error: z.string().max(2000).optional(),
    reports: z
      .object({
        count: z.number().int().nonnegative(),
        shown: z.number().int().nonnegative(),
        preview: z.array(z.string().max(500)).max(8),
      })
      .optional(),
    // The chips payload of user-facing artifacts.
    // Note on terms: the artifact here is the output the script publishes for the user to see through `artifact.*`, and has nothing to do with the `result`
    // on the same payload (the script's top-level return value, which the engine also calls artifact internally).
    // Carries only fields a chip can draw: the byte count / entry count can be seen by opening the side panel, and do not fit on a chip.
    // Upper bound 8; the excess (including those filtered out by kind) sets artifactsTruncated; the 120 of title is the same value as
    // ARTIFACT_CAPS.maxTitleLength, truncated on the spot on the emitting side.
    // The exception is the deliverable (`primary`) entry: it also carries `description` (<= 500, same as ARTIFACT_CAPS), because
    // the completion card draws it as a one-line deliverable with text, and on a cold transcript only this payload is readable. The manifest has primary first.
    artifacts: z
      .array(
        z.object({
          id: z.string().min(1).max(64),
          kind: z.enum(["file", "markdown", "chart", "table", "metrics", "board"]),
          title: z.string().max(120).optional(),
          version: z.number().int().positive(),
          contentType: z.string().max(255).optional(),
          primary: z.literal(true).optional(),
          description: z.string().max(500).optional(),
        }),
      )
      .max(8)
      .optional(),
    artifactsTruncated: z.literal(true).optional(),
    durationMs: z.number().nonnegative().optional(),
  }),
  z.object({
    kind: z.literal("escalation"),
    qid: z.string().min(1),
    actor: z.string().min(1),
    question: z.string().min(1).max(4000),
    context: z.string().max(4000).optional(),
    askedAt: z.number().optional(),
  }),
  // Blank (the `hole` kind of docs/dynamic-workflow/transcript-and-notifications.md "The payload"): the run reaches an
  // open `hole<T>()`, that branch is parked, and the main agent owes a piece of code. `type` is the original type text the author wrote (`Plan`); `before` /
  // `after` are the phase names on the two sides of the blank; `draftPath` / `line` point to the line in the draft file where the blank sits. The prompt shares the same 4000 upper bound
  // with the escalation question, cut first on the emitting side. Same name as the contract (hand-mirrored on the apps/spark-cli contracts side).
  z.object({
    kind: z.literal("hole"),
    siteId: z.string().min(1).max(64),
    ordinal: z.number().int().nonnegative(),
    name: z.string().min(1).max(128),
    type: z.string().min(1).max(128),
    prompt: z.string().max(4000).optional(),
    draftPath: z.string().max(1024).optional(),
    line: z.number().int().positive().optional(),
    before: z.string().max(128).optional(),
    after: z.string().max(128).optional(),
    reachedAt: z.number().optional(),
  }),
  // Run-level stall: one per stall segment, not a terminal state.
  z.object({
    kind: z.literal("stall"),
    sinceMs: z.number().int().nonnegative(),
    reason: z.string().max(64).optional(),
    cap: z.number().int().nonnegative().optional(),
  }),
]);
export type WorkflowNotificationMeta = z.infer<typeof workflowNotificationMetaSchema>;

// A reminder for when the main agent is idle and the run still owes a decision (docs/dynamic-workflow/transcript-and-notifications.md
// "Reminding an idle main agent"): one per run, carrying only the count at the moment of sending and the longest wait: the original
// text of each decision is on its own escalation / hole row, which this line does not repeat, nor flips with later state.
//
// Note: it is an **independent key** on originMeta, not a member of the union above ("The payload" of the same document). It was once
// `kind: "blocked"`: one more member in a closed set, and a client that does not recognize it (the phone remote-control page is deployed separately and may be older than the CLI) fails to parse the whole frame,
// and the forced snapshot has the same row and fails again, so the whole session cannot be opened. An unrecognized **key**,
// by contrast, is merely stripped, and the row falls back to a bare title. So new notification kinds are always added as new optional keys, and this union gets no more members.
export const workflowBlockedMetaSchema = z.object({
  questions: z.number().int().nonnegative(),
  holes: z.number().int().nonnegative(),
  sinceMs: z.number().int().nonnegative(),
});
export type WorkflowBlockedMeta = z.infer<typeof workflowBlockedMetaSchema>;

// The terminal state and failure text of a background Agent (SubagentResultMeta of contracts); product state reads it, and does not parse notification text.
export const subagentResultMetaSchema = z.object({
  status: z.enum(["completed", "failed", "killed"]),
  error: z.string().optional(),
});

export const backgroundResultOriginMetaSchema = z.object({
  // The three values stay in sync with BackgroundResultOriginMeta of contracts.
  // "workflow" is a dynamic-workflow run (workId = runId), reusing the whole background notification pipeline.
  backgroundSource: z.enum(["bash", "subagent", "workflow"]),
  workId: z.string().min(1),
  title: z.string().min(1),
  // Present only on the single-notification turn of backgroundSource === "workflow"; zod strips unknown keys,
  // and not adding it here makes the whole chain silently dropped: this field is the sole data source of manifest rendering.
  workflowNotification: workflowNotificationMetaSchema.optional(),
  // The reminder payload; at most one of it and workflowNotification is present. `.catch(undefined)`: if its shape changes in future, a client that recognizes this
  // key treats it as absent (a bare title row), rather than dropping the whole frame.
  workflowBlocked: workflowBlockedMetaSchema.optional().catch(undefined),
  // Present only on the single-notification turn of a subagent; when the shape is not recognized it is treated as absent, and the UI falls back to the notification text.
  subagentResult: subagentResultMetaSchema.optional().catch(undefined),
});
export type BackgroundResultOriginMeta = z.infer<typeof backgroundResultOriginMetaSchema>;

// The launch turn metadata of a direct launch.
// The GUI uses the hub's "Run" to directly launch a saved workflow in a new session, and the agent mints a controlOnly turn;
// that turn's turnHeader and userInput are both projected with origin: "workflowLaunch", and each carries this piece of metadata.
// Cold recovery (message metadata) and the live projection (TurnStarted payload) take the same piece, so cold and hot have the same shape.
// The principle of upper bounds is consistent with workflowNotificationMetaSchema: minted on the emitting side, bounded, truncation honest:
// the full script / diagnostics are fetchable via runId in the detail side panel, and the card draws only this fixed-length summary.
// Deliberately does not reuse the backgroundSource shape of backgroundResultOriginMeta: that is "background notification attribution",
// while this is "a launch the user initiated from the hub"; the semantics differ, and the shapes are independent so the two do not drag each other down when they evolve across.
const workflowSubagentModelTextSchema = z
  .string()
  .min(1)
  .max(WORKFLOW_RUNS_LIMITS.maxSubagentModelLength);

// Settings turn: the user changed settings in the "Config" of the run card / detail page,
// and the agent revises a new run from the same script, and records this with a controlOnly turn of the same shape as a direct launch.
// This block says **what was changed**: only settings that were changed are present; if either end of an item's from / to is missing, that end is the default
// (model = the session model, limit = the default concurrency). `ceiling` is the default concurrency D (the key name predates "default concurrency" and is kept for compatibility with old ends),
// for readings such as "default 13 -> 4".
export const workflowSettingsAmendMetaSchema = z.object({
  // Which run this was revised from. **Absent = takes effect in place** (docs/dynamic-workflow/concurrency.md): when only the concurrency limit is changed and the run
  // is in flight, that "config" neither stops this run nor starts another, so there is no predecessor to point to: `runId` is the one that was adjusted.
  // The renderer accordingly emits only that row and no card (drawing two cards for one run would read as two runs).
  // Recorded skew (the same tier as scope / path below): on an old desktop it is required, and a settings turn taking effect in place fails to parse there
  // and the whole row is dropped: what is lost is one record row, and the run card and the run itself are unaffected.
  predecessorRunId: z.string().min(1).max(128).optional(),
  subagentModel: z
    .object({
      from: workflowSubagentModelTextSchema.optional(),
      to: workflowSubagentModelTextSchema.optional(),
    })
    .optional(),
  maxConcurrency: z
    .object({
      from: z.number().int().positive().optional(),
      to: z.number().int().positive().optional(),
    })
    .optional(),
  ceiling: z.number().int().positive().optional(),
});
export type WorkflowSettingsAmendMeta = z.infer<typeof workflowSettingsAmendMetaSchema>;

export const workflowLaunchMetaSchema = z.object({
  // runId = workId: drives the live state / step count of the launch turn's run card, and is also the join key for cancel / resume / the detail side panel.
  runId: z.string().min(1).max(128),
  // The launch-<uuid> prefix (distinct from model tool call ids); the same id as the synthesized CreateWorkflow toolCall.
  toolCallId: z.string().min(1).max(128),
  // The workflow name in the parse result (filled by the agent; neither the user nor the model can set another). A hub launch always has it; a settings turn
  // takes the name of the adjusted run itself, and a run never named has none: the card and side panel use the fallback word by the rule for any unnamed run,
  // rather than taking a run id as the title.
  name: z.string().min(1).max(200).optional(),
  // scope / path belong only to hub launches: a settings turn (`amend` below) changes an existing run, with no saved file to point to.
  // Recorded skew: on an old desktop they are required, and a new CLI's settings turn fails to parse there and the whole row is dropped (the same tier as
  // adding a value to the origin closed set); hub launch turns always have both, and are unaffected.
  scope: z.enum(["project", "global"]).optional(),
  // The on-disk path of the matched script; for detail / diagnostics only, and the card does not show it. 1024 covers deep global / project paths.
  path: z.string().min(1).max(1024).optional(),
  // The argument key-value table (the card render source). Bounded: serialized <= 4KB, the same bound as TurnStartedPayload on the contracts side,
  // to keep a whole large object from being stuffed into every persisted message and live event.
  args: z
    .record(z.string(), z.unknown())
    .refine((value) => JSON.stringify(value).length <= 4096, {
      message: "workflowLaunch.args JSON must be ≤ 4096 bytes",
    })
    .optional(),
  // The description line (if any); the same copy as the argument window / hub card, and 500 is the same bound as the notification summary.
  description: z.string().max(500).optional(),
  // The create_workflow display compiled before launch (bounded causality graph + diagnostics): the run detail side panel finds the
  // "launching row" by toolCallId to take the graph, and a direct launch has no tool row, so the graph is taken from here. The same schema as the tool row display.
  // Likewise not gated: a graph parse failure only means this row has no graph, and does not reject the whole frame (see the comment in toolDisplay.ts).
  display: toolCallCreateWorkflowDisplaySchema.optional().catch(undefined),
  // The original text of the script this run actually executed (the side panel's Script area), corresponding to input.script of the tool row; the upper bound is the same value as contracts'
  // WORKFLOW_LAUNCH_SCRIPT_MAX_CHARS.
  script: z.string().max(256_000).optional(),
  // Present only on a settings turn: which run this run was revised from with "config", and what was changed.
  amend: workflowSettingsAmendMetaSchema.optional(),
});
export type WorkflowLaunchMeta = z.infer<typeof workflowLaunchMetaSchema>;
