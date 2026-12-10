import { describe, expect, it } from "vitest";
import { formatWorkflowProviderStopError } from "../../../apps/spark-cli/packages/core/src/runtime-task/workflow-notification-copy.js";
import { strings } from "../../../apps/spark-cli/packages/office-runtime/ui/i18n.js";

// English text the app shows or hands to the agent must say Spark, not Forge.
describe("agent-facing and office strings say Spark", () => {
  it("quota-resume notice names Spark (real function call)", () => {
    const text = formatWorkflowProviderStopError(
      {
        message: "TEST DATA",
        providerStop: { kind: "quota", reason: "quota", resetAt: 1730000000000 },
      } as never,
      "run-test",
    );
    expect(text).toContain("Spark resumes this run by itself");
    expect(text).not.toMatch(/Forge resumes/);
  });
  it("office runtime reference error names Spark (real value)", () => {
    expect(strings("en").contextFailed).toBe("Spark did not accept the reference.");
  });
});
