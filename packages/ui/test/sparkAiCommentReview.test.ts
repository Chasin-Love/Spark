import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const rd = (path: string) => readFileSync(join(import.meta.dirname, path), "utf8");

/**
 * v128: the AI comment review card is the ONLY in-app path that sends a staged comment. These checks pin the
 * wiring: the card is gated behind the watch setting, lists file/line/effect per staged comment, and Approve /
 * Dismiss reach the host's resolve method with Chasin's explicit action.
 */
describe("v128 AI comment review card", () => {
  const card = rd("../src/v4/AiCommentReviewCard.tsx");
  const pane = rd("../src/v4/SessionPane.tsx");
  const sparkSession = rd("../../services/src/spark-session/sparkSession.ts");
  const agentService = rd("../../services/src/spark-agent/sparkAgentService.ts");

  it("renders only while the watch setting is on and the pane is not read-only", () => {
    expect(pane).toContain("AiCommentReviewCard");
    expect(pane).toMatch(/aiCommentWatchEnabled === true && !readOnly[\s\S]{0,200}<AiCommentReviewCard/);
  });

  it("shows each staged comment with its file, line and intended effect", () => {
    expect(card).toContain("entry.path}:{entry.comment.line}");
    expect(card).toContain("asks Spark to do this");
    expect(card).toContain("asks Spark a question");
    expect(card).toContain('data-testid="ai-comment-review-item"');
  });

  it("Approve and Dismiss send Chasin's explicit action to the host resolve method", () => {
    expect(card).toContain('resolve(entry, "approve")');
    expect(card).toContain('resolve(entry, "dismiss")');
    expect(card).toContain("sparkSessionService.resolveStagedAiComment");
    expect(card).toContain("sparkSessionService.listStagedAiComments");
  });

  it("the service surface exposes list and resolve on the session facade the UI uses", () => {
    expect(sparkSession).toContain("listStagedAiComments(");
    expect(sparkSession).toContain("resolveStagedAiComment(");
    expect(sparkSession).toContain('action: "approve" | "dismiss"');
    // The agent client calls only the two v128 protocol methods.
    expect(agentService).toContain("zcodeProtocolMethods.aiCommentWatchListStaged");
    expect(agentService).toContain("zcodeProtocolMethods.aiCommentWatchResolve");
  });

  it("never sends from a poll: the card calls resolveStagedAiComment only inside its click handler", () => {
    // The poll tick must only list; the single resolve call site lives in the click handler.
    const tickBody = card.split("const tick = async () => {")[1]?.split("};")[0] ?? "";
    expect(tickBody).toContain("listStagedAiComments");
    expect(tickBody).not.toContain("resolveStagedAiComment");
  });
});
