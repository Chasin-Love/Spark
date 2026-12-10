import type { ISparkTaskService } from "@spark/services";
import { setRendererViewport, clearRendererViewport } from "#e2e/helpers/renderer-viewport";
import { restartWithSeededOpenAIProviders } from "#e2e/helpers/custom-openai-provider";
import {
  selectUpstreamProviderModelById,
  waitForUpstreamModelSelected,
} from "#e2e/helpers/upstream-provider";
import { startConversationModelProviderReplayServer } from "#e2e/helpers/model-provider-replay";
import { clearAppData } from "#e2e/helpers/desktop-app";
import { getTaskStoreSnapshot } from "#e2e/helpers/conversation-session-store";
import {
  prepareV4ConversationE2E,
  sendV4PromptAndWaitAccepted,
  waitForV4TimelineContaining,
  waitForV4Pane,
  getV4PaneSnapshot,
  waitForV4QueueCount,
  clickV4Stop,
} from "#e2e/helpers/v4-conversation";

// To be run manually by the user. Real Host/CLI and DOM, with synthetic input material; does not stand for native Feishu acceptance.
describe("BOT-E2E-TP-01 topic start-now and original messages", () => {
  let replay: Awaited<ReturnType<typeof startConversationModelProviderReplayServer>>;
  before(async () => {
    replay = await startConversationModelProviderReplayServer("feishu-group-runtime");
  });
  after(async () => {
    if ((await getV4PaneSnapshot()).canStop) await clickV4Stop();
    await clearRendererViewport();
    await browser.electron.restoreAllMocks();
    await clearAppData();
    await replay?.stop();
  });
  it("starts the topic batch without queue and renders each original message", async () => {
    await prepareV4ConversationE2E({ skipProvider: true });
    const [provider] = await restartWithSeededOpenAIProviders([
      {
        modelId: "deepseek-v4-flash",
        providerId: "e2e-group-runtime",
        providerName: "Group Runtime E2E",
      },
    ]);
    if (!provider) throw new Error("Group runtime replay provider missing");
    await prepareV4ConversationE2E({ skipProvider: true });
    await selectUpstreamProviderModelById("deepseek-v4-flash", {
      includePlainModelFallback: false,
      providerId: provider.id,
      providerName: provider.name,
    });
    await waitForUpstreamModelSelected("deepseek-v4-flash", {
      includePlainModelFallback: false,
      providerId: provider.id,
    });
    // A cold-start receive once took 36 seconds; first wait for the real user row, to avoid spending the model response budget on Host initialization.
    await sendV4PromptAndWaitAccepted(
      "E2E_GROUP_RUNTIME_SLOW 慢慢回答",
      "E2E_GROUP_RUNTIME_SLOW",
      "initial desktop input was not accepted",
      90000,
    );
    await waitForV4TimelineContaining("V4_QUEUE_STREAMING", 45000);
    await waitForV4Pane(
      (s) => s.canStop && !!s.sessionId && s.sessionId !== "draft",
      "initial turn is not running",
      45000,
    );
    const pane = await getV4PaneSnapshot();
    const task = await getTaskStoreSnapshot(pane.sessionId!);
    const workspacePath = task.workspaceKey!;
    const botId = "feishu-runtime-e2e";
    const chatId = "oc_runtime_e2e";
    const threadId = "omt_runtime_e2e";
    // startNow must be committed after the authoritative stop; the Bot coordinator's stop race is covered by service-layer tests.
    await clickV4Stop();
    await waitForV4Pane((state) => !state.canStop, "previous run did not stop", 30000);
    const ack = await browser.execute(
      async (params) => {
        const actions = (
          window as unknown as {
            __testActions: {
              submitBotGroupInput: NonNullable<ISparkTaskService["submitBotGroupInput"]>;
            };
          }
        ).__testActions;
        return actions.submitBotGroupInput(params);
      },
      {
        workspacePath,
        taskId: pane.sessionId!,
        commandId: "e2e-topic-material-input",
        content: "E2E_GROUP_RUNTIME_SLOW E2E_TOPIC_MATERIALS",
        conversationQuotes: [{ text: "E2E_TOPIC_ROOT_ORIGINAL", senderName: "Root author" }],
        attachments: [
          {
            kind: "file",
            sourceKind: "topic-history",
            messageCount: 1,
            filename: "topic-history-e2e.txt",
            mimeType: "text/plain",
            sizeBytes: Buffer.byteLength(
              "Sender: E2E 群成员 | open_id: ou_member\nE2E_HISTORY_ORIGINAL\nOriginal second line",
            ),
            textContent:
              "Sender: E2E 群成员 | open_id: ou_member\nE2E_HISTORY_ORIGINAL\nOriginal second line",
          },
        ],
        source: {
          provider: "feishu",
          botId,
          chatId,
          threadId,
          senderId: "ou_member",
          senderName: "E2E 群成员",
          messageId: "om_material_second",
          messages: [
            {
              messageId: "om_material_first",
              senderId: "ou_first",
              senderName: "First author",
              text: "E2E_TOPIC_FIRST",
              attachmentIndexes: [],
              conversationQuotes: [{ text: "E2E_TOPIC_ROOT_ORIGINAL", senderName: "Root author" }],
            },
            {
              messageId: "om_material_second",
              senderId: "ou_member",
              senderName: "Second author",
              text: "E2E_TOPIC_SECOND",
              attachmentIndexes: [],
            },
          ],
          authorizationId: "e2e-authorization",
        },
      } satisfies Parameters<NonNullable<ISparkTaskService["submitBotGroupInput"]>>[0],
    );
    expect(ack.result).toMatchObject({ type: "inputAccepted", delivery: "startNow" });
    await waitForV4QueueCount(0, 30000);
    const first = await $('[data-topic-message-id="om_material_first"]');
    const second = await $('[data-topic-message-id="om_material_second"]');
    await first.waitForDisplayed({ timeout: 30000 });
    await second.waitForDisplayed({ timeout: 30000 });
    expect(await first.getText()).toContain("E2E_TOPIC_FIRST");
    expect(await first.getText()).toContain("First author");
    expect(await second.getText()).toContain("E2E_TOPIC_SECOND");
    expect(await second.getText()).toContain("Second author");
    expect(await first.$("[data-v4-user-input-quotes]").isExisting()).toBe(true);
    expect(await second.$("[data-v4-user-input-quotes]").isExisting()).toBe(false);
    expect(await second.$("[data-v4-user-input-attachment-pill]").isExisting()).toBe(false);
    // The isolated app inherits the system language; the attachment type is the same, and the aria-label is translated by locale.
    const historyFile = await $(
      '[data-v4-user-input-attachment-pill][aria-label="Open text attachment"], [data-v4-user-input-attachment-pill][aria-label="打开文本附件"]',
    );
    await historyFile.waitForDisplayed({ timeout: 30000 });
    expect(await historyFile.getText()).toMatch(/Topic history|话题历史/u);
    for (const width of [1280, 430]) {
      // Layout verification needs the actual renderer height; macOS limits the native window to the usable screen range.
      await setRendererViewport(width, 900);
      await historyFile.click();
      const preview = await $("[data-text-attachment-preview]");
      await preview.waitForDisplayed({ timeout: 15000 });
      expect(await preview.getText()).toContain("E2E_HISTORY_ORIGINAL");
      expect(await preview.getText()).toContain("ou_member");
      expect(await preview.getText()).toContain("Original second line");
      await browser.keys("Escape");
      await preview.waitForDisplayed({ reverse: true, timeout: 5000 });
    }
    await clearRendererViewport();
    await clickV4Stop();
    await waitForV4Pane((state) => !state.canStop, "topic task did not stop", 30000);
  });
});
