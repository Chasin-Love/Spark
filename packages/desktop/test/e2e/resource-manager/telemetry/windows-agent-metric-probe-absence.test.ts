import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  TID_LOGIN_API_KEY_SKIP_BUTTON,
  TID_LOGIN_USE_API_KEY_BUTTON,
  TID_TASK_ITEM,
  testId,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  waitForDefaultWorkspaceReady,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import {
  PROVIDER_READINESS_HISTORY_SESSION_ID,
  PROVIDER_READINESS_HISTORY_TITLE,
} from "#e2e/helpers/provider-readiness-history-fixture";

const AGENT_METRIC_PROBE_SKIPPED_MARKER =
  "agent_metric_probe action=skipped reason=main_process_external_probe_disabled";
const AGENT_METRIC_PROBE_SPAWN_MARKER = "agent_metric_probe action=spawn";
/**
 * Performance red line (docs/monitoring/process-resource-telemetry.md): PowerShell / WMI / CIM are forbidden across the whole chain.
 * PRT-024 adds one runtime evidence on top of PERF-RES-01's original assertions - the worker-specific runtime log must
 * never contain powershell, and any process that really spawned PowerShell leaves a trace in the log.
 */
const POWERSHELL_MARKER = "powershell";
// Only Windows has this PowerShell regression path; macOS and Linux explicitly skip.
const windowsDescribe = process.platform === "win32" ? describe : describe.skip;

windowsDescribe("Windows Agent 指标采集 main process 门禁", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("PERF-RES-01: 真实 Agent 注册后的资源采样日志只记录 skipped，不启动外部 probe", async function () {
    this.timeout(90000);

    await waitForTestIdByDom(TID_LOGIN_USE_API_KEY_BUTTON, {
      timeout: 30000,
      timeoutMsg: "空 auth/provider 冷启动后没有展示 API Key 配置入口",
    });
    await clickTestIdByDom(TID_LOGIN_USE_API_KEY_BUTTON);
    await clickTestIdByDom(TID_LOGIN_API_KEY_SKIP_BUTTON, {
      timeout: 15000,
      timeoutMsg: "API Key 登录页没有可用的暂时跳过入口",
    });
    await waitForDefaultWorkspaceReady(30000);
    await waitForSeededHistory();

    const runtimeLogDir = process.env.SPARK_E2E_RUNTIME_LOG_DIR?.trim();
    if (!runtimeLogDir) {
      throw new Error("当前 E2E worker 没有配置 desktop runtime log 目录");
    }

    let desktopLogs = "";
    await browser.waitUntil(
      async () => {
        desktopLogs = await readDesktopRuntimeLogs(runtimeLogDir);
        return desktopLogs.includes(AGENT_METRIC_PROBE_SKIPPED_MARKER);
      },
      {
        timeout: 45000,
        interval: 250,
        timeoutMsg:
          "真实 Agent 注册后跨过资源采样周期，main 日志仍未记录禁用外部 probe 的 skipped 审计",
      },
    );

    // Bug root cause: after the Agent PID was wired into resource sampling, the old implementation would synchronously
    // start PowerShell every 10 seconds in the Electron main process. E2E only accepts explicit skipped; any spawn in the audit fails.
    await browser.pause(500);
    desktopLogs = await readDesktopRuntimeLogs(runtimeLogDir);
    expect(desktopLogs).toContain(AGENT_METRIC_PROBE_SKIPPED_MARKER);
    expect(desktopLogs).not.toContain(AGENT_METRIC_PROBE_SPAWN_MARKER);
    // PRT-024: the runtime log after crossing a sampling cycle contains no powershell. The assertion point is inside the test body,
    // before the App closes - the exit-time process tree cleanup goes through Host's windowsProcessListAsync (on-demand CIM,
    // already on the red-line exemption list), is not part of the telemetry chain, and its closing logs must not be counted.
    expect(desktopLogs.toLowerCase()).not.toContain(POWERSHELL_MARKER);
  });
});

async function waitForSeededHistory(): Promise<void> {
  const itemTestId = testId(TID_TASK_ITEM, PROVIDER_READINESS_HISTORY_SESSION_ID);
  await waitForTestIdByDom(itemTestId, {
    timeout: 30000,
    timeoutMsg: "provider 未就绪时预置历史行没有出现在侧栏",
  });
  const title = await browser.execute((targetTestId) => {
    return document
      .querySelector<HTMLElement>(`[data-testid="${targetTestId}"]`)
      ?.innerText.replace(/\s+/g, " ")
      .trim();
  }, itemTestId);
  expect(title).toContain(PROVIDER_READINESS_HISTORY_TITLE);
}

async function readDesktopRuntimeLogs(runtimeLogDir: string): Promise<string> {
  try {
    const entries = await readdir(runtimeLogDir, { withFileTypes: true });
    const logFiles = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".log"))
      .map((entry) => entry.name)
      .sort();
    const contents = await Promise.all(
      logFiles.map((fileName) => readFile(join(runtimeLogDir, fileName), "utf8")),
    );
    return contents.join("\n");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return "";
    }
    throw error;
  }
}
