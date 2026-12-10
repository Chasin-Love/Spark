import { describe, expect, it } from "vitest";
import { resolveOwnedOrder } from "../../provider/src/owned-order";

describe("neutral provider order", () => {
  it("explicit user order leads", () => {
    expect(resolveOwnedOrder(["b1", "b2"], ["p1", "p2"], ["p2", "b1"])).toEqual(["p2", "b1", "p1", "b2"]);
  });
  it("never-ordered personal providers come before built-ins", () => {
    expect(resolveOwnedOrder(["b1"], ["ollama"], [])).toEqual(["ollama", "b1"]);
  });
  it("resolver lists vendor families after everything else", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../../provider/src/resolver.ts", import.meta.url), "utf8");
    expect(src.indexOf("...resolveOwnedOrder(builtinIds, personalIds")).toBeLessThan(src.indexOf("...familyIds,"));
  });
});

import { orderForFallback } from "../../provider/src/model-selection-config";
describe("neutral first pick", () => {
  const p = (id: string, group: string, baseUrl?: string) =>
    ({ providerId: id, config: { group, api: baseUrl ? { baseUrl } : undefined }, models: [] }) as never;
  it("local first, vendor families never auto-picked", () => {
    const out = orderForFallback([
      p("zai-start", "zai-family"),
      p("remote", "standard-personal", "https://api.example.com/v1"),
      p("ollama", "standard-personal", "http://localhost:11434/v1"),
      p("bm", "bigmodel-family"),
    ] as never[]) as unknown as { providerId: string }[];
    expect(out.map((x) => x.providerId)).toEqual(["ollama", "remote"]);
  });
  it("nothing configured gives no pick", () => {
    expect(orderForFallback([p("zai-start", "zai-family")] as never[])).toEqual([]);
  });
});
