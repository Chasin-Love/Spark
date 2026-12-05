import { describe, expect, it } from "vitest";
import { shouldShowModelVisionBadge } from "../src/lib/modelVisionBadge.js";

describe("47i vision badge depends on ability only", () => {
  it("shows for any model that declares image input, whatever its name or access", () => {
    expect(shouldShowModelVisionBadge("glm-5.3", true, { type: "zhipu-coding-plan-api-key" } as never)).toBe(true);
    expect(shouldShowModelVisionBadge("llama3.2-vision", true)).toBe(true);
    expect(shouldShowModelVisionBadge("claude-x", true)).toBe(true);
  });
  it("never shows without the declared ability", () => {
    expect(shouldShowModelVisionBadge("glm-5.3", false)).toBe(false);
    expect(shouldShowModelVisionBadge("anything", null)).toBe(false);
    expect(shouldShowModelVisionBadge("anything", undefined)).toBe(false);
  });
});
