import { describe, expect, it } from "vitest";
import { buildLoginSelection } from "../src/command-center/login-flow.js";

describe("login menu", () => {
  it("hides the vendor browser sign-in rows unless the master switch is on", () => {
    const ids = (env: Record<string, string>) => buildLoginSelection("en-US", env).items.map((i) => i.id);
    expect(ids({})).not.toContain("zai-coding-plan");
    expect(ids({})).not.toContain("bigmodel-coding-plan");
    expect(ids({})).toContain("zai-coding-plan-api-key");
    expect(ids({ SPARK_ALLOW_VENDOR_ENDPOINTS: "1" })).toContain("zai-coding-plan");
  });
});
