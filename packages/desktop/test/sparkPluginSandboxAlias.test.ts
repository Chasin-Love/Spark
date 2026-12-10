import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("plugin sandbox alias exposes window.spark as primary", () => {
  const src = read("../src/renderer/src/plugin-sandbox/alias.ts");

  it("defines window.spark before the legacy window.forge compat alias", () => {
    const sparkAt = src.indexOf('defineProperty(window, "spark"');
    const forgeAt = src.indexOf('defineProperty(window, "forge"');
    expect(sparkAt, "window.spark primary alias must exist").toBeGreaterThan(-1);
    expect(forgeAt, "window.forge legacy compat alias must exist").toBeGreaterThan(-1);
    expect(sparkAt).toBeLessThan(forgeAt);
  });

  it("keeps window.forge only inside the labelled legacy-compat block", () => {
    const forgeAt = src.indexOf('defineProperty(window, "forge"');
    const before = src.slice(Math.max(0, forgeAt - 400), forgeAt);
    expect(before).toContain("LEGACY COMPAT");
  });
});
