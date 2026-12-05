import { describe, expect, it } from "vitest";
import { ModelRetryBudget, modelNetworkStatusEventJsonSchema } from "../src/model/index.js";
import {
  getCurrentModelInvocationContext,
  runWithModelInvocationContext,
} from "../src/model/invocation-context.js";

// docs/dynamic-workflow/concurrency.md "Unbounded retries for workflow traffic": the retry-budget tier is a runtime-only field;
// status events express unbounded with maxAttempts = 0, so the protocol schema lower bound is 0.
describe("ModelRetryBudget", () => {
  it("exposes default, unbounded and single-attempt budget tiers", () => {
    // The single-attempt budget was added when accelerator failure fallback merged in; keep the workflow unbounded budget, and never let an old enum assertion exclude the new tier.
    expect(ModelRetryBudget).toEqual({
      Default: "default",
      Unbounded: "unbounded",
      SingleAttempt: "single-attempt",
    });
  });

  it("is a runtime-only request field and stays out of the model request JSON schema", async () => {
    const { modelTextRequestJsonSchema } = await import("../src/model/index.js");
    const properties = (modelTextRequestJsonSchema as { properties: Record<string, unknown> })
      .properties;
    expect(properties).not.toHaveProperty("modelRetryBudget");
    expect(properties).not.toHaveProperty("modelRequestSessionType");
  });

  it("allows maxAttempts = 0 (unbounded marker) in the network status schema", () => {
    const properties = (
      modelNetworkStatusEventJsonSchema as { properties: Record<string, { minimum?: number }> }
    ).properties;
    expect(properties.maxAttempts?.minimum).toBe(0);
    // attempt still starts at 1: only the budget total has the "unbounded" sentinel.
    expect(properties.attempt?.minimum).toBe(1);
  });

  it("travels with the model invocation context", () => {
    const seen = runWithModelInvocationContext(
      { modelRetryBudget: ModelRetryBudget.Unbounded },
      () => getCurrentModelInvocationContext()?.modelRetryBudget,
    );
    expect(seen).toBe("unbounded");
    expect(getCurrentModelInvocationContext()).toBeUndefined();
  });
});
