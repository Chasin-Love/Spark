import { writeFile } from "node:fs/promises";
import { BufferReader, BufferWriter, deserialize, serialize, VSBuffer } from "@spark/rpc";
import { basename, join } from "node:path";
import {
  parseWebRemoteControlAppPayload,
  ServiceChannels,
  type WebRemoteControlWorkspaceBridgeReadyPayload,
} from "@spark/shared";
import {
  callHandoffHost,
  installHandoffRpcProbe,
  restoreHandoffProbes,
} from "#e2e/helpers/remote-project-handoff-probe";
import {
  connectSSHWorkspace,
  createSSHReplayTunnel,
  readSSHRuntimeConfig,
  type ReplayTunnel,
} from "#e2e/helpers/ssh-remote-p0";
import {
  execInRemoteContainer,
  readRemoteDockerContainer,
} from "#e2e/helpers/remote-docker-target";
import { chromium, type Browser, type Page } from "playwright-core";
import {
  TID_TERMINAL,
  TID_TERMINAL_TOGGLE,
  TID_SIDE_PANE_TOGGLE,
  TID_TASK_ITEM,
  testId,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  DEFAULT_WORKSPACE,
  waitForWorkspaceApp,
  switchToWorkspaceRendererWindow,
} from "#e2e/helpers/desktop-app";
import { openMobilePairingPage } from "#e2e/helpers/mobile-pairing";
import { obtainUnreadPairingUrl } from "#e2e/helpers/web-remote-unread";
import { WEB_REMOTE_CONTROL_FIXTURE_CREDENTIALS } from "#e2e/helpers/web-remote-control-session-events-fixture";
import {
  buildTerminalProbeCommand,
  findTerminalScrollbackMarker,
} from "#e2e/helpers/web-remote-terminal-probe";
import {
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  getV4ConversationState,
  selectV4TaskById,
} from "#e2e/helpers/v4-conversation";

// Shares the original operations and assertions; each spec holds its own test state, and the local entry requests no SSH environment.
export function createMobileTerminalScenario(remote: boolean) {
  const CASE = "E2E_MRO04";
  const mobileShell = ".terminal-xterm-shell:visible";
  const mobileRows = `${mobileShell} .xterm-rows`;

  async function desktopText(sidePane = false) {
    return browser.execute(
      (root) => {
        const rows = [...document.querySelectorAll<HTMLElement>(`${root} .xterm-rows`)];
        return rows
          .filter((row) => row.checkVisibility())
          .map((row) => row.textContent)
          .join("\n");
      },
      sidePane ? "[data-side-pane-content-slot]" : `[data-testid="${TID_TERMINAL}"]`,
    );
  }

  async function runDesktopCommand(label: string, sidePane = false) {
    await browser.execute(
      (root) => {
        const areas = [
          ...document.querySelectorAll<HTMLTextAreaElement>(`${root} .xterm-helper-textarea`),
        ];
        areas.find((area) => area.closest(".xterm")?.checkVisibility())?.focus();
      },
      sidePane ? "[data-side-pane-content-slot]" : `[data-testid="${TID_TERMINAL}"]`,
    );
    await browser.keys(buildTerminalProbeCommand(label, "local").split(""));
    await browser.waitUntil(async () => (await desktopText(sidePane)).includes(`MRO04_${label}`));
    await browser.keys("Enter");
    await browser.waitUntil(
      async () => (await desktopText(sidePane)).includes(`E2E_MRO04_${label}`),
      {
        timeout: 15_000,
        timeoutMsg: `${CASE}: desktop PTY did not execute ${label}`,
      },
    );
  }

  async function runMobileCommand(
    page: Page,
    label: string,
    workspace = DEFAULT_WORKSPACE,
    waitForPrompt = true,
    softKeyboard = false,
  ) {
    const rows = page.locator(mobileRows).last();
    if (waitForPrompt)
      await page.waitForFunction(
        () => {
          const text = [
            ...document.querySelectorAll<HTMLElement>(".terminal-xterm-shell .xterm-rows"),
          ]
            .filter((row) => row.checkVisibility())
            .map((row) => row.textContent ?? "")
            .join("\n");
          if (text.includes("[Terminal failed to start]")) throw new Error(text);
          return /[$#>%]\s*$/u.test(text);
        },
        undefined,
        { timeout: 30_000 },
      );
    const input = page.locator(".terminal-xterm-shell:visible .xterm-helper-textarea").last();
    await input.focus();
    const command = buildTerminalProbeCommand(label, remote ? "linux-ssh" : "local");
    if (softKeyboard) {
      await input.evaluate(async (element, text) => {
        const textarea = element as HTMLTextAreaElement;
        for (const char of text) {
          textarea.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Unidentified",
              keyCode: 229,
              bubbles: true,
              composed: true,
            }),
          );
          // Reproduces the soft keyboard submitting across event turns: the old xterm had already read the old value before the text entered the textarea.
          await new Promise((resolve) => setTimeout(resolve, 10));
          textarea.dispatchEvent(
            new InputEvent("beforeinput", {
              inputType: "insertText",
              data: char,
              bubbles: true,
              composed: true,
            }),
          );
          textarea.value += char;
          textarea.dispatchEvent(
            new InputEvent("input", {
              inputType: "insertText",
              data: char,
              bubbles: true,
              composed: true,
            }),
          );
          textarea.dispatchEvent(
            new KeyboardEvent("keyup", {
              key: char,
              bubbles: true,
              composed: true,
            }),
          );
        }
      }, command);
    } else {
      await input.pressSequentially(command);
    }
    await page.waitForFunction(
      (label) => document.body.textContent?.includes(`MRO04_${label}`),
      label,
    );
    if (softKeyboard) {
      await input.evaluate((element) => {
        // A soft keyboard may send only 229 + newline input; a plain Enter would produce a keypress and mask this path's loss.
        element.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Unidentified",
            keyCode: 229,
            bubbles: true,
            composed: true,
          }),
        );
        document.execCommand("insertLineBreak");
        element.dispatchEvent(
          new KeyboardEvent("keyup", {
            key: "Unidentified",
            keyCode: 229,
            bubbles: true,
            composed: true,
          }),
        );
      });
    } else {
      await input.press("Enter");
    }
    let output = "";
    await browser.waitUntil(
      async () => {
        output = (await rows.textContent()) ?? "";
        // The marker and cwd may paint in separate batches; the full snapshot is required, and the first line arriving must not count as output complete.
        return output.includes(`E2E_MRO04_${label}`) && output.includes(workspace);
      },
      {
        timeout: 15_000,
        timeoutMsg: `${CASE}: mobile PTY did not execute ${label}`,
      },
    );
    return output;
  }

  async function openMobileTerminal(page: Page) {
    const overlay = page.locator('[data-mobile-side-pane-overlay="true"]');
    if ((await overlay.getAttribute("aria-hidden")) !== "false") {
      await page.getByTestId(TID_SIDE_PANE_TOGGLE).tap();
    }
    await page.locator('[data-mobile-side-pane-overlay="true"][aria-hidden="false"]').waitFor();
    await page
      .locator(
        '[data-side-pane-open-tab-item="terminal"]:visible, [data-side-pane-add-tab-trigger]:visible',
      )
      .first()
      .waitFor();
    const launcher = page.locator('[data-side-pane-open-tab-item="terminal"]:visible');
    if (!(await launcher.count()))
      await page.locator("[data-side-pane-add-tab-trigger]:visible").tap();
    await launcher.last().tap();
    await page.locator(mobileRows).last().waitFor();
  }

  let webBrowser: Browser | undefined;

  let mobilePage: Page | undefined;

  let tunnel: ReplayTunnel | undefined;

  const evidence: Record<string, unknown> = {};

  const artifacts = process.env.SPARK_E2E_ARTIFACT_DIR;
  const cleanup = async () => {
    if (artifacts) {
      await mobilePage
        ?.screenshot({ path: join(artifacts, "MRO04-mobile.png") })
        .catch(() => undefined);
      await writeFile(join(artifacts, "MRO04-terminal.json"), JSON.stringify(evidence, null, 2));
    }
    await webBrowser?.close();
    await tunnel?.close();
    await restoreHandoffProbes();
    await clearAppData();
  };
  const terminal = async function (this: Mocha.Context) {
    this.timeout(15 * 60_000);
    if (!artifacts) throw new Error(`${CASE}: isolated artifacts required`);
    await prepareV4ConversationE2E();
    await sendV4Prompt("E2E_MRO04_SESSION: 只回复固定回放内容。");
    await waitForV4AssistantMessageContaining("E2E_MRO04_SESSION_READY", 60_000);
    let taskId = (await getV4ConversationState()).taskId;
    if (!taskId) throw new Error(`${CASE}: persisted task required`);
    const localTaskId = taskId;
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 45_000);
    await $(`[data-testid="${TID_TERMINAL_TOGGLE}"]`).click();
    await browser.waitUntil(async () => /[$#>%]\s*$/u.test(await desktopText()), {
      timeout: 30_000,
    });
    await runDesktopCommand("DESKTOP_BEFORE");
    evidence.desktopBefore = await desktopText();
    await $(`[data-testid="${TID_SIDE_PANE_TOGGLE}"]`).click();
    await $('[data-side-pane-open-tab-item="terminal"]').waitForClickable();
    await $('[data-side-pane-open-tab-item="terminal"]').click();
    await browser.waitUntil(async () => /[$#>%]\s*$/u.test(await desktopText(true)), {
      timeout: 30_000,
    });
    await runDesktopCommand("DESKTOP_SIDE_BEFORE", true);
    evidence.desktopSideBefore = await desktopText(true);
    const desktopSideOwner = String(evidence.desktopSideBefore).match(/PTY_OWNER=(\d+)/u)?.[1];
    expect(desktopSideOwner).toBeTruthy();
    expect(desktopSideOwner).not.toBe(
      String(evidence.desktopBefore).match(/PTY_OWNER=(\d+)/u)?.[1],
    );
    // The desktop sidebar keep-alive for the same service must stay usable; collapsing neither closes the terminal nor recreates the PTY.
    await $(`[data-testid="${TID_SIDE_PANE_TOGGLE}"]`).click();

    let workspace = DEFAULT_WORKSPACE;
    let projectSelector = `[data-project-name="${basename(workspace)}"]`;
    if (remote) {
      const config = readSSHRuntimeConfig(CASE);
      workspace = config.workspacePaths[0];
      tunnel = await createSSHReplayTunnel(config, CASE, { mirrorLocalPort: true });
      const remoteWorkspace = await connectSSHWorkspace({
        caseMarker: CASE,
        config,
        workspacePath: workspace,
      });
      // A retest may reuse existing Source data, and the project display name may carry a dedup suffix; locate by the actual connection identity.
      projectSelector = `[data-project-workspace-identity="${remoteWorkspace.workspaceIdentity}"]`;
      await sendV4Prompt("E2E_MRO04_SESSION: 只回复固定回放内容。");
      await waitForV4AssistantMessageContaining("E2E_MRO04_SESSION_READY", 60_000);
      taskId = (await getV4ConversationState()).taskId;
      if (!taskId) throw new Error(`${CASE}: remote persisted task required`);
    }
    const pairingUrl = await obtainUnreadPairingUrl(
      new URL(process.env.SPARK_WEB_REMOTE_CONTROL_URL!).origin,
    );
    webBrowser = await chromium.launch({
      ...(process.env.SPARK_E2E_MOBILE_BROWSER_EXECUTABLE
        ? { executablePath: process.env.SPARK_E2E_MOBILE_BROWSER_EXECUTABLE }
        : { channel: "chrome" }),
      headless: true,
      args: process.env.SPARK_E2E_BROWSER_NO_PROXY === "1" ? ["--no-proxy-server"] : [],
    });
    const context = await webBrowser.newContext({
      recordVideo: { dir: artifacts, size: { width: 390, height: 844 } },
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      locale: "zh-CN",
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
    });
    await context.addInitScript((credentials) => {
      for (const [key, value] of Object.entries(credentials)) localStorage.setItem(key, value);
    }, WEB_REMOTE_CONTROL_FIXTURE_CREDENTIALS);
    // initScript is injected as a raw script, so the builder cannot rewrite classes/callbacks into closures depending on an external __name.
    await context.addInitScript({
      content: `(() => {
      const relaySockets = new Set();
      const NativeWebSocket = window.WebSocket;
      window.WebSocket = class extends NativeWebSocket {
        constructor(url, protocols) {
          super(url, protocols);
          if (String(url).includes("/api/v1/remote/ws2")) {
            relaySockets.add(this);
            this.addEventListener("close", () => relaySockets.delete(this), { once: true });
          }
        }
      };
      window.__mro04DisconnectRelay = () => {
        const sockets = [...relaySockets];
        for (const socket of sockets) socket.close(4000, "E2E_MRO04_DISCONNECT");
        return sockets.length;
      };
      // The reconnect scatter delay is taken near the upper window bound; the transport captures Math.random at construction, so it must be replaced before page scripts.
      // Enabled only in short-disconnect steps, keeping a little randomness to avoid identical IDs.
      const nativeRandom = Math.random.bind(Math);
      let highRandom = false;
      Math.random = () => (highRandom ? 0.99 + nativeRandom() * 0.009 : nativeRandom());
      window.__mro04ForceHighRandom = (enabled) => {
        highRandom = Boolean(enabled);
      };
    })();`,
    });
    const page = await context.newPage();
    mobilePage = page;
    const bridges: WebRemoteControlWorkspaceBridgeReadyPayload[] = [];
    const pairedAt: number[] = [];
    let invalidateBridge: (() => void) | undefined;
    await page.routeWebSocket(/\/api\/v1\/remote\/ws2(?:\?|$)/u, (route) => {
      const server = route.connectToServer();
      route.onMessage((message) => server.send(message));
      server.onMessage((message) => {
        const frame = JSON.parse(String(message)) as {
          type?: string;
          pair_status?: string;
          payload?: unknown;
        };
        if (frame.type === "auth_ack" && frame.pair_status === "matched") pairedAt.push(Date.now());
        const payload = parseWebRemoteControlAppPayload(frame.payload);
        if (payload?.forge_type === "workspace-bridge-ready") {
          bridges.push(payload);
          // Only the current bridge's invalidation notice is injected; rebuild, Host attachment and PTY all go through the real paths.
          invalidateBridge = () =>
            route.send(
              JSON.stringify({
                ...frame,
                payload: {
                  forge_type: "bridge-degraded",
                  bridgeSessionId: payload.bridgeSessionId,
                  bridgeGeneration: payload.bridgeGeneration,
                  recoveryId: payload.recoveryId,
                  reason: "rpc-transport-fault",
                },
              }),
            );
        }
        route.send(message);
      });
    });
    await openMobilePairingPage(page, pairingUrl, {
      artifactDir: artifacts,
      caseMarker: CASE,
      phase: "terminal",
      readySelector: projectSelector,
    });
    const projectToggle = page.locator(projectSelector).getByTestId("virtual-project-toggle");
    if ((await projectToggle.getAttribute("aria-expanded")) !== "true") await projectToggle.tap();
    await page.getByTestId(testId(TID_TASK_ITEM, taskId)).first().tap();
    await page.locator('[data-mobile-page="chat"]').waitFor();
    await openMobileTerminal(page);
    evidence.mobileFirst = await runMobileCommand(page, "MOBILE_FIRST", workspace);
    expect(evidence.mobileFirst).toContain(workspace);
    evidence.mobileIme = await runMobileCommand(page, "MOBILE_IME", workspace, true, true);
    expect(evidence.mobileIme).toContain(`E2E_MRO04_MOBILE_IME`);
    const firstOwner = String(evidence.mobileFirst).match(/PTY_OWNER=(\d+)/u)?.[1];
    expect(firstOwner).toBeTruthy();
    const firstTab = page.locator('[data-side-pane-tab-id^="terminal:"]:visible').last();
    const firstId = await firstTab.getAttribute("data-side-pane-tab-id");
    // Creating a new project draft rebuilds the bridge; returning to the original session must reuse the original PTY while attaching the new RPC.
    await page.getByRole("button", { name: /^(返回任务首页|Back to task home)$/u }).tap();
    await page.getByTestId("sidebar").waitFor();
    await page.locator(projectSelector).getByTestId("virtual-project-create-task").tap();
    await page.locator('[data-mobile-page="chat"]').waitFor();
    const beforeRecovery = bridges.at(-1);
    const beforeRecoveryPage = await page.locator('[data-mobile-page="chat"]').elementHandle();
    await page.screenshot({ path: join(artifacts, "MRO04-draft-before-recovery.png") });
    if (!invalidateBridge || !beforeRecovery) throw new Error(`${CASE}: no active draft bridge`);
    invalidateBridge();
    await browser.waitUntil(
      () => bridges.at(-1)?.bridgeSessionId !== beforeRecovery.bridgeSessionId,
      {
        timeout: 30_000,
        timeoutMsg: `${CASE}: draft bridge did not rebuild`,
      },
    );
    expect(bridges.at(-1)?.bridge.terminalOwnerId).toBe(beforeRecovery.bridge.terminalOwnerId);
    // The ready frame comes before capability probing and the Root commit; wait for the old page to truly unload, avoiding clicks on the old tree.
    await page.waitForFunction((previous) => !previous?.isConnected, beforeRecoveryPage);
    await page.locator('[data-mobile-page="chat"]').waitFor();
    await page.getByRole("button", { name: /^(返回任务首页|Back to task home)$/u }).tap();
    await page.getByTestId("sidebar").waitFor();
    await page.getByTestId(testId(TID_TASK_ITEM, taskId)).first().tap();
    await page.locator('[data-mobile-page="chat"]').waitFor();
    if (
      (await page.locator('[data-mobile-side-pane-overlay="true"]').getAttribute("aria-hidden")) !==
      "false"
    ) {
      await page.getByTestId(TID_SIDE_PANE_TOGGLE).tap();
    }
    await page.locator(mobileRows).last().waitFor();
    expect(await firstTab.getAttribute("data-side-pane-tab-id")).toBe(firstId);
    // During bridge rotation a shell repaint may not preserve the full prompt; real interactivity is verified by new output, cwd and PID.
    evidence.mobileAfterBridge = await runMobileCommand(
      page,
      "MOBILE_AFTER_BRIDGE",
      workspace,
      false,
    );
    const owners = [...String(evidence.mobileAfterBridge).matchAll(/PTY_OWNER=(\d+)/gu)];
    expect(owners.at(-1)?.[1]).toBe(firstOwner);
    // A new receipt proves interactivity is restored; old output may have left the narrow-screen visible area but must still be findable in the scroll history.
    const history = await page
      .locator(mobileShell)
      .last()
      .evaluate(findTerminalScrollbackMarker, "E2E_MRO04_MOBILE_FIRST");
    evidence.mobileHistoryAfterBridge = history;
    if (history.foundAt === null) {
      throw new Error(
        `${CASE}: E2E_MRO04_MOBILE_FIRST missing from all ${history.inspected} terminal views`,
      );
    }
    await page.screenshot({ path: join(artifacts, "MRO04-draft-recovered-terminal.png") });
    await firstTab.locator("button").click();
    await firstTab.waitFor({ state: "detached" });
    await openMobileTerminal(page);
    const nextId = await page
      .locator('[data-side-pane-tab-id^="terminal:"]:visible')
      .last()
      .getAttribute("data-side-pane-tab-id");
    expect(nextId).not.toBe(firstId);
    evidence.mobileReopened = await runMobileCommand(page, "MOBILE_REOPENED", workspace);
    expect(evidence.mobileReopened).toContain(workspace);
    // CR-01: after the page loses its registry, no Host shell may be left behind; disconnect judgment keeps the existing grace.
    const reopenedPid = Number(String(evidence.mobileReopened).match(/PTY_OWNER=(\d+)/u)?.[1]);
    const shellAlive = async (pid: number) => {
      if (remote) {
        const result = await execInRemoteContainer(readRemoteDockerContainer(CASE), [
          "sh",
          "-c",
          'if kill -0 "$1" 2>/dev/null; then echo alive; else echo exited; fi',
          "sh",
          String(pid),
        ]);
        return result.stdout.trim() !== "exited";
      }
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
        throw error;
      }
    };
    const waitForShellExit = async (pid: number) => {
      expect(pid).toBeGreaterThan(0);
      await browser.waitUntil(async () => !(await shellAlive(pid)), {
        timeout: 15_000,
        timeoutMsg: `${CASE}: orphan shell ${pid} survived owner end`,
      });
    };
    await page.reload();
    await waitForShellExit(reopenedPid);
    // A refresh restores the current session, so it cannot wait for a task list that only shows on the home page.
    await page.locator('[data-mobile-page="chat"]').waitFor();
    await openMobileTerminal(page);
    evidence.mobileAfterRefresh = await runMobileCommand(page, "MOBILE_AFTER_REFRESH", workspace);
    const refreshedPid = Number(String(evidence.mobileAfterRefresh).match(/PTY_OWNER=(\d+)/u)?.[1]);
    expect(refreshedPid).not.toBe(reopenedPid);
    // CR-01 short disconnect: while online the relay connection drops, and the desktop counts a 3-second grace from that moment; if the phone re-matches within the grace,
    // the original owner and PTY must be kept. The broken-up wait lands near the window's upper bound; a window larger than the grace gets the old shell recycled.
    await page.evaluate(() => Reflect.get(window, "__mro04ForceHighRandom")(true));
    const shortDisconnectAt = Date.now();
    const shortClosed = await page.evaluate(() =>
      Number(Reflect.get(window, "__mro04DisconnectRelay")()),
    );
    expect(shortClosed).toBeGreaterThan(0);
    await browser.waitUntil(async () => pairedAt.some((at) => at > shortDisconnectAt), {
      timeout: 20_000,
      timeoutMsg: `${CASE}: mobile did not re-pair after short disconnect`,
    });
    await page.evaluate(() => Reflect.get(window, "__mro04ForceHighRandom")(false));
    const repairedMs = pairedAt.find((at) => at > shortDisconnectAt)! - shortDisconnectAt;
    // Check only after the 3-second grace has passed, so a late grace-callback recycle is also exposed.
    await browser.pause(Math.max(0, shortDisconnectAt + 4_500 - Date.now()));
    if (!(await shellAlive(refreshedPid)))
      throw new Error(
        `${CASE}: short disconnect reclaimed shell ${refreshedPid} (${repairedMs}ms)`,
      );
    evidence.mobileAfterShortDisconnect = await runMobileCommand(
      page,
      "MOBILE_AFTER_SHORT_DISCONNECT",
      workspace,
    );
    const shortPids = [
      ...String(evidence.mobileAfterShortDisconnect).matchAll(/PTY_OWNER=(\d+)/gu),
    ];
    expect(Number(shortPids.at(-1)?.[1])).toBe(refreshedPid);
    evidence.shortDisconnect = { closedSockets: shortClosed, repairedMs, pid: refreshedPid };
    await context.setOffline(true);
    const closedSockets = await page.evaluate(() => {
      const disconnect = Reflect.get(window, "__mro04DisconnectRelay");
      if (typeof disconnect !== "function") throw new Error("Relay fault fixture is missing");
      return Number(disconnect());
    });
    expect(closedSockets).toBeGreaterThan(0);
    await waitForShellExit(refreshedPid);
    await context.setOffline(false);
    // The owner has ended, so even remounting the original tab must establish a new PTY instead of reusing the invalid ID.
    await page.waitForFunction(
      () => {
        const rows = [
          ...document.querySelectorAll<HTMLElement>(".terminal-xterm-shell .xterm-rows"),
        ]
          .filter((row) => row.checkVisibility())
          .map((row) => row.textContent ?? "")
          .join("\n");
        return /[$#>%]\s*$/u.test(rows) && !rows.includes("E2E_MRO04_MOBILE_AFTER_REFRESH");
      },
      undefined,
      { timeout: 30_000 },
    );
    evidence.mobileAfterDisconnect = await runMobileCommand(
      page,
      "MOBILE_AFTER_DISCONNECT",
      workspace,
    );
    const reconnectedPid = Number(
      String(evidence.mobileAfterDisconnect).match(/PTY_OWNER=(\d+)/u)?.[1],
    );
    expect(reconnectedPid).not.toBe(refreshedPid);
    if (artifacts) await page.screenshot({ path: join(artifacts, "MRO04-mobile-owner.png") });
    await context.close();
    await waitForShellExit(reconnectedPid);
    evidence.mobilePidsReclaimed = [reopenedPid, refreshedPid, reconnectedPid];
    // The old client still goes through the real relay/attachment, only omitting the not-yet-supported page ID field.
    const legacyContext = await webBrowser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      recordVideo: { dir: artifacts, size: { width: 390, height: 844 } },
    });
    await legacyContext.addInitScript((credentials) => {
      for (const [key, value] of Object.entries(credentials)) localStorage.setItem(key, value);
    }, WEB_REMOTE_CONTROL_FIXTURE_CREDENTIALS);
    const legacyPage = await legacyContext.newPage();
    mobilePage = legacyPage;
    await legacyPage.routeWebSocket(/\/api\/v1\/remote\/ws2(?:\?|$)/u, (route) => {
      const server = route.connectToServer();
      route.onMessage((message) => {
        const frame = JSON.parse(String(message)) as { payload?: Record<string, unknown> };
        if (
          frame.payload?.forge_type === "bootstrap-request" ||
          frame.payload?.forge_type === "workspace-bridge-open"
        ) {
          delete frame.payload.terminalClientSessionId;
          server.send(JSON.stringify(frame));
        } else server.send(message);
      });
      server.onMessage((message) => route.send(message));
    });
    await openMobilePairingPage(legacyPage, pairingUrl, {
      artifactDir: artifacts,
      caseMarker: CASE,
      phase: "legacy",
      readySelector: `${projectSelector}:visible, [data-mobile-page="chat"]:visible >> nth=0`,
    });
    if (!(await legacyPage.locator('[data-mobile-page="chat"]').isVisible())) {
      const toggle = legacyPage.locator(projectSelector).getByTestId("virtual-project-toggle");
      if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.tap();
      await legacyPage.getByTestId(testId(TID_TASK_ITEM, taskId)).first().tap();
    }
    await legacyPage.locator('[data-mobile-page="chat"]').waitFor();
    await openMobileTerminal(legacyPage);
    evidence.legacyTerminal = await runMobileCommand(legacyPage, "LEGACY", workspace);
    const legacyPid = Number(String(evidence.legacyTerminal).match(/PTY_OWNER=(\d+)/u)?.[1]);
    await legacyPage.screenshot({ path: join(artifacts, "MRO04-legacy-before-close.png") });
    await legacyContext.close();
    await waitForShellExit(legacyPid);
    evidence.legacyPidReclaimed = legacyPid;
    evidence.bridges = bridges.map(({ bridgeSessionId, bridge }) => ({
      bridgeSessionId,
      owner: bridge.terminalOwnerId,
      workspace: bridge.workspaceKey,
    }));
    if (remote) {
      // One Renderer hosts multiple workspaces; switching the window alone does not switch back to the original local terminal.
      await selectV4TaskById(localTaskId);
      await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30_000);
    }
    expect(await desktopText()).toContain("E2E_MRO04_DESKTOP_BEFORE");
    expect(await desktopText()).not.toContain("E2E_MRO04_MOBILE_FIRST");
    await runDesktopCommand("DESKTOP_AFTER");
    evidence.desktopAfter = await desktopText();
    await $(`[data-testid="${TID_SIDE_PANE_TOGGLE}"]`).click();
    await browser.waitUntil(async () =>
      (await desktopText(true)).includes("E2E_MRO04_DESKTOP_SIDE_BEFORE"),
    );
    await runDesktopCommand("DESKTOP_SIDE_AFTER", true);
    evidence.desktopSideAfter = await desktopText(true);
    const desktopOwners = [...String(evidence.desktopSideAfter).matchAll(/PTY_OWNER=(\d+)/gu)];
    expect(desktopOwners.length).toBeGreaterThanOrEqual(2);
    expect(desktopOwners.at(-1)?.[1]).toBe(desktopOwners[0]?.[1]);
    await browser.saveScreenshot(join(artifacts, "MRO04-desktop.png"));
  };
  const lateSubscription = async function (this: Mocha.Context) {
    this.timeout(90_000);
    if (!artifacts) throw new Error(`${CASE}: isolated artifacts required`);
    await prepareV4ConversationE2E({ skipProvider: true });
    await switchToWorkspaceRendererWindow(DEFAULT_WORKSPACE, 30_000);
    if (!(await $(`[data-testid="${TID_TERMINAL}"]`).isDisplayed())) {
      await $(`[data-testid="${TID_TERMINAL_TOGGLE}"]`).click();
    }
    // PowerShell's long-path prompt may truncate after a repaint; use this case's real command receipt to prove the PTY works.
    await $(`[data-testid="${TID_TERMINAL}"] .xterm-helper-textarea`).waitForExist();
    evidence.lateSubscriptionBeforeCommand = await desktopText();
    await runDesktopCommand("RPC_BEFORE");
    const before = await desktopText();
    const beforePid = [...before.matchAll(/PTY_OWNER=(\d+)/gu)].at(-1)?.[1];
    expect(beforePid).toBeTruthy();
    await installHandoffRpcProbe();
    const terminal = await callHandoffHost<{ id: string }>(ServiceChannels.Terminal, "create", [
      {
        cols: 80,
        rows: 24,
        cwd: DEFAULT_WORKSPACE,
      },
    ]);
    await callHandoffHost(ServiceChannels.Terminal, "dispose", [{ id: terminal.id }]);
    // Replay a released terminal's subscription through the real protocol port; before the fix this synchronous rejection exited the whole Host.
    const writer = new BufferWriter();
    serialize(writer, [102, -45000, ServiceChannels.Terminal, "onDynamicData"]);
    serialize(writer, terminal.id);
    const prefix = new BufferWriter();
    serialize(prefix, [205, -45000]);
    const bytes = await browser.execute(
      (request, responsePrefix) =>
        window.__remoteProjectHandoffRpc!.call(request, [responsePrefix]),
      Array.from(writer.buffer.buffer),
      Array.from(prefix.buffer.buffer),
    );
    const reader = new BufferReader(VSBuffer.wrap(Uint8Array.from(bytes)));
    expect(deserialize(reader)).toEqual([205, -45000]);
    const failure = deserialize(reader) as { message: string };
    expect(failure.message).toMatch(/not found|ended|does not own/iu);
    await runDesktopCommand("RPC_AFTER");
    const after = await desktopText();
    const pids = [...after.matchAll(/PTY_OWNER=(\d+)/gu)];
    expect(pids.at(-1)?.[1]).toBe(beforePid);
    evidence.lateSubscription = { rejected: failure.message, before, after };
    await browser.saveScreenshot(join(artifacts, "MRO04-late-subscription-host-alive.png"));
  };
  return { cleanup, terminal, lateSubscription };
}
