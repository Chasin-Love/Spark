import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatModelDisplayName } from "../src/lib/modelDisplayName.js";

const src = (p: string) => readFileSync(join(__dirname, "../src", p), "utf8");

// v67 (his word): model names show short; the full address stays on hover.
describe("model display name shortening", () => {
  it("strips the host/author prefix and shows the quant as a word", () => {
    expect(formatModelDisplayName("hf.co/saidutta69/Qwen2.5-Coder-3B-Instruct-heretic:Q4_K_M")).toBe(
      "Qwen2.5-Coder-3B-Instruct-heretic Q4_K_M",
    );
    expect(formatModelDisplayName("openai/gpt-5")).toBe("gpt-5");
    expect(formatModelDisplayName("claude-sonnet-4-5")).toBe("claude-sonnet-4-5");
    expect(formatModelDisplayName("glm-4.6:fp8")).toBe("glm-4.6 fp8");
  });

  it("never returns an empty name", () => {
    expect(formatModelDisplayName("provider/")).toBe("provider/");
    expect(formatModelDisplayName("  ")).toBe("  ");
  });

  it("the picker groups use the short name and keep the full id as the hover title", () => {
    const groups = src("lib/modelSelectionGroups.ts");
    expect(groups).toContain("name: formatModelDisplayName(modelId),");
    expect(groups).toContain("title: modelId,");
    const select = src("ModelConfigSelect.tsx");
    expect(select).toContain("title={item.title ?? item.name}");
  });
});
