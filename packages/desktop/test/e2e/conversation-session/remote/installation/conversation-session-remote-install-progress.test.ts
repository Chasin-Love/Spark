import { parseRemoteWorkspaceIdentity } from "@spark/shared";
import { prepareSourceServerUpdateArchive } from "#e2e/helpers/source-server-update-fixture";
import {
  connectRemoteSourceFromSettings,
  disconnectRemoteSource,
} from "#e2e/helpers/remote-project-actions";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { clearAppData, switchToNewestWindow } from "#e2e/helpers/desktop-app";
import {
  connectSSHWorkspace,
  runSSHCommand,
  readSingleSSHWorkspaceRuntimeConfig,
  waitForSSHDirectoryStep,
} from "#e2e/helpers/ssh-remote-p0";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

const CASE_MARKER = "E2E_REMOTE_INSTALL_PROGRESS";
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/remote-install-progress",
);

interface Observation {
  phase: string;
  failedSubtitle: boolean;
  percentage: string | null;
}
type ObservedWindow = Window & {
  __installObservations?: Observation[];
  __duplicateUpdateToasts?: string[];
  __installObserver?: MutationObserver;
};

describe(`${CASE_MARKER}: 远端安装真实阶段`, () => {
  after(async () => {
    const observations = await browser.execute(() => {
      const state = window as ObservedWindow;
      state.__installObserver?.disconnect();
      return {
        phases: state.__installObservations ?? [],
        duplicateUpdateToasts: state.__duplicateUpdateToasts ?? [],
      };
    });
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      resolve(artifactDir, "install-progress.json"),
      JSON.stringify(observations, null, 2),
    );
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("RDUX-16 自动更新时显示实时校验与重启，随后留在设备管理", async function () {
    this.timeout(10 * 60_000);
    // The harness target suffix supports named batches, not limited to hexadecimal; still only its isolated container namespace is allowed.
    // The local Docker runner creates a new zcode-local-remote-* container each time, which is also an isolated namespace; missing it in the past,
    // the first assertion failed on local runs.
    // Do a real first install within this case, then create a same-version new SHA to verify the update.
    expect(process.env.SPARK_E2E_SSH_CONTAINER).toMatch(
      /^zcode-(?:progress-e2e-|r3-server-|local-remote-)[a-z0-9-]+$/u,
    );
    const config = readSingleSSHWorkspaceRuntimeConfig(CASE_MARKER);
    // An isolated HOME enters the occupation onboarding the first time; exit the onboarding first, then use the existing workspace preparation chain.
    await browser.waitUntil(
      async () => {
        await switchToNewestWindow();
        return (
          (await $('[data-testid="onboarding-page"]').isDisplayed()) ||
          (await $('[data-testid^="v4-session-pane-"]').isDisplayed())
        );
      },
      { timeout: 30_000, timeoutMsg: `${CASE_MARKER}: 首次引导或工作区未出现` },
    );
    if (await $('[data-testid="onboarding-page"]').isDisplayed()) await browser.keys("Escape");
    await prepareV4ConversationE2E({ skipProvider: true });
    const initial = await connectSSHWorkspace({
      config,
      caseMarker: CASE_MARKER,
      workspacePath: config.workspacePath,
    });
    const sourceId = parseRemoteWorkspaceIdentity(initial.workspaceIdentity!)?.sourceServerId;
    if (!sourceId) throw new Error(`${CASE_MARKER}: 首装缺少 Source 身份`);
    const installed = await runSSHCommand(config, 'cat "$HOME/.spark/server/current.json"');
    const oldSha = JSON.parse(installed.stdout).archiveSha256 as string;
    await disconnectRemoteSource(sourceId, CASE_MARKER);
    const update = await prepareSourceServerUpdateArchive(oldSha, CASE_MARKER);
    expect(update.newSha).not.toBe(update.oldSha);

    await browser.execute(() => {
      const state = window as ObservedWindow;
      state.__installObservations = [];
      state.__duplicateUpdateToasts = [];
      const capture = () => {
        // Observe continuously from before the connection starts, to catch the duplicate button that appears briefly between needs-upgrade and updating.
        const toastHost = document.querySelector<HTMLElement>("#spark-toast-host");
        if (
          [...(toastHost?.querySelectorAll("button") ?? [])].some((button) =>
            /^(立即更新|Update now)$/iu.test(button.textContent?.trim() ?? ""),
          )
        ) {
          const text = toastHost?.innerText ?? "";
          if (!state.__duplicateUpdateToasts?.includes(text))
            state.__duplicateUpdateToasts?.push(text);
        }
        const dialog = document.querySelector<HTMLElement>('[data-testid="ssh-dialog"]');
        const active = dialog?.querySelector<HTMLElement>("ol > li.bg-surface");
        const phase = active?.querySelector("p")?.textContent?.trim() ?? "";
        if (!phase) return;
        const observation = {
          phase,
          failedSubtitle: /连接失败 ·|Connection failed ·/u.test(dialog?.innerText ?? ""),
          percentage:
            active?.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow") ?? null,
        };
        const previous = state.__installObservations?.at(-1);
        if (JSON.stringify(previous) !== JSON.stringify(observation))
          state.__installObservations?.push(observation);
      };
      state.__installObserver = new MutationObserver(capture);
      state.__installObserver.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      });
    });
    await connectRemoteSourceFromSettings(sourceId, CASE_MARKER);
    await browser.waitUntil(
      () =>
        browser.execute(() =>
          Boolean(
            (window as ObservedWindow).__installObservations?.some(
              (item) => item.phase === "正在校验服务文件",
            ),
          ),
        ),
      { timeout: 300_000, interval: 200, timeoutMsg: `${CASE_MARKER}: 未实时显示整目录校验` },
    );
    await mkdir(artifactDir, { recursive: true });
    for (const theme of ["light", "dark"]) {
      await browser.execute((value) => {
        const actions = (window as Window & { __testActions?: { setTheme(value: string): void } })
          .__testActions;
        if (!actions) throw new Error("Missing theme test actions");
        actions.setTheme(value);
      }, theme);
      for (const width of [1400, 480]) {
        await browser.electron.execute((electron, nextWidth) => {
          const window = electron.BrowserWindow.getAllWindows().find(
            (candidate) => !candidate.isDestroyed(),
          );
          window?.setSize(nextWidth, 900);
        }, width);
        await browser.waitUntil(
          () =>
            browser.execute((expected) => {
              const rect = document
                .querySelector("[data-testid=ssh-dialog]")
                ?.getBoundingClientRect();
              return (
                Math.abs(window.innerWidth - expected) <= 1 &&
                Boolean(rect && rect.left >= 0 && rect.right <= window.innerWidth)
              );
            }, width),
          { timeout: 5000 },
        );
        await browser.executeAsync((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        );
        await browser.saveScreenshot(resolve(artifactDir, `verify-${theme}-${width}.png`));
      }
    }
    // The completion state of the settings connection has been split from the project entry; after the progress closes it stays in device management and does not create a choose-directory step.
    await browser.waitUntil(
      () => browser.execute(() => !document.querySelector("[data-testid=ssh-error]")),
      { timeout: 180_000, interval: 500, timeoutMsg: `${CASE_MARKER}: 更新没有完成或显示错误` },
    );
    const flow = await waitForSSHDirectoryStep(CASE_MARKER);
    expect(flow).toBe("closed");
    await $(
      `[data-source-server-card="${sourceId}"] [data-remote-connection-status="online"]`,
    ).waitForDisplayed();
    expect(await $('[data-testid="settings-page"]').isDisplayed()).toBe(true);
    expect(await $('[data-testid="virtual-project-name"]').isExisting()).toBe(false);
    const observations = await browser.execute(
      () => (window as ObservedWindow).__installObservations ?? [],
    );
    expect(
      await browser.execute(() => (window as ObservedWindow).__duplicateUpdateToasts ?? []),
    ).toEqual([]);
    for (const phase of [
      "正在上传安装包",
      "正在解压服务文件",
      "正在校验安装包",
      "正在校验服务文件",
      "正在重启远端服务",
    ]) {
      expect(observations.some((item) => item.phase === phase)).toBe(true);
    }
    expect(observations.every((item) => !item.failedSubtitle)).toBe(true);
    expect(
      observations
        .filter((item) => item.phase !== "正在上传安装包")
        .every((item) => item.percentage === null),
    ).toBe(true);
    await browser.saveScreenshot(resolve(artifactDir, "device-ready.png"));
  });
});
