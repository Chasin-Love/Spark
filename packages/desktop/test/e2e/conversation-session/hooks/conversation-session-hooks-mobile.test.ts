import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import {
  TID_TASK_ITEM,
  TID_V4_HOOK_DETAILS_CONTENT,
  TID_V4_HOOK_DETAILS_TRIGGER,
  testId,
} from "@spark/shared/test-ids";
import { clearAppData, DEFAULT_WORKSPACE, seedSettings } from "#e2e/helpers/desktop-app";
import { countUpstreamRequestsContaining } from "#e2e/helpers/conversation-session-network";
import {
  HOOKS_CASE_MARKERS,
  hasHookRecord,
  installHooksLifecycleFixture,
  restoreHooksLifecycleFixture,
  waitForHookScenarioTrace,
} from "#e2e/helpers/hooks-lifecycle-fixture";
import { openMobilePairingPage, seedMobileFixtureLogin } from "#e2e/helpers/mobile-pairing";
import { skipOccupationOnboardingIfPresent } from "#e2e/helpers/occupation-onboarding";
import { selectUpstreamModel, selectUpstreamThoughtLevel } from "#e2e/helpers/upstream-provider";
import {
  getV4ConversationState,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4ConversationState,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";
import { obtainUnreadPairingUrl, showMobileTaskHome } from "#e2e/helpers/web-remote-unread";
import { openWorkspaceDraftFromSidebar } from "#e2e/helpers/workspace-agent-warmup";

// ZCT-2118215639243444224: Chrome 109 remote control opens a session containing Hook records, and the Hook detail component calls
// executions.toSorted which throws TypeError, and the regional error boundary shows "Something went wrong with this section".
// This case opens a similar session in phone Web and expands the Hook details; by default a new Chrome is used for regression,
// and setting SPARK_E2E_MOBILE_BROWSER_EXECUTABLE can swap in an older browser to verify the polyfill.
const CASE_MARKER = "HK-MOB-01";
const artifactDir = resolve(process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/hooks-mobile");
const REGION_ERROR_TEXT = /这块界面出了点问题|This section ran into a problem/u;

describe("Hook 详情手机 Web 远控", () => {
  before(async function () {
    this.timeout(120000);
    await installHooksLifecycleFixture();
    await seedSettings({ locale: "zh-CN", localePreference: "zh-CN" });
    await skipOccupationOnboardingIfPresent();
    await prepareV4ConversationE2E();
  });

  after(async () => {
    await restoreHooksLifecycleFixture();
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it(`${CASE_MARKER}: 手机打开含 Hook 记录的会话，Hook 详情可展开且不触发区域错误`, async function () {
    this.timeout(240000);
    await openWorkspaceDraftFromSidebar(DEFAULT_WORKSPACE);
    await selectUpstreamModel();
    await selectUpstreamThoughtLevel();
    // The UserPromptSubmit Hook intercepts before the model, producing only a Hook record, and no upstream replay is needed.
    const marker = HOOKS_CASE_MARKERS.promptBlock;
    await sendV4Prompt(`${marker}: this prompt must be blocked before the model.`);
    await waitForV4TimelineContaining(marker);
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "idle" && Boolean(snapshot.taskId),
      "Hook 拦截后会话没有回到 idle",
      60000,
    );
    await waitForHookScenarioTrace(
      marker,
      (records) =>
        hasHookRecord(records, {
          executor: "process",
          hook_event_name: "UserPromptSubmit",
          phase: "completed",
        }),
      "UserPromptSubmit Hook 没有执行完成",
    );
    expect(await countUpstreamRequestsContaining(marker)).toBe(0);
    const taskId = (await getV4ConversationState()).taskId;
    if (!taskId) throw new Error("Hook 会话缺少 taskId");
    const triggerTestId = await browser.waitUntil(
      () =>
        browser.execute(
          (text: string, prefix: string) =>
            Array.from(document.querySelectorAll<HTMLElement>("[data-turn-id]"))
              .find((turn) => turn.textContent?.includes(text))
              ?.querySelector<HTMLElement>(`[data-testid^="${prefix}-"]`)
              ?.getAttribute("data-testid") ?? false,
          marker,
          TID_V4_HOOK_DETAILS_TRIGGER,
        ),
      { timeout: 15000, timeoutMsg: "桌面端没有出现 Hook 详情入口" },
    );
    const turnId = triggerTestId.slice(TID_V4_HOOK_DETAILS_TRIGGER.length + 1);

    const endpoint = process.env.SPARK_WEB_REMOTE_CONTROL_URL;
    if (!endpoint) throw new Error("mobile fixture missing");
    const pairingUrl = await obtainUnreadPairingUrl(new URL(endpoint).origin);
    const executablePath = process.env.SPARK_E2E_MOBILE_BROWSER_EXECUTABLE;
    const chrome = await chromium.launch({
      ...(executablePath ? { executablePath } : { channel: "chrome" }),
      headless: true,
    });
    const pageErrors: string[] = [];
    try {
      const context = await chrome.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        locale: "zh-CN",
      });
      await seedMobileFixtureLogin(context);
      const page = await context.newPage();
      page.on("pageerror", (error) => pageErrors.push(error.message));
      await openMobilePairingPage(page, pairingUrl, {
        artifactDir,
        caseMarker: CASE_MARKER,
        phase: "pairing",
        readySelector: '[data-testid="sidebar"], [data-mobile-page="chat"]',
      });
      const browserVersion = chrome.version();
      await showMobileTaskHome(page);
      const toggles = page.getByTestId("virtual-project-toggle");
      for (let index = 0; index < (await toggles.count()); index++) {
        const toggle = toggles.nth(index);
        if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
      }
      await mkdir(artifactDir, { recursive: true });
      const content = page.getByTestId(testId(TID_V4_HOOK_DETAILS_CONTENT, turnId));
      try {
        await page.getByTestId(testId(TID_TASK_ITEM, taskId)).first().click();
        const session = page.locator(`[data-session-id="${taskId}"]`);
        await session.getByText(marker, { exact: false }).first().waitFor({ timeout: 30000 });
        const trigger = session.getByTestId(testId(TID_V4_HOOK_DETAILS_TRIGGER, turnId));
        await trigger.waitFor({ timeout: 30000 });
        await trigger.click();
        await content.waitFor({ timeout: 15000 });
      } catch (error) {
        // The regional error boundary replaces the whole turn's content, and on a wait timeout the on-site text and screenshot are needed to tell the cause.
        await page.screenshot({ path: resolve(artifactDir, `${CASE_MARKER}-failure.png`) });
        await writeFile(
          resolve(artifactDir, `${CASE_MARKER}-failure.json`),
          JSON.stringify(
            { browserVersion, bodyText: await page.locator("body").innerText(), pageErrors },
            null,
            2,
          ),
        );
        throw error;
      }
      const contentText = (await content.textContent()) ?? "";
      const bodyText = await page.locator("body").innerText();
      await page.screenshot({ path: resolve(artifactDir, `${CASE_MARKER}-mobile.png`) });
      await writeFile(
        resolve(artifactDir, `${CASE_MARKER}.json`),
        JSON.stringify({ browserVersion, taskId, turnId, contentText, pageErrors }, null, 2),
      );
      expect(contentText).toContain("UserPromptSubmit");
      expect(REGION_ERROR_TEXT.test(bodyText)).toBe(false);
      expect(pageErrors).toEqual([]);
    } finally {
      await chrome.close();
    }
  });
});
