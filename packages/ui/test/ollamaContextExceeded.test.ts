import { describe, expect, it } from "vitest";
import { isContextExceededFailure } from "../../../apps/spark-cli/packages/adapters/src/model/failure-inspection";

const ollama =
  "the prompt is longer than the context length currently available to the model; shorten the prompt, adjust the context length in settings, or use a model with a longer context length";

describe("Ollama context-length rejection is recognised as context exceeded", () => {
  it("plain error message", () => {
    expect(isContextExceededFailure(new Error(ollama))).toBe(true);
  });
  it("wrapped as a cause", () => {
    expect(isContextExceededFailure(Object.assign(new Error("Turn execution failed"), { cause: new Error(ollama) }))).toBe(true);
  });
  it("an unrelated 400 is not", () => {
    expect(isContextExceededFailure(new Error("invalid model name"))).toBe(false);
  });
});
