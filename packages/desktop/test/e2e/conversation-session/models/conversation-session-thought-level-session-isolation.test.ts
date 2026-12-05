import { TID_V4_COMPOSER_INPUT } from "@spark/shared/test-ids";
import { clearAppData, setInputValueByTestIdDom } from "#e2e/helpers/desktop-app";
import {
  assertUpstreamRequestCapture,
  assertUpstreamThoughtLevelCapture,
  waitForUpstreamNetworkCapture,
} from "#e2e/helpers/upstream-capture";
import { UPSTREAM_MODEL, UPSTREAM_PROVIDER_ID } from "#e2e/helpers/upstream-provider";
import {
  getV4ModelConfig,
  getV4ComposerText,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  startNewV4Draft,
  switchV4Model,
  waitForV4ComposerSelectionReady,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";
import { isV4TurnCompleted } from "#e2e/helpers/v4-turn-completion";

// Reason for the fix: formal admission forbids depending on the whole legacy conversation-session helper;
// this case needs only a stable reply text, so keep the constant inside the case, to avoid reintroducing the old test stack.
const A_SEED_REPLY = "I55_A_SEED_DONE";
const B_SEED_REPLY = "I55_B_SEED_DONE";
const B_FOLLOW_REPLY = "I55_B_FOLLOW_DONE";
const A_FOLLOW_REPLY = "I55_A_FOLLOW_DONE";
const INITIAL_THOUGHT_LEVEL = "high";
const SESSION_A_THOUGHT_LEVEL = "max";

describe("会话区思考深度 session 隔离 E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("I55: 只修改 A 的思考深度后，B 的思考深度不应改变", async function () {
    this.timeout(260000);

    // Reason for the fix: the V4 vertical slice has deleted the legacy `chat-input` and the ChatView state projection; continuing to call
    // `prepareConversationE2E()` would time out before the business steps and produce a misleading CDP error in the teardown stage.
    await prepareV4ConversationE2E();

    // Reason for the fix: provider initialization writes only the high preference, and does not guarantee the V4 draft has absorbed that config;
    // a direct first send may inherit the previous turn's max, making the case misreport while constructing the I55 precondition.
    // Here explicitly establish the A/B=high precondition state confirmed by the catalog, and the action under test is still only the later A→max.
    // Bug root cause: the draft DOM appears first, while the in-pane prewarm binding may still be being created; switching config right then
    // and clicking send would collide with a binding generation change, and the UI has the optimistic input but the Agent never receives sendText.
    await waitForV4ComposerSelectionReady();
    await selectSharedModelAndThought(INITIAL_THOUGHT_LEVEL);
    const runId = Date.now();
    const promptASeed = buildPrompt(`E2E_THOUGHT_LEVEL_SESSION_ISOLATION_A_SEED_${runId}`);
    const sessionA = await sendPromptAndAssertThought(
      promptASeed,
      INITIAL_THOUGHT_LEVEL,
      A_SEED_REPLY,
      "A 首轮没有完成",
    );

    await startNewV4Draft();
    await waitForV4ComposerSelectionReady();
    await selectSharedModelAndThought(INITIAL_THOUGHT_LEVEL);
    const promptBSeed = buildPrompt(`E2E_THOUGHT_LEVEL_SESSION_ISOLATION_B_SEED_${runId}`);
    const sessionB = await sendPromptAndAssertThought(
      promptBSeed,
      INITIAL_THOUGHT_LEVEL,
      B_SEED_REPLY,
      "B 首轮没有完成",
    );
    expect(sessionB).not.toBe(sessionA);

    await selectV4TaskById(sessionA);
    await assertSelectedSharedModelAndThought(INITIAL_THOUGHT_LEVEL);
    // A blank Composer does not persist a reselection; the isolation scenario must keep a non-empty draft to verify A's selection is restored.
    const promptAFollow = buildPrompt(`E2E_THOUGHT_LEVEL_SESSION_ISOLATION_A_FOLLOW_${runId}`);
    await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, promptAFollow);
    await selectSharedModelAndThought(SESSION_A_THOUGHT_LEVEL);

    await selectV4TaskById(sessionB);
    await assertSelectedSharedModelAndThought(INITIAL_THOUGHT_LEVEL);
    const promptBFollow = buildPrompt(`E2E_THOUGHT_LEVEL_SESSION_ISOLATION_B_FOLLOW_${runId}`);
    await sendPromptAndAssertThought(
      promptBFollow,
      INITIAL_THOUGHT_LEVEL,
      B_FOLLOW_REPLY,
      "B follow-up 没有完成",
    );

    await selectV4TaskById(sessionA);
    await assertSelectedSharedModelAndThought(SESSION_A_THOUGHT_LEVEL);
    expect(await getV4ComposerText()).toBe(promptAFollow);
    await sendPromptAndAssertThought(
      promptAFollow,
      SESSION_A_THOUGHT_LEVEL,
      A_FOLLOW_REPLY,
      "A follow-up 没有完成",
    );
  });
});

function buildPrompt(marker: string) {
  return `${marker}: Return the deterministic fixture reply for this marker.`;
}

async function selectSharedModelAndThought(thoughtLevel: string) {
  await switchV4Model(UPSTREAM_PROVIDER_ID, UPSTREAM_MODEL, thoughtLevel);
  await assertSelectedSharedModelAndThought(thoughtLevel);
}

async function sendPromptAndAssertThought(
  prompt: string,
  thoughtLevel: string,
  expectedAssistantReply: string,
  timeoutMsg: string,
) {
  const marker = prompt.split(":")[0] ?? prompt;
  await sendV4Prompt(prompt);
  const record = await waitForUpstreamNetworkCapture(marker);
  assertUpstreamRequestCapture(record, {
    expectedText: prompt,
    model: UPSTREAM_MODEL,
  });
  assertUpstreamThoughtLevelCapture(record, thoughtLevel);
  return waitForCompletedSession(expectedAssistantReply, timeoutMsg);
}

async function assertSelectedSharedModelAndThought(thoughtLevel: string) {
  let latest = await getV4ModelConfig();
  await browser.waitUntil(
    async () => {
      latest = await getV4ModelConfig();
      return (
        latest.provider === UPSTREAM_PROVIDER_ID &&
        latest.model === UPSTREAM_MODEL &&
        latest.thought === thoughtLevel
      );
    },
    {
      timeout: 30000,
      timeoutMsg: `v4 模型配置不是期望值: ${JSON.stringify({
        expected: {
          model: UPSTREAM_MODEL,
          provider: UPSTREAM_PROVIDER_ID,
          thought: thoughtLevel,
        },
        latest,
      })}`,
    },
  );
}

async function waitForCompletedSession(expectedAssistantReply: string, timeoutMsg: string) {
  const snapshot = await waitForV4Pane(
    (candidate) => isV4TurnCompleted(candidate, expectedAssistantReply),
    timeoutMsg,
    90000,
  );
  if (!snapshot.sessionId || snapshot.sessionId === "draft") {
    throw new Error(`${timeoutMsg}: sessionId missing`);
  }
  return snapshot.sessionId;
}
