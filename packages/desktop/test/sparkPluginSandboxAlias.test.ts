import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("plugin sandbox alias exposes window.spark as primary", () => {
  const src = read("../src/renderer/src/plugin-sandbox/alias.ts");

  it("defines window.spark before the legacy window.zcode compat alias", () => {
    const sparkAt = src.indexOf('defineProperty(window, "spark"');
    const zcodeAt = src.indexOf('defineProperty(window, "zcode"');
    expect(sparkAt, "window.spark primary alias must exist").toBeGreaterThan(-1);
    expect(zcodeAt, "window.zcode legacy compat alias must exist").toBeGreaterThan(-1);
    expect(sparkAt).toBeLessThan(zcodeAt);
  });

  it("keeps window.zcode only inside the labelled legacy-compat block", () => {
    const zcodeAt = src.indexOf('defineProperty(window, "zcode"');
    const before = src.slice(Math.max(0, zcodeAt - 400), zcodeAt);
    expect(before).toContain("LEGACY COMPAT");
  });
});
