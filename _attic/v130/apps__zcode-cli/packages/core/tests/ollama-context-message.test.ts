import { describe, expect, it } from "vitest";
import { isModelContextExceededError } from "../src/runtime/helpers/model-errors.js";

describe("isModelContextExceededError Ollama wording", () => {
  const text =
    "the prompt is longer than the context length currently available to the model; shorten the prompt, adjust the context length in settings, or use a model with a longer context length";
  it("recognises the Ollama message on a plain error and on a wrapped cause", () => {
    expect(isModelContextExceededError(new Error(text))).toBe(true);
    expect(isModelContextExceededError({ message: "wrapper", cause: new Error(text) })).toBe(true);
  });
  it("does not flag unrelated 400s", () => {
    expect(isModelContextExceededError(new Error("invalid tool schema"))).toBe(false);
  });
});
