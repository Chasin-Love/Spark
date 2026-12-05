import { TID_CHAT_ERROR_BANNER, TID_CHAT_MODEL_SELECT_TRIGGER } from "@spark/shared/test-ids";
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  prepareHighspeedDrawWorkspace,
  waitForHighspeedComposerCleared,
} from "#e2e/helpers/highspeed-card";
import { seedReplayProvider } from "#e2e/helpers/model-provider-restart";
import { getV4Messages, sendV4Prompt, waitForV4ComposerText } from "#e2e/helpers/v4-conversation";

const PROMPT = "E2E_HIGHSPEED_ADMISSION_RETAINS_DRAFT";
const RECOVERY_PROVIDER_ID = "highspeed-admission-recovery";
const RECOVERY_MODEL_ID = "recovery-model";

/**
 * Revoke the Coding Plan in the only window where draw has hit but sendText has not yet entered Agent admission.
 * This probe only creates a real Registry change, and does not forge a Command ACK or Renderer state.
 */
async function installHighspeedAdmissionRegistryRace() {
  await browser.execute(() => {
    const element = document.querySelector('[data-testid="v4-model-config"]');
    if (!element) throw new Error("Highspeed admission probe 找不到模型配置入口");
    const fiberKey = Object.keys(element).find((key) => key.startsWith("__reactFiber"));
    let fiber = fiberKey
      ? (element as unknown as Record<string, { return?: unknown }>)[fiberKey]
      : undefined;
    let services: any;
    while (fiber) {
      const value = (fiber as any).memoizedProps?.value;
      const candidate = value?.highspeedCardService
        ? value
        : (fiber as any).memoizedProps?.services;
      if (candidate?.highspeedCardService && candidate?.providerSettingsService) {
        services = candidate;
        break;
      }
      fiber = (fiber as any).return;
    }
    if (!services) throw new Error("Highspeed admission probe 找不到 Workspace services");

    const highspeed = services.highspeedCardService;
    const originalPrepareTurn = highspeed.prepareTurn;
    (window as any).__restoreHighspeedAdmissionRegistryRace = () => {
      highspeed.prepareTurn = originalPrepareTurn;
      delete (window as any).__restoreHighspeedAdmissionRegistryRace;
    };
    highspeed.prepareTurn = async (...args: unknown[]) => {
      const result = await originalPrepareTurn.apply(highspeed, args);
      if (result?.kind !== "accelerated") return result;

      // Bug reproduction: an ordinary model exists at draw time; before command admission the account Provider and the derived Provider are taken down together.
      await services.oauthService.logoutAll();
      await services.providerSettingsService.refresh("e2e-highspeed-admission-registry-race");
      return result;
    };
  });
}

async function restoreHighspeedAdmissionRegistryRace() {
  await browser.execute(() => {
    (window as any).__restoreHighspeedAdmissionRegistryRace?.();
  });
}

describe("Highspeed card admission rejection E2E", () => {
  after(async () => {
    await restoreHighspeedAdmissionRegistryRace().catch(() => undefined);
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("HS-E2E-04: Highspeed 与退回目标都不可用时恢复输入并退出加速态", async function () {
    this.timeout(180000);

    // Keep one non-account Provider. After the account exits the Registry still has selectable models, and the assertion that the button is released is truly because of the
    // Highspeed lock, rather than misjudging the legitimate disable of "Registry is empty" as a product regression.
    await seedReplayProvider({
      id: RECOVERY_PROVIDER_ID,
      models: [RECOVERY_MODEL_ID],
      name: "Highspeed Admission Recovery",
    });
    await prepareHighspeedDrawWorkspace();
    await installHighspeedAdmissionRegistryRace();
    await sendV4Prompt(PROMPT);

    await waitForV4ComposerText(PROMPT, "Highspeed 准入拒绝后 Composer 没有恢复原输入", 30000);
    await waitForHighspeedComposerCleared("Highspeed 准入拒绝后输入框仍处于加速态");
    // Reason for the fix: under the centered draft layout the composer is inside the timeline container, and timelineText would contain the restored
    // original input, making the assertion never hold; the rejection semantics only look at whether that user message row appears in the timeline.
    const userMessages = await getV4Messages("user");
    expect(userMessages.some((message) => message.text.includes(PROMPT))).toBe(false);
    expect(await $(`[data-testid="${TID_CHAT_ERROR_BANNER}"]`).isExisting()).toBe(false);

    const modelTrigger = $(`[data-testid="${TID_CHAT_MODEL_SELECT_TRIGGER}"]`);
    await modelTrigger.waitForExist({ timeout: 15000 });
    await browser.waitUntil(
      async () =>
        (await modelTrigger.isEnabled()) &&
        (await modelTrigger.getAttribute("aria-disabled")) !== "true",
      { timeout: 15000, timeoutMsg: "Highspeed 准入拒绝后模型选择器没有解除锁定" },
    );
    await modelTrigger.click();
    await browser.waitUntil(
      async () => (await modelTrigger.getAttribute("aria-expanded")) === "true",
      { timeout: 15000, timeoutMsg: "Highspeed 准入拒绝后模型选择器仍无法打开" },
    );
    await browser.keys("Escape");
  });
});
