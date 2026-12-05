// R3A-TRN-02: connecting to a Docker container while the local Docker daemon is unavailable (the socket does not exist, the socket has no permission).
// The connection screen reports "Connection failed", and the details keep the docker CLI reason; it does not report a container environment check failure or no container write permission.
// After the daemon recovers the same container enters the install confirmation normally, showing the success path is unaffected.
//
// Change only the docker context under the app HOME: WDIO and the app share the isolated E2E HOME, without affecting other docker calls on the machine.
import { execFile } from "node:child_process";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { resolve } from "node:path";
import { promisify } from "node:util";
import {
  TID_DOCKER_CONTAINER_INPUT,
  TID_REMOTE_KIND_DOCKER,
  TID_SSH_DIALOG,
} from "@spark/shared/test-ids";
import { clearAppData, clickTestIdByDom, getE2EAppDataPaths } from "#e2e/helpers/desktop-app";
import { readRemoteDockerContainer } from "#e2e/helpers/remote-docker-target";
import {
  clickLastEnabledSSHDialogButton,
  openRemoteConnectionSelection,
  waitForSSHError,
} from "#e2e/helpers/ssh-remote-p0";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

const MARKER = "E2E_R3_DOCKER_DAEMON_UNAVAILABLE";
const CONTEXT_NAME = `zcode-e2e-daemon-down-${process.pid}`;
const MISSING_SOCKET = `/tmp/zcode-e2e-docker-missing-${process.pid}.sock`;
const DENIED_SOCKET = `/tmp/zcode-e2e-docker-denied-${process.pid}.sock`;
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/r3-docker-daemon-unavailable",
);
const run = promisify(execFile);

interface DaemonCase {
  name: string;
  socket: string;
  /** The docker CLI reason fragment that must be kept in the details. */
  details: readonly string[];
}

const CASES: DaemonCase[] = [
  {
    name: "socket-missing",
    socket: MISSING_SOCKET,
    details: [
      "check if the path is correct and if the daemon is running",
      // The system diagnostic after the second bare socket path must also be kept, and one must not assert only the note after the first URL.
      "dial unix [redacted-path]: connect: no such file or directory",
    ],
  },
  {
    name: "socket-denied",
    socket: DENIED_SOCKET,
    details: ["permission denied while trying to connect to the docker API at [redacted-url]"],
  },
];

/** The docker context is written under .docker in the app HOME; the docker CLI the app spawns and this code read the same config. */
function dockerInAppHome(args: string[]) {
  return run("docker", args, { env: { ...process.env, HOME: getE2EAppDataPaths().homeDir } });
}

async function pointAppDockerAt(socket: string | null): Promise<void> {
  if (socket === null) {
    await dockerInAppHome(["context", "use", "default"]);
    await dockerInAppHome(["context", "rm", "--force", CONTEXT_NAME]).catch(() => undefined);
    return;
  }
  await dockerInAppHome(["context", "rm", "--force", CONTEXT_NAME]).catch(() => undefined);
  await dockerInAppHome(["context", "create", CONTEXT_NAME, "--docker", `host=unix://${socket}`]);
  await dockerInAppHome(["context", "use", CONTEXT_NAME]);
}

/** A socket with a listener that the current user has no permission to connect to: connect gets EACCES, the same as a user outside the docker group. */
async function startDeniedSocket(): Promise<Server> {
  await rm(DENIED_SOCKET, { force: true });
  const server = createServer();
  await new Promise<void>((done) => server.listen(DENIED_SOCKET, done));
  await chmod(DENIED_SOCKET, 0o000);
  return server;
}

async function connectDockerContainer(container: string): Promise<void> {
  await openRemoteConnectionSelection();
  await clickTestIdByDom(TID_REMOTE_KIND_DOCKER, {
    timeout: 30_000,
    timeoutMsg: `${MARKER}: 无法选择 Docker transport`,
  });
  const input = $(`[data-testid="${TID_DOCKER_CONTAINER_INPUT}"]`);
  await input.waitForDisplayed({ timeout: 30_000 });
  await input.setValue(container);
  await clickLastEnabledSSHDialogButton(MARKER);
}

async function closeConnectionDialog(): Promise<void> {
  await browser.keys("Escape");
  await $(`[data-testid="${TID_SSH_DIALOG}"]`).waitForExist({ reverse: true, timeout: 15_000 });
}

describe(`${MARKER}: 本机 Docker daemon 不可用`, () => {
  let deniedSocket: Server | undefined;
  const facts: Record<string, unknown> = {};
  after(async () => {
    await pointAppDockerAt(null).catch(() => undefined);
    await new Promise<void>((done) => (deniedSocket ? deniedSocket.close(() => done()) : done()));
    await rm(DENIED_SOCKET, { force: true });
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      resolve(artifactDir, "daemon-unavailable.json"),
      JSON.stringify(facts, null, 2),
    );
    await clearAppData();
  });

  it("R3A-TRN-02 daemon 不可用时显示 docker CLI 原因且不误分类，恢复后正常进入安装确认", async function () {
    this.timeout(10 * 60_000);
    // These environment variables override the docker context, and the case could not make only the app see an unavailable daemon.
    for (const name of ["DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG"]) {
      if (process.env[name]) throw new Error(`${MARKER}: 需要在未设置 ${name} 的环境运行`);
    }
    const container = readRemoteDockerContainer(MARKER);
    await prepareV4ConversationE2E({ skipProvider: true });
    deniedSocket = await startDeniedSocket();

    for (const item of CASES) {
      await pointAppDockerAt(item.socket);
      await connectDockerContainer(container);
      const errorText = await waitForSSHError(`${MARKER} ${item.name}`);
      const details = await browser.execute(
        () => document.querySelector('[data-testid="ssh-error"] details pre')?.textContent ?? "",
      );
      facts[item.name] = { errorText, details };
      const detailsPanel = $('[data-testid="ssh-error"] details');
      if ((await detailsPanel.getAttribute("open")) === null) {
        await detailsPanel.$("summary").click();
      }
      await mkdir(artifactDir, { recursive: true });
      await browser.saveScreenshot(resolve(artifactDir, `${item.name}.png`));
      // Before the fix: a missing socket reported "Container environment check failed", no permission reported "No container write permission", and the reason was truncated to uni[redacted-path].
      expect(errorText).toContain("连接失败");
      expect(errorText).not.toContain("容器环境检查失败");
      expect(errorText).not.toContain("没有容器写入权限");
      expect(details).toContain("当前系统未检测到可用的 Docker 环境");
      for (const detail of item.details) expect(details).toContain(detail);
      expect(details).not.toMatch(/\buni\[redacted-path\]/u);
      await closeConnectionDialog();
    }

    await pointAppDockerAt(null);
    await connectDockerContainer(container);
    await browser.waitUntil(
      () =>
        browser.execute((dialogTestId) => {
          const dialog = document.querySelector(`[data-testid="${dialogTestId}"]`);
          return Array.from(dialog?.querySelectorAll("button") ?? []).some((button) =>
            /安装并继续|Install and continue/u.test(button.textContent ?? ""),
          );
        }, TID_SSH_DIALOG),
      {
        timeout: 120_000,
        interval: 500,
        timeoutMsg: `${MARKER}: daemon 恢复后没有进入安装确认`,
      },
    );
    facts.recoveredToInstallConfirmation = true;
    await browser.saveScreenshot(resolve(artifactDir, "daemon-recovered.png"));
    await closeConnectionDialog();
  });
});
