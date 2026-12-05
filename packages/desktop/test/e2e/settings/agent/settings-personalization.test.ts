import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_PERSONALIZATION_CANCEL,
  TID_SETTINGS_PERSONALIZATION_EDITOR,
  TID_SETTINGS_PERSONALIZATION_SAVE,
  TID_SETTINGS_PERSONALIZATION_SIZE_HINT,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  clickTestIdByDom,
  getE2EAppDataPaths,
  waitForWorkspaceApp,
} from "#e2e/helpers/desktop-app";
import { sel } from "#e2e/helpers/selectors";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

const PERSONALIZATION_INSTRUCTIONS = "E2E_PZ_INSTRUCTIONS 永远用中文回复，先给结论。";

/** The file the personalization editor edits is exactly the ~/.spark/AGENTS.md the Agent reads; the e2e HOME already points at the isolated directory. */
function personalizationAgentsFile(): string {
  return join(getE2EAppDataPaths().storageRoot, "AGENTS.md");
}

async function readAgentsFile(): Promise<string | null> {
  try {
    return await readFile(personalizationAgentsFile(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Hold AGENTS.md's file lock with the test process itself (the owner pid stays alive, the host cannot reclaim it),
 * making the desktop Host's saveUserInstructions block until the lock times out (default 8s) and fail.
 * Used to construct the deterministic sequence "save in-flight → switch away from the section → write fails".
 */
async function holdAgentsFileLock(): Promise<() => Promise<void>> {
  const lockDir = `${personalizationAgentsFile()}.lock`;
  await mkdir(lockDir);
  await writeFile(
    join(lockDir, "owner-e2e-holder.json"),
    `${JSON.stringify({ pid: process.pid, createdAt: Date.now(), token: "e2e-holder" })}\n`,
  );
  return async () => {
    await rm(lockDir, { recursive: true, force: true });
  };
}

async function openSettingsSection(sectionId: string) {
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, { timeout: 15000 });
  await $(sel(TID_SETTINGS_PAGE)).waitForDisplayed({ timeout: 15000 });
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, sectionId), {
    timeout: 15000,
    timeoutMsg: `设置页没有出现分区入口：${sectionId}`,
  });
}

describe("设置页个性化（自定义指令）E2E", () => {
  before(async () => {
    await rm(personalizationAgentsFile(), { force: true });
  });

  after(async () => {
    await clearAppData();
  });

  beforeEach(async () => {
    // The previous case may have parked on the settings page; truly close the overlay first before entering this case.
    const back = $(sel(TID_SETTINGS_BACK_BUTTON));
    if (await back.isDisplayed()) await back.click();
    await prepareV4ConversationE2E({ skipProvider: true });
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30000);
  });

  it("PZ-00: 个性化是「Agent 能力」组的第一项", async () => {
    await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, { timeout: 15000 });
    await $(sel(TID_SETTINGS_PAGE)).waitForDisplayed({ timeout: 15000 });

    const groupSections = await browser.execute(() => {
      const group = document.querySelector(
        '[aria-labelledby="settings-sidebar-group-agentCapabilities"]',
      );
      if (!group) return null;
      return Array.from(group.querySelectorAll<HTMLElement>("[data-settings-section-nav]")).map(
        (item) => item.dataset.settingsSectionNav ?? "",
      );
    });
    expect(groupSections).not.toBeNull();
    expect(groupSections?.[0]).toBe("personalization");
    expect(groupSections).toContain("memory");
  });

  it("PZ-01: 点击个性化直达编辑器，保存后落盘 AGENTS.md", async () => {
    await openSettingsSection("personalization");

    const editor = $(sel(TID_SETTINGS_PERSONALIZATION_EDITOR));
    await editor.waitForDisplayed({
      timeout: 15000,
      timeoutMsg: "点击个性化分区后没有直接出现编辑器",
    });
    // Single-layer interaction: no second-level entry, the editor spreads directly over the content area.
    expect(await readAgentsFile()).toBeNull();
    expect(await editor.getValue()).toBe("");
    expect(await editor.getAttribute("placeholder")).toMatch(
      /添加自定义指令|Add custom instructions/u,
    );
    await editor.setValue(PERSONALIZATION_INSTRUCTIONS);
    expect(await readAgentsFile()).toBeNull();
    await clickTestIdByDom(TID_SETTINGS_PERSONALIZATION_SAVE, {
      timeout: 15000,
      timeoutMsg: "个性化保存按钮没有出现",
    });
    await browser.waitUntil(async () => (await readAgentsFile()) === PERSONALIZATION_INSTRUCTIONS, {
      timeout: 15000,
      timeoutMsg: "保存后没有把内容写入 ~/.spark/AGENTS.md",
    });
  });

  it("PZ-02: 文件是唯一事实源，重新进入回显且取消丢弃修改", async () => {
    const seeded = "E2E_PZ_SEEDED 回显校验";
    await writeFile(personalizationAgentsFile(), seeded);

    await openSettingsSection("personalization");
    const editor = $(sel(TID_SETTINGS_PERSONALIZATION_EDITOR));
    await editor.waitForDisplayed({ timeout: 15000 });
    await browser.waitUntil(async () => (await editor.getValue()) === seeded, {
      timeout: 15000,
      timeoutMsg: "进入分区后没有回显 AGENTS.md 的既有内容",
    });

    // With no modifications, save/cancel are both unavailable.
    expect(await $(sel(TID_SETTINGS_PERSONALIZATION_SAVE)).isEnabled()).toBe(false);
    expect(await $(sel(TID_SETTINGS_PERSONALIZATION_CANCEL)).isEnabled()).toBe(false);

    // Cancel discards the modification: the editor returns to the baseline, the file unchanged.
    await editor.setValue("E2E_PZ_DISCARDED");
    await clickTestIdByDom(TID_SETTINGS_PERSONALIZATION_CANCEL, { timeout: 15000 });
    await browser.waitUntil(async () => (await editor.getValue()) === seeded, {
      timeout: 15000,
      timeoutMsg: "取消后没有恢复到已保存内容",
    });
    expect(await readAgentsFile()).toBe(seeded);

    // Switch away and back; the content still comes from the file.
    await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "general"), { timeout: 15000 });
    await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "personalization"), {
      timeout: 15000,
    });
    await editor.waitForDisplayed({ timeout: 15000 });
    await browser.waitUntil(async () => (await editor.getValue()) === seeded, {
      timeout: 15000,
      timeoutMsg: "重新进入分区后没有回显 AGENTS.md 的内容",
    });
  });

  it("PZ-03: 清空并保存后文件内容被清空", async () => {
    await writeFile(personalizationAgentsFile(), "E2E_PZ_TO_CLEAR");

    await openSettingsSection("personalization");
    const editor = $(sel(TID_SETTINGS_PERSONALIZATION_EDITOR));
    await editor.waitForDisplayed({ timeout: 15000 });
    await browser.waitUntil(async () => (await editor.getValue()) === "E2E_PZ_TO_CLEAR", {
      timeout: 15000,
    });

    // Cannot use setValue(""): chromedriver's clear path does not fire a React-visible input event,
    // so the controlled component's draft does not update and the dirty-state gate never lets the save through. Use real keyboard select-all and delete instead.
    await editor.click();
    await browser.keys([process.platform === "darwin" ? "Meta" : "Control", "a"]);
    await browser.keys("Backspace");
    await clickTestIdByDom(TID_SETTINGS_PERSONALIZATION_SAVE, { timeout: 15000 });
    await browser.waitUntil(async () => (await readAgentsFile()) === "", {
      timeout: 15000,
      timeoutMsg: "清空保存后 AGENTS.md 内容没有被清空",
    });
  });

  it("PZ-04: 超过 Agent 读取上限（100KB）的内容被阻断保存并提示", async () => {
    await writeFile(personalizationAgentsFile(), "E2E_PZ_SIZE_BASE");

    await openSettingsSection("personalization");
    const editor = $(sel(TID_SETTINGS_PERSONALIZATION_EDITOR));
    await editor.waitForDisplayed({ timeout: 15000 });
    await browser.waitUntil(async () => (await editor.getValue()) === "E2E_PZ_SIZE_BASE", {
      timeout: 15000,
    });

    // The Agent only reads the first 100KB (UTF-8 bytes); over-limit content must be blocked by the UI, never saved successfully and silently truncated.
    // 128KB of text would time out through chromedriver's element/value; use the native value setter +
    // input event injection instead, which React controlled components perceive and which completes instantly.
    const oversized = `${"z".repeat(50 * 1024)}${"\u4e2d".repeat(25 * 1025)}`;
    await browser.execute(
      (editorTestId: string, text: string) => {
        const textarea = document.querySelector<HTMLTextAreaElement>(
          `[data-testid="${editorTestId}"]`,
        )!;
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype,
          "value",
        )!.set!;
        setter.call(textarea, text);
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      },
      TID_SETTINGS_PERSONALIZATION_EDITOR,
      oversized,
    );
    await $(sel(TID_SETTINGS_PERSONALIZATION_SIZE_HINT)).waitForDisplayed({
      timeout: 15000,
      timeoutMsg: "超限提示没有出现",
    });
    // Over the limit, the save button is unavailable and the file keeps its baseline content.
    expect(await $(sel(TID_SETTINGS_PERSONALIZATION_SAVE)).isEnabled()).toBe(false);
    expect(await readAgentsFile()).toBe("E2E_PZ_SIZE_BASE");

    // After deleting back within the limit, save becomes available again.
    await editor.click();
    await browser.keys([process.platform === "darwin" ? "Meta" : "Control", "a"]);
    await browser.keys("Backspace");
    await editor.setValue("E2E_PZ_SIZE_OK");
    await clickTestIdByDom(TID_SETTINGS_PERSONALIZATION_SAVE, { timeout: 15000 });
    await browser.waitUntil(async () => (await readAgentsFile()) === "E2E_PZ_SIZE_OK", {
      timeout: 15000,
      timeoutMsg: "回到限内后保存没有恢复",
    });
  });

  it("PZ-05: 未保存草稿跨分区切换存活", async () => {
    await writeFile(personalizationAgentsFile(), "E2E_PZ5_BASE");

    await openSettingsSection("personalization");
    const editor = $(sel(TID_SETTINGS_PERSONALIZATION_EDITOR));
    await editor.waitForDisplayed({ timeout: 15000 });
    await browser.waitUntil(async () => (await editor.getValue()) === "E2E_PZ5_BASE", {
      timeout: 15000,
    });

    await editor.setValue("E2E_PZ5_DRAFT");
    await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "general"), { timeout: 15000 });
    await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "personalization"), {
      timeout: 15000,
    });
    await editor.waitForDisplayed({ timeout: 15000 });
    await browser.waitUntil(async () => (await editor.getValue()) === "E2E_PZ5_DRAFT", {
      timeout: 15000,
      timeoutMsg: "切走再切回后未保存草稿没有存活",
    });
    // The draft only stays alive; it is never auto-written to the file.
    expect(await readAgentsFile()).toBe("E2E_PZ5_BASE");
  });

  it("PZ-06: 保存中切走分区且写入失败后，草稿仍可恢复重试", async function () {
    this.timeout(60000);
    await writeFile(personalizationAgentsFile(), "E2E_PZ6_BASE");

    await openSettingsSection("personalization");
    const editor = $(sel(TID_SETTINGS_PERSONALIZATION_EDITOR));
    await editor.waitForDisplayed({ timeout: 15000 });
    await browser.waitUntil(async () => (await editor.getValue()) === "E2E_PZ6_BASE", {
      timeout: 15000,
    });
    await editor.setValue("E2E_PZ6_DRAFT");

    // Holding the lock makes the host's save block until timeout (default 8s); click save and immediately switch away from the section,
    // constructing the deterministic sequence "save in-flight → unmount → write fails".
    const releaseLock = await holdAgentsFileLock();
    try {
      await clickTestIdByDom(TID_SETTINGS_PERSONALIZATION_SAVE, { timeout: 15000 });
      await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "general"), { timeout: 15000 });
      // Wait for the lock-timeout failure to land in the unmounted component's store convergence (no UI to assert, wait up to the timeout ceiling).
      await browser.pause(9000);
    } finally {
      await releaseLock();
    }

    // Re-enter: the draft is still there (the module-level store survives), and saving succeeds again.
    await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "personalization"), {
      timeout: 15000,
    });
    await editor.waitForDisplayed({ timeout: 15000 });
    await browser.waitUntil(async () => (await editor.getValue()) === "E2E_PZ6_DRAFT", {
      timeout: 15000,
      timeoutMsg: "保存失败于卸载态后，草稿没有被恢复",
    });
    await clickTestIdByDom(TID_SETTINGS_PERSONALIZATION_SAVE, { timeout: 15000 });
    await browser.waitUntil(async () => (await readAgentsFile()) === "E2E_PZ6_DRAFT", {
      timeout: 15000,
      timeoutMsg: "恢复后的草稿重试保存没有落盘",
    });
  });
});
