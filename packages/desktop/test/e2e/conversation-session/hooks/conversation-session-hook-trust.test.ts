import { openWorkspaceDraftFromSidebar } from "#e2e/helpers/workspace-agent-warmup";
import { chromium, type Browser, type Page } from "playwright-core";
import { join } from "node:path";
import { openMobilePairingPage, seedMobileFixtureLogin } from "#e2e/helpers/mobile-pairing";
import { obtainUnreadPairingUrl, showMobileTaskHome } from "#e2e/helpers/web-remote-unread";
/**
 * Formal E2E - Workspace Hook Trust soft gate and per-item persistent trust (HK05-HK07, HK18-HK19).
 * Passed manual review and promoted by e2e:promote from manual-review/pending,
 * entering the regular regression gate with default spec discovery; the fixture uses case-local provider replay.
 *
 * Evidence layers:
 * - UI/interaction: composer Hook icon overlay, the "Trust" button in the Settings Hooks row, the locked Switch
 * - Runtime: `.hook-trust-e2e/executions.jsonl` execution evidence (zero execution when untrusted, no catch-up run,
 *   natural-event execution after trust)
 * - Persistence: `<E2E_HOME>/.spark/security/workspace-hook-trust-v1.json` exact on-disk write
 *
 * The fixture is written to disk by wdio.conf.ts in the beforeSession phase (inside resetE2EHome),
 * and the first agent process loads workspace hooks at cold start; the spec does not install them again.
 */
import {
  TID_CHAT_MODE_SELECT_TRIGGER,
  TID_V4_WORKSPACE_HOOK_PENDING_TRIGGER,
  TID_V4_WORKSPACE_HOOK_PENDING_UNREAD,
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  TID_TASK_ITEM,
  TID_V4_WORKSPACE_HOOK_PENDING_POPOVER,
  TID_V4_WORKSPACE_HOOK_PENDING_DISMISS,
  TID_V4_WORKSPACE_HOOK_PENDING_REVIEW,
  testId,
} from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  clickTestIdByDom,
  waitForWorkspaceApp,
} from "#e2e/helpers/desktop-app";
import { sel } from "#e2e/helpers/selectors";
import {
  E2E_HOOK_TRUST_LABELS,
  E2E_HOOK_TRUST_SCRIPT_MISSING_LABEL,
  readHookTrustExecutions,
  readHookTrustStore,
  waitForHookTrustExecution,
  waitForHookTrustStoreRecords,
} from "#e2e/helpers/hook-trust-fixture";
import {
  getV4ConversationState,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";

const HOOKS_SECTION_SELECTOR = '[data-testid="hooks-settings-section"]';
const HOOK_ROW_SELECTOR = '//div[@data-testid="configured-hook-row"]';
// The Trust button is located by the ShieldCheck icon (lucide class), not depending on locale copy.
const TRUST_BUTTON_IN_ROW = './/button[.//*[contains(@class, "lucide-shield-check")]]';

describe("Workspace Hook Trust (HK05–HK07, HK18–HK19)", () => {
  before(async function () {
    this.timeout(120000);
    await prepareV4ConversationE2E();
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("HK05: 未信任 Hook 被软门禁跳过，图标浮层引导进设置，行内只提供信任与锁定开关", async function () {
    this.timeout(180000);

    expect(await $(sel(TID_V4_WORKSPACE_HOOK_PENDING_TRIGGER)).isExisting()).toBe(false);
    await sendV4Prompt("E2E_HOOK_TRUST: reply with ok");
    await waitForIdle("Soft-gated turn did not return to idle");

    // The soft gate does not block the conversation, and an untrusted Hook has zero executions.
    const trigger = $(sel(TID_V4_WORKSPACE_HOOK_PENDING_TRIGGER));
    await trigger.waitForDisplayed({ timeout: 30000 });
    expect(await $(sel(TID_V4_WORKSPACE_HOOK_PENDING_UNREAD)).isDisplayed()).toBe(true);
    expect(await $(sel(TID_V4_WORKSPACE_HOOK_PENDING_POPOVER)).isExisting()).toBe(false);
    expect(await $('[data-testid="v4-workspace-hook-pending-banner"]').isExisting()).toBe(false);
    const adjacent = await browser.execute(
      (modeId, hookId) => {
        const mode = document.querySelector(`[data-testid="${modeId}"]`)!;
        const hook = document.querySelector(`[data-testid="${hookId}"]`)!;
        const a = mode.getBoundingClientRect();
        const b = hook.getBoundingClientRect();
        return b.left >= a.right && b.left - a.right <= 12 && Math.abs(a.top - b.top) <= 2;
      },
      TID_CHAT_MODE_SELECT_TRIGGER,
      TID_V4_WORKSPACE_HOOK_PENDING_TRIGGER,
    );
    expect(adjacent).toBe(true);
    await trigger.click();
    await $(sel(TID_V4_WORKSPACE_HOOK_PENDING_POPOVER)).waitForDisplayed();
    expect(await $(sel(TID_V4_WORKSPACE_HOOK_PENDING_UNREAD)).isExisting()).toBe(false);
    await browser.keys("Escape");
    await $(sel(TID_V4_WORKSPACE_HOOK_PENDING_POPOVER)).waitForDisplayed({ reverse: true });
    expect(await trigger.isFocused()).toBe(true);
    await browser.keys("Enter");
    await $(sel(TID_V4_WORKSPACE_HOOK_PENDING_POPOVER)).waitForDisplayed();
    expect(await readHookTrustExecutions()).toHaveLength(0);

    // From the composer Hook icon overlay enter Settings → Hooks.
    await clickTestIdByDom(TID_V4_WORKSPACE_HOOK_PENDING_REVIEW, {
      timeout: 15000,
    });
    await $(sel(TID_SETTINGS_PAGE)).waitForDisplayed({ timeout: 15000 });
    await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "hooks"), {
      timeout: 15000,
    });
    await $(HOOKS_SECTION_SELECTOR).waitForDisplayed({ timeout: 15000 });

    // All three reviewable workspace Hook declarations are untrusted: only the "Trust" button + a locked, off switch,
    // no other review actions (Allow once / Trust all / Keep blocked all do not exist).
    // The fourth row is HK18's missing-entry-script declaration, asserted separately.
    await waitForHookTrustRowCount(4);
    for (const label of Object.values(E2E_HOOK_TRUST_LABELS)) {
      await assertUntrustedHookRow(label);
    }

    // The ignore icon is renderer-local behavior and produces no Trust mutation.
    await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, {
      timeout: 15000,
    });
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30000);
    expect(await $(sel(TID_V4_WORKSPACE_HOOK_PENDING_UNREAD)).isExisting()).toBe(false);
    await $(sel(TID_V4_WORKSPACE_HOOK_PENDING_TRIGGER)).click();
    await clickTestIdByDom(TID_V4_WORKSPACE_HOOK_PENDING_DISMISS, {
      timeout: 15000,
    });
    await $(sel(TID_V4_WORKSPACE_HOOK_PENDING_POPOVER)).waitForDisplayed({
      timeout: 15000,
      reverse: true,
    });
    expect(await $(sel(TID_V4_WORKSPACE_HOOK_PENDING_TRIGGER)).isExisting()).toBe(false);
    expect(await readHookTrustStore()).toBeNull();
  });

  it("HK06: 行内信任单条声明，只对该条精确持久落盘，其余行保持可审核", async function () {
    this.timeout(180000);

    await openHooksSettings();

    const trustButton = await findTrustButton(E2E_HOOK_TRUST_LABELS.sessionStartA);
    await trustButton.waitForDisplayed({ timeout: 15000 });
    await trustButton.click();

    const records = await waitForHookTrustStoreRecords(
      (items) => items.length === 1,
      "Trusting session-start-a did not persist exactly one store record",
    );
    expect(records[0]!.decision).toBe("trusted");
    expect(records[0]!.eventAtGrant).toBe("SessionStart");

    // The trusted row's button disappears; the other two still show "Trust".
    await assertNoTrustButton(E2E_HOOK_TRUST_LABELS.sessionStartA);
    for (const label of [E2E_HOOK_TRUST_LABELS.sessionStartB, E2E_HOOK_TRUST_LABELS.promptSubmit]) {
      await (await findTrustButton(label)).waitForDisplayed({ timeout: 15000 });
    }

    await closeHooksSettings();
  });

  it("HK07: 信任不补跑已跳过的 SessionStart，只作用于未来自然事件", async function () {
    this.timeout(240000);

    // First segment (same task): after trusting UserPromptSubmit, send another prompt,
    // a prompt-submit record appearing = trust acts only on future natural events;
    // no SessionStart record throughout = the already trusted session-start-a is not caught up.
    await openHooksSettings();
    await clickTrustButton(E2E_HOOK_TRUST_LABELS.promptSubmit);
    await waitForHookTrustStoreRecords(
      (items) => items.length === 2,
      "Trusting prompt-submit did not persist a second store record",
    );
    await closeHooksSettings();

    await sendV4Prompt("E2E_HOOK_TRUST second prompt: reply with ok");
    await waitForHookTrustExecution(
      E2E_HOOK_TRUST_LABELS.promptSubmit,
      "Trusted UserPromptSubmit hook did not run on next natural prompt",
    );
    await waitForIdle("Second turn did not return to idle");

    const inTaskExecutions = await readHookTrustExecutions();
    expect(inTaskExecutions.filter((item) => item.event === "SessionStart")).toHaveLength(0);
    expect(inTaskExecutions.some((item) => item.label === E2E_HOOK_TRUST_LABELS.promptSubmit)).toBe(
      true,
    );

    // Second segment (new task): the literal semantics of catalog HK07 - the new task's natural SessionStart
    // executes per Trust. This path differs from UserPromptSubmit: it covers the full chain of config discovery, trust store reading and admission evaluation
    // at new session cold start, and is not skipped on the grounds of "semantic equivalence".
    // A global new task allocates a virtual directory; Hook, Skill and session candidates must keep using the project that owns the fixture.
    await openWorkspaceDraftFromSidebar(DEFAULT_WORKSPACE);
    await sendV4Prompt("E2E_HOOK_TRUST new task: reply with ok");
    await waitForHookTrustExecution(
      E2E_HOOK_TRUST_LABELS.sessionStartA,
      "Trusted SessionStart hook did not run on the next natural session start",
    );
    await waitForIdle("New-task turn did not return to idle");

    await $(sel(TID_V4_WORKSPACE_HOOK_PENDING_UNREAD)).waitForDisplayed();
    const executions = await readHookTrustExecutions();
    // The trusted a executes on the new task's natural SessionStart, and only once;
    // the untrusted b is still skipped by the soft gate.
    expect(
      executions.filter((item) => item.label === E2E_HOOK_TRUST_LABELS.sessionStartA),
    ).toHaveLength(1);
    expect(executions.some((item) => item.label === E2E_HOOK_TRUST_LABELS.sessionStartB)).toBe(
      false,
    );
    // The responsive acceptance is placed after project navigation, to avoid a narrow viewport affecting later sidebar operations.
    await $(sel(TID_V4_WORKSPACE_HOOK_PENDING_TRIGGER)).click();
    await verifyHookReminderLayouts();
    await browser.keys("Escape");
    await $(sel(TID_V4_WORKSPACE_HOOK_PENDING_POPOVER)).waitForDisplayed({ reverse: true });
  });

  // Placed last: the narrow viewport acceptance changes the sidebar state, affecting HK07's project navigation.
  it("HK18: 入口脚本不存在的声明不提供信任，开关锁定，各视口与主题下原因可见", async function () {
    this.timeout(180000);

    // The new task's settings page defaults to user scope; same as HK05, enter the workspace scope through the Hook icon overlay.
    await $(sel(TID_V4_WORKSPACE_HOOK_PENDING_TRIGGER)).click();
    await clickTestIdByDom(TID_V4_WORKSPACE_HOOK_PENDING_REVIEW, { timeout: 15000 });
    await $(sel(TID_SETTINGS_PAGE)).waitForDisplayed({ timeout: 15000 });
    await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "hooks"), { timeout: 15000 });
    await $(HOOKS_SECTION_SELECTOR).waitForDisplayed({ timeout: 15000 });
    const row = await $(hookRowSelector(E2E_HOOK_TRUST_SCRIPT_MISSING_LABEL));
    await row.waitForDisplayed({ timeout: 15000 });
    // Nothing reviewable: only a locked, off Switch, no "Trust" button.
    expect(await row.$$("button")).toHaveLength(1);
    expect(await (await row.$(TRUST_BUTTON_IN_ROW)).isExisting()).toBe(false);
    const switchControl = await row.$('button[role="switch"]');
    expect(await switchControl.getAttribute("aria-checked")).toBe("false");
    expect(await switchControl.getAttribute("disabled")).not.toBeNull();
    await verifyScriptUnavailableRowLayouts();
    await closeHooksSettings();
    expect(
      (await readHookTrustExecutions()).some(
        (item) => item.label === E2E_HOOK_TRUST_SCRIPT_MISSING_LABEL,
      ),
    ).toBe(false);
    // HK06/HK07 already trusted the other rows; the Stop declaration with a missing entry must not appear in the store.
    expect((await readHookTrustStore())?.some((record) => record.eventAtGrant === "Stop")).toBe(
      false,
    );
  });

  // Phone Web remote control and desktop share the same Host settings data: a row with a missing entry script likewise shows only the reason, with the switch locked and no trust button.
  it("HK19: 手机 Web 远控设置页对入口脚本缺失的 Hook 显示原因、锁定开关、无信任按钮", async function () {
    this.timeout(180000);
    const artifactDir = process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts";
    const { taskId } = await getV4ConversationState();
    expect(taskId).toBeTruthy();
    // The narrow viewport acceptance of the preceding case collapses the sidebar; the pairing entry is at the bottom of the sidebar, so expand it first.
    if (await sidebarCollapsed()) {
      await browser.execute(() => {
        document
          .querySelector<HTMLButtonElement>(
            'button[aria-label="切换侧边栏"], button[aria-label="Toggle sidebar"]',
          )
          ?.click();
      });
      await browser.waitUntil(async () => !(await sidebarCollapsed()), {
        timeout: 15000,
        timeoutMsg: "HK19 could not expand the sidebar before pairing",
      });
    }
    // The remote control fixture (web-remote-control-auth-gate-fixture registers this spec) provides a local relay and test login state,
    // otherwise the desktop remote control dialog would stop at the login gate and could not get the pairing link.
    const endpoint = process.env.SPARK_WEB_REMOTE_CONTROL_URL;
    if (!endpoint) throw new Error("HK19 requires the web remote control fixture");
    const pairingUrl = await obtainUnreadPairingUrl(new URL(endpoint).origin);
    const executablePath =
      process.env.SPARK_E2E_MOBILE_BROWSER_EXECUTABLE || process.env.R3_MOBILE_CHROME;
    let chrome: Browser | undefined;
    let page: Page | undefined;
    try {
      chrome = await chromium.launch({
        ...(executablePath ? { executablePath } : { channel: "chrome" }),
        headless: true,
      });
      const context = await chrome.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        locale: "zh-CN",
      });
      await seedMobileFixtureLogin(context);
      page = await context.newPage();
      await openMobilePairingPage(page, pairingUrl, {
        artifactDir,
        caseMarker: "HK19",
        phase: "mobile",
        readySelector: '[data-testid="sidebar"], [data-mobile-page="chat"]',
      });
      await showMobileTaskHome(page);
      await page.getByTestId(testId(TID_TASK_ITEM, taskId!)).click();
      await page.getByTestId(TID_V4_WORKSPACE_HOOK_PENDING_TRIGGER).click();
      await page.getByTestId(TID_V4_WORKSPACE_HOOK_PENDING_REVIEW).click();
      await page.getByTestId(TID_SETTINGS_PAGE).waitFor({ state: "visible" });
      const hooksNav = page.getByTestId(testId(TID_SETTINGS_SECTION_NAV, "hooks"));
      if (await hooksNav.isVisible()) await hooksNav.click();
      const row = page
        .locator('[data-testid="configured-hook-row"]')
        .filter({ hasText: E2E_HOOK_TRUST_SCRIPT_MISSING_LABEL });
      await row.waitFor({ state: "visible" });
      await row.scrollIntoViewIfNeeded();
      expect(await row.innerText()).toContain(SCRIPT_UNAVAILABLE_TEXT["zh-CN"]!);
      expect(await row.locator("button").count()).toBe(1);
      expect(await row.locator(".lucide-shield-check").count()).toBe(0);
      const switchControl = row.locator('button[role="switch"]');
      expect(await switchControl.getAttribute("aria-checked")).toBe("false");
      expect(await switchControl.isDisabled()).toBe(true);
      const box = await row.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
      for (const theme of ["zai-light", "zai-dark"]) {
        await page.evaluate((value) => {
          (
            window as typeof window & { __testActions: { setTheme(value: string): void } }
          ).__testActions.setTheme(value);
        }, theme);
        await page.screenshot({
          path: join(artifactDir, `hook-script-unavailable-mobile-${theme}.png`),
        });
      }
    } catch (error) {
      if (page && !page.isClosed()) {
        await page.screenshot({ path: join(artifactDir, "HK19-mobile-failure.png") });
      }
      throw error;
    } finally {
      await chrome?.close();
    }
  });
});

async function sidebarCollapsed(): Promise<boolean> {
  return browser.execute(
    () =>
      (document.querySelector('[data-testid="sidebar"]')?.getBoundingClientRect().width ?? 0) < 100,
  );
}

const SCRIPT_UNAVAILABLE_TEXT: Record<string, string> = {
  "zh-CN": "入口脚本不存在或无法读取",
  "en-US": "Script missing or unreadable",
};

/** HK18 visual acceptance: 1200/390 × light/dark theme × Chinese/English, the reason label is visible and does not overflow the row. */
async function verifyScriptUnavailableRowLayouts(): Promise<void> {
  await withLayoutMatrix(async ({ width, theme, locale }) => {
    const row = $(hookRowSelector(E2E_HOOK_TRUST_SCRIPT_MISSING_LABEL));
    await row.scrollIntoView({ block: "center" });
    await expect(row).toHaveText(expect.stringContaining(SCRIPT_UNAVAILABLE_TEXT[locale]!));
    const fits = await browser.execute((label: string) => {
      const element = Array.from(
        document.querySelectorAll<HTMLElement>('[data-testid="configured-hook-row"]'),
      ).find((candidate) => candidate.innerText.includes(label))!;
      const rowRect = element.getBoundingClientRect();
      return Array.from(element.querySelectorAll("*")).every((child) => {
        const rect = child.getBoundingClientRect();
        return (
          rect.width === 0 || (rect.left >= rowRect.left - 1 && rect.right <= rowRect.right + 1)
        );
      });
    }, E2E_HOOK_TRUST_SCRIPT_MISSING_LABEL);
    expect(fits).toBe(true);
    await browser.saveScreenshot(
      `.e2e-artifacts/hook-script-unavailable-${width}-${theme}-${locale}.png`,
    );
  });
}

async function verifyHookReminderLayouts(): Promise<void> {
  await withLayoutMatrix(async ({ width, theme, locale }) => {
    const popover = $(sel(TID_V4_WORKSPACE_HOOK_PENDING_POPOVER));
    await expect(popover).toHaveText(
      expect.stringContaining(
        locale === "zh-CN" ? "工作区 Hook 待审核" : "workspace hook(s) pending review",
      ),
    );
    await browser.waitUntil(() =>
      browser.execute((id) => {
        const rect = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
        return (
          rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight
        );
      }, TID_V4_WORKSPACE_HOOK_PENDING_POPOVER),
    );
    await browser.saveScreenshot(`.e2e-artifacts/hook-reminder-${width}-${theme}-${locale}.png`);
  });
}

/** 1200/390 viewport × Zai light/dark theme × Chinese/English, called back one by one; restore the viewport, theme and language afterward. */
async function withLayoutMatrix(
  check: (layout: { width: number; theme: string; locale: string }) => Promise<void>,
): Promise<void> {
  const original = await browser.execute(() => {
    const actions = (
      window as typeof window & {
        __testActions: { getTheme(): string; getLocale(): string };
      }
    ).__testActions;
    return { theme: actions.getTheme(), locale: actions.getLocale() };
  });
  try {
    for (const width of [1200, 390]) {
      await browser.electron.execute(async (electron, width) => {
        const target = electron.BrowserWindow.getAllWindows().find(
          (w) => w.isVisible() && !w.isDestroyed(),
        )!;
        if (!target.webContents.debugger.isAttached()) target.webContents.debugger.attach("1.3");
        await target.webContents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
          width,
          height: 844,
          deviceScaleFactor: 1,
          mobile: false,
        });
      }, width);
      for (const theme of ["zai-light", "zai-dark"]) {
        for (const locale of ["zh-CN", "en-US"]) {
          await browser.execute(
            ({ theme, locale }) => {
              const actions = (
                window as typeof window & {
                  __testActions: { setTheme(value: string): void; setLocale(value: string): void };
                }
              ).__testActions;
              actions.setTheme(theme);
              actions.setLocale(locale);
            },
            { theme, locale },
          );
          await check({ width, theme, locale });
        }
      }
    }
  } finally {
    await browser.electron.execute(async (electron) => {
      const target = electron.BrowserWindow.getAllWindows().find(
        (w) => w.isVisible() && !w.isDestroyed(),
      )!;
      await target.webContents.debugger.sendCommand("Emulation.clearDeviceMetricsOverride");
    });
    await browser.execute(({ theme, locale }) => {
      const actions = (
        window as typeof window & {
          __testActions: { setTheme(value: string): void; setLocale(value: string): void };
        }
      ).__testActions;
      actions.setTheme(theme);
      actions.setLocale(locale);
    }, original);
  }
}

async function waitForIdle(timeoutMsg: string): Promise<void> {
  await waitForV4Pane(
    (snapshot) =>
      snapshot.sessionId !== null && snapshot.sessionId !== "draft" && !snapshot.canStop,
    timeoutMsg,
    60000,
  );
}

async function openHooksSettings(): Promise<void> {
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, {
    timeout: 15000,
    timeoutMsg: "Hook trust E2E could not open Settings",
  });
  await $(sel(TID_SETTINGS_PAGE)).waitForDisplayed({ timeout: 15000 });
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "hooks"), {
    timeout: 15000,
  });
  await $(HOOKS_SECTION_SELECTOR).waitForDisplayed({ timeout: 15000 });
}

async function closeHooksSettings(): Promise<void> {
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, {
    timeout: 15000,
    timeoutMsg: "Hook trust E2E could not leave Settings",
  });
  await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30000);
}

async function waitForHookTrustRowCount(count: number): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute(
        (expected: number) =>
          Array.from(
            document.querySelectorAll<HTMLElement>('[data-testid="configured-hook-row"]'),
          ).filter((row) => row.innerText.includes("hook-trust-")).length === expected,
        count,
      ),
    {
      timeout: 15000,
      timeoutMsg: `Hooks settings did not render ${count} workspace hook rows`,
    },
  );
}

function hookRowSelector(label: string): string {
  return `${HOOK_ROW_SELECTOR}[contains(., "${label}")]`;
}

async function findTrustButton(label: string) {
  const row = await $(hookRowSelector(label));
  await row.waitForDisplayed({ timeout: 15000 });
  return await row.$(TRUST_BUTTON_IN_ROW);
}

async function clickTrustButton(label: string): Promise<void> {
  await (await findTrustButton(label)).click();
}

async function assertNoTrustButton(label: string): Promise<void> {
  const row = await $(hookRowSelector(label));
  await row.waitForDisplayed({ timeout: 15000 });
  await (
    await row.$(TRUST_BUTTON_IN_ROW)
  ).waitForExist({
    timeout: 15000,
    reverse: true,
  });
}

async function assertUntrustedHookRow(label: string): Promise<void> {
  const row = await $(hookRowSelector(label));
  await row.waitForDisplayed({ timeout: 15000 });

  const buttons = await row.$$("button");
  // The only inline actions are the "Trust" button and the Switch, two buttons; there are no additional review actions or badge entries.
  expect(buttons).toHaveLength(2);

  const trustButton = await row.$(TRUST_BUTTON_IN_ROW);
  await trustButton.waitForDisplayed({ timeout: 15000 });
  expect(await trustButton.isEnabled()).toBe(true);

  // The Switch of an untrusted row is forced off and locked.
  const switchControl = await row.$('button[role="switch"]');
  await switchControl.waitForDisplayed({ timeout: 15000 });
  expect(await switchControl.getAttribute("aria-checked")).toBe("false");
  expect(await switchControl.getAttribute("disabled")).not.toBeNull();
}
