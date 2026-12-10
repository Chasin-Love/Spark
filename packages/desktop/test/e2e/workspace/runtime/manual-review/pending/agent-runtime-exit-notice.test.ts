// After the background runtime (app-server) quits unexpectedly, the conversation bottom shows a reason banner (docs/ui/agent-runtime-exit-notice.md).
// Reproduce exactly as in the user's field: SIGKILL the app-server child process directly. Locate this E2E's process by /proc only on Linux.
// Run: SPARK_E2E_MANUAL_REVIEW=1 pnpm --filter @spark/desktop test:e2e -- \
//   --spec './test/e2e/workspace/runtime/manual-review/pending/agent-runtime-exit-notice.test.ts'
// ARE-02 borrows the v4 background-work case's replay fixture to produce a background Bash, and uses prlimit to make Host temporarily unable to create child processes; it needs a separate
//   E2E_PROVIDER_REPLAY_FIXTURE_PATH=packages/desktop/test/e2e/fixtures/upstream/common.json,\
//     packages/desktop/test/e2e/fixtures/upstream/conversation-session/conversation-session-v4-background-work.json
// ARE-02 skips when it is not set.
import { execFileSync } from "node:child_process";
import { readdir, readFile, readlink } from "node:fs/promises";
import { TID_V4_BACKGROUND_WORK_ITEM, TID_V4_RETRY_SUBSCRIBE } from "@spark/shared/test-ids";
import { prepareConversationE2E, sendPrompt } from "#e2e/helpers/conversation-session";
import {
  approveV4Permission,
  getV4BackgroundWorks,
  openV4ComposerRunningBackgroundWorks,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4PermissionDialog,
} from "#e2e/helpers/v4-conversation";

/**
 * The app-server process of this E2E workspace: the command line contains app-server (or the renamed zcode-cli), and its cwd is under this isolated
 * HOME's workspace.
 * Not judged by the HOME environment variable: the HOME Host gives the agent is not necessarily the E2E HOME. The plugin-workspace lane is excluded.
 */
async function findE2EAppServerPids(homeDir: string): Promise<number[]> {
  const pids: number[] = [];
  for (const entry of await readdir("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const cmdline = (await readFile(`/proc/${entry}/cmdline`, "utf8")).split("\0");
      // After the CLI starts it retitles the process to zcode-cli, overwriting cmdline; both forms must be recognized.
      if (!cmdline.includes("app-server") && !cmdline[0]?.startsWith("zcode-cli")) continue;
      const cwd = await readlink(`/proc/${entry}/cwd`);
      if (cwd.startsWith(`${homeDir}/`) && !cwd.includes("/.spark/")) pids.push(Number(entry));
    } catch {
      // The process exited or is unreadable during the scan: skip.
    }
  }
  return pids;
}

async function describeAppServers(): Promise<string> {
  const rows: string[] = [];
  for (const entry of await readdir("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const cmdline = (await readFile(`/proc/${entry}/cmdline`, "utf8")).split("\0");
      if (!cmdline.some((arg) => arg.includes("app-server"))) continue;
      const home = (await readFile(`/proc/${entry}/environ`, "utf8"))
        .split("\0")
        .find((line) => line.startsWith("HOME="));
      rows.push(`${entry} ${cmdline.slice(0, 4).join(" ")} ${home ?? ""}`);
    } catch {
      // skip
    }
  }
  return rows.join("; ") || "无";
}

/**
 * Make the Host process temporarily unable to create child processes (RLIMIT_NPROC soft limit pressed to 1, fork returns EAGAIN), simulating a
 * failure to re-launch the runtime under system resource exhaustion: without a successful spawn there is no available, and the pane enters the subscription error state after its three auto-retries run out.
 * Only this one process's soft limit changes; returns the restore function.
 */
function blockHostSpawns(hostPid: number): () => void {
  const pid = String(hostPid);
  const [soft] = execFileSync("prlimit", [
    "--pid",
    pid,
    "--nproc",
    "--output",
    "SOFT",
    "--noheadings",
  ])
    .toString()
    .trim()
    .split(/\s+/);
  execFileSync("prlimit", ["--pid", pid, "--nproc=1:"]);
  return () => execFileSync("prlimit", ["--pid", pid, `--nproc=${soft}:`]);
}

async function readParentPid(pid: number): Promise<number> {
  const status = await readFile(`/proc/${pid}/status`, "utf8");
  const ppid = Number(status.match(/^PPid:\s+(\d+)/m)?.[1]);
  if (!Number.isInteger(ppid) || ppid <= 1) throw new Error(`读不到 app-server ${pid} 的父进程`);
  return ppid;
}

function readBackgroundWorkElapsed(workId: string): Promise<string | null> {
  return browser.execute(
    (selector) =>
      document.querySelector<HTMLElement>(`${selector} .tabular-nums`)?.textContent ?? null,
    `[data-testid="${TID_V4_BACKGROUND_WORK_ITEM}-${workId}"]`,
  );
}

describe("后台 runtime 意外退出提示", () => {
  before(function () {
    if (process.platform !== "linux") this.skip();
  });

  it("ARE-01 SIGKILL app-server 后会话底部出现通用原因横幅，可关闭", async function () {
    this.timeout(180_000);
    const homeDir = process.env.SPARK_E2E_HOME_DIR;
    if (!homeDir) throw new Error("缺少 SPARK_E2E_HOME_DIR");
    // Send a message so the workspace definitely launches the runtime (the provider points at an unreachable placeholder address; this round's request failing is fine).
    await prepareConversationE2E();
    await sendPrompt("E2E_ARE01 start the runtime");

    let pids: number[] = [];
    try {
      await browser.waitUntil(
        async () => {
          pids = await findE2EAppServerPids(homeDir);
          return pids.length > 0;
        },
        { timeout: 60_000 },
      );
    } catch {
      throw new Error(
        `工作区没有拉起 app-server（HOME=${homeDir}）：${await describeAppServers()}`,
      );
    }
    expect(await $('[data-testid="agent-runtime-exit-banner"]').isExisting()).toBe(false);

    for (const pid of pids) process.kill(pid, "SIGKILL");

    const banner = $('[data-testid="agent-runtime-exit-banner"]');
    await banner.waitForDisplayed({ timeout: 30_000, timeoutMsg: "app-server 被杀后没有出现横幅" });
    if (process.env.SPARK_E2E_ARE_SCREENSHOT) {
      await browser.saveScreenshot(process.env.SPARK_E2E_ARE_SCREENSHOT);
    }
    // SIGKILL on Linux is not a decidable out-of-memory signature, so the generic copy is used.
    expect(await banner.getAttribute("data-exit-cause")).toBe("unknown");
    expect(await banner.getText()).toMatch(
      /后台运行时异常退出|background runtime exited unexpectedly/,
    );

    // The panel auto-reconnects and launches a new process; the banner stays until the user closes it.
    await browser.waitUntil(async () => (await findE2EAppServerPids(homeDir)).length > 0, {
      timeout: 60_000,
      timeoutMsg: "自动重连没有拉起新的 app-server",
    });
    for (const button of await banner.$$("button")) {
      if (/关闭|Dismiss/.test(await button.getText())) {
        await button.click();
        break;
      }
    }
    await banner.waitForDisplayed({ reverse: true, timeout: 10_000 });
  });

  it("ARE-02 重连失败时原因横幅随错误面板保留；胶囊里后台 Bash 的计时冻结、取消入口隐藏", async function () {
    if (!process.env.E2E_PROVIDER_REPLAY_FIXTURE_PATH?.includes("v4-background-work")) this.skip();
    this.timeout(240_000);
    const homeDir = process.env.SPARK_E2E_HOME_DIR;
    if (!homeDir) throw new Error("缺少 SPARK_E2E_HOME_DIR");
    await prepareV4ConversationE2E({ resetDraftBeforeProvider: true });
    await sendV4Prompt("E2E_V4_BGWORK 起一个后台任务");
    try {
      await waitForV4PermissionDialog(15_000);
      await approveV4Permission();
    } catch {
      // No permission popup when Bash is allowed by default.
    }
    // The capsule's detail rows only render after expanding: go straight from the Composer entry to the expanded running details.
    await openV4ComposerRunningBackgroundWorks(60_000);
    let workId = "";
    await browser.waitUntil(
      async () => {
        workId =
          (await getV4BackgroundWorks()).find((work) => work.status === "running")?.workId ?? "";
        return workId !== "";
      },
      { timeout: 30_000, timeoutMsg: "胶囊里没有出现运行中的后台 Bash" },
    );
    const cancel = $(`[data-testid="v4-background-work-cancel-${workId}"]`);
    await cancel.waitForExist({ timeout: 10_000, timeoutMsg: "在线时应有取消入口" });

    const pids = await findE2EAppServerPids(homeDir);
    if (pids.length === 0)
      throw new Error(`没有找到本次工作区的 app-server：${await describeAppServers()}`);
    const hostPid = await readParentPid(pids[0]!);
    const restoreSpawns = blockHostSpawns(hostPid);
    try {
      for (const pid of pids) process.kill(pid, "SIGKILL");
      await $(`[data-testid="${TID_V4_RETRY_SUBSCRIBE}"]`).waitForDisplayed({
        timeout: 60_000,
        timeoutMsg: "runtime 拉不起来时窗格没有进入订阅错误态",
      });
      // The three items are independent; assert them together once collected, so any single one regressing shows up on its own.
      const problems: string[] = [];
      // The error panel replaced the timeline; the reason banner must stay in the pane along with it.
      const bannerShown = await $('[data-testid="agent-runtime-exit-banner"]')
        .waitForDisplayed({ timeout: 10_000 })
        .then(
          () => true,
          () => false,
        );
      if (!bannerShown) problems.push("重连失败后原因横幅消失了");
      if (process.env.SPARK_E2E_ARE_SCREENSHOT) {
        await browser.saveScreenshot(
          process.env.SPARK_E2E_ARE_SCREENSHOT.replace(/(\.png)?$/, "-errored.png"),
        );
      }
      // The capsule still shows the background Bash from before the disconnect, but the timer is frozen and the cancel entry hidden (the target execution no longer exists).
      const before = await readBackgroundWorkElapsed(workId);
      if (before === null) throw new Error("错误态下胶囊里找不到该后台 Bash 的计时");
      await browser.pause(2_500);
      const after = await readBackgroundWorkElapsed(workId);
      if (after !== before) problems.push(`离线时计时仍在走：${before} → ${after}`);
      if (await cancel.isExisting()) problems.push("离线时仍显示取消按钮");
      expect(problems).toEqual([]);
    } finally {
      restoreSpawns();
    }

    // After stopping the intervention, recover with the error panel's 「重新连接」 ("Reconnect"); the banner stays until the user closes it.
    await $(`[data-testid="${TID_V4_RETRY_SUBSCRIBE}"]`).click();
    await $(`[data-testid="${TID_V4_RETRY_SUBSCRIBE}"]`).waitForExist({
      reverse: true,
      timeout: 60_000,
      timeoutMsg: "手动重新连接后仍停在错误面板",
    });
    await $('[data-testid="agent-runtime-exit-banner"]').waitForDisplayed({ timeout: 10_000 });
  });
});
