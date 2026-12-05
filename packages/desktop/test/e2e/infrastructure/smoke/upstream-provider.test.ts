import { UPSTREAM_MODEL, UPSTREAM_THOUGHT_LEVEL } from "#e2e/helpers/upstream-provider";
import {
  assertUpstreamRequestCapture,
  assertUpstreamThoughtLevelCapture,
  readUpstreamUsageFromCapture,
  waitForContextUsageFromCapture,
  waitForUpstreamNetworkCapture,
} from "#e2e/helpers/upstream-capture";
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
} from "#e2e/helpers/v4-conversation";

const UPSTREAM_REPLY_TOKEN =
  process.env.E2E_PROVIDER_EXPECT_REPLY_TEXT?.trim() || "upstream-e2e-ok";
const UPSTREAM_REQUEST_PROMPT =
  process.env.E2E_PROVIDER_PROMPT?.trim() ||
  `Reply with exactly "${UPSTREAM_REPLY_TOKEN}" and no other text.`;

describe("桌面端 上游 Provider E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("应能在设置页配置 上游 并用新增模型发消息", async function () {
    this.timeout(120000);
    // Fix reason: beforeSession presets the login state for the current case after resetting HOME; unconditionally clicking the welcome page
    // would make the real smoke falsely report a missing login button on a full run. The unified prep flow logs in only when the welcome page truly exists.
    await prepareV4ConversationE2E();

    // Fix reason: legacy chat-input has been replaced by the V4 composer; the real provider smoke must go through
    // the current product's send entry, otherwise it falsely reports the old DOM missing before any request goes out.
    await sendV4Prompt(UPSTREAM_REQUEST_PROMPT);

    const captureRecord = await waitForUpstreamNetworkCapture(UPSTREAM_REQUEST_PROMPT);
    assertUpstreamRequestCapture(captureRecord, {
      expectedText: UPSTREAM_REQUEST_PROMPT,
      model: UPSTREAM_MODEL,
    });
    if (UPSTREAM_THOUGHT_LEVEL) {
      assertUpstreamThoughtLevelCapture(captureRecord, UPSTREAM_THOUGHT_LEVEL);
    }
    await waitForV4AssistantMessageContaining(UPSTREAM_REPLY_TOKEN, 90000);
    await waitForContextUsageFromCapture(readUpstreamUsageFromCapture(captureRecord));
  });
});
