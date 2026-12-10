import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { localSuggestedIconUrl } from "../src/v4/suggestedIconUrl.js";

const LOCAL = "/local/spark-logo.png";

describe("suggestion chip icons never leave the machine", () => {
  it("swaps every remote icon URL for the local fallback", () => {
    expect(localSuggestedIconUrl("https://cdn-zcode.z.ai/zcode/official-plugin/assets/github/icon.png", LOCAL)).toBe(LOCAL);
    expect(localSuggestedIconUrl("http://example.com/a.png", LOCAL)).toBe(LOCAL);
    expect(localSuggestedIconUrl("HTTPS://example.com/a.png", LOCAL)).toBe(LOCAL);
  });
  it("keeps bundled local icons and missing icons as they are", () => {
    expect(localSuggestedIconUrl("/assets/terminal-abc.svg", LOCAL)).toBe("/assets/terminal-abc.svg");
    expect(localSuggestedIconUrl("data:image/png;base64,AAAA", LOCAL)).toBe("data:image/png;base64,AAAA");
    expect(localSuggestedIconUrl(undefined, LOCAL)).toBeUndefined();
  });
  it("every real vendor icon URL in the two prompt files is covered", () => {
    // v67: officeSuggestedPrompts.ts was deleted in the authorized dead-code sweep; guard its absence.
    expect(existsSync(new URL("../src/v4/officeSuggestedPrompts.ts", import.meta.url))).toBe(false);
    for (const f of ["featureSuggestedPrompts.ts"]) {
      const src = readFileSync(new URL(`../src/v4/${f}`, import.meta.url), "utf-8");
      const urls = [...src.matchAll(/https:\/\/cdn-zcode\.z\.ai[^"'`$]*/g)].map((m) => m[0]);
      // Zero remaining vendor URLs is the goal (all icons are local now); the loop still
      // proves the swap covers any URL that comes back.
      for (const u of urls) expect(localSuggestedIconUrl(u, LOCAL)).toBe(LOCAL);
    }
  });
});
