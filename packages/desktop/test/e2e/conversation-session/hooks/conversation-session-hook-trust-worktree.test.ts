// Workspace Hook Trust: formal E2E for the review entry of managed worktree tasks (HK20, ZP-20261110-06).
// Spec: docs/git/worktree.md §7.3, WT-41; docs/specs/workspace-hook-trust.md D23.
//
// After the source repository trusts the uncommitted v2 entry script, the worktree checks out the committed v1, and this Hook is pending review in the worktree task.
// Before the fix the settings page opened by "Go review" discovered by the source repository directory, the row showed trusted, and there was no "Trust" button;
// after the fix it discovers by the task cwd, the note above the list says "and its worktrees", and after trusting the task's pending-review hint disappears.
// The fixture is written to disk by wdio.conf.ts before the agent cold starts (hook-trust-worktree-fixture).
// Worktree tasks appear only on this machine, and phone remote control does not read worktree metadata, so this case covers desktop only.
import { readFile, readdir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_V4_WORKSPACE_HOOK_PENDING_REVIEW,
  TID_V4_WORKSPACE_HOOK_PENDING_TRIGGER,
  TID_WORKTREE_TOGGLE,
  testId,
} from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  clickTestIdByDom,
  waitForWorkspaceApp,
} from "#e2e/helpers/desktop-app";
import { readHookTrustStore, waitForHookTrustStoreRecords } from "#e2e/helpers/hook-trust-fixture";
import { HOOK_TRUST_WORKTREE_ENTRY_LABEL } from "#e2e/helpers/hook-trust-worktree-fixture";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import { sel } from "#e2e/helpers/selectors";
import {
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";

const TEST_TIMEOUT_MS = 180_000;
// The E2E's SPARK_DATA_BASE_DIR is the parent directory of DEFAULT_WORKSPACE; the managed root directory is derived by the same rule as the Host.
const MANAGED_ROOT = join(dirname(DEFAULT_WORKSPACE), ".spark", "worktrees");
const HOOKS_SECTION_SELECTOR = '[data-testid="hooks-settings-section"]';
// The "New" button is rendered by SettingsResourceHeaderActions, located by data attribute, not depending on locale.
const NEW_HOOK_BUTTON_SELECTOR = '[data-settings-create-action="settings.hooks.add"]';
const CONFIG_RELATIVE_PATH = join(".spark", "config.json");
const WORKTREE_NOTICE_SELECTOR = '[data-testid="workspace-hook-worktree-notice"]';
const HOOK_ROW_SELECTOR = `//div[@data-testid="configured-hook-row"][contains(., "${HOOK_TRUST_WORKTREE_ENTRY_LABEL}")]`;
// The Trust button is located by the ShieldCheck icon (lucide class), not depending on locale copy.
const TRUST_BUTTON_IN_ROW = './/button[.//*[contains(@class, "lucide-shield-check")]]';
const WORKTREE_NOTICE_TEXT: Record<string, string> = {
  "zh-CN": "及其 worktree",
  "en-US": "and its worktrees",
};

async function listManagedWorktrees(): Promise<string[]> {
  const buckets = await readdir(MANAGED_ROOT, { withFileTypes: true }).catch(() => []);
  return buckets
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(MANAGED_ROOT, entry.name, basename(DEFAULT_WORKSPACE)));
}

/** Wait for `git worktree add` to finish: the `.git` file under the worktree directory appears only after checkout ends. */
async function waitForManagedWorktree(): Promise<string> {
  let created: string | undefined;
  await browser.waitUntil(
    async () => {
      for (const path of await listManagedWorktrees()) {
        if ((await stat(join(path, ".git")).catch(() => null))?.isFile()) {
          created = path;
          return true;
        }
      }
      return false;
    },
    { timeout: 60_000, interval: 250, timeoutMsg: "受管根目录下没有出现新的 worktree" },
  );
  return created!;
}

async function sendAndWaitIdle(prompt: string): Promise<void> {
  await sendV4Prompt(prompt);
  await waitForV4Pane(
    (snapshot) =>
      snapshot.sessionId !== null && snapshot.sessionId !== "draft" && !snapshot.canStop,
    `${prompt} 没有回到空闲`,
    90_000,
  );
}

/** From the composer Hook icon overlay click "Go review" to enter Settings → Hooks. */
async function reviewFromPendingIndicator(): Promise<void> {
  await $(sel(TID_V4_WORKSPACE_HOOK_PENDING_TRIGGER)).waitForDisplayed({
    timeout: 30_000,
    timeoutMsg: "任务没有显示待审核 Hook 图标",
  });
  await $(sel(TID_V4_WORKSPACE_HOOK_PENDING_TRIGGER)).click();
  await clickTestIdByDom(TID_V4_WORKSPACE_HOOK_PENDING_REVIEW, { timeout: 15_000 });
  await $(sel(TID_SETTINGS_PAGE)).waitForDisplayed({ timeout: 15_000 });
  // The navigation intent of "Go review" has already opened the Hooks section; clicking the sidebar again is an ordinary entry, which would drop the worktree context (SG-01).
  await $(HOOKS_SECTION_SELECTOR).waitForDisplayed({ timeout: 15_000 });
}

const SCOPE_TRIGGER_SELECTOR = '[data-plugin-scope-trigger="true"]';
const USER_SCOPE_OPTION_SELECTOR = '[role="menuitemradio"]:has(.lucide-circle-user-round)';

/**
 * CR round two: in review mode manually switching to "User" must not be pulled back to the project by the review binding of the same "Go review".
 * Radix DropdownMenu responds only to pointerdown, and element.click() cannot open the menu.
 */
async function switchScopeToUserAndAssertStays(): Promise<void> {
  const projectKey = await $(SCOPE_TRIGGER_SELECTOR).getAttribute("data-plugin-scope-key");
  await browser.execute((selector) => {
    const init = { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" } as const;
    const trigger = document.querySelector<HTMLElement>(selector)!;
    trigger.dispatchEvent(new PointerEvent("pointerdown", init));
    trigger.dispatchEvent(new PointerEvent("pointerup", init));
  }, SCOPE_TRIGGER_SELECTOR);
  await $(USER_SCOPE_OPTION_SELECTOR).waitForDisplayed({ timeout: 15_000 });
  await $(USER_SCOPE_OPTION_SELECTOR).click();
  await browser.waitUntil(
    async () =>
      (await $(SCOPE_TRIGGER_SELECTOR).getAttribute("data-plugin-scope-key")) !== projectKey,
    { timeout: 15_000, timeoutMsg: "范围菜单没有切到「用户」" },
  );
  const userKey = await $(SCOPE_TRIGGER_SELECTOR).getAttribute("data-plugin-scope-key");
  // The pull-back happens on the next frame after the effect reruns; observe for a while to confirm the scope is not changed back.
  const pulledBack = await browser
    .waitUntil(
      async () =>
        (await $(SCOPE_TRIGGER_SELECTOR).getAttribute("data-plugin-scope-key")) !== userKey,
      { timeout: 3_000, interval: 100 },
    )
    .then(
      () => true,
      () => false,
    );
  expect(pulledBack).toBe(false);
  expect(await $(WORKTREE_NOTICE_SELECTOR).isExisting()).toBe(false);
}

async function trustHookRow(): Promise<void> {
  const row = $(HOOK_ROW_SELECTOR);
  await row.waitForDisplayed({ timeout: 15_000, timeoutMsg: "设置页没有列出 worktree Hook" });
  const trustButton = await row.$(TRUST_BUTTON_IN_ROW);
  await trustButton.waitForDisplayed({
    timeout: 15_000,
    timeoutMsg: "待审核的 Hook 行没有「信任」按钮",
  });
  await trustButton.click();
  await trustButton.waitForExist({ reverse: true, timeout: 15_000 });
}

async function closeSettings(): Promise<void> {
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, { timeout: 15_000 });
  await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30_000);
}

/** The note is visible and does not overflow under 1200/390 viewports × Zai light/dark themes × Chinese/English; restore afterward. */
async function verifyWorktreeNoticeLayouts(): Promise<void> {
  const original = await browser.execute(() => {
    const actions = (
      window as typeof window & { __testActions: { getTheme(): string; getLocale(): string } }
    ).__testActions;
    return { theme: actions.getTheme(), locale: actions.getLocale() };
  });
  const apply = (value: { theme: string; locale: string }) =>
    browser.execute(({ theme, locale }) => {
      const actions = (
        window as typeof window & {
          __testActions: { setTheme(value: string): void; setLocale(value: string): void };
        }
      ).__testActions;
      actions.setTheme(theme);
      actions.setLocale(locale);
    }, value);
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
          await apply({ theme, locale });
          const notice = $(WORKTREE_NOTICE_SELECTOR);
          await notice.scrollIntoView({ block: "center" });
          await expect(notice).toHaveText(expect.stringContaining(WORKTREE_NOTICE_TEXT[locale]!));
          const fits = await browser.execute((selector: string) => {
            const rect = document.querySelector(selector)!.getBoundingClientRect();
            return rect.left >= 0 && rect.right <= innerWidth;
          }, WORKTREE_NOTICE_SELECTOR);
          expect(fits).toBe(true);
          await browser.saveScreenshot(
            `.e2e-artifacts/hook-trust-worktree-notice-${width}-${theme}-${locale}.png`,
          );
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
    await apply(original);
  }
}

describe("Workspace Hook Trust：受管 worktree 审核入口（HK20）", () => {
  before(async function () {
    this.timeout(120_000);
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30_000);
    await prepareV4ConversationE2E();
  });

  // Do not delete the worktree separately: on Windows the app still holds the session cwd, and deletion reports EBUSY; the managed root directory is under
  // .e2e-home, which the next round's resetE2EHome rebuilds as a whole.
  after(async () => {
    await clearAppData();
  });

  it("HK20-a: 源仓库任务信任未提交的 v2 入口脚本，设置页不显示 worktree 说明", async function () {
    this.timeout(TEST_TIMEOUT_MS);
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await sendAndWaitIdle("E2E_HOOK_TRUST_WORKTREE source: reply with ok");
    await reviewFromPendingIndicator();
    expect(await $(WORKTREE_NOTICE_SELECTOR).isExisting()).toBe(false);
    await trustHookRow();
    await waitForHookTrustStoreRecords(
      (records) => records.length === 1,
      "源仓库信任没有落盘一条记录",
    );
    await closeSettings();
  });

  it("HK20-b: worktree 任务点「去审核」，设置页按 worktree 发现待审核的 v1，信任后提示消失", async function () {
    this.timeout(TEST_TIMEOUT_MS);
    await startDraftFromProject(DEFAULT_WORKSPACE);
    const toggle = $(`[data-testid="${TID_WORKTREE_TOGGLE}"]`);
    await toggle.waitForDisplayed({ timeout: 30_000, timeoutMsg: "worktree 复选框没有出现" });
    await browser.waitUntil(async () => (await toggle.getAttribute("disabled")) === null, {
      timeout: 30_000,
      timeoutMsg: "worktree 复选框一直禁用",
    });
    await toggle.click();
    await browser.waitUntil(async () => (await toggle.getAttribute("data-state")) === "checked", {
      timeout: 10_000,
      timeoutMsg: "worktree 复选框没有勾选",
    });
    await sendAndWaitIdle("E2E_HOOK_TRUST_WORKTREE worktree: reply with ok");
    const worktree = await waitForManagedWorktree();
    // CR-01: review mode allows only trust, and the config files of both checkouts must not be rewritten.
    const readConfigs = () =>
      Promise.all(
        [DEFAULT_WORKSPACE, worktree].map((root) =>
          readFile(join(root, CONFIG_RELATIVE_PATH), "utf8"),
        ),
      );
    const configsBefore = await readConfigs();

    // Before the fix: the settings page read the source repository's v2 (already trusted), and this row had no "Trust" button.
    await reviewFromPendingIndicator();
    const notice = $(WORKTREE_NOTICE_SELECTOR);
    await notice.waitForDisplayed({ timeout: 15_000, timeoutMsg: "设置页没有显示 worktree 说明" });
    expect(await notice.getText()).toContain(DEFAULT_WORKSPACE);
    // The trust row appearing shows that the review binding of this "Go review" has been established, and then verify that a manual switch is not pulled back.
    await $(HOOK_ROW_SELECTOR).$(TRUST_BUTTON_IN_ROW).waitForDisplayed({ timeout: 15_000 });
    await switchScopeToUserAndAssertStays();
    await closeSettings();
    await reviewFromPendingIndicator();
    await $(WORKTREE_NOTICE_SELECTOR).waitForDisplayed({ timeout: 15_000 });
    await verifyWorktreeNoticeLayouts();
    expect(await $(NEW_HOOK_BUTTON_SELECTOR).isExisting()).toBe(false);
    await trustHookRow();

    // The new record shares the same Trust identity as the source repository record (D23), and the digest is the v1 in the worktree.
    const records = await waitForHookTrustStoreRecords(
      (items) => items.length === 2,
      "worktree 信任没有落盘第二条记录",
    );
    expect(new Set(records.map((record) => record.workspaceIdentity)).size).toBe(1);
    expect(new Set(records.map((record) => record.hookDeclarationDigest)).size).toBe(2);

    expect(await readConfigs()).toEqual(configsBefore);

    // SG-01: switching the sidebar to another section and back to "Hooks" is an ordinary entry, and no longer carries the worktree review context.
    await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "general"), { timeout: 15_000 });
    await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "hooks"), { timeout: 15_000 });
    await $(HOOKS_SECTION_SELECTOR).waitForDisplayed({ timeout: 15_000 });
    await $(NEW_HOOK_BUTTON_SELECTOR).waitForExist({
      timeout: 15_000,
      timeoutMsg: "普通入口进入钩子后仍处于 worktree 审核模式",
    });

    await closeSettings();
    await $(sel(TID_V4_WORKSPACE_HOOK_PENDING_TRIGGER)).waitForExist({
      reverse: true,
      timeout: 30_000,
      timeoutMsg: "信任后 worktree 任务的待审核提示没有消失",
    });
    expect(await readHookTrustStore()).toHaveLength(2);
  });
});
