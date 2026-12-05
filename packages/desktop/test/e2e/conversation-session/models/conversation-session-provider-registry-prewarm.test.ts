import { clearAppData, DEFAULT_WORKSPACE } from "#e2e/helpers/desktop-app";
import { getV4ComposerDraftScopeSnapshot } from "#e2e/helpers/conversation-session-store";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import {
  assertUpstreamRequestCapture,
  waitForUpstreamNetworkCapture,
} from "#e2e/helpers/upstream-capture";
import type { E2ENetworkCaptureRecord } from "#e2e/helpers/network-capture-proxy";
import {
  refreshSeededOpenAIProvidersThroughSettings,
  seedCustomOpenAIChatCompletionsProvider,
} from "#e2e/helpers/custom-openai-provider";
import {
  restartIntoWorkspacePreservingProfile,
  waitForSelectedModel,
} from "#e2e/helpers/model-provider-restart";
import { startConversationModelProviderReplayServer } from "#e2e/helpers/model-provider-replay";
import {
  E2E_REPLY_TOKEN,
  getV4ModelConfig,
  prepareV4ConversationE2E,
  sendV4Prompt,
  setV4ComposerText,
  waitForV4ComposerText,
  switchV4Model,
  waitForV4ComposerSelectionReady,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

const PROVIDER_ID = "e2e-provider-registry-prewarm";
const PROVIDER_NAME = "Provider Registry Prewarm E2E";
const MODEL_ID = "GLM-5.2";
let modelProviderReplayServer: Awaited<
  ReturnType<typeof startConversationModelProviderReplayServer>
> | null = null;

describe("草稿预热 process provider registry 就绪屏障 E2E", () => {
  before(async () => {
    modelProviderReplayServer = await startConversationModelProviderReplayServer(
      "conversation-session-provider-registry-prewarm",
    );
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
    await modelProviderReplayServer?.stop();
    modelProviderReplayServer = null;
  });

  it("I64/P0-18: 冷启动草稿 createSession 应等待 process registry 就绪", async function () {
    this.timeout(300000);

    await prepareV4ConversationE2E({ skipProvider: true });
    await seedCustomOpenAIChatCompletionsProvider({
      modelId: MODEL_ID,
      providerId: PROVIDER_ID,
      providerName: PROVIDER_NAME,
    });
    await refreshSeededOpenAIProvidersThroughSettings([PROVIDER_NAME]);
    // The cold recovery helper restores the default project; the selection must be written into the same project's draft, and must not be mixed with the global draft directory.
    await startDraftFromProject(DEFAULT_WORKSPACE);
    // The Recent seed must not overwrite an already initialized persisted draft; save the next startup config through the real selector.
    await switchV4Model(PROVIDER_ID, MODEL_ID, "");

    // Changing only the option does not persist the draft; a non-empty body is a precondition of the current cold recovery contract.
    await setV4ComposerText("E2E_PROVIDER_REGISTRY_PREWARM_DRAFT");
    // Reason for the fix: the Composer body is persisted with a 350ms debounce, and restarting right after typing loses the draft (the body is empty after cold recovery).
    // Wait for the observable fact that the draft is really written to persistent storage, and then restart.
    await browser.waitUntil(
      async () =>
        (await getV4ComposerDraftScopeSnapshot(DEFAULT_WORKSPACE, null)).text ===
        "E2E_PROVIDER_REGISTRY_PREWARM_DRAFT",
      { timeout: 10000, timeoutMsg: "项目草稿正文没有落盘" },
    );
    await restartIntoWorkspacePreservingProfile();
    await waitForV4ComposerText("E2E_PROVIDER_REGISTRY_PREWARM_DRAFT", "冷恢复没有保留项目草稿");
    await waitForV4ComposerSelectionReady(60000);

    const config = await getV4ModelConfig();
    expect(config).toMatchObject({
      model: MODEL_ID,
      provider: PROVIDER_ID,
      source: "composer",
    });
    await waitForSelectedModel(PROVIDER_ID, MODEL_ID);
    // Prewarm and menu changes do not update Recent; here the selected Provider is verified by the restored draft and the first real request.

    const runId = Date.now();
    const marker = `E2E_PROVIDER_REGISTRY_PREWARM_${runId}`;
    const prompt = `${marker}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(prompt);
    const capture = await waitForUpstreamNetworkCapture(marker);
    assertUpstreamRequestCapture(capture, {
      expectedText: prompt,
      model: MODEL_ID,
    });
    assertRequestUsesConfiguredProviderEndpoint(capture);
    await waitForV4TimelineContaining(E2E_REPLY_TOKEN);
    await waitForV4Pane(
      (snapshot) => !snapshot.canStop,
      "provider registry 冷启动首轮没有完成",
      90000,
    );
  });
});

function assertRequestUsesConfiguredProviderEndpoint(record: E2ENetworkCaptureRecord) {
  const expectedBaseURL = modelProviderReplayServer?.baseUrl.trim().replace(/\/+$/u, "");
  if (!expectedBaseURL) {
    throw new Error("provider registry prewarm replay server 尚未初始化");
  }
  if (record.url !== expectedBaseURL && !record.url.startsWith(`${expectedBaseURL}/`)) {
    throw new Error(
      `冷启动首个请求没有命中配置的 custom Provider Endpoint: ${JSON.stringify({
        expectedBaseURL,
        requestUrl: record.url,
      })}`,
    );
  }
}
