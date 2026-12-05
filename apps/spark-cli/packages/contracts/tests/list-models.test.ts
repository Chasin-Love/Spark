import { describe, expect, it } from "vitest";
import {
  LIST_MODELS_TOOL_NAME,
  ListModelsInputJsonSchema,
  ListModelsInputSchema,
  ListModelsOutputSchema,
} from "../src/tools/list-models.js";

// docs/dynamic-workflow/launch.md: the discovery face of dwf selection. Read-only, no input, and every output row can fill
// `subagent_model` verbatim.
describe("ListModels contract", () => {
  it("names the tool exactly as it registers and takes no input", () => {
    expect(LIST_MODELS_TOOL_NAME).toBe("ListModels");
    expect(ListModelsInputSchema.parse({})).toEqual({});
    // No filtering / pagination knobs: one more knob is one more place for the model to think "not fully listed".
    expect(ListModelsInputSchema.safeParse({ provider: "zhipu" }).success).toBe(false);
    const schema = ListModelsInputJsonSchema as {
      properties?: Record<string, unknown>;
      additionalProperties?: boolean;
    };
    expect(Object.keys(schema.properties ?? {})).toEqual([]);
    expect(schema.additionalProperties).toBe(false);
  });

  it("round-trips a catalog with a current model and keeps optional facts absent", () => {
    const output = {
      current: "zhipu/glm-5.3",
      models: [
        {
          id: "zhipu/glm-5.3",
          providerId: "zhipu",
          modelId: "glm-5.3",
          providerLabel: "Zhipu",
          reasoningLevels: ["low", "high"],
          defaultReasoningLevel: "high",
          contextWindow: 200_000,
        },
        // A model with no reasoning levels is an **empty array**, not absent: the read side learns from it that accepting `$level` would be wrong.
        { id: "anthropic/haiku", providerId: "anthropic", modelId: "haiku", reasoningLevels: [] },
      ],
    };
    const parsed = ListModelsOutputSchema.parse(output);
    expect(parsed).toEqual(output);
    expect("providerLabel" in parsed.models[1]!).toBe(false);
    expect("disabledReason" in parsed.models[1]!).toBe(false);
  });

  it("keeps current absent when nothing in the catalog matches the session model", () => {
    const parsed = ListModelsOutputSchema.parse({ models: [] });
    expect("current" in parsed).toBe(false);
  });

  it("stays strict about unknown keys on an entry", () => {
    expect(
      ListModelsOutputSchema.safeParse({
        models: [{ id: "a/b", providerId: "a", modelId: "b", reasoningLevels: [], tier: "lite" }],
      }).success,
    ).toBe(false);
  });
});
