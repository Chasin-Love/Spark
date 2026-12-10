import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  getE2EAppDataPaths,
  pinE2ELocale,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import { dismissOccupationOnboarding } from "#e2e/helpers/occupation-onboarding";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// DSYNC-16: the migration entry has moved to the data sync page (docs/remote/data-sync.md "Migration entry").
// Use only the local desktop; no remote device is needed.
const CASE_MARKER = "E2E_DSYNC_16_MIGRATION_ENTRY";

async function readMigrationDialog() {
  return await browser.execute(() => {
    const dialog = document.querySelector<HTMLElement>(
      '[data-testid="onboarding-migration-dialog"]',
    );
    const footerButtons = dialog
      ? [...dialog.querySelectorAll<HTMLButtonElement>("button")]
          .map((button) => button.textContent?.trim() ?? "")
          .filter((text) => text.length > 0)
      : [];
    return {
      open: Boolean(dialog),
      step: dialog?.dataset.wizardStep ?? null,
      text: dialog?.textContent ?? "",
      buttons: footerButtons,
      hasCancel: Boolean(dialog?.querySelector('[data-testid="onboarding-wizard-cancel"]')),
    };
  });
}

const SKILL_NAME = "e2e-dsync16-skill";

async function readWorkspaceTabState() {
  return await browser.execute(() => {
    const store = (
      window as Window & {
        __forgeTabStoreE2E?: {
          getState(): {
            tabs: Array<{ id: string; kind: string }>;
            activeWorkspacePath: string | null;
          };
        };
      }
    ).__forgeTabStoreE2E;
    const state = store?.getState();
    return {
      workspaceTabCount: state?.tabs.filter((tab) => tab.kind === "workspace").length ?? -1,
      activeWorkspacePath: state?.activeWorkspacePath ?? null,
    };
  });
}

/** Close all workspace tabs of the current window (the same as the user closing one by one, going through the tab store's closeTab). */
async function closeAllWorkspaceTabs() {
  await browser.execute(() => {
    const store = (
      window as Window & {
        __forgeTabStoreE2E?: {
          getState(): {
            tabs: Array<{ id: string; kind: string }>;
            closeTab(id: string): void;
          };
        };
      }
    ).__forgeTabStoreE2E;
    if (!store) throw new Error("tab store 未暴露");
    for (const tab of store.getState().tabs.filter((item) => item.kind === "workspace")) {
      store.getState().closeTab(tab.id);
    }
  });
}

async function clickDialogButton(label: string) {
  await browser.waitUntil(
    async () =>
      await browser.execute((text) => {
        const dialog = document.querySelector('[data-testid="onboarding-migration-dialog"]');
        const button = [...(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
          (item) => item.textContent?.trim() === text && !item.disabled,
        );
        button?.click();
        return Boolean(button);
      }, label),
    { timeout: 30_000, timeoutMsg: `${CASE_MARKER}: 迁移向导没有可点击的「${label}」` },
  );
}

async function waitForWizardStep(step: string) {
  await browser.waitUntil(async () => (await readMigrationDialog()).step === step, {
    timeout: 30_000,
    timeoutMsg: `${CASE_MARKER}: 迁移向导没有进入 ${step} 步骤`,
  });
}

describe(`${CASE_MARKER}: 迁移入口移到数据同步页`, () => {
  after(async () => {
    const { homeDir } = getE2EAppDataPaths();
    await rm(join(homeDir, ".claude"), { recursive: true, force: true });
    await clearAppData();
  });

  it("DSYNC-16-01 侧栏没有 Onboarding 入口；数据同步页只有「迁移」，直接进入「会话」步骤，「取消」关闭弹窗；「通用」页「打开引导」仍打开职业引导", async function () {
    this.timeout(5 * 60_000);
    await prepareV4ConversationE2E({ skipProvider: true });
    // The first frame follows the host language, which is English on the mac runner; this case asserts Chinese copy, so the language must be fixed.
    await pinE2ELocale("zh-CN");

    await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, { timeout: 30_000 });
    await waitForTestIdByDom(TID_SETTINGS_PAGE, { timeout: 30_000 });

    // The settings sidebar no longer has a separate Onboarding (guide) entry.
    const sidebarLabels = await browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>('[data-testid="settings-page"] nav button')].map(
        (button) => button.textContent?.trim() ?? "",
      ),
    );
    expect(sidebarLabels.length).toBeGreaterThan(0);
    expect(sidebarLabels).not.toContain("引导");
    expect(sidebarLabels).not.toContain("Onboard");

    // The top action row of the data sync page has only "Migrate".
    await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "dataSync"), {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 设置页没有数据同步分区`,
    });
    await waitForTestIdByDom("remote-sync-list-actions", {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 数据同步页没有顶部操作行`,
    });
    const actions = await browser.execute(() =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[data-testid="remote-sync-list-actions"] button',
        ),
      ].map((button) => button.textContent?.trim() ?? ""),
    );
    expect(actions).toEqual(["迁移数据"]);
    expect(await $('[data-testid="remote-sync-description"]').getText()).toBe(
      "同步本机配置到远端。",
    );
    expect(await $$('[data-testid="settings-page"] h2').length).toBe(1);
    // The rules are opened by keyboard, verifying the icon entry is accessible and that no sync or migration is triggered.
    const rules = await $('[data-testid="remote-sync-rules-trigger"]');
    await rules.click();
    await waitForTestIdByDom("remote-sync-rules");
    // Fix reason: the Popover element is readable before its text (verify log: the element exists but getText is an empty string).
    // Wait for the rule text to actually render before asserting, rather than reading once as soon as the element exists.
    await browser.waitUntil(
      async () =>
        (
          await $('[data-testid="remote-sync-rules"]')
            .getText()
            .catch(() => "")
        ).includes("仅新增或更新，保留远端独有内容。"),
      {
        timeout: 5000,
        timeoutMsg: `${CASE_MARKER}: 规则弹层没有显示「仅新增或更新，保留远端独有内容。」`,
      },
    );
    await browser.keys("Escape");
    await $('[data-testid="remote-sync-rules"]').waitForExist({ reverse: true });
    await browser.keys("Enter");
    await waitForTestIdByDom("remote-sync-rules");
    expect((await readMigrationDialog()).open).toBe(false);
    expect(await $('[data-testid="remote-sync-dialog"]').isExisting()).toBe(false);
    await browser.keys("Escape");

    // "Migrate" enters the first wizard step "Sessions" directly, with no welcome page; the bottom-left of the first step is "Cancel".
    await clickTestIdByDom("remote-sync-migrate");
    await waitForTestIdByDom("onboarding-migration-dialog", {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 点「迁移」后没有打开迁移向导`,
    });
    const dialog = await readMigrationDialog();
    expect(dialog.step).toBe("session");
    expect(dialog.text).toContain("迁移向导");
    expect(dialog.text).not.toContain("欢迎使用 Forge");
    expect(dialog.hasCancel).toBe(true);
    expect(dialog.buttons).toContain("取消");
    expect(dialog.buttons).not.toContain("上一步");

    await clickTestIdByDom("onboarding-wizard-cancel");
    await browser.waitUntil(async () => !(await readMigrationDialog()).open, {
      timeout: 15_000,
      timeoutMsg: `${CASE_MARKER}: 第一步「取消」没有关闭迁移向导`,
    });
    await waitForTestIdByDom("remote-sync-section", {
      timeout: 15_000,
      timeoutMsg: `${CASE_MARKER}: 关闭迁移向导后不在数据同步页`,
    });

    // The "Open guide" on the "General" page is unchanged, and still opens the career onboarding.
    await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "general"), { timeout: 30_000 });
    const openOnboarding = await $('//button[normalize-space(.)="打开引导"]');
    await openOnboarding.waitForExist({ timeout: 30_000 });
    await openOnboarding.click();
    await $('[data-testid="onboarding-page"]').waitForExist({
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 「打开引导」没有打开职业引导`,
    });
    expect((await readMigrationDialog()).open).toBe(false);
    await dismissOccupationOnboarding();
    await $('[data-testid="onboarding-page"]').waitForExist({ reverse: true, timeout: 15_000 });
  });

  it("DSYNC-16-02 没有打开的项目时从「迁移」导入用户级技能：完成页显示已导入，文件写入本机 ~/.spark/skills", async function () {
    this.timeout(5 * 60_000);
    const { homeDir } = getE2EAppDataPaths();
    const sourceDir = join(homeDir, ".claude", "skills", SKILL_NAME);
    await mkdir(sourceDir, { recursive: true });
    await writeFile(
      join(sourceDir, "SKILL.md"),
      `---\nname: ${SKILL_NAME}\ndescription: DSYNC-16-02 migration\n---\nBody\n`,
    );
    await prepareV4ConversationE2E({ skipProvider: true });
    // The first frame follows the host language, which is English on the mac runner; this case asserts Chinese copy, so the language must be fixed.
    await pinE2ELocale("zh-CN");

    await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, { timeout: 30_000 });
    await waitForTestIdByDom(TID_SETTINGS_PAGE, { timeout: 30_000 });
    // Decision 24: the data sync page does not require a project. Close all workspace tabs to create "no open project".
    await closeAllWorkspaceTabs();
    await browser.waitUntil(
      async () => {
        const state = await readWorkspaceTabState();
        return state.workspaceTabCount === 0 && state.activeWorkspacePath === null;
      },
      { timeout: 15_000, timeoutMsg: `${CASE_MARKER}: 关闭 workspace tab 后仍有活动项目` },
    );
    await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "dataSync"), { timeout: 30_000 });
    await clickTestIdByDom("remote-sync-migrate", { timeout: 30_000 });
    await waitForWizardStep("session");

    await clickDialogButton("继续");
    await waitForWizardStep("skills-import");
    // The skill import step lists the sources under ~/.claude/skills, and after selecting all imports them to global (the default target).
    await browser.waitUntil(
      async () => (await readMigrationDialog()).text.includes(join(".claude", "skills")),
      { timeout: 30_000, timeoutMsg: `${CASE_MARKER}: 技能导入步骤没有列出 ~/.claude/skills` },
    );
    await browser.execute(() => {
      const dialog = document.querySelector('[data-testid="onboarding-migration-dialog"]');
      dialog?.querySelector<HTMLButtonElement>('[role="checkbox"][aria-label="全选"]')?.click();
    });
    await waitForWizardStep("skills-import");
    await clickDialogButton("继续");
    await waitForWizardStep("mcp-import");
    await clickDialogButton("继续");
    await waitForWizardStep("commands-import");
    await clickDialogButton("继续");
    await waitForWizardStep("agents-file");
    await clickDialogButton("开始迁移");
    await waitForWizardStep("migration");
    await browser.waitUntil(
      async () => (await readMigrationDialog()).buttons.includes("开始使用"),
      {
        timeout: 60_000,
        timeoutMsg: `${CASE_MARKER}: 迁移没有完成`,
      },
    );

    // Before the fix: with no workspacePath the import was silently skipped, and the completion page showed done but the settings import had 0 items.
    const settingsSummary = await browser.execute(() => {
      const dialog = document.querySelector('[data-testid="onboarding-migration-dialog"]');
      const card = [...(dialog?.querySelectorAll<HTMLElement>("div.rounded-xl") ?? [])].find(
        (item) => item.textContent?.startsWith("设置导入"),
      );
      const values = [...(card?.querySelectorAll("span") ?? [])].map(
        (span) => span.textContent?.trim() ?? "",
      );
      return {
        imported: values[values.indexOf("已导入") + 1] ?? null,
        failed: values[values.indexOf("失败") + 1] ?? null,
        workspaceRequired: Boolean(
          dialog?.querySelector('[data-testid="onboarding-finish-workspace-required"]'),
        ),
      };
    });
    expect(settingsSummary).toEqual({ imported: "1", failed: "0", workspaceRequired: false });
    expect(
      await readFile(join(homeDir, ".spark", "skills", SKILL_NAME, "SKILL.md"), "utf-8"),
    ).toContain("DSYNC-16-02 migration");
    // No project is reopened during the whole flow.
    expect(await readWorkspaceTabState()).toEqual({
      workspaceTabCount: 0,
      activeWorkspacePath: null,
    });

    await clickDialogButton("开始使用");
    await browser.waitUntil(async () => !(await readMigrationDialog()).open, {
      timeout: 15_000,
      timeoutMsg: `${CASE_MARKER}: 完成后迁移向导没有关闭`,
    });
  });
});
