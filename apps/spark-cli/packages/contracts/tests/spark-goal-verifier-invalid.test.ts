import { describe, expect, it } from "vitest";
import {
  GOAL_VERIFIER_GAVE_UP_REASON,
  GOAL_VERIFIER_INVALID_JSON_REASON,
  failOpenGoalCompletionVerification,
  parseGoalCompletionVerificationText,
} from "../src/tools/target.js";

// Spark: an unreadable verifier answer is never a pass; the runtime re-asks once, then stops and asks the user.
describe("goal verifier unreadable answers", () => {
  it("an answer that is not JSON is not a pass and carries the invalid-JSON reason", () => {
    const result = parseGoalCompletionVerificationText("sure, looks done to me!");
    expect(result.passed).toBe(false);
    expect(result.reason).toBe(GOAL_VERIFIER_INVALID_JSON_REASON);
  });

  it("a readable answer still passes or fails on its own value", () => {
    expect(parseGoalCompletionVerificationText('{"passed": true, "reason": "ok"}').passed).toBe(true);
    expect(parseGoalCompletionVerificationText('{"passed": false, "reason": "no"}').passed).toBe(false);
  });

  it("the stop-and-ask message after two bad answers is not a pass and tells the user what to do", () => {
    const result = failOpenGoalCompletionVerification(GOAL_VERIFIER_GAVE_UP_REASON);
    expect(result.passed).toBe(false);
    expect(result.reason).toContain("twice");
    expect(result.reason).toContain("Tell me");
  });

  it("the runtime re-asks once and then gives up (source pin)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(
      new URL("../../core/src/runtime/methods/target-completion-verification.ts", import.meta.url),
      "utf8",
    );
    expect(src).toContain("GOAL_VERIFIER_GAVE_UP_REASON");
    expect(src.match(/generateTargetCompletionVerificationText\.call\(this/g)?.length).toBe(2);
  });
});
