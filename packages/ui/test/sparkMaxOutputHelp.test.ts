import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("Settings tells the user the real default output limit", () => {
  it("the Max output tokens help names the default and says there is no hidden smaller limit", () => {
    const src = readFileSync(resolve(import.meta.dirname, "../src/i18n/locales/en-US.ts"), "utf8");
    const at = src.indexOf('"settings.modelProvider.help.maxOutputTokens"');
    const text = src.slice(at, at + 420);
    expect(text).toContain("32,000");
    expect(text).toContain("no smaller hidden limit");
  });
});
