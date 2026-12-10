import { describe, expect, it } from "vitest";
import {
  CREATE_WORKFLOW_GRAPH_MAX_HANDOFF_TYPES,
  CREATE_WORKFLOW_GRAPH_MAX_HANDOFFS,
  CREATE_WORKFLOW_GRAPH_MAX_PARTICIPANTS,
  CREATE_WORKFLOW_GRAPH_MAX_PHASE_EDGES,
  CREATE_WORKFLOW_GRAPH_MAX_PHASES,
  CREATE_WORKFLOW_GRAPH_MAX_STEPS,
  CreateWorkflowCausalityGraphSchema,
  CreateWorkflowHandoffSchema,
  CreateWorkflowParticipantSchema,
  CreateWorkflowInputJsonSchema,
  CreateWorkflowInputSchema,
  CreateWorkflowOutputJsonSchema,
  CreateWorkflowOutputSchema,
  createWorkflowPhaseAlongside,
  createWorkflowPhaseNames,
  type CreateWorkflowOutput,
} from "../src/tools/create-workflow.js";

const DIAGNOSTICS_ONLY: CreateWorkflowOutput = {
  diagnostics: [{ code: 2322, column: 7, line: 1, message: "Type error" }],
  ok: false,
  response: "The script does not typecheck.",
};

describe("CreateWorkflowOutputSchema — backgrounded run", () => {
  it("keeps accepting the diagnostics-only result unchanged", () => {
    // The bad-script path is completely unchanged: the handler returns the diagnostics directly, never starts or creates a run, so both new fields are absent.
    const parsed = CreateWorkflowOutputSchema.parse(DIAGNOSTICS_ONLY);
    expect(parsed).toEqual(DIAGNOSTICS_ONLY);
    expect("status" in parsed).toBe(false);
    expect("backgroundTaskId" in parsed).toBe(false);
  });

  it("accepts status + backgroundTaskId when a run was started", () => {
    const output = {
      diagnostics: [],
      ok: true,
      response: "Workflow started.",
      status: "backgrounded" as const,
      backgroundTaskId: "dwf_run_01H",
    };
    expect(CreateWorkflowOutputSchema.parse(output)).toEqual(output);
  });

  it("admits only the backgrounded literal as a status", () => {
    // status is the sole signal of "this call started a background run", not a general state field:
    // values like running/completed must be refused, or executor-side dispatch would rely on guessing.
    for (const status of ["running", "completed", "failed", ""]) {
      expect(CreateWorkflowOutputSchema.safeParse({ ...DIAGNOSTICS_ONLY, status }).success).toBe(
        false,
      );
    }
  });

  it("requires backgroundTaskId to be a non-empty string", () => {
    for (const backgroundTaskId of ["", 42, null]) {
      expect(
        CreateWorkflowOutputSchema.safeParse({ ...DIAGNOSTICS_ONLY, backgroundTaskId }).success,
      ).toBe(false);
    }
  });

  it("stays strict about unknown keys", () => {
    // The point of .strict() is that a shape change must be an explicit schema commit, never smuggled through raw.
    expect(
      CreateWorkflowOutputSchema.safeParse({ ...DIAGNOSTICS_ONLY, runId: "smuggled" }).success,
    ).toBe(false);
  });

  it("carries both new fields into the model-facing JSON schema", () => {
    const properties = (CreateWorkflowOutputJsonSchema as { properties?: Record<string, unknown> })
      .properties;
    expect(Object.keys(properties ?? {})).toEqual(
      expect.arrayContaining(["diagnostics", "ok", "response", "status", "backgroundTaskId"]),
    );
    // Both fields are optional: required keeps only today three.
    const required = (CreateWorkflowOutputJsonSchema as { required?: string[] }).required ?? [];
    expect(required).not.toContain("status");
    expect(required).not.toContain("backgroundTaskId");
  });
});

// docs/dynamic-workflow/launch.md "The `CreateWorkflow` tool": revising is AmendWorkflow work, and CreateWorkflow
// has no predecessor field - `.strict()` makes the old `resume_from` a visible schema error instead of being silently ignored into
// a full-price rerun.
describe("CreateWorkflowInputSchema — no predecessor field", () => {
  const SCRIPT = 'return await agent("a").ask<string>("go");';

  it("rejects resume_from in every spelling", () => {
    for (const key of ["resume_from", "resumeFrom", "run_id"]) {
      expect(
        CreateWorkflowInputSchema.safeParse({ script: SCRIPT, [key]: "dwfrun-prev" }).success,
      ).toBe(false);
    }
  });

  // Subagent selection (docs/dynamic-workflow/launch.md): the model face takes a loose string, normalization left to
  // resolveInput. A blank string is an error - it would make "set but unclear" and "unset" look identical on the confirmation window.
  it("takes subagent_model as an optional trimmed non-empty string", () => {
    expect(CreateWorkflowInputSchema.parse({ script: SCRIPT })).toEqual({ script: SCRIPT });
    expect(
      CreateWorkflowInputSchema.parse({ script: SCRIPT, subagent_model: "  glm-5.3-flash  " }),
    ).toEqual({ script: SCRIPT, subagent_model: "glm-5.3-flash" });
    expect(
      CreateWorkflowInputSchema.safeParse({ script: SCRIPT, subagent_model: "   " }).success,
    ).toBe(false);
    expect(
      CreateWorkflowInputSchema.safeParse({ script: SCRIPT, subagent_model: null }).success,
    ).toBe(false);
  });
});

// docs/dynamic-workflow/launch.md "Script files": the third source `path` and the top-level `args` that only follows it,
// plus two backfilled facts. XOR and "args only follows path" both live in validateInput - after normalization, `script` and
// `path` / `saved` present together is a legal execution state, and the schema must have room for it.
describe("CreateWorkflowInputSchema — the file sources", () => {
  const SCRIPT = 'return await agent("a").ask<string>("go");';

  it("lists `path` and `args` for the model and hides the resolved facts", () => {
    const properties = (CreateWorkflowInputJsonSchema as { properties?: Record<string, unknown> })
      .properties;
    expect(Object.keys(properties ?? {}).sort()).toEqual([
      "args",
      "max_concurrency",
      "name",
      "path",
      "saved",
      "script",
      "subagent_model",
    ]);
    // saved.draft likewise exists only in the normalized runtime input.
    const saved = (properties?.saved as { properties?: Record<string, unknown> } | undefined)
      ?.properties;
    expect(saved).not.toHaveProperty("draft");
  });

  it("accepts the normalized shape a `path` call resolves to", () => {
    const resolved = {
      script: SCRIPT,
      path: "/repo/.spark/workflow-drafts/x.dwf.ts",
      args: { depth: 3 },
      script_line_offset: 5,
    };
    expect(CreateWorkflowInputSchema.parse(resolved)).toEqual(resolved);
    expect(CreateWorkflowInputSchema.safeParse({ path: "" }).success).toBe(false);
    expect(CreateWorkflowInputSchema.safeParse({ path: "a", script_line_offset: -1 }).success).toBe(
      false,
    );
  });

  it("accepts the normalized shape a `saved` call resolves to, draft included", () => {
    const resolved = {
      name: "nightly",
      script: SCRIPT,
      saved: {
        name: "nightly",
        args: { depth: 3 },
        path: "/repo/.spark/workflows/nightly.dwf.ts",
        scope: "project" as const,
        draft: "/repo/.spark/workflow-drafts/nightly.dwf.ts",
      },
      script_line_offset: 3,
    };
    expect(CreateWorkflowInputSchema.parse(resolved)).toEqual(resolved);
  });
});

describe("CreateWorkflowCausalityGraphSchema — withdrawn refined display names", () => {
  // docs/dynamic-workflow/presentation.md: the model refinement was rolled back wholesale, and
  // `refinedLabel` / `refinedName` were deleted from the four-layer schema. Old persisted payloads carrying them are stripped by tool-result-metadata
  // before strict parsing; the schema itself knows nothing of them, and .strict() refuses outright.
  const graph = {
    steps: [
      {
        id: "ask#1",
        kind: "ask" as const,
        label: "ask",
        labelPattern: { head: "研究员" },
        lane: "actor#1",
      },
    ],
    lanes: [{ id: "actor#1", name: "planner" }],
    participants: [
      { id: "unphased:actor#1", phase: "unphased", lane: "actor#1", steps: ["ask#1"] },
    ],
    handoffs: [],
  };

  it("keeps accepting plain graphs byte-for-byte", () => {
    expect(CreateWorkflowCausalityGraphSchema.parse(graph)).toEqual(graph);
  });

  it("rejects refinedLabel on steps and refinedName on lanes", () => {
    expect(
      CreateWorkflowCausalityGraphSchema.safeParse({
        ...graph,
        steps: [{ ...graph.steps[0], refinedLabel: "调研市场行情" }],
      }).success,
    ).toBe(false);
    expect(
      CreateWorkflowCausalityGraphSchema.safeParse({
        ...graph,
        lanes: [{ ...graph.lanes[0], refinedName: "规划者" }],
      }).success,
    ).toBe(false);
  });
});

describe("CreateWorkflowCausalityGraphSchema — phase vocabulary", () => {
  // docs/dynamic-workflow/presentation.md: phases / phaseEdges / exits / Step.phase are an
  // **all-or-nothing** vocabulary set, every piece additive-optional - the payload of a zero-marker script still passes .strict().
  const unphasedGraph = {
    steps: [
      {
        id: "world-read#1",
        kind: "world-read" as const,
        label: "glob *.ts",
        lane: "workspace",
        phase: "unphased",
      },
      {
        id: "ask#1",
        kind: "ask" as const,
        label: "planner",
        lane: "actor#1",
        phase: "phase#1",
      },
    ],
    lanes: [{ id: "workspace" }, { id: "actor#1", name: "planner" }],
    // The second layer: one participant card per phase, handoff edges between cards (docs/dynamic-workflow/presentation.md).
    participants: [
      { id: "unphased:workspace", phase: "unphased", lane: "workspace", steps: ["world-read#1"] },
      { id: "phase#1:actor#1", phase: "phase#1", lane: "actor#1", steps: ["ask#1"] },
    ],
    handoffs: [{ from: "unphased:workspace", to: "phase#1:actor#1" }],
    // `unphased` sorts first and **has no name** (the UI localizes it); an author phase carries a name and the position of its first marker.
    phases: [{ id: "unphased" }, { id: "phase#1", name: "preflight", line: 3, column: 1 }],
    phaseEdges: [{ from: "unphased", to: "phase#1" }],
    // Phases the control flow can finish normally after (the "phase -> return value" arrow of the phase view).
    exits: ["phase#1"],
  };

  it("round-trips the four fields together", () => {
    expect(CreateWorkflowCausalityGraphSchema.parse(unphasedGraph)).toEqual(unphasedGraph);
  });

  it("keeps accepting a payload with no phase field at all", () => {
    // A zero-marker script = a payload with the whole vocabulary absent, passing byte for byte.
    const legacy = {
      steps: [{ ...unphasedGraph.steps[1]!, phase: undefined }],
      lanes: unphasedGraph.lanes,
      // Without phase vocabulary, a participant phase is pinned to `unphased` (and `phases` is absent then).
      participants: [
        { id: "unphased:actor#1", phase: "unphased", lane: "actor#1", steps: ["ask#1"] },
      ],
      handoffs: [],
    };
    delete (legacy.steps[0] as { phase?: string }).phase;
    const parsed = CreateWorkflowCausalityGraphSchema.parse(legacy);
    expect(parsed).toEqual(legacy);
    expect("phases" in parsed).toBe(false);
    expect("phaseEdges" in parsed).toBe(false);
    expect("exits" in parsed).toBe(false);
    expect("phase" in parsed.steps[0]!).toBe(false);
  });

  it("represents an empty-but-present vocabulary", () => {
    // A script with markers but zero steps produces three present-but-empty arrays. The UI view switch is "present **and non-empty**",
    // so an empty vocabulary must be **representable** - the arrays have only .max() ceilings, never a .min(1), or
    // the handler honest passthrough path would be bounced at the contract boundary. `exits` may also be an empty array inside the group
    // (the script has no normal completion path, e.g. an unconditional throw).
    const empty = {
      steps: [],
      lanes: [],
      participants: [],
      handoffs: [],
      phases: [],
      phaseEdges: [],
      exits: [],
    };
    const parsed = CreateWorkflowCausalityGraphSchema.parse(empty);
    expect(parsed).toEqual(empty);
  });

  it("round-trips exits and bounds them at 32 phase ids", () => {
    // exits shares the phase-table ceiling: it is a subset of phase ids, at most as long as the phase table.
    const exits = Array.from(
      { length: CREATE_WORKFLOW_GRAPH_MAX_PHASES },
      (_, i) => `phase#${i + 1}`,
    );
    const parsed = CreateWorkflowCausalityGraphSchema.parse({ ...unphasedGraph, exits });
    expect(parsed.exits).toEqual(exits);
    expect(
      CreateWorkflowCausalityGraphSchema.safeParse({
        ...unphasedGraph,
        exits: [...exits, "phase#33"],
      }).success,
    ).toBe(false);
    // Elements follow the same group id ceiling.
    for (const bad of [[""], ["p".repeat(65)], [42]]) {
      expect(
        CreateWorkflowCausalityGraphSchema.safeParse({ ...unphasedGraph, exits: bad }).success,
      ).toBe(false);
    }
  });

  it("rejects the withdrawn refinedName on phases", () => {
    expect(
      CreateWorkflowCausalityGraphSchema.safeParse({
        ...unphasedGraph,
        phases: [
          unphasedGraph.phases[0]!,
          { ...unphasedGraph.phases[1]!, refinedName: "起飞前检查" },
        ],
      }).success,
    ).toBe(false);
  });

  it("rejects every field of the pre-single-arrow shape", () => {
    // docs/dynamic-workflow/presentation.md "The display contract": a hard break, no optional transition.
    // The analyzer edge kinds / certainty / exact witness bits, the step region / certainty, the lane families
    // and the top-level regions table are no longer part of the payload - .strict() bounces each of them, stopping the producing side from quietly
    // adding them back (old payloads take the existing UI-side safeParse-failure fallback: the whole display treated as absent).
    // docs/dynamic-workflow/presentation.md cut once more: step-level `edges` and `Lane.nesting`
    // have no readers left, and break hard the same way.
    const [step0, step1] = unphasedGraph.steps;
    const [lane0, lane1] = unphasedGraph.lanes;
    const handoff = unphasedGraph.handoffs[0]!;
    const phaseEdge = { from: "unphased", to: "phase#1" };
    const rejected: unknown[] = [
      // The step-level edge field is gone wholesale - even an empty array is an extra key.
      { ...unphasedGraph, edges: [] },
      // The old field on the handoff edge.
      { ...unphasedGraph, handoffs: [{ ...handoff, kind: "data" }] },
      { ...unphasedGraph, handoffs: [{ ...handoff, certainty: "always" }] },
      { ...unphasedGraph, handoffs: [{ ...handoff, exact: true }] },
      { ...unphasedGraph, handoffs: [{ ...handoff, count: 2 }] },
      // The old field on the phase edge.
      { ...unphasedGraph, phaseEdges: [{ ...phaseEdge, kind: "seq" }] },
      { ...unphasedGraph, phaseEdges: [{ ...phaseEdge, certainty: "maybe" }] },
      { ...unphasedGraph, phaseEdges: [{ ...phaseEdge, exact: true }] },
      // The old field on the step.
      { ...unphasedGraph, steps: [{ ...step0, region: "seq#1" }, step1] },
      { ...unphasedGraph, steps: [{ ...step0, certainty: "always" }, step1] },
      // The old fields on the lane: families (before the single arrow) and nesting (before the handoff stack).
      { ...unphasedGraph, lanes: [lane0, { ...lane1, families: ["loop#1"] }] },
      { ...unphasedGraph, lanes: [lane0, { ...lane1, nesting: 1 }] },
      // The top-level regions table - an empty table is an extra key all the same.
      { ...unphasedGraph, regions: [] },
    ];
    for (const graph of rejected) {
      expect(CreateWorkflowCausalityGraphSchema.safeParse(graph).success).toBe(false);
    }
  });

  it("accepts only the literal true for `back` on either edge layer", () => {
    // `back` is a back-edge marker, not a boolean state: false / "yes" are not alternative spellings of "not marked as a back edge".
    // Absent means a forward edge; both edge layers share one shape, so both layers are pinned.
    const edge = { from: "phase#1:actor#1", to: "unphased:workspace" };
    const phaseEdge = { from: "phase#1", to: "unphased" };
    expect(
      CreateWorkflowCausalityGraphSchema.parse({
        ...unphasedGraph,
        handoffs: [{ ...edge, back: true }],
      }).handoffs,
    ).toEqual([{ ...edge, back: true }]);
    expect(
      CreateWorkflowCausalityGraphSchema.parse({
        ...unphasedGraph,
        phaseEdges: [{ ...phaseEdge, back: true }],
      }).phaseEdges,
    ).toEqual([{ ...phaseEdge, back: true }]);
    for (const back of [false, "yes", 1, null]) {
      expect(
        CreateWorkflowCausalityGraphSchema.safeParse({
          ...unphasedGraph,
          handoffs: [{ ...edge, back }],
        }).success,
      ).toBe(false);
      expect(
        CreateWorkflowCausalityGraphSchema.safeParse({
          ...unphasedGraph,
          phaseEdges: [{ ...phaseEdge, back }],
        }).success,
      ).toBe(false);
    }
  });

  it("bounds the vocabulary at 32 phases and 128 phase edges", () => {
    const phase = { id: "phase#1", name: "p" };
    const edge = { from: "phase#1", to: "phase#2", back: true as const };
    expect(
      CreateWorkflowCausalityGraphSchema.safeParse({
        ...unphasedGraph,
        phases: Array.from({ length: CREATE_WORKFLOW_GRAPH_MAX_PHASES }, (_, i) => ({
          ...phase,
          id: `phase#${i + 1}`,
        })),
      }).success,
    ).toBe(true);
    expect(
      CreateWorkflowCausalityGraphSchema.safeParse({
        ...unphasedGraph,
        phases: Array.from({ length: CREATE_WORKFLOW_GRAPH_MAX_PHASES + 1 }, (_, i) => ({
          ...phase,
          id: `phase#${i + 1}`,
        })),
      }).success,
    ).toBe(false);
    expect(
      CreateWorkflowCausalityGraphSchema.safeParse({
        ...unphasedGraph,
        phaseEdges: Array.from({ length: CREATE_WORKFLOW_GRAPH_MAX_PHASE_EDGES + 1 }, () => edge),
      }).success,
    ).toBe(false);
  });

  it("round-trips phase streams and keeps them to {from, to}, at most 128", () => {
    // docs/dynamic-workflow/presentation.md "Streams": the two future phases a channel connects form one
    // phase stream - not runs after, so no `back`, and no analyzer edge kind either.
    const streams = [
      { from: "phase#1", to: "phase#2" },
      { from: "phase#2", to: "phase#3" },
    ];
    const parsed = CreateWorkflowCausalityGraphSchema.parse({
      ...unphasedGraph,
      phaseStreams: streams,
    });
    expect(parsed.phaseStreams).toEqual(streams);
    for (const phaseStreams of [
      [{ from: "phase#1", to: "phase#2", back: true }],
      [{ from: "phase#1", to: "phase#2", kind: "data" }],
      [{ from: "", to: "phase#2" }],
      [{ from: "phase#1", to: "p".repeat(65) }],
      Array.from({ length: CREATE_WORKFLOW_GRAPH_MAX_PHASE_EDGES + 1 }, () => streams[0]),
    ]) {
      expect(
        CreateWorkflowCausalityGraphSchema.safeParse({ ...unphasedGraph, phaseStreams }).success,
      ).toBe(false);
    }
  });

  it("bounds phase ids and names like every other graph string", () => {
    for (const phases of [
      [{ id: "" }],
      [{ id: "p".repeat(65) }],
      [{ id: "phase#1", name: "" }],
      [{ id: "phase#1", name: "长".repeat(129) }],
      [{ id: "phase#1", line: 0 }],
      [{ id: "phase#1", label: "smuggled" }],
    ]) {
      expect(
        CreateWorkflowCausalityGraphSchema.safeParse({ ...unphasedGraph, phases }).success,
      ).toBe(false);
    }
    expect(
      CreateWorkflowCausalityGraphSchema.safeParse({
        ...unphasedGraph,
        steps: [{ ...unphasedGraph.steps[0]!, phase: "p".repeat(65) }],
      }).success,
    ).toBe(false);
  });
});

describe("CreateWorkflowCausalityGraphSchema — participants and handoffs", () => {
  // docs/dynamic-workflow/presentation.md "The display contract": the second layer is subagent-oriented - one participant
  // card per phase (`${phase}:${lane}`, family members adding `[index]`) + handoff edges between cards. Both fields **required**:
  // a zero-participant graph is an empty array, not absent - step-level `edges` slipped out exactly that way, and new fields get no
  // passable absent route.
  const step = (id: string, lane: string, phase: string) => ({
    id,
    kind: "ask" as const,
    label: lane,
    lane,
    phase,
  });
  const graph = {
    steps: [step("ask#1", "actor#1", "phase#1"), step("ask#2", "actor#2", "phase#1")],
    lanes: [
      { id: "actor#1", name: "planner" },
      { id: "actor#2", name: "worker" },
    ],
    participants: [
      { id: "phase#1:actor#1", phase: "phase#1", lane: "actor#1", steps: ["ask#1"] },
      { id: "phase#1:actor#2", phase: "phase#1", lane: "actor#2", steps: ["ask#2"] },
    ],
    handoffs: [{ from: "phase#1:actor#1", to: "phase#1:actor#2" }],
    phases: [{ id: "phase#1", name: "plan" }],
    phaseEdges: [],
    exits: ["phase#1"],
  };
  const [p0, p1] = graph.participants;
  const [h0] = graph.handoffs;

  it("exposes the bounds as constants the handler truncates against", () => {
    expect(CREATE_WORKFLOW_GRAPH_MAX_PARTICIPANTS).toBe(64);
    expect(CREATE_WORKFLOW_GRAPH_MAX_HANDOFFS).toBe(256);
    expect(CREATE_WORKFLOW_GRAPH_MAX_HANDOFF_TYPES).toBe(8);
  });

  it("round-trips participants and handoffs and requires both fields", () => {
    expect(CreateWorkflowCausalityGraphSchema.parse(graph)).toEqual(graph);
    const noParticipants: Record<string, unknown> = { ...graph };
    delete noParticipants.participants;
    const noHandoffs: Record<string, unknown> = { ...graph };
    delete noHandoffs.handoffs;
    expect(CreateWorkflowCausalityGraphSchema.safeParse(noParticipants).success).toBe(false);
    expect(CreateWorkflowCausalityGraphSchema.safeParse(noHandoffs).success).toBe(false);
    // An empty graph: both arrays present and empty.
    expect(
      CreateWorkflowCausalityGraphSchema.parse({
        steps: [],
        lanes: [],
        participants: [],
        handoffs: [],
      }),
    ).toEqual({ steps: [], lanes: [], participants: [], handoffs: [] });
  });

  it("requires at least one step per participant and bounds the list at 64", () => {
    // A card with no step represents no subagent - run state has nothing to aggregate, the inspector no ask to list.
    expect(CreateWorkflowParticipantSchema.safeParse({ ...p0, steps: [] }).success).toBe(false);
    expect(
      CreateWorkflowCausalityGraphSchema.safeParse({
        ...graph,
        participants: [{ ...p0, steps: [] }, p1],
      }).success,
    ).toBe(false);
    const manySteps = Array.from({ length: CREATE_WORKFLOW_GRAPH_MAX_STEPS }, (_, i) => `ask#${i}`);
    expect(CreateWorkflowParticipantSchema.safeParse({ ...p0, steps: manySteps }).success).toBe(
      true,
    );
    expect(
      CreateWorkflowParticipantSchema.safeParse({ ...p0, steps: [...manySteps, "ask#64"] }).success,
    ).toBe(false);
    // step ids follow the same group id ceiling.
    for (const bad of [[""], ["s".repeat(65)], [42]]) {
      expect(CreateWorkflowParticipantSchema.safeParse({ ...p0, steps: bad }).success).toBe(false);
    }
  });

  it("requires id, phase and lane on every participant and rejects extra keys", () => {
    for (const key of ["id", "phase", "lane", "steps"]) {
      const partial: Record<string, unknown> = { ...p0 };
      delete partial[key];
      expect(CreateWorkflowParticipantSchema.safeParse(partial).success).toBe(false);
    }
    // The card display name is looked up from the lane table, never entering the participant; the leftover keys of step-level edges are the same.
    for (const extra of [{ name: "planner" }, { edges: [] }, { nesting: 1 }, { region: "seq#1" }]) {
      expect(CreateWorkflowParticipantSchema.safeParse({ ...p0, ...extra }).success).toBe(false);
    }
    // A script with no phase vocabulary: phase pinned to `unphased`, holding together with `phases` absent.
    expect(
      CreateWorkflowCausalityGraphSchema.safeParse({
        steps: [step("ask#1", "actor#1", "unphased")],
        lanes: [graph.lanes[0]],
        participants: [
          { id: "unphased:actor#1", phase: "unphased", lane: "actor#1", steps: ["ask#1"] },
        ],
        handoffs: [],
      }).success,
    ).toBe(true);
  });

  it("shapes fan-out members as `member: {index ≥ 0, of ≥ 1}` and `many: true`", () => {
    // A literal-cardinality family gets one card per member (ids carry `[index]`); an unknown cardinality gets one `many` card for all.
    const member = { ...p1, id: "phase#1:actor#2[0]", member: { index: 0, of: 3 } };
    expect(CreateWorkflowParticipantSchema.parse(member)).toEqual(member);
    const many = { ...p1, many: true as const };
    expect(CreateWorkflowParticipantSchema.parse(many)).toEqual(many);
    for (const bad of [
      { index: -1, of: 3 },
      { index: 0.5, of: 3 },
      { index: 0, of: 0 },
      { index: 0, of: -1 },
      { index: 0 },
      { of: 3 },
      { index: "0", of: 3 },
      { index: 0, of: 3, label: "smuggled" },
    ]) {
      expect(CreateWorkflowParticipantSchema.safeParse({ ...p1, member: bad }).success).toBe(false);
    }
    // `many` is a marker, not a boolean state: false is not another spelling of "not many".
    for (const many of [false, "yes", 1, null]) {
      expect(CreateWorkflowParticipantSchema.safeParse({ ...p1, many }).success).toBe(false);
    }
  });

  it("bounds the participant list at 64 and the handoff list at 256", () => {
    const participants = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        ...p0,
        id: `phase#1:actor#1[${i}]`,
        member: { index: i, of: n },
      }));
    expect(
      CreateWorkflowCausalityGraphSchema.safeParse({
        ...graph,
        participants: participants(CREATE_WORKFLOW_GRAPH_MAX_PARTICIPANTS),
      }).success,
    ).toBe(true);
    expect(
      CreateWorkflowCausalityGraphSchema.safeParse({
        ...graph,
        participants: participants(CREATE_WORKFLOW_GRAPH_MAX_PARTICIPANTS + 1),
      }).success,
    ).toBe(false);
    const handoffs = (n: number) => Array.from({ length: n }, () => h0);
    expect(
      CreateWorkflowCausalityGraphSchema.safeParse({
        ...graph,
        handoffs: handoffs(CREATE_WORKFLOW_GRAPH_MAX_HANDOFFS),
      }).success,
    ).toBe(true);
    expect(
      CreateWorkflowCausalityGraphSchema.safeParse({
        ...graph,
        handoffs: handoffs(CREATE_WORKFLOW_GRAPH_MAX_HANDOFFS + 1),
      }).success,
    ).toBe(false);
  });

  it("carries 1..8 artifact type names on a handoff, each within the name bound", () => {
    // `types` goes only into the inspector, never onto arrows; present means at least one, at most 8, each under the name ceiling.
    const withTypes = { ...h0, types: ["Plan", "Report"] };
    expect(CreateWorkflowHandoffSchema.parse(withTypes)).toEqual(withTypes);
    expect(CreateWorkflowHandoffSchema.parse({ ...h0, back: true })).toEqual({ ...h0, back: true });
    const max = Array.from({ length: CREATE_WORKFLOW_GRAPH_MAX_HANDOFF_TYPES }, (_, i) => `T${i}`);
    expect(CreateWorkflowHandoffSchema.safeParse({ ...h0, types: max }).success).toBe(true);
    for (const bad of [[], [...max, "T8"], [""], ["长".repeat(129)], [42], "Plan"]) {
      expect(CreateWorkflowHandoffSchema.safeParse({ ...h0, types: bad }).success).toBe(false);
      expect(
        CreateWorkflowCausalityGraphSchema.safeParse({
          ...graph,
          handoffs: [{ ...h0, types: bad }],
        }).success,
      ).toBe(false);
    }
    // A phase edge has no types - it is a control-flow quotient and carries no product.
    expect(
      CreateWorkflowCausalityGraphSchema.safeParse({
        ...graph,
        phaseEdges: [{ from: "phase#1", to: "phase#1", types: ["Plan"] }],
      }).success,
    ).toBe(false);
  });
});

describe("createWorkflowPhaseNames — the declared phase table for run-launched", () => {
  it("returns the named phases in declared order and skips the synthetic unnamed one", () => {
    expect(
      createWorkflowPhaseNames({
        steps: [],
        lanes: [],
        participants: [],
        handoffs: [],
        phases: [{ id: "p1", name: "Research" }, { id: "unphased" }, { id: "p2", name: "Write" }],
      }),
    ).toEqual(["Research", "Write"]);
  });

  it("returns undefined when the graph is absent or declares no phase vocabulary", () => {
    expect(createWorkflowPhaseNames(undefined)).toBeUndefined();
    expect(
      createWorkflowPhaseNames({ steps: [], lanes: [], participants: [], handoffs: [] }),
    ).toBeUndefined();
    expect(
      createWorkflowPhaseNames({
        steps: [],
        lanes: [],
        participants: [],
        handoffs: [],
        phases: [{ id: "unphased" }],
      }),
    ).toBeUndefined();
  });

  it("keeps at most CREATE_WORKFLOW_GRAPH_MAX_PHASES names", () => {
    const phases = Array.from({ length: CREATE_WORKFLOW_GRAPH_MAX_PHASES + 3 }, (_, index) => ({
      id: `p${index}`,
      name: `Phase ${index}`,
    }));
    expect(
      createWorkflowPhaseNames({ steps: [], lanes: [], participants: [], handoffs: [], phases }),
    ).toHaveLength(CREATE_WORKFLOW_GRAPH_MAX_PHASES);
  });
});

describe("createWorkflowPhaseAlongside — the phases a phase was entered beside", () => {
  const empty = { steps: [], lanes: [], participants: [], handoffs: [] };

  it("indexes into the named-phase table, dropping references to unnamed phases", () => {
    // The index space belongs to **named phases**: the synthesized `unphased` leads the table without occupying a slot, so Research is 0,
    // Write is 1, and a reference to `unphased` has nowhere to land and can only be dropped.
    const graph = {
      ...empty,
      phases: [
        { id: "unphased", alongside: ["p1"] },
        { id: "p1", name: "Research", alongside: ["unphased", "p2"] },
        { id: "p2", name: "Write", alongside: ["p1"] },
      ],
    };
    expect(createWorkflowPhaseNames(graph)).toEqual(["Research", "Write"]);
    expect(createWorkflowPhaseAlongside(graph)).toEqual([[1], [0]]);
  });

  it("drops references to unlisted phases and to itself, and dedupes", () => {
    expect(
      createWorkflowPhaseAlongside({
        ...empty,
        phases: [
          { id: "p1", name: "Research", alongside: ["p1", "p9", "p2", "p2"] },
          { id: "p2", name: "Write" },
        ],
      }),
    ).toEqual([[1], []]);
  });

  it("returns undefined when no phase was entered beside another", () => {
    // Absent means "this track is a straight line", so even a string of empty arrays collapses to undefined - including the case where every reference
    // was dropped.
    expect(createWorkflowPhaseAlongside(undefined)).toBeUndefined();
    expect(createWorkflowPhaseAlongside(empty)).toBeUndefined();
    expect(
      createWorkflowPhaseAlongside({ ...empty, phases: [{ id: "unphased", alongside: ["p1"] }] }),
    ).toBeUndefined();
    expect(
      createWorkflowPhaseAlongside({
        ...empty,
        phases: [
          { id: "p1", name: "Research" },
          { id: "p2", name: "Write" },
        ],
      }),
    ).toBeUndefined();
    expect(
      createWorkflowPhaseAlongside({
        ...empty,
        phases: [{ id: "p1", name: "Research", alongside: ["unphased"] }, { id: "unphased" }],
      }),
    ).toBeUndefined();
  });

  it("stops at CREATE_WORKFLOW_GRAPH_MAX_PHASES, with it the references past the cut", () => {
    const phases = Array.from({ length: CREATE_WORKFLOW_GRAPH_MAX_PHASES + 3 }, (_, index) => ({
      id: `p${index}`,
      name: `Phase ${index}`,
      alongside: [`p${index + 1}`],
    }));
    const alongside = createWorkflowPhaseAlongside({ ...empty, phases });
    expect(alongside).toHaveLength(CREATE_WORKFLOW_GRAPH_MAX_PHASES);
    expect(createWorkflowPhaseNames({ ...empty, phases })).toHaveLength(alongside!.length);
    expect(alongside![0]).toEqual([1]);
    // The last station points at the truncated phase: an out-of-range index would link the side panel to a station that does not exist, so it goes with it.
    expect(alongside![CREATE_WORKFLOW_GRAPH_MAX_PHASES - 1]).toEqual([]);
  });
});
