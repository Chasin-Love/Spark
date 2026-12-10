import { mkdir, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { readLastConnectRemoteError } from "#e2e/helpers/connect-remote-error-log";
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  execInRemoteContainer,
  readRemoteDockerContainer,
} from "#e2e/helpers/remote-docker-target";
import {
  installRemoteServerArchive,
  isRemotePidAlive,
  readRemoteDaemonFiles,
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

// Real SSH verification (local Docker runner --systemd) when two hosts share a home: register another user service in the same container,
// start a Supervisor with independent user + PID namespaces to simulate "another host" - it cannot see local processes, and judges the local live lock
// stale and takes it over (the mechanism of Issue 04). The taken-over side must exit with 0 so the service manager does not restart it; with exit 1 the two sides'
// Restart=on-failure would restart in turn and take over from each other, stopping the Core every round.
const MARKER = "E2E_REMOTE_SHARED_ROOT_PEER_HOST_SSH";
const DEV: RemoteAccount = { user: "dev", home: "/home/dev" };
const SERVER_ROOT = '"$HOME/.spark/server"';
const SERVER_BIN = '"$HOME/.spark/server/bin/forge"';
const PEER_UNIT = "forge-peer-host.service";
// The same ExecStart and Restart=on-failure as the product unit, with one extra namespace layer. The unit is written into ~/.config of the shared home,
// the same location that another host's user manager reads under a real shared home.
const PEER_UNIT_CONTENT = [
  "[Unit]",
  "Description=Forge Server on a peer host sharing this home",
  "[Service]",
  `ExecStart=/usr/bin/unshare --user --map-root-user --pid --fork --kill-child --mount-proc ${DEV.home}/.spark/server/bin/forge serve --supervisor --service-entry --server-root ${DEV.home}/.spark/server`,
  "Restart=on-failure",
  "",
].join("\n");
// The Core heartbeat period is 10 seconds. The taken-over side finds at the next heartbeat that the lock changed owner; the old implementation that exits with 1 would be
// restarted at once and take over in return, with at least one more round back and forth within 30 seconds.
const OBSERVE_MS = 30_000;
const desktopRoot = process.cwd();
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/remote-shared-root-peer-host-ssh",
);

/** Run as dev with the user manager's bus, equivalent to systemctl --user in an SSH session. */
async function devShell(container: string, script: string): Promise<string> {
  return (
    await execInRemoteContainer(
      container,
      ["env", `HOME=${DEV.home}`, "XDG_RUNTIME_DIR=/run/user/1000", "sh", "-c", script],
      { user: DEV.user },
    )
  ).stdout;
}

/** Read by the exact unit name; a wildcard matches only active units, and cannot read an exited inactive unit. */
async function readUnit(container: string, unit: string): Promise<Record<string, string>> {
  const output = await devShell(
    container,
    `systemctl --user show '${unit}' -p Id -p ActiveState -p MainPID -p NRestarts -p Result -p ExecMainStatus -p ExecMainExitTimestampMonotonic`,
  );
  return Object.fromEntries(
    output
      .trim()
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
}

async function readLockOwnerToken(container: string): Promise<unknown> {
  return (await readRemoteDaemonFiles(container, DEV)).lock?.ownerToken;
}

describe(`${MARKER}: 共享 home 的另一台主机接管锁后不互相重启`, () => {
  const facts: Record<string, unknown> = {};
  let container: string | undefined;

  after(async () => {
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      resolve(artifactDir, "shared-root-peer-host-ssh.json"),
      JSON.stringify(facts, null, 2),
    );
    // The Supervisor in the namespace is PID 1 and does not handle SIGTERM; close out directly with SIGKILL, and the container is then deleted by the runner.
    if (container) {
      await devShell(
        container,
        `systemctl --user kill -s KILL ${PEER_UNIT} 2>/dev/null; systemctl --user stop ${PEER_UNIT} 2>/dev/null; true`,
      ).catch(() => undefined);
    }
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("另一台主机接管锁：本机 Supervisor 以 0 退出不被重启，对方保持运行，SSH 连接上线", async function () {
    this.timeout(15 * 60_000);
    const config = readSSHRuntimeConfig(MARKER);
    container = readRemoteDockerContainer(MARKER);
    const appVersion = (
      JSON.parse(readFileSync(resolve(desktopRoot, "../../package.json"), "utf8")) as {
        version: string;
      }
    ).version;
    await prepareV4ConversationE2E({ skipProvider: true });

    // Precondition: an E-SVC target, where the local daemon is held by an OS user service.
    await installRemoteServerArchive(container, DEV, { desktopRoot, appVersion });
    const served = JSON.parse(
      (
        await devShell(
          container,
          `${SERVER_BIN} serve --daemon --server-root ${SERVER_ROOT} --json`,
        )
      )
        .trim()
        .split("\n")
        .at(-1) ?? "{}",
    ) as Record<string, unknown>;
    const before = await readRemoteDaemonFiles(container, DEV);
    const localBefore = await readUnit(container, "com.zhipu.forge.server.*.service");
    const localUnit = localBefore.Id ?? "";
    facts.before = { served, files: before, localUnit: localBefore };
    expect(served).toMatchObject({ state: "ready", serviceRegistered: true });
    expect(localBefore.ActiveState).toBe("active");
    expect(localUnit).toMatch(/^com\.zhipu\.spark\.server\..+\.service$/);
    const localSupervisorPid = Number(localBefore.MainPID);
    const localCorePid = before.status?.pid as number;
    expect(await isRemotePidAlive(container, DEV, localCorePid)).toBe(true);

    // Trigger: another host's user manager starts the service of the same server root, taking over the local live lock.
    await devShell(
      container,
      [
        "set -eu",
        "mkdir -p ~/.config/systemd/user",
        `cat > ~/.config/systemd/user/${PEER_UNIT} <<'EOF'\n${PEER_UNIT_CONTENT}EOF`,
        "systemctl --user daemon-reload",
        `systemctl --user start ${PEER_UNIT}`,
      ].join("\n"),
    );
    const takeoverDeadline = Date.now() + 15_000;
    let peerOwnerToken = await readLockOwnerToken(container);
    while (peerOwnerToken === before.lock?.ownerToken && Date.now() < takeoverDeadline) {
      await new Promise<void>((done) => setTimeout(done, 200));
      peerOwnerToken = await readLockOwnerToken(container);
    }
    facts.takeover = { peerOwnerToken, peerUnit: await readUnit(container, PEER_UNIT) };
    expect(peerOwnerToken).toBeDefined();
    expect(peerOwnerToken).not.toBe(before.lock?.ownerToken);

    await new Promise<void>((done) => setTimeout(done, OBSERVE_MS));
    const observed = {
      localUnit: await readUnit(container, localUnit),
      peerUnit: await readUnit(container, PEER_UNIT),
      lockOwnerToken: await readLockOwnerToken(container),
      localSupervisorAlive: await isRemotePidAlive(container, DEV, localSupervisorPid),
      localCoreAlive: await isRemotePidAlive(container, DEV, localCorePid),
      localStepDownLog: (
        await devShell(
          container,
          `journalctl --user -u '${localUnit}' --no-pager 2>/dev/null | grep 'data-root lock' | tail -n 1 || true`,
        )
      ).trim(),
    };
    facts.observed = observed;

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
    const afterConnect = {
      files: await readRemoteDaemonFiles(container, DEV),
      localUnit: await readUnit(container, localUnit),
      peerUnit: await readUnit(container, PEER_UNIT),
      tokenReadable: (
        await devShell(container, `test -s ${SERVER_ROOT}/run/ingress-token && echo yes || echo no`)
      ).trim(),
    };
    facts.afterConnect = afterConnect;

    // The taken-over local Supervisor stops the Core and exits with 0, and the service manager does not restart it. A non-zero exit timestamp shows what was read is
    // the state left by this exit, and not the default value after the unit is reloaded.
    expect(observed.localSupervisorAlive).toBe(false);
    expect(observed.localCoreAlive).toBe(false);
    expect(observed.localUnit).toMatchObject({
      ActiveState: "inactive",
      Result: "success",
      ExecMainStatus: "0",
      NRestarts: "0",
    });
    expect(Number(observed.localUnit.ExecMainExitTimestampMonotonic)).toBeGreaterThan(0);
    // The taking-over side holds the lock all along, and is not taken over in return.
    expect(observed.peerUnit).toMatchObject({ ActiveState: "active", NRestarts: "0" });
    expect(observed.lockOwnerToken).toBe(peerOwnerToken);
    if (connectError) throw connectError;
    expect(facts.flow).toBe("directory");
    expect(afterConnect.files.lock?.ownerToken).toBe(peerOwnerToken);
    expect(afterConnect.files.status).toMatchObject({ state: "ready" });
    expect(afterConnect.peerUnit).toMatchObject({ ActiveState: "active", NRestarts: "0" });
    expect(afterConnect.tokenReadable).toBe("yes");
  });
});
