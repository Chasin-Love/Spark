import { describe, expect, it } from "vitest";
import { cliSessionDataModule } from "./module.js";

// The execution-face behavior tests live in packages/bootstrap/tests/session-data.test.ts (release order, running preservation, failure keeps rows, idempotency).
describe("cli-session-data contract", () => {
  it("declares its module manifest", () => {
    expect(cliSessionDataModule.id).toBe("cli-session-data");
  });
});
