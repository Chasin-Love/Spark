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

// Real SSH verification (local Docker runner) of the 3.16.2 remote timeout ticket: when the remote Core fails to start, the connection error is only
// "Timed out waiting for Server ready" / "exited before ready", the reason the Core itself reported is dropped, and the ticket
// cannot tell why the Core would not start. After the fix the connection error must carry the Core's fatal reason.
// Injection: pre-install the release and stop the daemon, then replace ~/.spark/v2 with a directory dev cannot write, so at Core startup
// materializing the built-in Provider config fails (EACCES) and it exits.
const MARKER = "E2E_SSH_REMOTE_CORE_START_FAILURE";
const DEV: RemoteAccount = { user: "dev", home: "/home/dev" };
const CONFIG_ROOT = `${DEV.home}/.spark/v2`;
const desktopRoot = process.cwd();
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/ssh-remote-core-start-failure",
);

async function runAsRoot(container: string, script: string): Promise<void> {
  await execInRemoteContainer(container, ["sh", "-c", script], { user: "0" });
}

describe(`${MARKER}: 远端 Core 启动失败时连接错误带出原因`, () => {
  const facts: Record<string, unknown> = {};
  let container: string | undefined;

  after(async () => {
    // Restore the owner of the config root, to avoid affecting later cases in the same container.
    if (container) {
      await runAsRoot(container, `chown -R ${DEV.user}:${DEV.user} ${CONFIG_ROOT}`).catch(
        () => undefined,
      );
    }
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      resolve(artifactDir, "ssh-remote-core-start-failure.json"),
      JSON.stringify(facts, null, 2),
    );
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("Core 因配置根不可写退出时，连接失败信息包含 Core 的 EACCES 原因", async function () {
    this.timeout(10 * 60_000);
    const config = readSSHRuntimeConfig(MARKER);
    container = readRemoteDockerContainer(MARKER);
    const appVersion = (
      JSON.parse(readFileSync(resolve(desktopRoot, "../../package.json"), "utf8")) as {
        version: string;
      }
    ).version;
    await prepareV4ConversationE2E({ skipProvider: true });

    await installAndStartRemoteDaemon(container, DEV, { desktopRoot, appVersion });
    await execInRemoteContainer(
      container,
      [
        "env",
        `HOME=${DEV.home}`,
        "sh",
        "-c",
        '"$HOME/.spark/server/bin/zcode" stop --wait --server-root "$HOME/.spark/server" --json',
      ],
      { user: DEV.user },
    );
    await runAsRoot(
      container,
      `rm -rf ${CONFIG_ROOT} && mkdir -p ${CONFIG_ROOT} && chown root:root ${CONFIG_ROOT} && chmod 755 ${CONFIG_ROOT}`,
    );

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
    const rawError = failure?.message ?? null;
    facts.failure = failure;
    facts.remoteFiles = await readRemoteDaemonFiles(container, DEV);

    // The config root is not writable, so the connection must fail; besides the original first sentence the failure message must carry the reason the Core reported.
    expect(connectError).toBeDefined();
    expect(rawError ?? "").toMatch(
      /Timed out waiting for Server ready|ZCode Server daemon exited before ready/,
    );
    expect(rawError ?? "").toContain("last exit: core exited code=1");
    expect(rawError ?? "").toMatch(/EACCES|permission denied/i);
    // The appended reason is for display only: the error category is still judged by the original first sentence, and permission denied must not turn it into "No remote write permission".
    expect(failure?.code).toBe(
      (rawError ?? "").startsWith("Timed out")
        ? "remote-connection-timeout"
        : "remote-connection-unknown",
    );
  });
});
