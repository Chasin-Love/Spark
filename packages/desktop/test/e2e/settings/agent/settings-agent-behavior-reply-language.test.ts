import { Key } from "webdriverio";
import {
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_REPLY_LANGUAGE_INPUT,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import { clearAppData, clickTestIdByDom, readSettings } from "#e2e/helpers/desktop-app";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// Case definition: the "behavior and tools category acceptance" section of docs/ui/settings-sidebar-layout.md, SAB04.
// This row's category list and layout screenshots live in the promoted settings/agent/settings-agent-behavior.test.ts (SAB01/SAB03).
const agentNav = testId(TID_SETTINGS_SECTION_NAV, "agentBehavior");
const page = () => $(`[data-testid="${TID_SETTINGS_PAGE}"]`);
const replyLanguageInput = () => $(`[data-testid="${TID_SETTINGS_REPLY_LANGUAGE_INPUT}"]`);

describe("Agent 回复语言设置", () => {
  before(async () => {
    await prepareV4ConversationE2E({ skipProvider: true });
    await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON);
    await page().waitForDisplayed();
  });

  after(async () => {
    await clearAppData();
  });

  it("SAB04：回复语言回车与失焦保存、Esc 恢复、去空格、清空删除字段，重开与刷新后保持", async () => {
    await clickTestIdByDom(agentNav);
    const input = replyLanguageInput();
    await input.scrollIntoView();
    expect(await input.getValue()).toBe("");
    const savedAs = (value: string | undefined) =>
      browser.waitUntil(async () => (await readSettings()).replyLanguage === value, {
        timeoutMsg: `setting.json 的 replyLanguage 不是 ${JSON.stringify(value)}`,
      });

    // Enter saves, trimming leading and trailing whitespace.
    await input.setValue("  Deutsch  ");
    await browser.keys("Enter");
    await savedAs("Deutsch");
    await browser.waitUntil(async () => (await input.getValue()) === "Deutsch");

    // Esc restores the saved value, writes nothing, and does not close the settings page.
    // The saved value comes from the settings snapshot (broadcast refresh after Main persists); on a slow renderer the snapshot may arrive late, so wait for the final value.
    await input.setValue("Français");
    await browser.keys("Escape");
    await browser.waitUntil(async () => (await input.getValue()) === "Deutsch", {
      timeoutMsg: "Esc 后输入框没有恢复为已保存的值",
    });
    expect(await page().isDisplayed()).toBe(true);
    await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
    expect((await readSettings()).replyLanguage).toBe("Deutsch");

    // Blur saves the text as-is.
    await input.setValue("Português (Brasil)");
    await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
    await savedAs("Português (Brasil)");

    // Leaving, reopening and refreshing still show the saved value.
    await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON);
    await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON);
    await $(`[data-testid="${agentNav}"][aria-current="page"]`).waitForExist();
    expect(await replyLanguageInput().getValue()).toBe("Português (Brasil)");
    await browser.refresh();
    await $(`[data-testid="${TID_TASK_SETTINGS_BUTTON}"]`).waitForExist({ timeout: 30_000 });
    await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON);
    await $(`[data-testid="${agentNav}"][aria-current="page"]`).waitForExist();
    await browser.waitUntil(
      async () => (await replyLanguageInput().getValue()) === "Português (Brasil)",
    );

    // Clearing then saving: the field is deleted from setting.json.
    // WebDriver clear changes the value property directly, React never receives an input event, and the draft is unchanged; clear with a real select-all and backspace.
    await replyLanguageInput().click();
    await browser.keys([process.platform === "darwin" ? Key.Command : Key.Control, "a"]);
    await browser.keys("Backspace");
    await browser.waitUntil(async () => (await replyLanguageInput().getValue()) === "");
    await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
    await savedAs(undefined);
    expect(Object.hasOwn(await readSettings(), "replyLanguage")).toBe(false);
  });
});
