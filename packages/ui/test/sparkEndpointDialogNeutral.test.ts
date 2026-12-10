import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Source-text test (weak): the endpoint dialog must not show a vendor URL as its example.
describe("endpoint dialog example is neutral", () => {
  const src = readFileSync(
    resolve(__dirname, "../../desktop/src/main/desktopCommandHandlers.ts"),
    "utf8",
  );
  it("has no z.ai example", () => {
    expect(src).not.toMatch(/placeholder="https:\/\/forge\.z\.ai"/);
    expect(src).not.toMatch(/for example https:\/\/forge\.z\.ai/);
  });
  it("shows a local example", () => {
    expect(src).toContain('placeholder="http://localhost:8080"');
  });
});
