import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { readLastConnectRemoteError } from "#e2e/helpers/connect-remote-error-log";
import { clearAppData } from "#e2e/helpers/desktop-app";
import { readRemoteDockerContainer } from "#e2e/helpers/remote-docker-target";
import {
  installAndStartRemoteDaemon,
  isRemotePidAlive,
  pointStaleDaemonFilesAt,
  readRemoteDaemonFiles,
  restartRemoteContainer,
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

// Real SSH verification of the 3.16.2 remote regression R7 (#14-#16) (local Docker runner): after the remote environment restarts,
// status.json keeps a stale ready snapshot, and both the PID in the snapshot and in server.lock are reused by other processes of the same user.
// The probe reuses the old port based on the snapshot; after the handshake fails Desktop must fall back to running serve --daemon once;
// the new Supervisor must judge the stale lock as stale by process identity and take it over, the connection succeeds, and the process occupying the old PID is not touched.
const MARKER = "E2E_REMOTE_RESTART_STALE_DAEMON_SSH";
const DEV: RemoteAccount = { user: "dev", home: "/home/dev" };
const desktopRoot = process.cwd();
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/remote-restart-stale-daemon-ssh",
);

describe(`${MARKER}: 远端重启后复用残留 ready 快照`, () => {
  const facts: Record<string, unknown> = {};

  after(async () => {
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      resolve(artifactDir, "restart-stale-daemon-ssh.json"),
      JSON.stringify(facts, null, 2),
    );
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("R7 快照与锁的 PID 被复用时，SSH 连接回退 serve --daemon 并接管残留锁", async function () {
    this.timeout(15 * 60_000);
    const config = readSSHRuntimeConfig(MARKER);
    const container = readRemoteDockerContainer(MARKER);
    const appVersion = (
      JSON.parse(readFileSync(resolve(desktopRoot, "../../package.json"), "utf8")) as {
        version: string;
      }
    ).version;
    await prepareV4ConversationE2E({ skipProvider: true });

    await installAndStartRemoteDaemon(container, DEV, { desktopRoot, appVersion });
    const beforeRestart = await readRemoteDaemonFiles(container, DEV);
    facts.beforeRestart = beforeRestart;
    expect(beforeRestart.status).toMatchObject({ state: "ready" });

    await restartRemoteContainer(container);
    const holderPid = await spawnPidReuseHolder(container, DEV);
    await pointStaleDaemonFilesAt(container, DEV, { lockPid: holderPid, statusPid: holderPid });
    const staleFiles = await readRemoteDaemonFiles(container, DEV);
    facts.holderPid = holderPid;
    facts.staleFiles = staleFiles;
    // Precondition for probe reuse: the snapshot is ready, and the PID in the snapshot is alive.
    expect(staleFiles.status).toMatchObject({ state: "ready", pid: holderPid });
    expect(staleFiles.lock).toMatchObject({ pid: holderPid });

    await openSSHRemoteDialog(MARKER);
    await fillSSHPasswordSettings(config);
    await clickLastEnabledSSHDialogButton(MARKER);
    let connectError: unknown;
    try {
      facts.flow = await waitForSSHDirectoryStep(MARKER);
    } catch (error) {
      connectError = error;
      facts.connectError = error instanceof Error ? error.message : String(error);
      facts.rawError = await readLastConnectRemoteError();
    }
    const afterConnect = await readRemoteDaemonFiles(container, DEV);
    facts.afterConnect = afterConnect;
    facts.holderAliveAfterConnect = await isRemotePidAlive(container, DEV, holderPid);
    if (connectError) throw connectError;

    expect(facts.flow).toBe("directory");
    // The new Supervisor took over the stale lock: the lock is replaced with the new PID and carries the process identity, and Core has a new port.
    expect(afterConnect.lock?.pid).not.toBe(holderPid);
    expect(typeof afterConnect.lock?.processIdentity).toBe("string");
    expect(await isRemotePidAlive(container, DEV, afterConnect.lock?.pid as number)).toBe(true);
    expect(afterConnect.status).toMatchObject({ state: "ready" });
    expect(afterConnect.status?.port).not.toBe(staleFiles.status?.port);
    // The unrelated process occupying the old PID must not be killed by mistake.
    expect(facts.holderAliveAfterConnect).toBe(true);
  });
});
