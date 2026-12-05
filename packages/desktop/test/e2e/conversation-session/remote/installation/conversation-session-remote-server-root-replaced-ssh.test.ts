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

// Real SSH verification of A4 (ZCT-2112854001415753728) (local Docker runner --systemd): while the daemon runs as an OS user service,
// ~/.spark/server is deleted and reinstalled. The old Supervisor's lock, control socket and ingress-token disappear with the old directory;
// It must not write ready and the old port into the new root again. The connection must start a new Supervisor and read the token, and must not report `cat: …ingress-token`.
const MARKER = "E2E_REMOTE_SERVER_ROOT_REPLACED_SSH";
const DEV: RemoteAccount = { user: "dev", home: "/home/dev" };
const SERVER_ROOT = '"$HOME/.spark/server"';
const SERVER_BIN = '"$HOME/.spark/server/bin/zcode"';
// The Core heartbeat period is 10 seconds; wait 1.5 periods, by which time the old implementation had already written the old snapshot into the new root.
const AFTER_HEARTBEAT_MS = 15_000;
const desktopRoot = process.cwd();
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/remote-server-root-replaced-ssh",
);

/** Runs as the dev user with the user manager's bus, equivalent to systemctl --user in an SSH session. */
async function devShell(container: string, script: string): Promise<string> {
  return (
    await execInRemoteContainer(
      container,
      ["env", `HOME=${DEV.home}`, "XDG_RUNTIME_DIR=/run/user/1000", "sh", "-c", script],
      { user: DEV.user },
    )
  ).stdout;
}

/** Unit state of the current server root; the unit name is the same as at registration (hashed by root path, unchanged after reinstall). */
async function readUnit(container: string): Promise<Record<string, string>> {
  const output = await devShell(
    container,
    "systemctl --user show 'com.zhipu.zcode.server.*.service' -p Id -p ActiveState -p MainPID -p NRestarts",
  );
  return Object.fromEntries(
    output
      .trim()
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
}

async function readRunEntries(container: string): Promise<string[]> {
  return (await devShell(container, `ls -A ${SERVER_ROOT}/run 2>/dev/null || true`))
    .trim()
    .split("\n")
    .filter(Boolean)
    .sort();
}

describe(`${MARKER}: server root 被删除并重装后重连`, () => {
  const facts: Record<string, unknown> = {};

  after(async () => {
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      resolve(artifactDir, "server-root-replaced-ssh.json"),
      JSON.stringify(facts, null, 2),
    );
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("A4 OS 服务运行中删除并重装 server root：旧 Supervisor 退出，连接拉起新实例并上线", async function () {
    this.timeout(15 * 60_000);
    const config = readSSHRuntimeConfig(MARKER);
    const container = readRemoteDockerContainer(MARKER);
    const appVersion = (
      JSON.parse(readFileSync(resolve(desktopRoot, "../../package.json"), "utf8")) as {
        version: string;
      }
    ).version;
    await prepareV4ConversationE2E({ skipProvider: true });

    // Precondition: an E-SVC target where the daemon is held by the OS user service, otherwise the scenario degrades to detached.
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
    const unitBefore = await readUnit(container);
    facts.before = { served, files: before, unit: unitBefore };
    expect(served).toMatchObject({ state: "ready", serviceRegistered: true });
    expect(unitBefore.ActiveState).toBe("active");
    const oldSupervisorPid = Number(unitBefore.MainPID);
    const oldCorePid = before.status?.pid as number;
    expect(oldSupervisorPid).toBeGreaterThan(0);
    expect(await isRemotePidAlive(container, DEV, oldCorePid)).toBe(true);

    // Trigger: delete the server root while the daemon is running, then reinstall from the same archive (the reinstall creates an empty run/), without starting the daemon.
    await devShell(container, `rm -rf ${SERVER_ROOT}`);
    await installRemoteServerArchive(container, DEV, { desktopRoot, appVersion });
    await new Promise<void>((done) => setTimeout(done, AFTER_HEARTBEAT_MS));
    const replaced = {
      runEntries: await readRunEntries(container),
      files: await readRemoteDaemonFiles(container, DEV),
      unit: await readUnit(container),
      oldSupervisorAlive: await isRemotePidAlive(container, DEV, oldSupervisorPid),
      oldCoreAlive: await isRemotePidAlive(container, DEV, oldCorePid),
    };
    facts.replaced = replaced;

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
      runEntries: await readRunEntries(container),
      files: await readRemoteDaemonFiles(container, DEV),
      unit: await readUnit(container),
      tokenReadable: (
        await devShell(container, `test -s ${SERVER_ROOT}/run/ingress-token && echo yes || echo no`)
      ).trim(),
    };
    facts.afterConnect = afterConnect;
    if (connectError) throw connectError;

    expect(facts.flow).toBe("directory");
    // The old Supervisor and old Core that lost the server root have exited, and did not write the old snapshot into the new root.
    expect(replaced.oldSupervisorAlive).toBe(false);
    expect(replaced.oldCoreAlive).toBe(false);
    expect(replaced.files.status?.pid ?? null).not.toBe(oldCorePid);
    // The connection starts a new OS service instance: the lock, token and snapshot belong to the same new daemon.
    expect(afterConnect.unit.ActiveState).toBe("active");
    expect(Number(afterConnect.unit.MainPID)).not.toBe(oldSupervisorPid);
    expect(afterConnect.files.lock?.pid).toBe(Number(afterConnect.unit.MainPID));
    expect(afterConnect.files.status).toMatchObject({ state: "ready", serviceRegistered: true });
    expect(afterConnect.files.status?.pid).not.toBe(oldCorePid);
    expect(await isRemotePidAlive(container, DEV, afterConnect.files.status?.pid as number)).toBe(
      true,
    );
    expect(afterConnect.tokenReadable).toBe("yes");
  });
});
