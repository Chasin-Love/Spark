import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_SIDEBAR,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  clickTestIdByDom,
  getE2EAppDataPaths,
  waitForDefaultWorkspaceReady,
  waitForWorkspaceApp,
} from "#e2e/helpers/desktop-app";
import { sel } from "#e2e/helpers/selectors";

interface ShortcutSettingsShape {
  shortcutBindings?: Record<string, string[]>;
}

/**
 * Shortcut settings E2E (spec docs/desktop/shortcut-settings-spec.md §10):
 * record a new binding → persist → pressing it on the main UI takes effect; conflicting combos refuse to save and mark red; keys inside an IME composition do not trigger commands.
 */
describe("快捷键设置 E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("SC-01: 录制新键位后落盘，主界面按新键位切换侧栏", async function () {
    this.timeout(120_000);

    await waitForDefaultWorkspaceReady(30_000);
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30_000);
    await openShortcutSettings();

    // Enter toggleSidebar's recording state, press the platform's main modifier + L
    await clickTestIdByDom("settings-shortcut-bind-toggleSidebar-0", {
      timeout: 15_000,
      timeoutMsg: "快捷键列表没有出现 toggleSidebar 行",
    });
    await dispatchShortcut("e", "KeyE");
    await browser.waitUntil(
      async () => {
        const settings = await readSettings();
        return settings.shortcutBindings?.toggleSidebar?.[0] === "CmdOrCtrl+e";
      },
      { timeout: 15_000, timeoutMsg: "录制的新键位没有写入 setting.json" },
    );

    // Return to the main UI; pressing the new binding should hide / re-show the sidebar
    await backToWorkspace();
    await dispatchShortcut("e", "KeyE");
    await $(sel(TID_SIDEBAR)).waitForDisplayed({ reverse: true, timeout: 10_000 });
    await dispatchShortcut("e", "KeyE");
    await $(sel(TID_SIDEBAR)).waitForDisplayed({ timeout: 10_000 });
  });

  it("SC-02: app 内占用提示后二次确认抢绑；系统保留键直接拒绝且无确认入口", async function () {
    this.timeout(90_000);

    await openShortcutSettings();

    // Same as the user scenario: rebinding in-task find to Ctrl+J - taken by toggleTerminal by default.
    // (toggleSidebar is not touched: SC-03 relies on it already bound to Ctrl/Cmd+E in SC-01)
    await clickTestIdByDom("settings-shortcut-bind-findInTask-0", {
      timeout: 15_000,
      timeoutMsg: "快捷键列表没有出现 findInTask 行",
    });
    await dispatchShortcut("j", "KeyJ");
    // The conflict warning turns red + the 「仍要绑定」 ("Bind anyway") confirm button appears
    await $(sel("settings-shortcut-error-findInTask")).waitForDisplayed({ timeout: 10_000 });
    await $(sel("settings-shortcut-steal-findInTask")).waitForDisplayed({ timeout: 10_000 });

    // System-reserved key (Ctrl+C): rejected outright, no second-confirm entry, not persisted
    await dispatchShortcut("c", "KeyC");
    await browser.pause(300);
    const settingsAfterReserved = await readSettings();
    expect(settingsAfterReserved.shortcutBindings?.findInTask).toBeUndefined();

    // Return to the taken combo and steal-bind with a second confirmation
    await dispatchShortcut("j", "KeyJ");
    await $(sel("settings-shortcut-steal-findInTask")).waitForDisplayed({ timeout: 10_000 });
    await clickTestIdByDom("settings-shortcut-steal-findInTask", {
      timeout: 10_000,
      timeoutMsg: "「仍要绑定」确认按钮没有出现",
    });

    // Steal-bind persisted: findInTask gets the new key, and the stolen toggleTerminal is cleared to 「未设置」 ("Not set") (an explicit empty array)
    await browser.waitUntil(
      async () => {
        const settings = await readSettings();
        return (
          settings.shortcutBindings?.findInTask?.[0] === "CmdOrCtrl+j" &&
          settings.shortcutBindings?.toggleTerminal?.length === 0
        );
      },
      { timeout: 15_000, timeoutMsg: "二次确认抢绑后没有按预期写入 setting.json" },
    );

    // Escape cleans up any leftover recording state
    await dispatchKey("Escape", "Escape", {});
  });

  it("SC-03: IME 组合中的按键不触发快捷键命令", async function () {
    this.timeout(60_000);

    await backToWorkspace();
    await $(sel(TID_SIDEBAR)).waitForDisplayed({ timeout: 10_000 });

    // An isComposing Ctrl/Cmd+E must not hide the sidebar
    await dispatchShortcut("e", "KeyE", { isComposing: true });
    await browser.pause(800);
    expect(await $(sel(TID_SIDEBAR)).isDisplayed()).toBe(true);

    // Control: a normal event of the same shape must hide the sidebar (ruling out the dispatch method itself being ineffective)
    await dispatchShortcut("e", "KeyE");
    await $(sel(TID_SIDEBAR)).waitForDisplayed({ reverse: true, timeout: 10_000 });
    await dispatchShortcut("e", "KeyE");
    await $(sel(TID_SIDEBAR)).waitForDisplayed({ timeout: 10_000 });
  });

  it("SC-10: 清除 = 未分配，原键彻底失效且持久化不回退默认", async function () {
    this.timeout(120_000);

    await openShortcutSettings();

    // After SC-01, toggleSidebar is bound to Cmd/Ctrl+E (an override entry exists); clicking the trash can = clear to unassigned
    await clickTestIdByDom("settings-shortcut-clear-toggleSidebar", {
      timeout: 15_000,
      timeoutMsg: "快捷键列表没有出现 toggleSidebar 清除按钮",
    });

    // Persisted as an explicit empty array (unassigned semantics, never falling back to the default binding)
    await browser.waitUntil(
      async () => {
        const settings = await readSettings();
        return settings.shortcutBindings?.toggleSidebar?.length === 0;
      },
      { timeout: 15_000, timeoutMsg: "清除后没有写入显式空数组" },
    );

    // The kbd shows 「未分配」 ("Unassigned"), and the clear button turns disabled with no key to clear
    const kbdText = await $(sel("settings-shortcut-bind-toggleSidebar-unassigned")).getText();
    expect(["未分配", "Unassigned"]).toContain(kbdText.trim());
    expect(await $(sel("settings-shortcut-clear-toggleSidebar")).isEnabled()).toBe(false);

    // Pressing the old key on the main UI no longer toggles the sidebar (the effective table is empty, the command fully dead)
    await backToWorkspace();
    await $(sel(TID_SIDEBAR)).waitForDisplayed({ timeout: 10_000 });
    await dispatchShortcut("e", "KeyE");
    await browser.pause(800);
    expect(await $(sel(TID_SIDEBAR)).isDisplayed()).toBe(true);

    // Re-entering the settings page still shows unassigned: the override empty array persisted and does not fall back to the default binding
    await openShortcutSettings();
    const kbdTextAgain = await $(sel("settings-shortcut-bind-toggleSidebar-unassigned")).getText();
    expect(["未分配", "Unassigned"]).toContain(kbdTextAgain.trim());
  });
});

async function openShortcutSettings() {
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, {
    timeout: 15_000,
    timeoutMsg: "没有找到设置入口按钮",
  });
  await $(sel(TID_SETTINGS_PAGE)).waitForDisplayed({ timeout: 15_000 });
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "shortcuts"), {
    timeout: 15_000,
    timeoutMsg: "设置页没有出现快捷键分区入口",
  });
}

async function backToWorkspace() {
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, {
    timeout: 15_000,
    timeoutMsg: "设置页没有出现返回按钮",
  });
}

/** Dispatch a synthetic keydown to window with the platform's main modifier (mac=Meta, others=Ctrl) (a capture listener receives it). */
async function dispatchShortcut(key: string, code: string, opts: { isComposing?: boolean } = {}) {
  const isMac = await browser.execute(() => /Mac|iPhone|iPad/.test(navigator.userAgent));
  await dispatchKey(key, code, {
    metaKey: isMac,
    ctrlKey: !isMac,
    isComposing: opts.isComposing ?? false,
  });
}

async function dispatchKey(
  key: string,
  code: string,
  modifiers: { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; isComposing?: boolean },
) {
  await browser.execute(
    (eventKey, eventCode, metaKey, ctrlKey, shiftKey, isComposing) => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: eventKey,
          code: eventCode,
          metaKey,
          ctrlKey,
          shiftKey,
          isComposing,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    key,
    code,
    modifiers.metaKey ?? false,
    modifiers.ctrlKey ?? false,
    modifiers.shiftKey ?? false,
    modifiers.isComposing ?? false,
  );
}

async function readSettings(): Promise<ShortcutSettingsShape> {
  try {
    return JSON.parse(
      await readFile(join(getE2EAppDataPaths().appDataDir, "setting.json"), "utf-8"),
    ) as ShortcutSettingsShape;
  } catch {
    return {};
  }
}
