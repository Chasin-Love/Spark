import { pinE2ELocale } from "#e2e/helpers/desktop-app";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

const START_FAILURE_TEXT = "预装工具未能启动。请重启 Forge 后再试";

async function openDialog() {
  await $('[data-testid="workspace-help-menu-trigger"]').click();
  await $('[data-testid="workspace-help-menu-preinstalled-tools"]').click();
  await $('[data-testid="preinstalled-tools-dialog"]').waitForDisplayed();
}
async function expectStartFailure() {
  const alert = $('[data-testid="preinstalled-tools-load-failed"]');
  await alert.waitForDisplayed({
    timeout: 30000,
    timeoutMsg: "预装进程启动失败后，对话框仍停在读取状态",
  });
  expect(await alert.getText()).toContain(START_FAILURE_TEXT);
  const dialogText = await $('[data-testid="preinstalled-tools-dialog"]').getText();
  expect(dialogText).not.toContain("正在读取…");
  expect(await $$('[data-testid="preinstalled-tools-card"]').length).toBe(0);
  expect(await $('[data-testid="preinstalled-tools-auto-install"]').isEnabled()).toBe(false);
}

describe("预装进程初始化前退出（待审核）", () => {
  it("PT-30/31: 对话框结束读取并提示重启，Main 不重拉进程", async function () {
    this.timeout(120000);
    await prepareV4ConversationE2E();
    // The host may use English, and environment variables cannot guarantee the macOS UI language; pin the language first, then check the Chinese copy.
    await pinE2ELocale("zh-CN");
    const { exitBeforeInit } = await browser.electron.execute(() => ({
      exitBeforeInit: process.env.SPARK_E2E_PREINSTALLED_TOOLS_EXIT_BEFORE_INIT ?? null,
    }));
    expect(exitBeforeInit).toBe("1");

    await openDialog();
    await expectStartFailure();
    // The query ends with an error only after Main has handled the child process exit; at this point there should be no re-pulled preinstall process.
    const workerPids = await browser.electron.execute((electron) =>
      electron.app
        .getAppMetrics()
        .filter((metric) => metric.name === "spark-preinstalled-tools")
        .map((metric) => metric.pid),
    );
    expect(workerPids).toEqual([]);
    await browser.saveScreenshot(
      `${process.env.SPARK_E2E_ARTIFACT_DIR}/lop-worker-start-failure.png`,
    );

    // Close and reopen: the new read also ends with an error, and must not fall back to continuous loading.
    await browser.keys("Escape");
    await $('[data-testid="preinstalled-tools-dialog"]').waitForDisplayed({ reverse: true });
    await openDialog();
    await expectStartFailure();
  });
});
