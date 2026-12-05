import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { buildDeveloperFacingDescription } from "../src/feedback/feedbackSubmitDescription.js";

// The feedback payload names the agent. It must say Spark, not Spark, if it is ever sent.
describe("feedback agent label says Spark", () => {
  it("developer-facing description names Spark Agent (real function call)", () => {
    const text = buildDeveloperFacingDescription({
      raw: "TEST DATA: sample feedback text",
      modelContext: {},
      formatMessage: ({ id }: { id: string }) => id,
    } as never);
    expect(text).toContain("Current agent: Spark Agent");
    expect(text).not.toContain("ZCode Agent");
  });
  it("submission metadata label is Spark Agent (source wiring check, weaker)", () => {
    const src = readFileSync("packages/ui/src/feedback/feedbackSubmitSubmission.ts", "utf-8");
    expect(src).toContain('"Spark Agent"');
    expect(src).not.toContain('"ZCode Agent"');
  });
});
