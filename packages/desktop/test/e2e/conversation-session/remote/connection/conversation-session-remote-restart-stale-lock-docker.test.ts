import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { TID_DOCKER_CONTAINER_INPUT, TID_REMOTE_KIND_DOCKER } from "@spark/shared/test-ids";
import { readLastConnectRemoteError } from "#e2e/helpers/connect-remote-error-log";
import { clearAppData, clickTestIdByDom } from "#e2e/helpers/desktop-app";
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
  openRemoteProjectSelection,
  waitForSSHDirectoryStep,
} from "#e2e/helpers/ssh-remote-p0";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// Real Docker transport verification (local Docker runner) of the 3.16.2 remote regression R7 (#13): after the container restarts
// server.lock is left over, the PID in the lock is reused by another process of the same user, and the Core PID in the snapshot no longer exists.
// The probe judges it not ready, and Desktop runs serve --daemon; the new Supervisor must judge the leftover lock by process identity as
// stale and take over, must not report "daemon exited before ready (code=1)", and must not touch the process holding the old PID.
const MARKER = "E2E_REMOTE_RESTART_STALE_LOCK_DOCKER";
// Desktop's Docker transport runs as the container's default user, which is root in this image.
const ROOT: RemoteAccount = { user: "root", home: "/root" };
// Far above the PIDs actually allocated in the container, ensuring the Core PID in the snapshot no longer exists.
const DEAD_PID = 4_000_000;
const desktopRoot = process.cwd();
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/remote-restart-stale-lock-docker",
);

describe(`${MARKER}: 容器重启后接管残留锁`, () => {
  const facts: Record<string, unknown> = {};

  after(async () => {
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      resolve(artifactDir, "restart-stale-lock-docker.json"),
      JSON.stringify(facts, null, 2),
    );
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("R7 锁的 PID 被复用时，Docker 连接的 serve --daemon 接管残留锁", async function () {
    this.timeout(15 * 60_000);
    const container = readRemoteDockerContainer(MARKER);
    const appVersion = (
      JSON.parse(readFileSync(resolve(desktopRoot, "../../package.json"), "utf8")) as {
        version: string;
      }
    ).version;
    await prepareV4ConversationE2E({ skipProvider: true });

    await installAndStartRemoteDaemon(container, ROOT, { desktopRoot, appVersion });
    const beforeRestart = await readRemoteDaemonFiles(container, ROOT);
    facts.beforeRestart = beforeRestart;
    expect(beforeRestart.status).toMatchObject({ state: "ready" });

    await restartRemoteContainer(container);
    const holderPid = await spawnPidReuseHolder(container, ROOT);
    await pointStaleDaemonFilesAt(container, ROOT, { lockPid: holderPid, statusPid: DEAD_PID });
    const staleFiles = await readRemoteDaemonFiles(container, ROOT);
    facts.holderPid = holderPid;
    facts.staleFiles = staleFiles;
    expect(staleFiles.lock).toMatchObject({ pid: holderPid });
    expect(await isRemotePidAlive(container, ROOT, DEAD_PID)).toBe(false);

    await openRemoteProjectSelection();
    await clickTestIdByDom(TID_REMOTE_KIND_DOCKER, {
      timeout: 30_000,
      timeoutMsg: `${MARKER}: 无法选择 Docker transport`,
    });
    const input = $(`[data-testid="${TID_DOCKER_CONTAINER_INPUT}"]`);
    await input.waitForDisplayed({ timeout: 30_000 });
    await input.setValue(container);
    await clickLastEnabledSSHDialogButton(MARKER);
    let connectError: unknown;
    try {
      facts.flow = await waitForSSHDirectoryStep(MARKER);
    } catch (error) {
      connectError = error;
      facts.connectError = error instanceof Error ? error.message : String(error);
      facts.rawError = await readLastConnectRemoteError();
    }
    const afterConnect = await readRemoteDaemonFiles(container, ROOT);
    facts.afterConnect = afterConnect;
    facts.holderAliveAfterConnect = await isRemotePidAlive(container, ROOT, holderPid);
    if (connectError) throw connectError;

    expect(facts.flow).toBe("directory");
    expect(afterConnect.lock?.pid).not.toBe(holderPid);
    expect(typeof afterConnect.lock?.processIdentity).toBe("string");
    expect(await isRemotePidAlive(container, ROOT, afterConnect.lock?.pid as number)).toBe(true);
    expect(afterConnect.status).toMatchObject({ state: "ready" });
    expect(facts.holderAliveAfterConnect).toBe(true);
  });
});
