import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseRemoteWorkspaceIdentity } from "@spark/shared";
import { TID_CONFIRM_DIALOG_CONFIRM, TID_SETTINGS_BACK_BUTTON } from "@spark/shared/test-ids";
import { clearAppData, clickTestIdByDom } from "#e2e/helpers/desktop-app";
import { getToastMessages } from "#e2e/helpers/conversation-session-toast";
import {
  connectRemoteSourceFromSettings,
  openRemoteDevicesSettings,
  waitForDeviceStatus,
} from "#e2e/helpers/remote-project-actions";
import {
  connectSSHWorkspace,
  readHostProcesses,
  readSSHRuntimeConfig,
  runSSHCommand,
  waitForSSHDirectoryStep,
  type SSHConnectionConfig,
} from "#e2e/helpers/ssh-remote-p0";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

const CASE_MARKER = "E2E_R3_STOP_REMOTE_SERVICE";
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/r3-stop-remote-service",
);
// The connection manager's online retry steps are 2/4/8 seconds; wait a little extra to cover one full automatic retry cycle.
const AUTOMATIC_RETRY_CYCLE_MS = 2_000 + 4_000 + 8_000 + 6_000;

interface RemoteDaemonSnapshot {
  /** Number of remote Supervisor / Core processes still alive (matched by command line, excluding the probe shell itself). */
  alive: number;
  supervisorPid: number | null;
  corePid: number | null;
  state: string | null;
}

async function readRemoteDaemon(config: SSHConnectionConfig): Promise<RemoteDaemonSnapshot> {
  const result = await runSSHCommand(
    config,
    [
      // pgrep -f would match the shell that carries the pattern string; use glob brackets to break the literal match.
      'n=0; for d in /proc/[0-9]*; do c=$(tr "\\0" " " < "$d/cmdline" 2>/dev/null) || continue; case "$c" in *runtime/server-cor[e].js*|*"serve --superviso"[r]*) n=$((n+1));; esac; done; echo "alive=$n"',
      'echo "lock=$(cat "$HOME/.spark/server/run/server.lock" 2>/dev/null | tr -d "\\n")"',
      'echo "status=$(cat "$HOME/.spark/server/run/status.json" 2>/dev/null | tr -d "\\n")"',
    ].join("; "),
  );
  const line = (key: string) =>
    result.stdout
      .split("\n")
      .find((value) => value.startsWith(`${key}=`))
      ?.slice(key.length + 1)
      .trim() ?? "";
  const parse = (value: string): Record<string, unknown> | null => {
    try {
      return value ? (JSON.parse(value) as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const lock = parse(line("lock"));
  const status = parse(line("status"));
  return {
    alive: Number.parseInt(line("alive"), 10),
    supervisorPid: typeof lock?.pid === "number" ? lock.pid : null,
    corePid: typeof status?.pid === "number" ? status.pid : null,
    state: typeof status?.state === "string" ? status.state : null,
  };
}

/**
 * Number of current-user SSH sessions still alive on the remote besides this probe: each SSH connection maps to one user-level sshd (or sshd-session) process,
 * and the probe itself is `$PPID`. runSSHCommand opens and closes a new connection each time, so it is not counted in later readings.
 */
async function countOtherSSHSessions(config: SSHConnectionConfig): Promise<number> {
  const result = await runSSHCommand(
    config,
    'me=$(id -u); n=0; for d in /proc/[0-9]*; do [ "${d#/proc/}" = "$PPID" ] && continue; [ "$(stat -c %u "$d" 2>/dev/null)" = "$me" ] || continue; case "$(cat "$d/comm" 2>/dev/null)" in sshd|sshd-session) n=$((n+1));; esac; done; echo "sessions=$n"',
  );
  const match = /sessions=(\d+)/u.exec(result.stdout);
  if (!match) throw new Error(`${CASE_MARKER}: 读取远端 SSH 会话数失败：${result.stdout}`);
  return Number.parseInt(match[1]!, 10);
}

/**
 * Runs the same `running-tasks --json` as the Host directly on the remote, as comparison evidence for the task list section of the confirmation dialog.
 * The Supervisor learns the list only from the Core heartbeat (every 10 seconds), and before the first heartbeat after Core is ready it outputs `null`.
 */
async function readRemoteRunningTasksOutput(config: SSHConnectionConfig): Promise<string> {
  const result = await runSSHCommand(
    config,
    '"$HOME/.spark/server/bin/zcode" running-tasks --json --server-root "$HOME/.spark/server"',
  );
  return `exit=${result.code} ${result.stdout.trim()}`;
}

async function openStopMenuItem(sourceId: string) {
  await $(`[data-source-server-card="${sourceId}"] button[aria-label="更多"]`).click();
  const item = $('[role="menu"] [data-source-server-lifecycle-action="stop"]');
  await item.waitForDisplayed({ timeout: 15_000, timeoutMsg: `${CASE_MARKER}: 缺少停止远端服务` });
  return item;
}

async function setTheme(theme: "light" | "dark"): Promise<void> {
  await browser.execute((color) => {
    (
      window as Window & { __testActions?: { setTheme(theme: string): void } }
    ).__testActions?.setTheme(color);
  }, theme);
  await browser.executeAsync((done) =>
    requestAnimationFrame(() => requestAnimationFrame(() => done())),
  );
}

/** Screenshots in dark and light themes, for manual review of how recognizable the destructive menu item and confirmation dialog are; restores the light theme afterwards. */
async function captureThemeScreenshots(name: string): Promise<void> {
  const root = process.env.SPARK_E2E_ARTIFACT_DIR?.trim();
  if (!root) return;
  const dir = resolve(root, "r3-stop-remote-service");
  await mkdir(dir, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await setTheme(theme);
    await browser.saveScreenshot(resolve(dir, `${name}-${theme}.png`));
  }
  await setTheme("light");
}

function stopDialog() {
  return $('[role="dialog"][data-confirm-intent="source-server-stop"]');
}

async function setWindowSize(size: readonly [number, number]): Promise<void> {
  await browser.electron.execute((electron, [width, height]) => {
    electron.BrowserWindow.getAllWindows()
      .find((window) => !window.isDestroyed())
      ?.setSize(width, height);
  }, size);
  await browser.executeAsync((done) =>
    requestAnimationFrame(() => requestAnimationFrame(() => done())),
  );
}

interface ConfirmOverflowProbe {
  overflowY: string;
  /** The description area content is taller than the viewport, so vertical scrolling appears. */
  scrollable: boolean;
  /** A long path must not stretch the description area horizontally. */
  horizontalOverflow: boolean;
  /** The confirm button stays inside the viewport while the description area scrolls. */
  footerInViewport: boolean;
}

/**
 * RDLC #05: screenshots of the confirmation dialog in dark and light themes × wide / narrow windows (minimum window 480×640), for manual review of task list readability.
 * The real list is usually short, so in the narrow window a synthetic long list is appended to the description area (used only for layout probing, removed after the screenshot),
 * asserting that the description area scrolls vertically, long paths do not overflow horizontally, the button stays in the viewport, and screenshotting to review scrollability.
 */
async function probeConfirmDialogLayouts(): Promise<ConfirmOverflowProbe> {
  const root = process.env.SPARK_E2E_ARTIFACT_DIR?.trim();
  const dir = root ? resolve(root, "r3-stop-remote-service") : undefined;
  if (dir) await mkdir(dir, { recursive: true });
  const capture = async (name: string) => {
    for (const theme of ["light", "dark"] as const) {
      await setTheme(theme);
      if (dir) await browser.saveScreenshot(resolve(dir, `${name}-${theme}.png`));
    }
  };
  const original = await browser.electron.execute((electron) => {
    const size = electron.BrowserWindow.getAllWindows()
      .find((window) => !window.isDestroyed())
      ?.getSize();
    return size ? ([size[0]!, size[1]!] as const) : null;
  });
  if (!original) throw new Error(`${CASE_MARKER}: 读取窗口尺寸失败`);
  try {
    await capture("confirm-wide");
    await setWindowSize([480, 640]);
    await capture("confirm-narrow");
    const probe = await browser.execute((confirmTestId) => {
      const dialog = document.querySelector(
        '[role="dialog"][data-confirm-intent="source-server-stop"]',
      );
      const description = dialog?.querySelector<HTMLElement>('[data-slot="dialog-description"]');
      const confirm = dialog?.querySelector<HTMLElement>(`[data-testid="${confirmTestId}"]`);
      if (!description || !confirm) return null;
      const synthetic = document.createElement("span");
      synthetic.setAttribute("data-e2e-synthetic-task-list", "");
      synthetic.textContent = `\n${Array.from(
        { length: 40 },
        (_, index) =>
          `synthetic-session-${index} — /home/dev/projects/a-very-long-workspace-directory-name-without-spaces-${index}`,
      ).join("\n")}`;
      description.append(synthetic);
      return {
        overflowY: getComputedStyle(description).overflowY,
        scrollable: description.scrollHeight > description.clientHeight,
        horizontalOverflow: description.scrollWidth > description.clientWidth,
        footerInViewport: confirm.getBoundingClientRect().bottom <= window.innerHeight,
      };
    }, TID_CONFIRM_DIALOG_CONFIRM);
    if (!probe) throw new Error(`${CASE_MARKER}: 确认弹窗缺少说明区或确认按钮`);
    await capture("confirm-narrow-long-list");
    await browser.execute(() => {
      document.querySelector("[data-e2e-synthetic-task-list]")?.remove();
    });
    return probe;
  } finally {
    await setWindowSize(original);
    await setTheme("light");
  }
}

describe(`${CASE_MARKER}: 设备卡停止远端服务`, () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("R3A-BLD-10 从设备卡「更多」停止远端服务：进程退出、保持未连接且不被自动拉起，再连接可恢复", async function () {
    this.timeout(15 * 60_000);
    const config = readSSHRuntimeConfig(CASE_MARKER);
    await prepareV4ConversationE2E({ skipProvider: true });
    const hosts = await readHostProcesses();
    const [workspacePath] = config.workspacePaths;
    const facts: Record<string, unknown> = {};
    // The local runner creates a dedicated container each time; the baseline excludes only sessions the developer has open themselves.
    const sshSessionsBaseline = await countOtherSSHSessions(config);
    facts.sshSessionsBaseline = sshSessionsBaseline;

    const project = await connectSSHWorkspace({ config, caseMarker: CASE_MARKER, workspacePath });
    const sourceId = parseRemoteWorkspaceIdentity(project.workspaceIdentity!)?.sourceServerId;
    if (!sourceId) throw new Error(`${CASE_MARKER}: 首连缺少设备身份`);
    const running = await readRemoteDaemon(config);
    expect(running.state).toBe("ready");
    expect(running.alive).toBeGreaterThanOrEqual(2);
    facts.running = running;
    // While online the local machine holds a session, proving that the "back to baseline after stop" reading below is not an empty assertion.
    const sshSessionsOnline = await countOtherSSHSessions(config);
    expect(sshSessionsOnline).toBeGreaterThan(sshSessionsBaseline);
    facts.sshSessionsOnline = sshSessionsOnline;

    await openRemoteDevicesSettings();
    await waitForDeviceStatus(sourceId, "online", CASE_MARKER);

    // 1. The dangerous confirmation focuses Cancel by default, and Enter does not execute: the remote service keeps running and the device stays online.
    const item = await openStopMenuItem(sourceId);
    expect(await item.getAttribute("data-disabled")).toBeNull();
    expect(await item.getAttribute("data-variant")).toBe("destructive");
    facts.remoteRunningTasksBeforeFirstConfirm = await readRemoteRunningTasksOutput(config);
    await item.click();
    await stopDialog().waitForDisplayed({ timeout: 15_000 });
    // RDLC #05: read the running tasks first, then confirm. The description contains the interruption note, the task list section (a freshly started remote may not have reported the list yet,
    // in which case it shows device did not provide), the impact on other computers, and, when stop-only with auto-reconnect on at startup (default), the next-launch hint.
    const confirmText = await stopDialog().getText();
    expect(confirmText).toMatch(/中断此设备上所有运行中的任务|interrupts all running tasks/u);
    expect(confirmText).toMatch(
      /此设备当前没有运行中的任务|设备未提供任务清单|No tasks are running|didn't provide a task list/u,
    );
    expect(confirmText).toMatch(/其他电脑上的 ZCode|ZCode on another computer/u);
    expect(confirmText).toMatch(/下次打开 ZCode 时会重新启动远端服务|next time you open ZCode/u);
    facts.confirmText = confirmText;
    const focused = await browser.execute(() => document.activeElement?.textContent ?? "");
    expect(["取消", "Cancel"].some((label) => focused.includes(label))).toBe(true);
    await browser.keys("Enter");
    await stopDialog().waitForDisplayed({ reverse: true, timeout: 15_000 });
    await waitForDeviceStatus(sourceId, "online", CASE_MARKER);
    expect((await readRemoteDaemon(config)).supervisorPid).toBe(running.supervisorPid);

    // 2. Confirm stop: Supervisor and Core exit, the lock is released, and the device shows disconnected.
    // First wait for the remote to report the list (outputs [] after the first Core heartbeat), then open the confirmation: the task list section must be "No running tasks" at this point,
    // proving the device card read the real list rather than treating a read failure as the result.
    let remoteRunningTasks = "";
    await browser.waitUntil(
      async () => {
        remoteRunningTasks = await readRemoteRunningTasksOutput(config);
        return remoteRunningTasks === "exit=0 []";
      },
      {
        timeout: 60_000,
        interval: 2_000,
        timeoutMsg: `${CASE_MARKER}: 远端未上报运行中任务清单；latest=${remoteRunningTasks}`,
      },
    );
    const confirmItem = await openStopMenuItem(sourceId);
    await captureThemeScreenshots("menu");
    await confirmItem.click();
    await stopDialog().waitForDisplayed({ timeout: 15_000 });
    const reportedConfirmText = await stopDialog().getText();
    expect(reportedConfirmText).toMatch(/此设备当前没有运行中的任务|No tasks are running/u);
    expect(reportedConfirmText).not.toMatch(/设备未提供任务清单|didn't provide a task list/u);
    facts.reportedConfirmText = reportedConfirmText;
    const overflowProbe = await probeConfirmDialogLayouts();
    expect(overflowProbe).toEqual({
      overflowY: "auto",
      scrollable: true,
      horizontalOverflow: false,
      footerInViewport: true,
    });
    facts.confirmOverflowProbe = overflowProbe;
    await clickTestIdByDom(TID_CONFIRM_DIALOG_CONFIRM, { timeout: 15_000 });
    // The Host disconnects first and then runs the remote stop: the device card turns disconnected before the stop completes, and completion is judged by the success notice.
    await waitForDeviceStatus(sourceId, "offline", CASE_MARKER, 90_000);
    let toasts: string[] = [];
    await browser.waitUntil(
      async () => {
        toasts = await getToastMessages();
        return toasts.some(
          (message) => message.includes("已停止") || message.includes("Stopped the remote service"),
        );
      },
      {
        timeout: 60_000,
        timeoutMsg: `${CASE_MARKER}: 没有停止成功提示；latest=${JSON.stringify(toasts)}`,
      },
    );
    const stopped = await readRemoteDaemon(config);
    expect(stopped.alive).toBe(0);
    expect(stopped.supervisorPid).toBeNull();
    expect(stopped.state).toBe("stopped");
    facts.stopped = stopped;
    // After stop the local machine is no longer connected to the device: the SSH sessions used by the disconnect and stop commands are all released, leaving only the baseline.
    // sshd exits with a small delay, so first wait for the reading to return to baseline; after a timeout expect reports the last reading.
    let sshSessionsAfterStop = -1;
    await browser
      .waitUntil(
        async () => {
          sshSessionsAfterStop = await countOtherSSHSessions(config);
          return sshSessionsAfterStop === sshSessionsBaseline;
        },
        { timeout: 15_000, interval: 1_000 },
      )
      .catch(() => undefined);
    expect(sshSessionsAfterStop).toBe(sshSessionsBaseline);
    facts.sshSessionsAfterStop = sshSessionsAfterStop;

    // 3. Wait through one automatic retry cycle: the local machine does not restart the remote service, and the device stays disconnected.
    await browser.pause(AUTOMATIC_RETRY_CYCLE_MS);
    const afterRetryCycle = await readRemoteDaemon(config);
    expect(afterRetryCycle.alive).toBe(0);
    expect(afterRetryCycle.supervisorPid).toBeNull();
    await waitForDeviceStatus(sourceId, "offline", CASE_MARKER, 5_000);
    facts.afterRetryCycle = afterRetryCycle;

    // 4. Click "Connect" again and the remote service starts as usual: the new Supervisor/Core is ready and the device returns to connected.
    await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, { timeout: 15_000 });
    await connectRemoteSourceFromSettings(sourceId, CASE_MARKER);
    await waitForDeviceStatus(sourceId, "online", CASE_MARKER, 120_000);
    // The settings page connection stays in device management (RDUX-27); wait until the wizard really closes, so a late navigation does not affect later assertions.
    expect(await waitForSSHDirectoryStep(CASE_MARKER)).toBe("closed");
    const restarted = await readRemoteDaemon(config);
    expect(restarted.state).toBe("ready");
    expect(restarted.alive).toBeGreaterThanOrEqual(2);
    expect(restarted.supervisorPid).not.toBe(running.supervisorPid);
    expect(restarted.corePid).not.toBe(running.corePid);
    facts.restarted = restarted;
    expect(await readHostProcesses()).toEqual(hosts);

    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      resolve(artifactDir, "stop-remote-service.json"),
      JSON.stringify(facts, null, 2),
    );
  });
});
