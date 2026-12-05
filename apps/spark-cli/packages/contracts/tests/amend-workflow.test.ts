import { describe, expect, it } from "vitest";
import {
  AMEND_WORKFLOW_TOOL_NAME,
  AmendWorkflowInputJsonSchema,
  AmendWorkflowInputSchema,
  isAmendWorkflowOwnedPredecessor,
} from "../src/tools/amend-workflow.js";

// docs/dynamic-workflow/launch.md "The `AmendWorkflow` tool": the model face requires only run_id; omitting any other field
// reuses the predecessor (script included, see "Keeping the predecessor script"); `predecessor` is the fact block resolveInput
// backfills - the runtime schema accepts it, the model-face JSON schema does not list it.
describe("AmendWorkflowInputSchema", () => {
  const SCRIPT = 'return await agent("a").ask<string>("go");';

  it("names the tool and accepts the model-facing shape", () => {
    expect(AMEND_WORKFLOW_TOOL_NAME).toBe("AmendWorkflow");
    const input = { run_id: "dwfrun-prev", script: SCRIPT };
    expect(AmendWorkflowInputSchema.parse(input)).toEqual(input);
    expect(AmendWorkflowInputSchema.parse({ ...input, name: "second pass" })).toEqual({
      ...input,
      name: "second pass",
    });
  });

  it("accepts the resolved predecessor block and rejects a malformed one", () => {
    const resolved = {
      run_id: "dwfrun-prev",
      script: SCRIPT,
      predecessor: { name: "triage", status: "running", owned_by_this_session: true },
    };
    expect(AmendWorkflowInputSchema.parse(resolved)).toEqual(resolved);
    expect(
      AmendWorkflowInputSchema.safeParse({
        ...resolved,
        predecessor: { status: "stopped", stop_reason: "superseded", owned_by_this_session: false },
      }).success,
    ).toBe(true);
    expect(
      AmendWorkflowInputSchema.safeParse({ ...resolved, predecessor: { status: "flying" } })
        .success,
    ).toBe(false);
  });

  // A call omitting script, backfilled by resolveInput, carries the predecessor script and this flag; the flag has only the "present means true" value.
  it("accepts script_inherited on the resolved predecessor, only as true", () => {
    const resolved = {
      run_id: "dwfrun-prev",
      script: SCRIPT,
      predecessor: { status: "completed", owned_by_this_session: true, script_inherited: true },
    };
    expect(AmendWorkflowInputSchema.parse(resolved)).toEqual(resolved);
    expect(
      AmendWorkflowInputSchema.safeParse({
        ...resolved,
        predecessor: { ...resolved.predecessor, script_inherited: false },
      }).success,
    ).toBe(false);
  });

  // "This amendment introduced providers the predecessor never used": a non-empty provider id list, present only when there are new ones;
  // present means this session run loses confirmation-free status (the permission service and the not_live fallback read the same predicate).
  it("accepts introduces_providers on the resolved predecessor and lets it end the exemption", () => {
    const owned = { status: "completed" as const, owned_by_this_session: true };
    const resolved = {
      run_id: "dwfrun-prev",
      script: SCRIPT,
      predecessor: { ...owned, introduces_providers: ["openai"] },
    };
    expect(AmendWorkflowInputSchema.parse(resolved)).toEqual(resolved);
    expect(
      AmendWorkflowInputSchema.safeParse({
        ...resolved,
        predecessor: { ...owned, introduces_providers: [] },
      }).success,
    ).toBe(false);
    expect(isAmendWorkflowOwnedPredecessor(owned)).toBe(true);
    expect(isAmendWorkflowOwnedPredecessor(resolved.predecessor)).toBe(false);
  });

  // The three states of subagent selection (docs/dynamic-workflow/launch.md): omitted = inherit the predecessor, null = back to the session model,
  // a string = set. The runtime schema accepts all three - normalizing into a canonical-form string is resolveInput work.
  it("accepts the three states of subagent_model and rejects a blank string", () => {
    const input = { run_id: "dwfrun-prev", script: SCRIPT };
    expect(AmendWorkflowInputSchema.parse({ ...input, subagent_model: null })).toEqual({
      ...input,
      subagent_model: null,
    });
    expect(
      AmendWorkflowInputSchema.parse({ ...input, subagent_model: "  zhipu/glm-5.3  " }),
    ).toEqual({ ...input, subagent_model: "zhipu/glm-5.3" });
    expect(AmendWorkflowInputSchema.safeParse({ ...input, subagent_model: "   " }).success).toBe(
      false,
    );
  });

  it("requires run_id, leaves script optional, and rejects the legacy resume_from spelling", () => {
    expect(AmendWorkflowInputSchema.safeParse({ script: SCRIPT }).success).toBe(false);
    // Omitting script = reusing the predecessor script: a settings-only amendment need not recopy the whole script.
    expect(AmendWorkflowInputSchema.parse({ run_id: "dwfrun-prev" })).toEqual({
      run_id: "dwfrun-prev",
    });
    expect(AmendWorkflowInputSchema.parse({ run_id: "dwfrun-prev", max_concurrency: 2 })).toEqual({
      run_id: "dwfrun-prev",
      max_concurrency: 2,
    });
    // Given, it must be a script: an empty string is not "omitted".
    expect(AmendWorkflowInputSchema.safeParse({ run_id: "dwfrun-prev", script: "" }).success).toBe(
      false,
    );
    expect(AmendWorkflowInputSchema.safeParse({ run_id: "", script: SCRIPT }).success).toBe(false);
    expect(
      AmendWorkflowInputSchema.safeParse({
        run_id: "dwfrun-prev",
        script: SCRIPT,
        resume_from: "x",
      }).success,
    ).toBe(false);
  });

  // docs/dynamic-workflow/launch.md "Script files": an amendment script comes from at most one source (`path` is the norm; giving neither
  // = reusing the predecessor script). "Not both" lives in `validateInput`, not the schema - after normalization,
  // `script` and `path` present together is a legal execution state, so the runtime schema must allow either to be absent, or both present.
  it("takes the revision either inline or as a file, and carries the resolved line offset", () => {
    const byPath = { run_id: "dwfrun-prev", path: ".spark/workflow-drafts/x.dwf.ts" };
    expect(AmendWorkflowInputSchema.parse(byPath)).toEqual(byPath);
    const resolved = { ...byPath, script: SCRIPT, script_line_offset: 4 };
    expect(AmendWorkflowInputSchema.parse(resolved)).toEqual(resolved);
    expect(AmendWorkflowInputSchema.safeParse({ ...byPath, script_line_offset: -1 }).success).toBe(
      false,
    );
  });

  it("keeps predecessor out of the model-facing JSON schema", () => {
    const schema = AmendWorkflowInputJsonSchema as {
      properties?: Record<string, unknown>;
      required?: string[];
      additionalProperties?: boolean;
    };
    // `max_concurrency` and `subagent_model` are the fourth and fifth model-visible fields;
    // （docs/dynamic-workflow/concurrency.md「Two bounds on a run」、docs/dynamic-workflow/launch.md）；
    // `predecessor` is still overwritten by resolveInput and never enters the schema.
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual([
      "max_concurrency",
      "name",
      "path",
      "run_id",
      "script",
      "subagent_model",
    ]);
    // `run_id` is the only required field: at-most-one-source is enforced by validateInput; the schema cannot express the refinement.
    expect(schema.required).toEqual(["run_id"]);
    expect(schema.additionalProperties).toBe(false);
  });
});
