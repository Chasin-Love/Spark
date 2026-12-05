import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { readConnectRemoteFailures } from "#e2e/helpers/connect-remote-error-log";
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  execInRemoteContainer,
  readRemoteDockerContainer,
} from "#e2e/helpers/remote-docker-target";
import {
  installAndStartRemoteDaemon,
  isRemotePidAlive,
  isRemoteSystemdTarget,
  killRemoteDaemon,
  pointStaleDaemonFilesAt,
  readRemoteDaemonFiles,
  readRemoteProcessIdentity,
  spawnPidReuseHolder,
  type RemoteAccount,
} from "#e2e/helpers/remote-restart-stale-daemon";
import {
  clickLastEnabledSSHDialogButton,
  fillSSHPasswordSettings,
  openSSHRemoteDialog,
  readSSHRuntimeConfig,
  waitForSSHDirectoryStep,
} from "#e2e/helpers/ssh-remote-p0";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// Real SSH verification of R3-ISSUE-035 (ZCT-2117253090228297728 etc.) (local Docker runner): when the Supervisor fails before writing the first
// state, the connection error used to be only "Timed out waiting for Server ready" / "exited before ready (code=1)",
// the cause stayed in the remote journal or was dropped by stdio:ignore, and the ticket could not be traced. After the fix the error must carry the Supervisor's failure summary;
// the OS service launch mode (run-local-docker.mjs --systemd) must also carry the unit state.
// Injection method: end the original daemon, point the stale lock at a process that is alive, same user, same identity but does not answer control, with the snapshot pointing to a dead PID,
// so the new Supervisor reports "Another Spark Server instance is already running" when taking the lock. Do not end that process.
const MARKER = "E2E_SSH_REMOTE_SUPERVISOR_LOCK_FAILURE";
const DEV: RemoteAccount = { user: "dev", home: "/home/dev" };
// Far higher than the PIDs actually allocated in the container, ensuring the Core PID in the snapshot no longer exists, so the probe runs serve --daemon directly.
const DEAD_PID = 4_000_000;
const desktopRoot = process.cwd();
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/ssh-remote-supervisor-lock-failure",
);

describe(`${MARKER}: Supervisor 写状态前失败时连接错误带出原因`, () => {
  const facts: Record<string, unknown> = {};
  let container: string | undefined;
  let holderPid: number | undefined;

  after(async () => {
    // End the lock-holding process, so the stale lock becomes stale with it, and later cases in the same container can start the daemon normally.
    if (container && holderPid) {
      await execInRemoteContainer(container, ["kill", "-9", String(holderPid)], {
        user: "0",
      }).catch(() => undefined);
    }
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      resolve(artifactDir, "ssh-remote-supervisor-lock-failure.json"),
      JSON.stringify(facts, null, 2),
    );
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("残留锁被不应答 control 的存活进程持有时，连接失败信息包含 Supervisor 的取锁失败原因", async function () {
    this.timeout(10 * 60_000);
    const config = readSSHRuntimeConfig(MARKER);
    container = readRemoteDockerContainer(MARKER);
    const serviceMode = await isRemoteSystemdTarget(container);
    facts.serviceMode = serviceMode;
    const appVersion = (
      JSON.parse(readFileSync(resolve(desktopRoot, "../../package.json"), "utf8")) as {
        version: string;
      }
    ).version;
    await prepareV4ConversationE2E({ skipProvider: true });

    await installAndStartRemoteDaemon(container, DEV, { desktopRoot, appVersion });
    await killRemoteDaemon(container, DEV);
    holderPid = await spawnPidReuseHolder(container, DEV);
    const holderIdentity = await readRemoteProcessIdentity(container, DEV, holderPid);
    await pointStaleDaemonFilesAt(container, DEV, {
      lockPid: holderPid,
      lockIdentity: holderIdentity,
      statusPid: DEAD_PID,
    });
    facts.holderPid = holderPid;
    facts.staleFiles = await readRemoteDaemonFiles(container, DEV);

    await openSSHRemoteDialog(MARKER);
    await fillSSHPasswordSettings(config);
    await clickLastEnabledSSHDialogButton(MARKER);
    let connectError: unknown;
    try {
      facts.flow = await waitForSSHDirectoryStep(MARKER);
    } catch (error) {
      connectError = error;
      facts.connectError = error instanceof Error ? error.message : String(error);
    }
    const failure = (await readConnectRemoteFailures()).at(-1);
    const rawError = failure?.message ?? "";
    facts.failure = failure;
    facts.remoteFiles = await readRemoteDaemonFiles(container, DEV);
    facts.holderAliveAfterConnect = await isRemotePidAlive(container, DEV, holderPid);

    // The lock is held by a live process with a matching identity, so the connection must fail; the original first sentence is kept, and the parentheses carry the Supervisor's lock-failure summary.
    expect(connectError).toBeDefined();
    expect(rawError).toContain("supervisor: Another ZCode Server instance is already running");
    if (serviceMode) {
      // OS service: every new Supervisor exits when taking the lock, systemd restarts per Restart=on-failure until it gives up, and the CLI waits out the full budget.
      expect(rawError).toMatch(/^Timed out waiting for Server ready \(/);
      expect(rawError).toMatch(/service: ActiveState=\S+ SubState=\S+ Result=\S+/);
      expect(failure?.code).toBe("remote-connection-timeout");
    } else {
      // detached fallback: the Supervisor forked by the CLI exits early, and the original "; check …status.json" is replaced by the failure summary.
      expect(rawError).toMatch(
        /^ZCode Server daemon exited before ready \(code=1 signal=none\) \(/,
      );
      expect(rawError).not.toContain("service:");
      expect(failure?.code).toBe("remote-connection-unknown");
    }
    // The details are for display only: do not end the lock-holding process, and do not rewrite the lock it holds.
    expect(facts.holderAliveAfterConnect).toBe(true);
    expect((facts.remoteFiles as { lock?: { pid?: number } }).lock?.pid).toBe(holderPid);
  });
});
