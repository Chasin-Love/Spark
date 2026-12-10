import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TID_V4_COMPOSER_INPUT } from "@spark/shared/test-ids";
import {
  getE2EAppDataPaths,
  setInputValueByTestIdDom,
  switchToNewestWindow,
  waitForDefaultWorkspaceReady,
} from "#e2e/helpers/desktop-app";

const marker = "E2E_MFH01_HOST_SEARCH";
const root = join(getE2EAppDataPaths().workspace, ".forge-e2e", "file-mention-host-search");

describe("MFH01：@ 文件候选由 Host 查询", () => {
  before(async () => {
    await mkdir(root, { recursive: true });
    await writeFile(join(root, `${marker}.ts`), "export const marker = true;\n");
    // Cold start may first connect to a transition window; after switching to the product window, exit the first-run onboarding of the isolated user directory.
    await browser.waitUntil(
      async () => {
        await switchToNewestWindow();
        return (
          (await $('[data-testid="onboarding-page"]').isDisplayed()) ||
          (await $(`[data-testid="${TID_V4_COMPOSER_INPUT}"]`).isDisplayed())
        );
      },
      { timeout: 30000, timeoutMsg: "首次引导或 Composer 没有出现" },
    );
    if (await $('[data-testid="onboarding-page"]').isDisplayed()) {
      await browser.keys("Escape");
    }
    await waitForDefaultWorkspaceReady(30000);
    // Reason: the file is created in an isolated project, and the global draft on the start page does not guarantee selecting that project.
    await startDraftFromProject(getE2EAppDataPaths().workspace);
  });
  after(async () => {
    await rm(root, { recursive: true, force: true });
    await browser.electron.restoreAllMocks();
  });
  it("关键词找到实际文件并插入 mention，输入继续响应", async () => {
    await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, `@${marker}`, {
      stabilizeLexicalCaretAtEnd: true,
    });
    // The Host identifies candidates by absolute path; the relative path is for display only and cannot serve as option identity.
    const optionId = `file:${join(root, `${marker}.ts`)}`;
    const option = await $(`[data-option-id=${JSON.stringify(optionId)}]`);
    await option.waitForDisplayed({ timeout: 30000 });
    await option.click();
    const input = await $(`[data-testid="${TID_V4_COMPOSER_INPUT}"]`);
    await expect(input).toHaveText(expect.stringContaining(`${marker}.ts`));
    await input.click();
    await browser.keys("继续输入");
    await expect(input).toHaveText(expect.stringContaining("继续输入"));
  });
});
