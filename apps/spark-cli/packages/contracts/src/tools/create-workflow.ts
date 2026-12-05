// ============================================================
// CreateWorkflow Tool - typecheck a dynamic-workflow script and start a background run
// ============================================================

import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";
import { SAVED_WORKFLOW_MAX_NAME_CHARS, SavedWorkflowScopeSchema } from "./saved-workflow.js";
import {
  WorkflowAdjustableSettingsSchema,
  WorkflowModelBindingsSchema,
} from "./workflow-settings.js";

export const CREATE_WORKFLOW_TOOL_NAME = "CreateWorkflow";

/**
 * The name of the built-in skill that teaches the model to write workflows (apps/spark-cli/packages/bundled-skills/skills/<name>/SKILL.md).
 * The four authoring tools (Create/Amend/Save/EvalWorkflowSnippet) gate their resolveInput on it: a session that has never
 * loaded this skill gets its script submission refused (docs/dynamic-workflow/authoring.md "The authoring surface").
 * It lives in contracts because both the core gate and the bootstrap skill pack read it, and the two cannot import each other.
 */
export const DYNAMIC_WORKFLOW_SKILL_NAME = "dynamic-workflows";

/**
 * The shared closing line for "no source arrived" (CreateWorkflow and EvalWorkflowSnippet; all fields optional on both).
 *
 * The bug behind it: when the arguments are not valid JSON, the adapter records `model.tool_input.normalize_failed` and restores the call to
 * `{}` (adapters/src/model/tool-input-normalization.ts); `{}` passes the schema, so the failure surfaced on "exactly one source".
 * The old copy merged "gave too many" with "gave none" into one "...or none, is ambiguous" - a model that did write a script could not read the
 * reason out of it and would only resend the same bad call. So "none given" is its own sentence, naming the most common cause and the way around it.
 */
export const WORKFLOW_SOURCE_MISSING_HINT =
  "If you did pass one, the call's arguments were not valid JSON, and a call that does not parse arrives empty. The usual cause is an unescaped backslash or double quote in the inline source: inside a JSON string a regex's `\\d` must be written `\\\\d`. Escape it, or write the source to a file and pass `path`.";

/** Too many sources given (choose one to withdraw). A constant because the model is its only reader and all three paths say the same sentence. */
export const CREATE_WORKFLOW_SOURCE_CONFLICT_ERROR =
  "Provide exactly one workflow source: `script` for a one-off script written inline, `saved` to run a workflow saved in this project, or `path` for a script file on disk (the file a previous result named). Passing more than one is ambiguous.";

/** No source at all: most likely the arguments did not parse (see {@link WORKFLOW_SOURCE_MISSING_HINT}). */
export const CREATE_WORKFLOW_SOURCE_MISSING_ERROR = `No workflow source arrived. Pass \`script\` for a one-off script written inline, \`saved\` to run a workflow saved in this project, or \`path\` for a script file on disk. ${WORKFLOW_SOURCE_MISSING_HINT}`;

/** The violation note that `args` belongs only to the `path` source (`saved` has its own `saved.args`; an inline script has no declaration). */
export const CREATE_WORKFLOW_ARGS_WITHOUT_PATH_ERROR =
  "`args` belongs to the `path` source: it carries values for the arguments a script file declares in its `/* zcode-workflow` block. For a saved workflow pass `saved.args`; an inline `script` declares no arguments, so it takes none.";

/**
 * The `saved` source. The model fills `name`, with optional `args` and `scope` (for disambiguation); `path` is a fact **backfilled** by `resolveInput`,
 * and `scope` after normalization becomes the one that hit, so both are optional.
 *
 * The normalized input is therefore a legal execution state with `script` and `saved` **both present** - exactly why the XOR cannot live on
 * zod (see {@link CreateWorkflowInputSchema}).
 */
export const CreateWorkflowSavedSourceSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(SAVED_WORKFLOW_MAX_NAME_CHARS)
      .describe("Name of a saved workflow (see ListSavedWorkflows)."),
    args: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("Values for the arguments the saved workflow declares."),
    /** Parse backfill: where the saved file lands. The model does not fill it. */
    path: z.string().min(1).optional(),
    /**
     * Disambiguation: which tier to take this workflow from. The default follows the existing lookup order (a project tier shadows the global tier on a name tie).
     * After normalization `scope` becomes the tier that **hit**; see create-workflow-source.ts.
     */
    scope: SavedWorkflowScopeSchema.optional().describe(
      "Which archive to take it from; omit for the normal lookup order.",
    ),
  })
  .strict();

export type CreateWorkflowSavedSource = z.infer<typeof CreateWorkflowSavedSourceSchema>;

/**
 * The runtime `saved` block: the model-facing fields + `draft`.
 *
 * `draft` is the **landing spot** `resolveInput` backfills after writing that working copy: a run never changes the saved definition; what the model edits is this copy. Same posture as
 * `AmendWorkflow.predecessor` - the tool computes the fact, the model JSON schema does not list it, so the model
 * never thinks it should fill in a path. When the write fails the field is absent entirely (the draft is best-effort).
 */
export const CreateWorkflowResolvedSavedSourceSchema = CreateWorkflowSavedSourceSchema.extend({
  draft: z.string().min(1).optional(),
}).strict();

export type CreateWorkflowResolvedSavedSource = z.infer<
  typeof CreateWorkflowResolvedSavedSourceSchema
>;

/**
 * The execution body has three sources; give exactly one - but this XOR is **deliberately not written on the schema**.
 *
 * The reason is normalization: once `resolveInput` parses the saved script (or the `path` file) out, the input carries both
 * `script` (the bytes to run) and `saved` / `path` (its provenance). One superRefine would blow up this legal shape in two places -
 * the handler own `parse`, and the call-runner re-validation after a hook rewrites the input - and it would blow up
 * **only on the non-inline paths**, the kind of error that ships when no test catches it. The XOR is therefore enforced by `entry.validateInput` on the
 * **model input**, the only place it is true. JSON schema cannot express a refinement anyway;
 * the model side is guided by field descriptions.
 */
const CreateWorkflowModelInputSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Short run label in the user's language. Always pass it for an inline script; defaults to the saved workflow's name.",
      ),
    script: z
      .string()
      .optional()
      .describe(
        "The whole workflow script, inline. Exactly one of `script`, `saved` and `path`.",
      ),
    saved: CreateWorkflowSavedSourceSchema.optional().describe(
      "A saved workflow to run, by name. Exactly one of `script`, `saved` and `path`.",
    ),
    /**
     * The third source:
     * a script file on disk. It is the **return trip** of an inline submission - the tool writes the draft, the result names that file, and next time the model
     * edits one line and hands the same path back. A file carrying a `/* zcode-workflow` block is parsed as a saved definition (the block stripped,
     * the body taken as the script, `args` validated against the block declarations).
     */
    path: z
      .string()
      .min(1)
      .optional()
      .describe(
        "A script file on disk (relative or absolute), usually the file a previous result named. Exactly one of `script`, `saved` and `path`.",
      ),
    /**
     * The arguments the `path` file declares. `saved` has its own `saved.args` (the same validation rules); an inline script has no declaration,
     * so this field comes and goes with `path` - `validateInput` pins that on the model input.
     */
    args: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("Values for the arguments a `path` file declares. Only with `path`."),
    /**
     * The run own concurrency cap (docs/dynamic-workflow/concurrency.md "Two bounds on a run"). Above or below the
     * default concurrency both work, with no ceiling: `resolveInput` only floors it to at least 1, and the confirmation window and the handler see the value about to take
     * effect. Absent means the default concurrency. Set it only when the user asks - provider throttling is adapted to by the runtime; the model should not use this as insurance.
     */
    max_concurrency: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "Subagents working at once, above or below the default. Only when the user asks for more or less parallelism; never as a reaction to provider errors.",
      ),
    /**
     * Which model this run subagents run on. Same family as
     * `max_concurrency`: the model side takes a loose string, `resolveInput` resolves it through the model catalog port into the
     * canonical `providerId/modelId[$reasoningLevel]` - the confirmation window and the handler read the value about to take effect,
     * and an unresolvable one is returned as a business failure **before** the window opens. The main agent itself always stays on the session model; absent means subagents do too.
     */
    subagent_model: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        "Model for the subagents (`providerId/modelId` or a model id). Only when the user asks, and never a model under another provider the user did not name — ask them first if one would help; you stay on the session model.",
      ),
    // Revision resume does not live here: it is `AmendWorkflow` work (amend-workflow.ts). `.strict()` makes the old spelling `resume_from` a visible schema error,
    // instead of being silently ignored into a full-price rerun.
  })
  .strict();

/**
 * Runtime input: the model-facing fields + the facts `resolveInput` backfills.
 *
 * The backfilled items share the `AmendWorkflow.predecessor` posture - the model JSON schema does not list them, because they are not
 * fillable parameters but parse results; if the model insists on filling them, normalization overwrites unconditionally.
 */
export const CreateWorkflowInputSchema = CreateWorkflowModelInputSchema.extend({
  saved: CreateWorkflowResolvedSavedSourceSchema.optional(),
  /**
   * Body-line to file-line offset (nonzero only when a `path` / `saved` file carries a metadata block). When a diagnostic is reported by file line,
   * add it so the line number pastes straight into an `Edit` against that file.
   */
  script_line_offset: z.number().int().nonnegative().optional(),
  /**
   * The two settings adjustable in the confirmation window (docs/dynamic-workflow/launch.md "Adjusting the settings in the window"),
   * backfilled by `resolveInput` when the ports are present. Same as above: a parse result the model JSON schema does not list.
   */
  adjustable_settings: WorkflowAdjustableSettingsSchema.optional(),
  /**
   * The binding table the script-named models resolve into (docs/dynamic-workflow/launch.md "Models the script names"),
   * backfilled by `resolveInput`. Same as above: a parse result the model JSON schema does not list.
   */
  model_bindings: WorkflowModelBindingsSchema.optional(),
}).strict();

export type CreateWorkflowInput = z.infer<typeof CreateWorkflowInputSchema>;

/** The JSON schema handed to the model: no `script_line_offset`, `adjustable_settings` or `model_bindings`, and no `draft` inside `saved`. */
export const CreateWorkflowInputJsonSchema = toToolJsonSchema(CreateWorkflowModelInputSchema);

export const CreateWorkflowDiagnosticSchema = z
  .object({
    code: z.number(),
    column: z.number(),
    line: z.number(),
    message: z.string(),
  })
  .strict();

export type CreateWorkflowDiagnostic = z.infer<typeof CreateWorkflowDiagnosticSchema>;

// The CreateWorkflow display is a bounded projection independent of the model text: there can be many diagnostics, so the length must be capped at the protocol boundary,
// keeping type-check results from swelling continuous/replayable messages into unbounded payloads.
// The diagnostic display entry shape is reused by both the create_workflow and eval_workflow_snippet display
// payloads (same TS diagnostic shape, same length cap), so it is defined here rather than in tool-result-metadata.ts
// - the latter would have to reference the schema in this file back, and putting it there would close a cycle.
export const CREATE_WORKFLOW_DISPLAY_MAX_DIAGNOSTICS = 100;
export const CREATE_WORKFLOW_DISPLAY_MAX_MESSAGE_CHARS = 2_048;

export const createWorkflowToolResultDisplayDiagnosticSchema = z
  .object({
    line: z.number().int().nonnegative(),
    column: z.number().int().nonnegative(),
    code: z.number().int().nonnegative(),
    message: z.string().min(1).max(CREATE_WORKFLOW_DISPLAY_MAX_MESSAGE_CHARS),
  })
  .strict();

// The causality graph is a bounded projection of the display channel, capped right at the tool output boundary: the persisted tool
// output and the live display payload share one contract, so the two cannot evolve different truncation semantics.
// The payload carries only the fields the GUI actually reads: an edge is
// one `{from, to, back?}` shape; region / certainty / edge kind all stay in the analyzer. The second layer
// is subagent-oriented: per-phase participant cards + handoff edges;
// step-level edges therefore no longer enter the payload (no reader), and step / lane stay as keys for run state and the inspector.
export const CREATE_WORKFLOW_GRAPH_MAX_STEPS = 64;
export const CREATE_WORKFLOW_GRAPH_MAX_LANES = 32;
export const CREATE_WORKFLOW_GRAPH_MAX_PARTICIPANTS = 64;
export const CREATE_WORKFLOW_GRAPH_MAX_HANDOFFS = 256;
export const CREATE_WORKFLOW_GRAPH_MAX_HANDOFF_TYPES = 8;
export const CREATE_WORKFLOW_GRAPH_MAX_PHASES = 32;
export const CREATE_WORKFLOW_GRAPH_MAX_PHASE_EDGES = 128;
export const CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS = 64;
export const CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS = 128;

// `hole`: a hole still open is a site (docs/dynamic-workflow/presentation.md "Holes on the timeline");
// its lane is the main agent `main`; a filled hole is no longer a site.
export const CREATE_WORKFLOW_STEP_KINDS = ["ask", "world-read", "hole"] as const;

// The part of a name that can be obtained statically when the name only takes shape at runtime (`` agent(`研究员${i + 1}`) ``): the literal before the first hole
// (head) and the literal after the last hole (tail). At least one of them is present - when the analyzer cannot get it the whole
// field is absent, and no empty pattern is sent. **Only data is moved**: rendering it as the ellipsis of "Researcher..." is a decision of the rendering layer.
export const CreateWorkflowNamePatternSchema = z
  .object({
    head: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS).optional(),
    tail: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS).optional(),
  })
  .strict();

export type CreateWorkflowNamePattern = z.infer<typeof CreateWorkflowNamePatternSchema>;

// One step = one facade operation to await (ask / files.*). The lane is the actor executing it (or
// workspace / unknown); lanes appear only when the receiver is a may-set, by which time the step has been expanded per candidate lane into
// one copy each (each carrying source). repeat distinguishes the two multiplicity clues: stack (instances coexisting, drawn as stacked cards) and
// serial (instances in sequence, already expressed by the loop arrow).
// certainty / region do not enter the payload: the GUI does not draw them.
export const CreateWorkflowStepSchema = z
  .object({
    id: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
    kind: z.enum(CREATE_WORKFLOW_STEP_KINDS),
    label: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS),
    /** The static shape of that name when `label` gets only the fallback string (an inline `agent()` receiver). */
    labelPattern: CreateWorkflowNamePatternSchema.optional(),
    line: z.number().int().positive().optional(),
    column: z.number().int().positive().optional(),
    lane: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
    lanes: z
      .array(z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS))
      .max(CREATE_WORKFLOW_GRAPH_MAX_LANES)
      .optional(),
    /**
     * The site id it was expanded from, present only on copies from a may-set lane expansion (copy ids look like `ask#2~actor#1`).
     * It is the correlation key for the live overlay: runtime instances report site ids, so a card carrying source collects state by
     * `(node.siteId === source, node.actorSiteId === lane)`. It deliberately stays out of referential-integrity
     * closure - it points at the site the copy replaced, which is not a node in the graph.
     */
    source: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS).optional(),
    /**
     * The phase the author marked it into with `phase("...")` (`phase#2`, or the reserved `unphased`). Comes and goes with the graph
     * `phases` / `phaseEdges` / `exits`: either all four are present (and then **every** step carries one,
     * the partition is total) or all four are absent (a zero-marker script).
     */
    phase: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS).optional(),
    repeat: z.enum(["stack", "serial"]).optional(),
    /**
     * This site was written in by a hole fill: the value is the id of the hole site that filled it (name key `hole#<8 hex digits>`); the hole **own** phase is the hole wrapping it. The timeline draws the filled
     * strokes and regions from it (docs/dynamic-workflow/presentation.md "Holes on the timeline"); on a script never filled it is
     * always absent.
     */
    fill: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS).optional(),
  })
  .strict();

export type CreateWorkflowStep = z.infer<typeof CreateWorkflowStepSchema>;

// Lane = one actor (plus one workspace lane). Multiplicity no longer hangs on lanes (it was families ->
// nesting): lanes are no longer rendered; a family member count is expressed by the participant `member` / `many`.
export const CreateWorkflowLaneSchema = z
  .object({
    id: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
    name: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS).optional(),
    /** The static shape when `name` is absent and the `agent()` first argument is a template string with holes; mutually exclusive with `name`. */
    namePattern: CreateWorkflowNamePatternSchema.optional(),
    line: z.number().int().positive().optional(),
    column: z.number().int().positive().optional(),
  })
  .strict();

export type CreateWorkflowLane = z.infer<typeof CreateWorkflowLaneSchema>;

// An edge means exactly one thing: runs after. Phase edges and handoff edges share the shape. `back` marks a cycle back edge - drawn exactly
// like any other edge, unlabeled; only layout ranking (back edges stay out of column order) and the frame header cycle count read it. The analyzer
// kind / certainty / exact do not enter the payload; both edge layers went through the same transitive reduction.
export const CreateWorkflowEdgeSchema = z
  .object({
    from: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
    to: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
    back: z.literal(true).optional(),
  })
  .strict();

export type CreateWorkflowEdge = z.infer<typeof CreateWorkflowEdgeSchema>;

/**
 * A phase stream (docs/dynamic-workflow/presentation.md "Streams"): the `from` phase hands things to the `to` phase while both are running -
 * two future phases strung together by a channel. It is **not** runs after, so it enters no `phaseEdges`, carries
 * no `back` (the UI judges direction from station position), and carries no analyzer edge kind.
 */
export const CreateWorkflowStreamSchema = z
  .object({
    from: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
    to: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
  })
  .strict();

export type CreateWorkflowStream = z.infer<typeof CreateWorkflowStreamSchema>;

// A participant = one card on the board second layer: the subagent (or workspace /
// unresolved) that has a step on some lane in some phase. A fan-out family expanded by literal cardinality gets one card per member (`member`); with the cardinality unknown, one `many`
// card stands for all members. `steps` is its steps in this phase - run state aggregates from it, the inspector lists asks from it.
// Array order is the handoff order (set by the analyzer): top to bottom collapsed, left to right expanded; the first card is the opener.
export const CreateWorkflowParticipantSchema = z
  .object({
    /** `${phase}:${lane}`; family members `${phase}:${lane}[${index}]`. */
    id: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
    /** The phase id; always `unphased` when the script has no phase vocabulary (and then `phases` is absent). */
    phase: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
    lane: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
    steps: z
      .array(z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS))
      .min(1)
      .max(CREATE_WORKFLOW_GRAPH_MAX_STEPS),
    member: z
      .object({
        index: z.number().int().nonnegative(),
        of: z.number().int().positive(),
      })
      .strict()
      .optional(),
    many: z.literal(true).optional(),
  })
  .strict();

export type CreateWorkflowParticipant = z.infer<typeof CreateWorkflowParticipantSchema>;

// A handoff = a runs after between participants (the reduced happens-before quotiented by card). `types` is the set of
// artifact types crossing this edge (site-graph data edges): it goes only to the inspector, never onto an arrow.
export const CreateWorkflowHandoffSchema = CreateWorkflowEdgeSchema.extend({
  types: z
    .array(z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS))
    .min(1)
    .max(CREATE_WORKFLOW_GRAPH_MAX_HANDOFF_TYPES)
    .optional(),
}).strict();

export type CreateWorkflowHandoff = z.infer<typeof CreateWorkflowHandoffSchema>;

// Phase = a group of steps the author marked with `phase("...")`. The name is the key (two markers with the same name are the same phase),
// so `name` is the author own word; the synthesized fallback phase `unphased` has **no name** and its display name is localized by the UI
// (same pattern as the workspace/unknown lanes). loc is where the first marker sits.
export const CreateWorkflowPhaseSchema = z
  .object({
    id: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
    name: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS).optional(),
    line: z.number().int().positive().optional(),
    column: z.number().int().positive().optional(),
    /**
     * Other phases **still running** when this phase is entered: the strands they fanned out had not joined yet. Phase-table order,
     * listed phase ids, excluding itself; the whole field is absent when empty (comes and goes with the vocabulary).
     *
     * It is a **node fact**, not an edge - control did not transfer from those phases; the two sides were present at the same time, so it neither
     * enters `phaseEdges` nor joins the edge reduction (the reduction would read it as runs after and cut real edges).
     * The reader is the timeline: it folds the adjacent phases strung by it into a forking "band", with branch tracks above the main line;
     * the sidebar mini track draws its double line segment from it.
     */
    alongside: z
      .array(z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS))
      .min(1)
      .max(CREATE_WORKFLOW_GRAPH_MAX_PHASES)
      .optional(),
    /** This phase was written in by a hole fill: the value is the id of the hole site that filled it (same as `Step.fill`). */
    fill: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS).optional(),
  })
  .strict();

export type CreateWorkflowPhase = z.infer<typeof CreateWorkflowPhaseSchema>;

/** The upper bound of `holes`, the same number as the phase table: one hole is one phase. */
export const CREATE_WORKFLOW_GRAPH_MAX_HOLES = CREATE_WORKFLOW_GRAPH_MAX_PHASES;

// A hole **still open** (docs/dynamic-workflow/authoring.md "Holes"; presentation.md "Holes on the
// timeline"): the timeline draws it as a dashed site, the confirmation window lists it as a chip. A filled hole is not here - its function body is
// already ordinary sites and phases, carrying only the `fill` mark.
export const CreateWorkflowHoleSchema = z
  .object({
    /** The hole site id (name key `hole#<8 hex digits>`), also its id as a phase. */
    siteId: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
    /** The hole literal name. */
    name: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS),
    /** The type argument verbatim (`Verdict`). */
    type: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS),
    /** The id of the phase it was born into (`phases[].id`); comes and goes with the phase vocabulary. */
    phase: z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS).optional(),
    /** A tail hole: `return await hole(...)`, the script ending not yet written. */
    tail: z.literal(true).optional(),
  })
  .strict();

export type CreateWorkflowHole = z.infer<typeof CreateWorkflowHoleSchema>;

// The name is historical (it once held only the causality graph). Three layers: the step layer is sites (keys of run state, no longer drawn); the participant layer
// is per-phase cards and handoffs (causal facts quotiented by card); the phase layer is control-flow facts (the phase quotient of the control-flow graph). The bridges between layers
// are `Participant.phase` / `Participant.steps`, `Step.phase` and `exits`.
export const CreateWorkflowCausalityGraphSchema = z
  .object({
    steps: z.array(CreateWorkflowStepSchema).max(CREATE_WORKFLOW_GRAPH_MAX_STEPS),
    lanes: z.array(CreateWorkflowLaneSchema).max(CREATE_WORKFLOW_GRAPH_MAX_LANES),
    participants: z
      .array(CreateWorkflowParticipantSchema)
      .max(CREATE_WORKFLOW_GRAPH_MAX_PARTICIPANTS),
    handoffs: z.array(CreateWorkflowHandoffSchema).max(CREATE_WORKFLOW_GRAPH_MAX_HANDOFFS),
    /**
     * The phase vocabulary, **all or nothing** with `phaseEdges`, `exits`, `Step.phase`: on a zero-marker script all four are
     * absent, and the UI view-switch condition is exactly "is the vocabulary present". Over the bound it is absent as a whole too (+ `truncated`)
     * - a phase graph cut in half would lie. A zero-member phase (a marker with no step) is still in the table: control flow passes through it.
     */
    phases: z.array(CreateWorkflowPhaseSchema).max(CREATE_WORKFLOW_GRAPH_MAX_PHASES).optional(),
    phaseEdges: z
      .array(CreateWorkflowEdgeSchema)
      .max(CREATE_WORKFLOW_GRAPH_MAX_PHASE_EDGES)
      .optional(),
    /**
     * Phase streams: `data` edges whose two ends are mutually `alongside` in the causality-graph phase quotient (computed at the bounds layer); comes and goes with the vocabulary,
     * absent when the group has none. The timeline uses it to lift the pipeline phases out of the band and line them up as stream tracks.
     */
    phaseStreams: z
      .array(CreateWorkflowStreamSchema)
      .max(CREATE_WORKFLOW_GRAPH_MAX_PHASE_EDGES)
      .optional(),
    /**
     * Phases after which control flow can still complete normally (sources of the edges pointing at the sink terminal in the control-flow-graph phase quotient), phase-table order.
     * The phase view "phase -> return value" arrows read it, so every arrow on that picture is control flow. The group may be empty
     * (the script has no normal completion path); it must never appear alone outside the group.
     */
    exits: z
      .array(z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS))
      .max(CREATE_WORKFLOW_GRAPH_MAX_PHASES)
      .optional(),
    /** Which steps supply the return value (a data fact, for drill-down); absent when the script returns nothing. */
    sink: z
      .array(z.string().min(1).max(CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS))
      .max(CREATE_WORKFLOW_GRAPH_MAX_STEPS)
      .optional(),
    /**
     * Holes still open, in source order (docs/dynamic-workflow/presentation.md "The display contract"). One hole
     * is one phase, so the bound equals the phase table; filled holes are not here - the phases and sites they wrote carry `fill`.
     * The whole field is absent when there are none.
     */
    holes: z.array(CreateWorkflowHoleSchema).max(CREATE_WORKFLOW_GRAPH_MAX_HOLES).optional(),
    truncated: z.boolean().optional(),
  })
  .strict();

export type CreateWorkflowCausalityGraph = z.infer<typeof CreateWorkflowCausalityGraphSchema>;

/**
 * The run declared phase table: the **named** phases in the causality graph,
 * in declaration order. Run state knows only phases already entered; for the sidebar mini track to draw "which stations lie ahead" the table must be
 * handed to the engine at submission and recorded into `run-launched`. Both submission paths (the `CreateWorkflow` tool, a direct hub launch) share this function,
 * so the same script draws the same track on both paths. No graph / no phase vocabulary / only the synthesized `unphased` -> `undefined`
 * (the field absent entirely, not an empty array: the UI draws an implicit station from its absence).
 */
export function createWorkflowPhaseNames(
  graph: Pick<CreateWorkflowCausalityGraph, "phases"> | undefined,
): string[] | undefined {
  return namedPhases(graph)?.map((phase) => phase.name);
}

/**
 * The "running at the same time" table **positionally aligned** with {@link createWorkflowPhaseNames}: `out[i]` is, when the i-th named
 * phase of the declaration table is entered, the indices of the other phases whose strands are still running (indices into that same named-phase table).
 *
 * The index space is the **named phases**, not the causality graph original phase table: unnamed phases (the synthesized `unphased`) are skipped,
 * and references pointing at one, at an unlisted phase, or at itself are dropped with them - handed an out-of-range index, the sidebar would connect "running at the same time"
 * to the wrong station. It enters `run-launched` with `DynamicWorkflowRunSubmitRequest.phaseAlongside`,
 * and the sidebar mini track draws the double line segment for two in-band adjacent stations from it.
 *
 * No graph / no phase vocabulary / no phase carrying alongside -> `undefined` (the field absent entirely, not a string of empty
 * arrays: absent means "this track is a straight line").
 */
export function createWorkflowPhaseAlongside(
  graph: Pick<CreateWorkflowCausalityGraph, "phases"> | undefined,
): number[][] | undefined {
  const named = namedPhases(graph);
  if (named === undefined) return undefined;
  const indexOf = new Map(named.map((phase, index) => [phase.id, index]));
  let any = false;
  const out = named.map((phase, self) => {
    const indexes: number[] = [];
    for (const id of phase.alongside ?? []) {
      const index = indexOf.get(id);
      if (index === undefined || index === self || indexes.includes(index)) continue;
      indexes.push(index);
    }
    any = any || indexes.length > 0;
    return indexes;
  });
  return any ? out : undefined;
}

/** Named phases (declaration order, cut at the bound), `name` already narrowed. */
type CreateWorkflowNamedPhase = CreateWorkflowPhase & { name: string };

/**
 * The table the two functions above share: the **named** phases of the causality graph, declaration order, cut at
 * `CREATE_WORKFLOW_GRAPH_MAX_PHASES`. Extracted into one function precisely so both walk the same filter and land in the same
 * index space - what `phaseAlongside[i]` says must be the station `phaseNames[i]` names.
 */
function namedPhases(
  graph: Pick<CreateWorkflowCausalityGraph, "phases"> | undefined,
): CreateWorkflowNamedPhase[] | undefined {
  if (graph?.phases === undefined) return undefined;
  const named: CreateWorkflowNamedPhase[] = [];
  for (const phase of graph.phases) {
    const name = phase.name;
    if (name === undefined) continue;
    named.push({ ...phase, name });
    if (named.length >= CREATE_WORKFLOW_GRAPH_MAX_PHASES) break;
  }
  return named.length === 0 ? undefined : named;
}

// The two new fields appear only when "a run really started after confirmation"; a diagnostics-only result keeps its original shape.
// Through the explicit schema rather than smuggled via raw: the point of .strict() is that a shape change must be an explicit commit.
export const CreateWorkflowOutputSchema = z
  .object({
    diagnostics: z.array(CreateWorkflowDiagnosticSchema),
    ok: z.boolean(),
    response: z.string(),
    causalityGraph: CreateWorkflowCausalityGraphSchema.optional(),
    /** Present only when a background run started; not a general state field, so it takes only this one literal. */
    status: z.literal("backgrounded").optional(),
    /** Background task id = taskId = runId (both cancel and status query key on it). */
    backgroundTaskId: z.string().min(1).optional(),
    /**
     * Present only when `AmendWorkflow` changes just the concurrency, in place (docs/dynamic-workflow/launch.md "Changing only
     * the parallelism of a live run"): **no** new run, so neither `status: "backgrounded"` nor
     * `backgroundTaskId`; the run is still the one from the call.
     *
     * An explicit block rather than letting consumers guess by shape: "ok with no status" has other origins on this tool
     * ("typecheck only" when there is no run port). The numbers are absolute; `maxConcurrency === defaultConcurrency` means
     * "this run has no bound of its own".
     *
     * Note: this fact does **not cross v4**: the protocol `toolOutputSchema` carries only `text` / `display` / `truncated`,
     * so it serves the CLI/TUI, in-process consumers and contract tests; the desktop UI cannot read it.
     */
    retuned: z
      .object({
        runId: z.string().min(1),
        maxConcurrency: z.number().int().positive(),
        previous: z.number().int().positive(),
        defaultConcurrency: z.number().int().positive(),
      })
      .strict()
      .optional(),
    /**
     * Which hole `FillWorkflowHole` filled (docs/dynamic-workflow/launch.md "The `FillWorkflowHole` tool"):
     * the site id and **name**, plus the draft path and line number. Present on success and refusal alike, and it **crosses v4** - the display projection carries it verbatim,
     * and the tool line names itself from it. It cannot be read from the line input: the transcript stores the model own input, and the `hole` block
     * `resolveInput` backfills is visible only to permission rules and the handler, never reaching the line (first live relay test 2026-09-28: the line title came out as the hole site id).
     */
    fill: z
      .object({
        siteId: z.string().min(1).max(64),
        name: z.string().min(1).max(128),
        draftPath: z.string().min(1).optional(),
        line: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type CreateWorkflowOutput = z.infer<typeof CreateWorkflowOutputSchema>;

export const CreateWorkflowOutputJsonSchema = toToolJsonSchema(CreateWorkflowOutputSchema);
