// ============================================================
// The tool card display payload of CreateWorkflow (a member of toolCallDisplaySchema in rows.ts)
// ============================================================
// Split out of rows.ts: the two schema segments, workflow display + causality graph, pushed rows.ts over the max-lines limit,
// and they are a self-consistent vocabulary (the same precedent as workspace-hook-review.ts: a feature-level schema becomes its own module).

import { z } from "zod";

// The CreateWorkflow display is a bounded projection independent of the model text; both the number of diagnostics and the length of a single message must be
// length-limited at the protocol boundary, to keep type-check results from expanding continuous/replayable messages into an unbounded payload.
// The same goes for causalityGraph: the counts of steps / lanes / edges and the label lengths are already limited at the tool output boundary, and here the
// same set of upper bounds is mirrored. The graph's vocabulary is deliberately small: participant cards + one kind of arrow (runs after, `back` marks only back edges) +
// phase modules + return-value markers; the analyzer's kind / certainty / exact / region do not enter the payload. Handoff edges are causal facts taken as a quotient by subagent, and the edges of the phase layer
// are the phase quotient of the control-flow graph; step / lane serve only as keys for run state and the inspector, and are no longer drawn into the graph.
//
// The shape that can be obtained statically only when the name is formed at runtime (`` agent(`researcher${i + 1}`) ``): the literal before the first hole
// (head) and the literal after the last hole (tail). At least one is present, and both are already trimmed and contain meaningful characters.
// Carries only **data**: the ellipsis rendered as "researcher..." is added by name-pattern.ts at render time, and no copy text is stored in the projection
// (the same reasoning as the anonymous fallback; see the head of lane-name.ts).
const namePatternSchema = z
  .object({
    head: z.string().min(1).max(128).optional(),
    tail: z.string().min(1).max(128).optional(),
  })
  .strict();

// One edge = runs after; handoff edges and phase edges have the same shape. `back` marks only loop back edges (read by layout ranking and cycle counting),
// and it is drawn the same as other edges.
const workflowEdgeSchema = z
  .object({
    from: z.string().min(1).max(64),
    to: z.string().min(1).max(64),
    back: z.literal(true).optional(),
  })
  .strict();

const toolCallCreateWorkflowCausalityGraphSchema = z
  .object({
    steps: z
      .array(
        z
          .object({
            id: z.string().min(1).max(64),
            // `hole`: the station of an open blank itself (docs/dynamic-workflow/presentation.md "Holes on the timeline"),
            // with the lane always `main` and the phase being the blank's own phase (no members); the run's `holes[]` connect to it by siteId.
            // Kept in sync with CREATE_WORKFLOW_STEP_KINDS in contracts.
            kind: z.enum(["ask", "world-read", "hole"]),
            label: z.string().min(1).max(128),
            // The static shape of that name when an inline `agent()` receiver makes the label fall to the fallback string.
            labelPattern: namePatternSchema.optional(),
            line: z.number().int().positive().optional(),
            column: z.number().int().positive().optional(),
            lane: z.string().min(1).max(64),
            lanes: z.array(z.string().min(1).max(64)).max(32).optional(),
            // The id of the site it was expanded from, appearing only on copies expanded by a may-set lane (the association key of the live overlay);
            // adding a field is additive, and an old payload without it passes .strict() as usual.
            source: z.string().min(1).max(64).optional(),
            // The phase the author drew in with a `phase("...")` marker.
            // Enters and leaves together with the graph's phases / phaseEdges / exits: all present or all absent.
            phase: z.string().min(1).max(64).optional(),
            repeat: z.enum(["stack", "serial"]).optional(),
            // This site was written in by some fill (docs/dynamic-workflow/presentation.md "Holes on the timeline"):
            // the value is that blank's site id (name key `hole#<8 hex digits>`); on the blank's **own** phase / station it is the blank wrapping
            // it (the nesting relation is only here, not in the id). The timeline draws the fill's head and region from the same-named key on the phase, and this one on a step
            // is inspector material. additive: an old payload without it passes .strict() as usual.
            fill: z.string().min(1).max(64).optional(),
          })
          .strict(),
      )
      .max(64),
    lanes: z
      .array(
        z
          .object({
            id: z.string().min(1).max(64),
            name: z.string().min(1).max(128).optional(),
            // The static shape when `name` is absent and the first argument of agent() is a template string with holes; mutually exclusive with name.
            namePattern: namePatternSchema.optional(),
            line: z.number().int().positive().optional(),
            column: z.number().int().positive().optional(),
          })
          .strict(),
      )
      .max(32),
    // Participants = one subagent card per phase (workspace / unresolved have the same shape); array order is handoff order, and the first is the opener.
    // The fan-out family expands into members by literal cardinality, and when the cardinality is unknown, one many card.
    participants: z
      .array(
        z
          .object({
            id: z.string().min(1).max(64),
            phase: z.string().min(1).max(64),
            lane: z.string().min(1).max(64),
            steps: z.array(z.string().min(1).max(64)).min(1).max(64),
            member: z
              .object({ index: z.number().int().nonnegative(), of: z.number().int().positive() })
              .strict()
              .optional(),
            many: z.literal(true).optional(),
          })
          .strict(),
      )
      .max(64),
    // Handoff = runs after between participants; types are the artifact types crossing it (inspector material, not put on the arrow).
    handoffs: z
      .array(
        workflowEdgeSchema
          .extend({ types: z.array(z.string().min(1).max(128)).min(1).max(8).optional() })
          .strict(),
      )
      .max(256),
    // Phase vocabulary: the grouping structure imposed by the author, with the main view taking it as nodes. All-or-nothing with phaseEdges / exits / Step.phase:
    // a zero-marker script is wholly absent, and the UI falls back to the step/lane view accordingly. Zero-member phases are also in the table.
    // `unphased` has no name, and the display name is localized by the UI.
    phases: z
      .array(
        z
          .object({
            id: z.string().min(1).max(64),
            name: z.string().min(1).max(128).optional(),
            line: z.number().int().positive().optional(),
            column: z.number().int().positive().optional(),
            // Other phases still running when this phase was entered (their strand has not yet joined), in phase table order, excluding itself,
            // absent when empty. A node fact rather than an edge: control did not transfer from there, so it does not go into phaseEdges.
            // The timeline accordingly folds adjacent phases into one forked "band", and the sidebar mini track draws a double segment.
            alongside: z.array(z.string().min(1).max(64)).min(1).max(32).optional(),
            // This phase was written in by some fill: the value is that blank's site id. The timeline folds consecutive stations of the same `fill` into
            // one segment of "fill head + region" (docs/dynamic-workflow/presentation.md "Holes on the timeline").
            fill: z.string().min(1).max(64).optional(),
          })
          .strict(),
      )
      .max(32)
      .optional(),
    phaseEdges: z.array(workflowEdgeSchema).max(128).optional(),
    // Phase streams (docs/dynamic-workflow/presentation.md "Streams"): data edges whose two ends are alongside each other,
    // with only {from, to}: not runs after, not into phaseEdges, no back. Enters and leaves together with the vocabulary.
    phaseStreams: z
      .array(z.object({ from: z.string().min(1).max(64), to: z.string().min(1).max(64) }).strict())
      .max(128)
      .optional(),
    // Still-open blanks, in source order (docs/dynamic-workflow/authoring.md "Holes"): a blank is a phase (id =
    // site id, name = literal), so it is also in `phases`; this table only adds the two things the phase table cannot say: that it is a blank,
    // the original text of its type; plus `tail` (it is the tail of the script: the track runs 40px more after it before fading out). Blanks already filled are not here.
    holes: z
      .array(
        z
          .object({
            siteId: z.string().min(1).max(64),
            name: z.string().min(1).max(128),
            type: z.string().min(1).max(128),
            phase: z.string().min(1).max(64).optional(),
            tail: z.boolean().optional(),
          })
          .strict(),
      )
      .max(32)
      .optional(),
    // The phases after which control flow can complete normally (the "phase -> return value" arrow of the phase view); may be an empty array within the group.
    exits: z.array(z.string().min(1).max(64)).max(32).optional(),
    sink: z.array(z.string().min(1).max(64)).max(64).optional(),
    truncated: z.boolean().optional(),
  })
  .strict();
export type ToolCallCreateWorkflowCausalityGraph = z.infer<
  typeof toolCallCreateWorkflowCausalityGraphSchema
>;

export const toolCallCreateWorkflowDisplaySchema = z
  .object({
    kind: z.literal("create_workflow"),
    ok: z.boolean(),
    errorCount: z.number().int().nonnegative(),
    diagnostics: z
      .array(
        z
          .object({
            line: z.number().int().nonnegative(),
            column: z.number().int().nonnegative(),
            code: z.number().int().nonnegative(),
            message: z.string().min(1).max(2_048),
          })
          .strict(),
      )
      .max(100),
    causalityGraph: toolCallCreateWorkflowCausalityGraphSchema.optional(),
    truncated: z.boolean().optional(),
    // Which blank the FillWorkflowHole row fills (docs/dynamic-workflow/presentation.md "The fill row"): the site id,
    // **name**, draft path and line number. The row names itself by it, and the card's join accumulates the head's label by it: the transcript stores only the model's own
    // input, and the `hole` block back-filled by resolveInput cannot reach the row, so the name must travel with the display. Present for both success and rejection.
    fill: z
      .object({
        siteId: z.string().min(1).max(64),
        name: z.string().min(1).max(128),
        draftPath: z.string().min(1).max(1_024).optional(),
        line: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type ToolCallCreateWorkflowDisplay = z.infer<typeof toolCallCreateWorkflowDisplaySchema>;
