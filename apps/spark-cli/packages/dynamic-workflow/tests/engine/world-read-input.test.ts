// Bounded input for world-read / world-run nodes (docs/dynamic-workflow/transcript-and-notifications.md):
// small inputs pass through in their original type; oversized ones are cut item by item into a preview with truncated set; unserializable arguments take the same preview path.
import { describe, expect, it } from "vitest";
import { WORLD_READ_INPUT_MAX_BYTES } from "../../src/engine/types.js";
import { boundWorldReadInput } from "../../src/engine/world-read-input.js";

describe("boundWorldReadInput", () => {
  it("keeps a small input verbatim, argument types included", () => {
    const input = boundWorldReadInput("run", ["pnpm", ["vitest", "run"], { timeoutMs: 60_000 }]);
    expect(input).toEqual({ op: "run", args: ["pnpm", ["vitest", "run"], { timeoutMs: 60_000 }] });
    expect("truncated" in input).toBe(false);
  });

  it("copies the args array so later mutation by the caller cannot leak into the journal", () => {
    const args: unknown[] = ["src/a.ts"];
    const input = boundWorldReadInput("read", args);
    args.push("mutated");
    expect(input.args).toEqual(["src/a.ts"]);
  });

  it("truncates an oversized input into per-argument previews and says so", () => {
    const code = "x".repeat(WORLD_READ_INPUT_MAX_BYTES * 4);
    const input = boundWorldReadInput("run", ["node", ["-e", code], { timeoutMs: 1 }]);
    expect(input.op).toBe("run");
    expect(input.truncated).toBe(true);
    expect(input.args).toHaveLength(3);
    expect(input.args[0]).toBe("node");
    // An array argument becomes a JSON preview, tail-cut with an ellipsis; the serialized whole lands within the cap.
    expect(typeof input.args[1]).toBe("string");
    expect((input.args[1] as string).endsWith("…")).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(input)).length).toBeLessThanOrEqual(
      WORLD_READ_INPUT_MAX_BYTES,
    );
  });

  it("caps the number of previewed arguments", () => {
    const many = Array.from({ length: 40 }, (_, i) => "a".repeat(300) + i);
    const input = boundWorldReadInput("run", many);
    expect(input.truncated).toBe(true);
    expect(input.args.length).toBeLessThanOrEqual(8);
  });

  it("survives an unserialisable argument by falling back to previews", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const input = boundWorldReadInput("run", ["cmd", cyclic]);
    expect(input.truncated).toBe(true);
    expect(input.args[0]).toBe("cmd");
    expect(typeof input.args[1]).toBe("string");
  });
});
