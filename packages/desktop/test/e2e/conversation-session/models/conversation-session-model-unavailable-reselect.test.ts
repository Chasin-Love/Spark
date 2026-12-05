import {
  TID_CHAT_ERROR_BANNER,
  TID_SETTINGS_BACK_BUTTON,
  TID_V4_COMPOSER_SEND,
} from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  clickTestIdByDom,
  pinE2ELocale,
  readModelProviders,
  waitForWorkspaceApp,
  type E2EModelProviderSnapshot,
} from "#e2e/helpers/desktop-app";
import {
  createCustomOpenAIChatCompletionsProvider,
  refreshSeededOpenAIProvidersThroughSettings,
} from "#e2e/helpers/custom-openai-provider";
import { removeCustomProviderFromPersonalConfig } from "#e2e/helpers/custom-openai-provider-store";
import { startConversationModelProviderReplayServer } from "#e2e/helpers/model-provider-replay";
import {
  getSelectedUpstreamModelLabel,
  getUpstreamProviderModelValues,
  selectUpstreamProviderModelById,
  waitForUpstreamModelSelected,
} from "#e2e/helpers/upstream-provider";
import {
  E2E_REPLY_TOKEN,
  getV4ConversationState,
  prepareV4ConversationE2E,
  sendV4Prompt,
  setV4ComposerText,
  waitForV4AssistantMessageContaining,
  waitForV4ComposerText,
  waitForV4ConversationState,
  waitForV4UserMessageContaining,
} from "#e2e/helpers/v4-conversation";

// Scenario: the Provider that owns the session's resident model is taken off the Registry (corresponding to a trial plan expiring / switching account).
// Expectation: the UI gives a "The model currently in use is no longer available" banner and sending is blocked; after reselecting an available model the banner disappears and sending can continue.
// Provider takedown is simulated by deleting the custom Provider + a settings page refresh, and does not rely on the account plan API.
const CASE_NAME = "conversation-session-model-unavailable-reselect";
const MODEL_ID = "glm-5.2";
const UNAVAILABLE_BANNER_TEXT = "当前使用的模型已不可用";
// Consistent with the case-local fixture's 400 response body; used to distinguish the history projection error banner from the model-invalid banner.
const PRIOR_ERROR_BANNER_TEXT = "synthetic prior failure before provider removal";
const DISMISS_BANNER_LABEL = "关闭错误提示";

let replay: Awaited<ReturnType<typeof startConversationModelProviderReplayServer>>;

describe("会话模型从 Registry 下架后提示重选 E2E", () => {
  before(async () => {
    replay = await startConversationModelProviderReplayServer(CASE_NAME);
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
    await replay?.stop();
  });

  it("MUR01: Provider 下架后先显示模型失效横幅并阻止发送；横幅各自可关闭且关闭只绑定该选择；重选后恢复发送", async function () {
    this.timeout(360000);
    const runId = Date.now();
    await prepareV4ConversationE2E({ skipProvider: true });
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30000);
    await pinE2ELocale("zh-CN");

    const stale = await createProvider("Stale Plan", `model-unavailable-stale-${runId}`, runId);
    const fallback = await createProvider(
      "Fallback Plan",
      `model-unavailable-fallback-${runId}`,
      runId,
    );
    const recovery = await createProvider(
      "Recovery Plan",
      `model-unavailable-recovery-${runId}`,
      runId,
    );

    // 1. Establish a session with the Provider that is about to be taken down.
    await selectProviderModel(stale);
    const primaryMarker = `E2E_MODEL_UNAVAILABLE_PRIMARY_${runId}`;
    await sendV4Prompt(buildPrompt(primaryMarker));
    await waitForV4ComposerText("", "首发后输入框没有清空");
    await waitForV4UserMessageContaining(primaryMarker);
    await waitForV4AssistantMessageContaining(E2E_REPLY_TOKEN);
    const sessionId = await waitForIdleSession("首发没有完成");

    // 1b. Before takedown, first leave a non-retryable 400 history projection error (control.lastError), and do not close it.
    //     Matching regression: after closing the model-invalid banner, the history projection error banner could never be closed (the close branch judged the raw state).
    const priorErrorMarker = `E2E_MODEL_UNAVAILABLE_PRIOR_ERROR_${runId}`;
    await sendV4Prompt(buildPrompt(priorErrorMarker));
    await waitForV4UserMessageContaining(priorErrorMarker);
    await waitForBannerText(PRIOR_ERROR_BANNER_TEXT, "400 终态后没有显示投影错误横幅");
    await waitForIdleSession("400 终态后会话没有收口");

    // 2. The Provider is deleted from Personal Config and the Registry is refreshed through the settings page, then return to the same session.
    await removeCustomProviderFromPersonalConfig(stale.id);
    await refreshSeededOpenAIProvidersThroughSettings([fallback.name, recovery.name]);
    await waitForV4ConversationState(
      (snapshot) => snapshot.sessionId === sessionId && snapshot.state === "idle",
      "刷新 Registry 后没有回到原会话",
      30000,
    );

    // 3. The model-invalid banner shows before the history projection error; after typing a body the send button is still blocked (the submit gate shares a source with the banner).
    await waitForBannerText(UNAVAILABLE_BANNER_TEXT, "Provider 下架后没有显示模型失效横幅");
    expect(await bannerContains(PRIOR_ERROR_BANNER_TEXT)).toBe(false);
    await setV4ComposerText(`E2E_MODEL_UNAVAILABLE_BLOCKED_${runId}`);
    await browser.waitUntil(async () => (await readSendButtonState()) === "disabled", {
      timeout: 15000,
      timeoutMsg: "模型失效后发送按钮仍可点击",
    });

    // 3b. Close the model-invalid banner → it is the history projection error banner's turn; it must also be closable; after both are closed there is no banner, and sending stays disabled.
    await dismissBanner();
    await waitForBannerText(PRIOR_ERROR_BANNER_TEXT, "关闭模型失效横幅后没有轮到历史投影错误横幅");
    expect(await bannerContains(UNAVAILABLE_BANNER_TEXT)).toBe(false);
    await dismissBanner();
    await browser.waitUntil(async () => (await countBanners()) === 0, {
      timeout: 15000,
      timeoutMsg: "关闭模型失效横幅后，历史投影错误横幅关不掉",
    });
    expect(await readSendButtonState()).toBe("disabled");

    // 3c. An ordinary catalog refresh (revision change) under the same invalid selection must not make a closed banner pop up again.
    await refreshSeededOpenAIProvidersThroughSettings([fallback.name, recovery.name]);
    await waitForV4ConversationState(
      (snapshot) => snapshot.sessionId === sessionId && snapshot.state === "idle",
      "普通刷新后没有回到原会话",
      30000,
    );
    expect(await countBanners()).toBe(0);

    // 4. Reselect a still available Provider: no banner pops up any more, sending resumes, and a round really completes.
    await selectProviderModel(fallback);
    await browser.waitUntil(async () => (await countBanners()) === 0, {
      timeout: 15000,
      timeoutMsg: "重选可用模型后又弹出了横幅",
    });
    await browser.waitUntil(async () => (await readSendButtonState()) === "enabled", {
      timeout: 15000,
      timeoutMsg: "重选可用模型后发送按钮仍不可用",
    });
    const recoveredMarker = `E2E_MODEL_UNAVAILABLE_RECOVERED_${runId}`;
    await setV4ComposerText("");
    await sendV4Prompt(buildPrompt(recoveredMarker));
    await waitForV4UserMessageContaining(recoveredMarker);
    await waitForV4AssistantMessageContaining(E2E_REPLY_TOKEN);
    await waitForIdleSession("重选后发送没有完成");

    // 5. The close record binds only to the selection that was closed: after switching to B, B is also taken down, the banner must reappear and sending is disabled again.
    //    Matching regression: the fingerprint once contained only the invalid reason, B's banner was swallowed by A's close record, and silent blocking reappeared.
    await removeCustomProviderFromPersonalConfig(fallback.id);
    await refreshSeededOpenAIProvidersThroughSettings([recovery.name]);
    await waitForV4ConversationState(
      (snapshot) => snapshot.sessionId === sessionId && snapshot.state === "idle",
      "下架第二个 Provider 后没有回到原会话",
      30000,
    );
    await waitForBannerText(
      UNAVAILABLE_BANNER_TEXT,
      "改选后的 Provider 再次下架时，失效横幅被之前的关闭记录吞掉",
    );
    await browser.waitUntil(async () => (await readSendButtonState()) === "disabled", {
      timeout: 15000,
      timeoutMsg: "第二个 Provider 下架后发送按钮仍可点击",
    });

    // 6. Reselect an available Provider again: the banner disappears, sending resumes, and a round really completes.
    await selectProviderModel(recovery);
    await browser.waitUntil(async () => (await countBanners()) === 0, {
      timeout: 15000,
      timeoutMsg: "第二次重选可用模型后横幅没有消失",
    });
    const finalMarker = `E2E_MODEL_UNAVAILABLE_FINAL_${runId}`;
    await sendV4Prompt(buildPrompt(finalMarker));
    await waitForV4UserMessageContaining(finalMarker);
    await waitForV4AssistantMessageContaining(E2E_REPLY_TOKEN);
    await waitForIdleSession("第二次重选后发送没有完成");
  });
});

async function createProvider(label: string, basePath: string, runId: number) {
  const baseURL = `${replay.baseUrl.replace(/\/+$/, "")}/${basePath}`;
  const provider = await createCustomOpenAIChatCompletionsProvider({
    baseURL,
    modelId: MODEL_ID,
    providerName: `${label} E2E ${runId}`,
  });
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, {
    timeout: 15000,
    timeoutMsg: "设置页返回按钮没有出现",
  });
  await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30000);
  return provider;
}

async function selectProviderModel(provider: E2EModelProviderSnapshot) {
  await selectUpstreamProviderModelById(MODEL_ID, {
    includePlainModelFallback: false,
    providerId: provider.id,
    providerName: provider.name,
  });
  await waitForUpstreamModelSelected(MODEL_ID, {
    includePlainModelFallback: false,
    providerId: provider.id,
  });
  const label = await getSelectedUpstreamModelLabel();
  const accepted = getUpstreamProviderModelValues(MODEL_ID, {
    includePlainModelFallback: false,
    providerId: provider.id,
  });
  if (!accepted.includes(label.currentValue)) {
    throw new Error(`没有选中 ${provider.name}: ${JSON.stringify({ accepted, label })}`);
  }
}

function buildPrompt(marker: string) {
  return `${marker}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
}

async function waitForIdleSession(timeoutMsg: string) {
  const snapshot = await waitForV4ConversationState(
    (candidate) =>
      candidate.state === "idle" && candidate.queueCount === 0 && Boolean(candidate.sessionId),
    timeoutMsg,
    90000,
  );
  if (!snapshot.sessionId) throw new Error(`${timeoutMsg}: sessionId missing`);
  return snapshot.sessionId;
}

/** The real usable state of the v4 send button; returns missing when the button does not exist, to avoid misjudging "not rendered" as either state. */
async function readSendButtonState() {
  return browser.execute((sendTestId) => {
    const button = document.querySelector<HTMLButtonElement>(`[data-testid="${sendTestId}"]`);
    if (!button) return "missing" as const;
    return button.disabled || button.getAttribute("aria-disabled") === "true"
      ? ("disabled" as const)
      : ("enabled" as const);
  }, TID_V4_COMPOSER_SEND);
}

async function countBanners() {
  return browser.execute(
    (bannerTestId) => document.querySelectorAll(`[data-testid="${bannerTestId}"]`).length,
    TID_CHAT_ERROR_BANNER,
  );
}

/** Click the close button of the current banner (the aria-label is fixed to Chinese, with pinE2ELocale("zh-CN") set beforehand). */
async function dismissBanner() {
  const clicked = await browser.execute(
    (bannerTestId, label) => {
      const banner = document.querySelector<HTMLElement>(`[data-testid="${bannerTestId}"]`);
      const button = banner?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
      if (!button || button.disabled) return false;
      button.click();
      return true;
    },
    TID_CHAT_ERROR_BANNER,
    DISMISS_BANNER_LABEL,
  );
  if (!clicked) throw new Error("错误横幅上没有可点击的关闭按钮");
}

async function bannerContains(text: string) {
  return browser.execute(
    (bannerTestId, expected) =>
      Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${bannerTestId}"]`)).some(
        (node) => (node.innerText ?? "").includes(expected),
      ),
    TID_CHAT_ERROR_BANNER,
    text,
  );
}

async function waitForBannerText(text: string, timeoutMsg: string) {
  try {
    await browser.waitUntil(() => bannerContains(text), { timeout: 30000, timeoutMsg });
  } catch (error) {
    // On failure bring runtime evidence: the toolbar's current model, the banner text, and the Providers remaining in Personal Config.
    const diagnostic = await browser.execute(() => ({
      banners: Array.from(
        document.querySelectorAll<HTMLElement>('[data-testid="chat-error-banner"]'),
      ).map((node) => node.innerText.slice(0, 300)),
      modelTrigger: document
        .querySelector<HTMLElement>('[data-testid="chat-model-select-trigger"]')
        ?.outerHTML.slice(0, 600),
      sendButton: document
        .querySelector<HTMLButtonElement>('[data-testid="v4-composer-send"]')
        ?.outerHTML.slice(0, 300),
    }));
    const providers = (await readModelProviders()).map((provider) => ({
      id: provider.id,
      name: provider.name,
      models: provider.models.map((model) => (typeof model === "string" ? model : model.id)),
    }));
    const conversation = await getV4ConversationState();
    throw new Error(`${timeoutMsg}; ${JSON.stringify({ conversation, diagnostic, providers })}`, {
      cause: error,
    });
  }
}
