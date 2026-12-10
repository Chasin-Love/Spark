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
  driveRemoteCrashLoop,
  installAndStartRemoteDaemon,
  isRemoteSystemdTarget,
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

// Real SSH verification (local Docker runner) of R3-ISSUE-031 / R3-ISSUE-035: Core is ended repeatedly after ready, and the Supervisor exhausts
// the crash budget and enters crash-loop-stopped, still holding the lock and control. serve --daemon does not reuse it, and the new Supervisor fails to take the lock;
// the state snapshot predates this launch, and the past error had only the original first sentence. After the fix the error must carry the existing Supervisor state reported by control.
// Whether automatic recovery should stop and how the UI maps it still await a product decision under R3-ISSUE-031; this case asserts only the failure message.
const MARKER = "E2E_SSH_REMOTE_CRASH_LOOP_DETAIL";
const DEV: RemoteAccount = { user: "dev", home: "/home/dev" };
const desktopRoot = process.cwd();
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/ssh-remote-crash-loop-detail",
);

describe(`${MARKER}: crash-loop-stopped 时连接错误带出现有 Supervisor 状态`, () => {
  const facts: Record<string, unknown> = {};
  let container: string | undefined;

  after(async () => {
    // Stop the crash-loop-stopped Supervisor and release the lock, so later cases in the same container can start the daemon normally.
    if (container) {
      await execInRemoteContainer(
        container,
        [
          "env",
          `HOME=${DEV.home}`,
          "sh",
          "-c",
          '"$HOME/.spark/server/bin/forge" stop --wait --server-root "$HOME/.spark/server" --json',
        ],
        { user: DEV.user },
      ).catch(() => undefined);
    }
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      resolve(artifactDir, "ssh-remote-crash-loop-detail.json"),
      JSON.stringify(facts, null, 2),
    );
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("现有 Supervisor 处于 crash-loop-stopped 时，连接失败信息包含它的状态", async function () {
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
    const crashLoop = await driveRemoteCrashLoop(container, DEV);
    facts.crashLoopStatus = crashLoop;
    expect(crashLoop).toMatchObject({ state: "crash-loop-stopped", pid: null });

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

    expect(connectError).toBeDefined();
    expect(rawError).toContain(
      "running supervisor: state=crash-loop-stopped, last exit: core exited",
    );
    // The new Supervisor is kept outside the lock by the crash-loop-stopped instance, and the lock-failure summary is carried out together.
    expect(rawError).toContain("supervisor: Another Forge Server instance is already running");
    if (serviceMode) {
      expect(rawError).toMatch(/^Timed out waiting for Server ready \(/);
      expect(failure?.code).toBe("remote-connection-timeout");
    } else {
      expect(rawError).toMatch(
        /^Forge Server daemon exited before ready \(code=1 signal=none\) \(/,
      );
      expect(failure?.code).toBe("remote-connection-unknown");
    }
    // Only diagnostic detail is added: the crash-loop-stopped instance stays as it was, and is not stopped or replaced by the connection flow.
    expect((facts.remoteFiles as { status?: { state?: string } }).status?.state).toBe(
      "crash-loop-stopped",
    );
  });
});
