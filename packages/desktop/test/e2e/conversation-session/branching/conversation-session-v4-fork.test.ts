// M4 gate: forkAssistant (catalog group E).
// Evidence layer L3: click Fork on the completed assistant row of the parent session → forkAssistant command →
// v4-bridge pins targetRowId to the logical turn boundary via resolveStableForkTarget →
// forkStableConversation → ACK.result.sessionId → the pane switches in place to the child session (new
// sessionId, but the history contains the parent session's content). Proves stable boundary resolution and conversation-only fork are wired up.
import { TID_V4_MODEL_CONFIG } from "@spark/shared/test-ids";
import { DEFAULT_WORKSPACE, clearAppData, waitForWorkspaceApp } from "#e2e/helpers/desktop-app";
import {
  selectUpstreamProviderModelById,
  selectUpstreamThoughtLevelValue,
  waitForUpstreamModelSelected,
} from "#e2e/helpers/upstream-provider";
import { restartWithSeededOpenAIProviders } from "#e2e/helpers/custom-openai-provider";
import {
  assertUpstreamRequestCapture,
  waitForUpstreamNetworkCapture,
} from "#e2e/helpers/upstream-capture";
import {
  clickFirstV4Fork,
  getV4ModelConfig,
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4Fork,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

describe("v4 M4 门禁：forkAssistant", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("完成态 assistant 行 fork → 切到 child session，历史含父内容", async () => {
    // This case creates a case-local GLM-5.2 provider, which both keeps the real three-level capability catalog
    // and makes the model request strictly hit this case's replay fixture.
    await prepareGlm52Draft();

    await sendV4Prompt("E2E_V4_FORK_PARENT 说一句话");
    await waitForV4TimelineContaining("V4_FORK_PARENT_REPLY", 60000);

    const parent = await waitForV4Pane(
      (s) => s.sessionId !== "draft" && s.sessionId !== null,
      "父会话没有绑定 sessionId",
    );
    const parentSessionId = parent.sessionId;

    // E11/FX11: the parent session's runtime model is GLM-5.2, and the case-local provider's capability is
    // a non-generic three-level one. First pin the parent-side baseline, to avoid a false green when the child equals the same wrong fallback.
    const parentThoughtLevels = await readThoughtLevelValues();
    expect(parentThoughtLevels).toHaveLength(3);
    expect(parentThoughtLevels).toEqual(expect.arrayContaining(["high", "max"]));

    // Fork appears on the final assistant row of completedSuccess; the entry is determined entirely by row.actions.canFork
    // and the availability.fork projection, and the UI no longer guesses the phase.
    await waitForV4Fork();
    const clicked = await clickFirstV4Fork();
    expect(clicked).toBe(true);

    // fork succeeds → forkAssistant ACK accepted, and the pane switches in place to the child (sessionId changes).
    // Proves: stable target resolution + conversation-only fork + child sessionId backfill + selection switch.
    const child = await waitForV4Pane(
      (s) => s.sessionId !== null && s.sessionId !== "draft" && s.sessionId !== parentSessionId,
      "fork 后 pane 没有切到 child session",
      60000,
    );
    expect(child.sessionId).not.toBe(parentSessionId);

    // Bug regression: a fork child has no legacy task config cache. The old UI, because the session snapshot does not carry
    // model capabilities, could only rebuild from the workspace catalog / the generic five levels; online it showed five levels, and this fixture
    // would be masked by the custom provider catalog into off/high/max, but neither is the runtime's nothink/high/max.
    // The sessionId switches before the capability snapshot; reading a transient empty array would misreport, so wait for the same target set to arrive.
    await browser.waitUntil(
      async () => (await readThoughtLevelValues()).join(",") === "high,max,nothink",
      { timeout: 30000, timeoutMsg: "fork child 没有恢复父会话的三档思考能力" },
    );
    expect(await readThoughtLevelValues()).toEqual(["high", "max", "nothink"]);
    await browser.waitUntil(async () => (await getV4ModelConfig()).thought === "high", {
      timeout: 30000,
      timeoutMsg: "fork child 没有恢复父会话的 high 思考等级",
    });

    const childPrompt = "E2E_V4_FORK_CHILD 继续回答";
    await sendV4Prompt(childPrompt);
    const childRequest = await waitForUpstreamNetworkCapture("E2E_V4_FORK_CHILD");
    assertUpstreamRequestCapture(childRequest, {
      expectedText: childPrompt,
      model: "GLM-5.2",
    });
    // Reason for the fix: the OpenAI-compatible contract of GLM-5.2 uses reasoning_effort,
    // and the upstream capture's default Anthropic Messages thinking.type assertion would misjudge an already successful GLM request as a failure.
    const childRequestJson = childRequest.requestJson as Record<string, unknown>;
    expect(childRequestJson.reasoning_effort).toBe("high");
    expect(childRequestJson.thinking).toBeUndefined();
    // Reason for the fix: the fork notice originally had no Attachment metadata, and the actual request treated it as untagged user text.
    const boundaryText = "This session was forked from a previous session message.";
    const messages = childRequestJson.messages as Array<{ role: string; content: string }>;
    const boundaryIndex = messages.findIndex((message) => message.content.includes(boundaryText));
    const questionIndex = messages.findIndex((message) => message.content.includes(childPrompt));
    expect(boundaryIndex).toBeGreaterThanOrEqual(0);
    expect(boundaryIndex).toBeLessThan(questionIndex);
    const boundary = messages[boundaryIndex]!;
    expect(boundary.role).toBe("user");
    expect(boundary.content).toMatch(/^<system-reminder>\n/);
    expect(boundary.content).toMatch(/\n<\/system-reminder>$/);
    expect(boundary.content.match(/<system-reminder>/g)).toHaveLength(1);
    expect(JSON.stringify(messages).split(boundaryText)).toHaveLength(2);
    await waitForV4TimelineContaining("V4_FORK_CHILD_REPLY", 30000);

    // child history inherits the parent session's content: fork copies messages but not events, and cold-subscribe hydration detects that
    // the event log cannot cover the transcript, so it uses transcript→event synthetic rebuild projection (transcript-hydration).
    // This assertion verifies the whole chain of fork copying to the target point + transcript synthetic hydration.
    await waitForV4TimelineContaining("V4_FORK_PARENT_REPLY", 30000);
    const finalSnapshot = await getV4PaneSnapshot();
    expect(finalSnapshot.timelineText).toContain("E2E_V4_FORK_PARENT");
    expect(finalSnapshot.timelineText).not.toContain(boundaryText);
    expect(finalSnapshot.timelineText).not.toContain("<system-reminder>");
  });
});

async function prepareGlm52Draft(): Promise<void> {
  const modelId = "GLM-5.2";
  const providerId = "e2e-v4-fork-glm52-provider";
  const providerName = `V4 Fork GLM 5.2 E2E ${Date.now()}`;
  await prepareV4ConversationE2E({ skipProvider: true });
  await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30000);
  // Reason for the fix: settings page save completion and the active workspace registry refresh are not the same barrier,
  // and sending right after would still send the real request to the old provider. After the process exits, atomically seed App+CLI and then restart.
  const [provider] = await restartWithSeededOpenAIProviders([
    {
      modelId,
      providerId,
      providerName,
      // A personal model fixture does not inherit Built-in capabilities by name; explicitly declare the three levels and request parameters.
      reasoningLevel: {
        values: ["nothink", "high", "max"],
        map: '{"reasoning_effort":reasoningLevel}',
      },
    },
  ]);
  if (!provider) throw new Error("V4 fork GLM-5.2 replay provider seed 失败");
  await prepareV4ConversationE2E({ skipProvider: true });
  await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30000);
  await selectUpstreamProviderModelById(modelId, {
    includePlainModelFallback: false,
    providerId: provider.id,
    providerName,
  });
  await waitForUpstreamModelSelected(modelId, {
    includePlainModelFallback: false,
    providerId: provider.id,
  });
  await selectUpstreamThoughtLevelValue("high");
}

async function readThoughtLevelValues(): Promise<string[]> {
  return browser.execute((testId) => {
    const values = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.dataset
      .thoughtLevels;
    return (values ?? "").split(",").filter(Boolean).sort();
  }, TID_V4_MODEL_CONFIG);
}
