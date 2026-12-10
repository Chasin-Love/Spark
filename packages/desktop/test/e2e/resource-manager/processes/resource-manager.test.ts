import { join } from "node:path";
import { DEFAULT_WORKSPACE, clearAppData, waitForWorkspaceApp } from "#e2e/helpers/desktop-app";
import {
  activateResourceManagerTab,
  closeResourceManagerWindow,
  countAgentProcessRows,
  isMainRendererUrl,
  isResourceManagerUrl,
  openResourceManager,
  openResourceManagerFromHelpMenu,
  readResourceUsageSnapshot,
  switchToElectronRendererTarget,
  waitForResourceManagerReady,
} from "#e2e/helpers/resource-manager";

describe("资源管理器", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("从右上角问号帮助菜单打开资源管理器窗口", async function () {
    // Cause: Windows/Linux have no native menu bar, and the self-drawn title bar's arrow menu has been retired,
    // so the question-mark menu is the only resource manager entry on these two platforms and must be as reachable as the native Help menu.
    this.timeout(60_000);
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30_000);

    await openResourceManagerFromHelpMenu();
    await switchToElectronRendererTarget(isResourceManagerUrl);
    await waitForResourceManagerReady();
    await expect($('[data-testid="resource-manager-cpu-app"]')).toBeDisplayed();

    await switchToElectronRendererTarget(isMainRendererUrl);
    await closeResourceManagerWindow();
  });

  it("从 Help 菜单打开后展示四类分组，Agent 进程会在 Host 采样后拿到真实内存", async function () {
    this.timeout(120_000);
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30_000);

    await openResourceManager();
    await switchToElectronRendererTarget(isResourceManagerUrl);
    await waitForResourceManagerReady();

    // Default CPU tab: the four category groups always exist (empty groups show too), and the CPU metric card carries both Spark and whole-machine readings.
    for (const category of ["base", "task", "builtin-plugin", "community-plugin"]) {
      await expect($(`[data-testid="resource-manager-group-${category}"]`)).toBeDisplayed();
    }
    await expect($('[data-testid="resource-manager-cpu-app"]')).toBeDisplayed();
    expect(await $('[data-testid="resource-manager-memory-system"]').isExisting()).toBe(false);
    // Switch to the memory tab: it swaps to the memory metric card with the groups intact; switch back to CPU for the later assertions.
    await activateResourceManagerTab("memory");
    await expect($('[data-testid="resource-manager-memory-system"]')).toBeDisplayed();
    await expect($('[data-testid="resource-manager-group-base"]')).toBeDisplayed();
    await expect($('[data-testid="resource-manager-group-task"]')).toBeDisplayed();
    await activateResourceManagerTab("cpu");
    await expect($('[data-testid="resource-manager-cpu-app"]')).toBeDisplayed();

    // Clearing only the renderer timer is not enough: while the storage page is open, Main must reject queries, so leftover calls do not keep driving Host.
    await activateResourceManagerTab("storage");
    await browser.waitUntil(
      async () =>
        browser.execute(async () => {
          try {
            await (
              window as unknown as { resourceManager: { getSnapshot: () => Promise<unknown> } }
            ).resourceManager.getSnapshot();
            return false;
          } catch (error) {
            return String(error).includes("Resource sampling is inactive");
          }
        }),
      { timeout: 5_000, interval: 100, timeoutMsg: "存储页仍允许进程查询" },
    );
    await activateResourceManagerTab("cpu");
    await waitForResourceManagerReady();

    // The default workspace brings up at least one local Agent; once Host-side sampling lands, that row must have a real RSS.
    await browser.waitUntil(async () => (await countAgentProcessRows()) >= 1, {
      timeout: 60_000,
      interval: 1_000,
      timeoutMsg: "资源管理器里没有出现 Agent 进程",
    });
    await browser.waitUntil(
      async () => {
        const snapshot = await readResourceUsageSnapshot();
        const agent = snapshot?.processes.find((process) =>
          process.name.startsWith("spark-agent-"),
        );
        return Boolean(agent && agent.sampled && agent.memoryBytes > 0);
      },
      {
        timeout: 30_000,
        interval: 1_000,
        timeoutMsg: "Agent 进程行没有拿到 Host 采样的内存指标",
      },
    );

    const snapshot = await readResourceUsageSnapshot();
    expect(snapshot).not.toBeNull();
    expect(snapshot!.processes.some((process) => process.name === "spark-main")).toBe(true);
    expect(snapshot!.processes.some((process) => process.name.startsWith("spark-host-"))).toBe(
      true,
    );
    // All process rows use whole-machine CPU, so the sum cannot exceed 100%.
    expect(snapshot!.app.cpuPercent).toBeLessThanOrEqual(100);
    expect(snapshot!.app.memoryBytes).toBeGreaterThan(0);

    // The UI rows and the snapshot share one source: the Agent row must be findable in the DOM.
    const rowNames = await browser.execute(() =>
      Array.from(
        document.querySelectorAll<HTMLElement>('[data-testid="resource-manager-process-row"]'),
      ).map((element) => element.dataset.processName ?? ""),
    );
    expect(rowNames.some((name) => name.startsWith("spark-agent-"))).toBe(true);

    const preferences = await browser.execute(() => ({
      theme: localStorage.getItem("spark-theme"),
      locale: localStorage.getItem("spark-locale-preference"),
    }));
    try {
      for (const theme of ["zai-light", "zai-dark"]) {
        for (const [width, locale, title] of [
          [640, "zh-CN", "任务进程"],
          [1200, "en-US", "Task processes"],
        ] as const) {
          await browser.electron.execute((electron, nextWidth) => {
            const window = electron.BrowserWindow.getAllWindows().find((candidate) =>
              candidate.webContents.getURL().includes("resource-manager.html"),
            );
            window?.setSize(nextWidth, 700);
          }, width);
          await browser.execute(
            (nextTheme, nextLocale) => {
              localStorage.setItem("spark-theme", nextTheme);
              localStorage.setItem("spark-locale-preference", nextLocale);
            },
            theme,
            locale,
          );
          await browser.refresh();
          await waitForResourceManagerReady();
          const taskGroup = $('[data-testid="resource-manager-group-task"]');
          await expect(taskGroup).toHaveText(expect.stringContaining(title));
          await $('[data-process-name="spark-main"]').waitForExist({ timeout: 10_000 });
          await browser.execute(() => {
            document
              .querySelector('[data-testid="resource-manager-group-task"]')
              ?.scrollIntoView({ block: "center", behavior: "instant" });
          });
          expect(
            await browser.execute(
              () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
            ),
          ).toBe(true);
          await browser.saveScreenshot(
            join(
              process.env.SPARK_E2E_ARTIFACT_DIR!,
              `resource-manager-${theme}-${locale}-${width}.png`,
            ),
          );
        }
      }
    } finally {
      await browser.execute((previous) => {
        for (const [key, value] of Object.entries({
          "spark-theme": previous.theme,
          "spark-locale-preference": previous.locale,
        })) {
          if (value === null) localStorage.removeItem(key);
          else localStorage.setItem(key, value);
        }
      }, preferences);
    }

    await switchToElectronRendererTarget(isMainRendererUrl);
  });
});
