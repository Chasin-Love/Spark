import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { parseRemoteWorkspaceIdentity } from "@spark/shared";
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  execInRemoteContainer,
  readRemoteDockerContainer,
  writeRemoteContainerFile,
} from "#e2e/helpers/remote-docker-target";
import {
  disconnectRemoteSource,
  reconnectRemoteProject,
} from "#e2e/helpers/remote-project-actions";
import {
  installAndStartRemoteDaemon,
  isRemotePidAlive,
  readRemoteDaemonFiles,
  type RemoteAccount,
} from "#e2e/helpers/remote-restart-stale-daemon";
import {
  connectSSHWorkspace,
  readRemoteTabSnapshot,
  readSSHRuntimeConfig,
} from "#e2e/helpers/ssh-remote-p0";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// Real SSH verification (local Docker runner) of ZCT-2113570821476302848: after the remote Core's event loop is filled by synchronous work,
// it sends no heartbeat, does not answer the handshake, SIGTERM has no effect, the old Supervisor keeps reporting ready, and the device can only be killed manually with kill -9.
// After the fix the Supervisor, on receiving no Core message for 6 consecutive heartbeat periods, SIGKILLs it and restarts as a crash, and Desktop can reconnect.
// The same case first verifies two scenarios that must not be killed by mistake: normal idle beyond the judgment time, and the whole remote being suspended and then resumed.
const MARKER = "E2E_SSH_REMOTE_CORE_UNRESPONSIVE";
const DEV: RemoteAccount = { user: "dev", home: "/home/dev" };
const PROJECT_DIR = "/home/dev/e2e-core-unresponsive-project";
const SPIN_FLAG = "/home/dev/.e2e-core-spin";
const SPIN_PID_FILE = "/home/dev/.e2e-core-spin-pid";
const SEAM_SCRIPT = "/home/dev/.e2e-core-spin.cjs";
// The judgment time is 6 x 10 seconds; idle and suspend must both clearly exceed it, to prove it will not kill by mistake.
const LONGER_THAN_LIVENESS_LIMIT_MS = 75_000;
const desktopRoot = process.cwd();
const execFileAsync = promisify(execFile);
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/ssh-remote-core-unresponsive",
);

// Acts only on server-core.js. When the marker file appears, one Core claims it (unlink is atomic) and enters a synchronous infinite loop:
// as in the incident, the event loop is stuck and the CPU is full, and the JS-level SIGTERM handler never gets its turn. A restarted Core no longer claims it.
const SEAM = `if (/server-core\\.js$/.test(process.argv[1] || "")) {
  const fs = require("node:fs");
  const timer = setInterval(() => {
    try {
      fs.unlinkSync(${JSON.stringify(SPIN_FLAG)});
    } catch {
      return;
    }
    clearInterval(timer);
    fs.writeFileSync(${JSON.stringify(SPIN_PID_FILE)}, String(process.pid));
    for (;;) {}
  }, 200);
  timer.unref();
}
`;

interface CoreStatus {
  state?: string;
  pid?: number | null;
  port?: number | null;
  generation?: number;
  lastExitReason?: string | null;
  crashBudget?: { crashCount?: number };
}

async function readCoreStatus(container: string): Promise<CoreStatus> {
  const { status } = await readRemoteDaemonFiles(container, DEV);
  if (!status) throw new Error(`${MARKER}: 远端没有 status.json`);
  return status as CoreStatus;
}

async function sh(container: string, script: string): Promise<string> {
  return (await execInRemoteContainer(container, ["bash", "-c", script])).stdout.trim();
}

/** Whether the first response line can be read from the Core's HTTP port within 3 seconds; any status code counts as a response. */
async function coreAnswersHttp(container: string, port: number): Promise<boolean> {
  const reply = await sh(
    container,
    `timeout 3 bash -c 'exec 3<>/dev/tcp/127.0.0.1/${port}; printf "GET /api/server-info HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\nConnection: close\\r\\n\\r\\n" >&3; head -c 12 <&3' || true`,
  );
  return reply.startsWith("HTTP/");
}

/** The CPU clock ticks consumed by the process within 2 seconds (utime+stime of /proc/<pid>/stat, in units of 1/CLK_TCK seconds). */
async function sampleCpuTicks(container: string, pid: number): Promise<number> {
  return Number(
    await sh(
      container,
      `a=$(awk '{print $14+$15}' /proc/${pid}/stat); sleep 2; b=$(awk '{print $14+$15}' /proc/${pid}/stat); echo $((b-a))`,
    ),
  );
}

async function readProjectConnectionState(identity: string): Promise<string | null> {
  return browser.execute(
    (workspaceIdentity) =>
      document.querySelector<HTMLElement>(
        `[data-project-workspace-identity=${JSON.stringify(workspaceIdentity)}]`,
      )?.dataset.connectionState ?? null,
    identity,
  );
}

/** "Can reconnect" from the user's view: first disconnect (if still online), then reconnect from the project row, and wait until the remote tab gets a session. */
async function reconnectProjectAsUser(identity: string, sourceServerId: string): Promise<string> {
  let state: string | null = null;
  await browser.waitUntil(
    async () => {
      state = await readProjectConnectionState(identity);
      return state === "online" || state === "offline" || state === "failed";
    },
    { timeout: 120_000, interval: 1_000, timeoutMsg: `${MARKER}: 项目连接状态没有稳定` },
  );
  if (state === "online") {
    await disconnectRemoteSource(sourceServerId, MARKER, { workspaceIdentities: [identity] });
  }
  await reconnectRemoteProject(identity, MARKER);
  const snapshot = await readRemoteTabSnapshot(identity, PROJECT_DIR);
  if (!snapshot.remoteSessionId) throw new Error(`${MARKER}: 重连后远程页签没有会话`);
  return snapshot.remoteSessionId;
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

describe(`${MARKER}: 远端 Core 事件循环卡死后自动恢复`, () => {
  const facts: Record<string, unknown> = {};
  let container = "";
  let identity = "";
  let sourceServerId = "";

  before(async function () {
    this.timeout(10 * 60_000);
    const config = readSSHRuntimeConfig(MARKER);
    container = readRemoteDockerContainer(MARKER);
    const appVersion = (
      JSON.parse(readFileSync(resolve(desktopRoot, "../../package.json"), "utf8")) as {
        version: string;
      }
    ).version;
    await prepareV4ConversationE2E({ skipProvider: true });
    await execInRemoteContainer(container, ["mkdir", "-p", PROJECT_DIR]);
    await execInRemoteContainer(container, ["rm", "-f", SPIN_FLAG, SPIN_PID_FILE]);
    await writeRemoteContainerFile(container, SEAM_SCRIPT, SEAM);
    await installAndStartRemoteDaemon(container, DEV, {
      desktopRoot,
      appVersion,
      nodeOptions: `--require=${SEAM_SCRIPT}`,
    });
    const tab = await connectSSHWorkspace({
      config,
      caseMarker: MARKER,
      workspacePath: PROJECT_DIR,
    });
    identity = tab.workspaceIdentity!;
    sourceServerId = parseRemoteWorkspaceIdentity(identity)?.sourceServerId ?? "";
    if (!sourceServerId) throw new Error(`${MARKER}: 项目身份里没有 sourceServerId`);
    facts.connected = await readCoreStatus(container);
  });

  after(async () => {
    await execFileAsync("docker", ["unpause", container]).catch(() => undefined);
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      resolve(artifactDir, "ssh-remote-core-unresponsive.json"),
      JSON.stringify(facts, null, 2),
    );
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("heartbeat 正常时空闲超过判定时长，Core 不被重启", async function () {
    this.timeout(5 * 60_000);
    const before = await readCoreStatus(container);
    expect(before).toMatchObject({ state: "ready" });
    await sleep(LONGER_THAN_LIVENESS_LIMIT_MS);
    const after = await readCoreStatus(container);
    facts.idle = { before, after };
    expect(after).toMatchObject({
      state: "ready",
      pid: before.pid,
      generation: before.generation,
      port: before.port,
    });
    expect(await coreAnswersHttp(container, after.port as number)).toBe(true);
  });

  it("整个远端被挂起超过判定时长再恢复，Core 不被误杀，Desktop 仍可连接", async function () {
    this.timeout(8 * 60_000);
    const before = await readCoreStatus(container);
    // docker pause freezes all processes in the container (sshd, Supervisor, Core), equivalent to host sleep or a VM pause;
    // the monotonic clock keeps advancing during the freeze, and a liveness check that compares by clock would kill the Core by mistake after recovery.
    await execFileAsync("docker", ["pause", container]);
    await sleep(LONGER_THAN_LIVENESS_LIMIT_MS);
    await execFileAsync("docker", ["unpause", container]);
    await sleep(20_000);
    const after = await readCoreStatus(container);
    facts.paused = { before, after };
    expect(after).toMatchObject({
      state: "ready",
      pid: before.pid,
      generation: before.generation,
    });
    expect(await isRemotePidAlive(container, DEV, before.pid as number)).toBe(true);
    facts.pausedReconnectSessionId = await reconnectProjectAsUser(identity, sourceServerId);
  });

  it("Core 事件循环卡死后被自动换代，Desktop 重新连接成功", async function () {
    this.timeout(10 * 60_000);
    const before = await readCoreStatus(container);
    expect(before).toMatchObject({ state: "ready" });
    const stuckPid = before.pid as number;

    // 1. Reproduce the incident scene: Core enters a synchronous infinite loop.
    await execInRemoteContainer(container, ["touch", SPIN_FLAG]);
    await browser.waitUntil(
      async () =>
        (await sh(container, `cat ${SPIN_PID_FILE} 2>/dev/null || true`)) === String(stuckPid),
      { timeout: 15_000, interval: 200, timeoutMsg: `${MARKER}: 当前 Core 没有进入死循环` },
    );
    const stuckAt = Date.now();
    const cpuTicks = await sampleCpuTicks(container, stuckPid);
    const httpWhileStuck = await coreAnswersHttp(container, before.port as number);
    // SIGTERM is taken over by Core's JS handler, and does not run when the event loop is stuck.
    await execInRemoteContainer(container, ["kill", "-TERM", String(stuckPid)]);
    await sleep(3_000);
    const aliveAfterSigterm = await isRemotePidAlive(container, DEV, stuckPid);
    const statusWhileStuck = await readCoreStatus(container);
    facts.stuck = { stuckPid, cpuTicks, httpWhileStuck, aliveAfterSigterm, statusWhileStuck };
    expect(cpuTicks).toBeGreaterThanOrEqual(100);
    expect(httpWhileStuck).toBe(false);
    expect(aliveAfterSigterm).toBe(true);
    expect(statusWhileStuck).toMatchObject({ state: "ready", pid: stuckPid });

    // 2. The fix point: the Supervisor judges it unresponsive, SIGKILLs the stuck Core and starts a new generation.
    let recovered: CoreStatus | undefined;
    await browser
      .waitUntil(
        async () => {
          const status = await readCoreStatus(container);
          if (
            status.state === "ready" &&
            typeof status.pid === "number" &&
            status.pid !== stuckPid &&
            (status.generation ?? 0) > (before.generation ?? 0)
          ) {
            recovered = status;
            return true;
          }
          return false;
        },
        { timeout: 120_000, interval: 1_000 },
      )
      .catch(() => undefined);
    facts.recovered = recovered ?? (await readCoreStatus(container));
    facts.recoveredAfterMs = Date.now() - stuckAt;
    if (!recovered) {
      throw new Error(
        `${MARKER}: 卡死的 Core 120 秒内没有被 Supervisor 换代；status=${JSON.stringify(facts.recovered)}`,
      );
    }
    expect(recovered.lastExitReason).toContain("core unresponsive");
    expect(recovered.crashBudget?.crashCount).toBe(1);
    expect(await isRemotePidAlive(container, DEV, stuckPid)).toBe(false);
    expect(await coreAnswersHttp(container, recovered.port as number)).toBe(true);

    // 3. Desktop side: record whether it has recovered automatically, then reconnect by user action, which must succeed.
    facts.projectStateAfterRecovery = await readProjectConnectionState(identity);
    facts.reconnectSessionId = await reconnectProjectAsUser(identity, sourceServerId);
    const final = await readCoreStatus(container);
    facts.final = final;
    expect(final).toMatchObject({ state: "ready", pid: recovered.pid });
    await browser.saveScreenshot(resolve(artifactDir, "reconnected.png"));
  });
});
