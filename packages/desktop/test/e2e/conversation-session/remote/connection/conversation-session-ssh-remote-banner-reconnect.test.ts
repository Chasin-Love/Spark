import { mkdir, writeFile } from "node:fs/promises";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { resolve } from "node:path";
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  connectSSHWorkspaceAndSendFirstTurn,
  prepareSSHLifecycle,
  type SSHLifecycleProvider,
} from "#e2e/helpers/ssh-remote-lifecycle";
import {
  prepareSSHConnectionPage,
  readRemoteTabSnapshot,
  type SSHConnectionConfig,
} from "#e2e/helpers/ssh-remote-p0";
import { waitForV4ConversationState } from "#e2e/helpers/v4-conversation";

const CASE_MARKER = "E2E_SSH_BANNER_RECONNECT";
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/ssh-remote-banner-reconnect",
);
const BANNER = '[data-testid="remote-conversation-banner"]';
const WIZARD = '[data-testid="ssh-dialog"]';

type ProxyMode = "forward" | "reset" | "close";

interface ResettingSSHProxy {
  port: number;
  /**
   * forward: pass through to the real sshd; reset: send RST on existing connections, and send RST on new connections after receiving client data;
   * close: close existing and new connections normally (FIN), disconnecting before the handshake without a system error code.
   */
  setMode(mode: ProxyMode): void;
  close(): Promise<void>;
}

/**
 * Local loopback TCP proxy: Desktop connects to the proxy port, and the proxy connects to the container sshd.
 * The fault injection in the verification report is "cut the proxy and refuse later connections", and the Host sees `read ECONNRESET`;
 * here resetAndDestroy reproduces the same error shape without killing the remote sshd, and the remote task and replay tunnel both stay alive.
 */
async function createResettingSSHProxy(
  config: Pick<SSHConnectionConfig, "host" | "port">,
): Promise<ResettingSSHProxy> {
  let mode: ProxyMode = "forward";
  const sockets = new Set<Socket>();
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  };
  const server: Server = createServer((client) => {
    track(client);
    if (mode === "reset") {
      // Resetting right after accept would race with SSH's first write and produce EPIPE; reproduce the read-side ECONNRESET after receiving the client identification.
      client.once("data", () => client.resetAndDestroy());
      return;
    }
    if (mode === "close") {
      client.end();
      return;
    }
    const upstream = createConnection({ host: config.host, port: config.port });
    track(upstream);
    const closeBoth = () => {
      client.destroy();
      upstream.destroy();
    };
    client.once("error", closeBoth);
    upstream.once("error", closeBoth);
    upstream.once("connect", () => client.pipe(upstream).pipe(client));
    client.once("close", () => upstream.destroy());
    upstream.once("close", () => client.destroy());
  });
  const port = await new Promise<number>((resolvePort, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error(`${CASE_MARKER}: 代理没有拿到端口`));
        return;
      }
      resolvePort(address.port);
    });
  });
  return {
    port,
    setMode(next) {
      mode = next;
      if (next === "reset") for (const socket of sockets) socket.resetAndDestroy();
      if (next === "close") for (const socket of sockets) socket.end();
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

async function waitForBannerFailed(): Promise<{ state: string | null; text: string }> {
  let banner = await readBannerText();
  await browser
    .waitUntil(
      async () => {
        banner = await readBannerText();
        return banner.state === "failed";
      },
      { interval: 1000, timeout: 180_000, timeoutMsg: "banner-failed" },
    )
    .catch((error: unknown) => {
      throw new Error(
        `${CASE_MARKER}: 恢复预算耗尽后横幅没有进入失败态: ${JSON.stringify(banner)}`,
        { cause: error },
      );
    });
  return banner;
}

async function readBannerText(): Promise<{ state: string | null; text: string }> {
  return browser.execute((selector) => {
    const banner = document.querySelector<HTMLElement>(selector);
    return {
      state: banner?.getAttribute("data-connection-state") ?? null,
      text: (banner?.innerText ?? "").replace(/\s+/gu, " ").trim(),
    };
  }, BANNER);
}

async function clickButtonByText(container: string, pattern: RegExp, label: string) {
  await browser.waitUntil(
    () =>
      browser.execute(
        (selector, source, flags) => {
          const regex = new RegExp(source, flags);
          const button = Array.from(
            document.querySelectorAll<HTMLButtonElement>(`${selector} button`),
          ).find((item) => regex.test(item.innerText.trim()) && !item.disabled);
          button?.click();
          return Boolean(button);
        },
        container,
        pattern.source,
        pattern.flags,
      ),
    { timeout: 30_000, timeoutMsg: `${CASE_MARKER}: 没有可点击的 ${label}` },
  );
}

describe(`${CASE_MARKER}: 在线断连耗尽恢复预算后的错误归类与横幅重连`, () => {
  let provider: SSHLifecycleProvider | null = null;
  let proxy: ResettingSSHProxy | null = null;
  let reconnectedTaskId: string | null = null;
  const facts: Record<string, unknown> = {};

  after(async () => {
    await mkdir(artifactDir, { recursive: true });
    await writeFile(resolve(artifactDir, "banner-reconnect.json"), JSON.stringify(facts, null, 2));
    await proxy?.close().catch(() => undefined);
    proxy = null;
    await provider?.tunnel.close().catch(() => undefined);
    provider = null;
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("RDUX-09-banner-wizard 链路被重置后横幅显示无法连接到主机；恢复后横幅重连→向导重试回到原会话", async function () {
    this.timeout(20 * 60_000);
    await prepareSSHConnectionPage(CASE_MARKER);
    const prepared = await prepareSSHLifecycle(CASE_MARKER);
    provider = prepared.provider;
    const [workspaceA] = prepared.config.workspacePaths;
    proxy = await createResettingSSHProxy(prepared.config);
    const config: SSHConnectionConfig = { ...prepared.config, port: proxy.port };

    const task = await connectSSHWorkspaceAndSendFirstTurn({
      caseMarker: CASE_MARKER,
      config,
      label: "A",
      provider,
      workspacePath: workspaceA,
    });
    facts.task = { taskId: task.taskId, identity: task.identity, session: task.remoteSessionId };

    // Fault: the peer resets all SSH connections, the online recovery's three retries at 2/4/8s are also RST, and the budget runs out into the failed end state.
    proxy.setMode("reset");
    const banner = await waitForBannerFailed();
    facts.bannerAfterBudgetExhausted = banner;
    await browser
      .saveScreenshot(resolve(artifactDir, "budget-exhausted.png"))
      .catch(() => undefined);
    // Issue 1: ECONNRESET is a transport failure, and the banner's reason line must be the handling note for "Unable to connect to the host",
    // and must not pass for an install preflight failure ("Device environment does not meet install requirements").
    expect(banner.text).toContain("检查设备地址和端口");
    expect(banner.text).not.toContain("不满足安装要求");
    expect(banner.text).not.toContain("环境检查失败");
    expect((await readRemoteTabSnapshot(task.identity)).remoteSessionId).toBeNull();

    // After the link is restored the user reconnects from the session banner, then clicks "Retry" in the only wizard.
    proxy.setMode("forward");
    await clickButtonByText(BANNER, /^(重新连接|Reconnect)$/iu, "横幅重连按钮");
    await $(WIZARD).waitForDisplayed({
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 失败态重连没有打开向导`,
    });
    await clickButtonByText(WIZARD, /^(重试|Retry)$/iu, "向导重试按钮");

    let restored = await readRemoteTabSnapshot(task.identity);
    await browser.waitUntil(
      async () => {
        restored = await readRemoteTabSnapshot(task.identity);
        return (
          Boolean(restored.remoteSessionId) && restored.remoteSessionId !== task.remoteSessionId
        );
      },
      {
        interval: 1000,
        timeout: 180_000,
        timeoutMsg: `${CASE_MARKER}: 向导重试后远端 workspace 没有换代上线`,
      },
    );
    facts.restoredSession = restored.remoteSessionId;
    await browser.waitUntil(async () => !(await $(WIZARD).isExisting()), {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 向导连接成功后没有关闭`,
    });
    // Issue 2: after reattaching the original session selection must be kept, and the original task must not be overwritten by a blank new task.
    const conversation = await waitForV4ConversationState(
      (snapshot) => snapshot.taskId === task.taskId,
      `${CASE_MARKER}: 向导重连完成后没有回到原会话（进入了空白新任务）`,
      60_000,
    );
    facts.conversationAfterReconnect = conversation;
    await browser.saveScreenshot(resolve(artifactDir, "reconnected.png")).catch(() => undefined);
    expect(await readBannerText()).toMatchObject({ state: null });
    reconnectedTaskId = task.taskId;
  });

  it("RDUX-09-banner-handshake-lost 握手前被正常关闭（无系统错误码）时横幅提示自动恢复已停止，不冒充安装预检失败", async function () {
    this.timeout(10 * 60_000);
    if (!proxy || !reconnectedTaskId) {
      throw new Error(`${CASE_MARKER}: 依赖上一条用例把原会话重连上线`);
    }
    // Fault: the proxy sends FIN on both existing and new connections, ssh2 reports Connection lost before handshake, without ECONNRESET.
    proxy.setMode("close");
    const banner = await waitForBannerFailed();
    facts.bannerAfterHandshakeLost = banner;
    await browser
      .saveScreenshot(resolve(artifactDir, "handshake-lost-exhausted.png"))
      .catch(() => undefined);
    // An unrecognized transport failure is classed as unknown, and after the budget runs out it shows the handling note "Automatic recovery has stopped";
    // it must not fall back to an install preflight failure through the probe stage.
    expect(banner.text).toContain("请查看详细信息并按提示处理后重试");
    expect(banner.text).not.toContain("不满足安装要求");
    expect(banner.text).not.toContain("环境检查失败");
    proxy.setMode("forward");
  });
});
