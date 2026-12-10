import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { TID_TERMINAL, TID_TERMINAL_TOGGLE } from "@spark/shared/test-ids";
import { clearAppData, clickTestIdByDom, waitForTestIdByDom } from "#e2e/helpers/desktop-app";
import {
  connectSSHWorkspaceAndSendFirstTurn,
  prepareSSHLifecycle,
  type SSHLifecycleProvider,
} from "#e2e/helpers/ssh-remote-lifecycle";
import {
  readHostProcesses,
  readRemoteTabSnapshot,
  runSSHCommand,
  waitForRemoteTab,
  type SSHConnectionConfig,
} from "#e2e/helpers/ssh-remote-p0";
import { selectV4TaskById } from "#e2e/helpers/v4-conversation";

const CASE_MARKER = "E2E_R3_TERMINAL";
const artifactDir = resolve(process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/r3-terminal");
const run = promisify(execFile);

async function severDesktopSshSessions(container: string): Promise<string> {
  const script = [
    "target_uid=$(id -u dev); killed=''",
    'for d in /proc/[0-9]*; do p=${d#/proc/}; [ "$p" = 1 ] && continue',
    "c=$(tr '\\0' ' ' < \"$d/cmdline\" 2>/dev/null) || continue; case \"$c\" in *sshd*) ;; *) continue;; esac",
    'uid=$(awk \'/^Uid:/ {print $2}\' "$d/status"); [ "$uid" = "$target_uid" ] || continue',
    'parent=$(awk \'{print $4}\' "$d/stat"); kill -9 "$p" 2>/dev/null && killed="$killed $p"',
    '[ "$parent" != 1 ] && kill -9 "$parent" 2>/dev/null && killed="$killed $parent"; done',
    "echo $killed",
  ].join("; ");
  return (await run("docker", ["exec", container, "sh", "-c", script])).stdout.trim();
}

/** Number of remote PTY shells: interactive shells whose cwd equals the given workspace (excluding the test's own exec session). */
async function countRemoteShells(
  config: SSHConnectionConfig,
  workspacePath: string,
): Promise<number> {
  const result = await runSSHCommand(
    config,
    `n=0; for d in /proc/[0-9]*; do c=$(tr "\\0" " " < "$d/cmdline" 2>/dev/null) || continue; case "$c" in *bas[h]*|*zs[h]*|*"/bin/s"[h]*) [ "$(readlink $d/cwd 2>/dev/null)" = "${workspacePath}" ] && n=$((n+1));; esac; done; echo $n`,
  );
  return Number.parseInt(result.stdout.trim() || "0", 10);
}

/** A project row click only expands the task list; switching the active workspace goes through that workspace's task row (consistent with other R3 cases). */
async function selectWorkspaceTab(taskId: string): Promise<void> {
  await selectV4TaskById(taskId, 30_000);
}

async function openTerminalAndWaitPrompt(): Promise<void> {
  const open = await browser.execute(
    (terminalTestId) =>
      Array.from(
        document.querySelectorAll<HTMLElement>(`[data-testid="${terminalTestId}"] .xterm-rows`),
      ).some((row) => row.offsetParent !== null),
    TID_TERMINAL,
  );
  if (!open) {
    await clickTestIdByDom(TID_TERMINAL_TOGGLE, {
      timeoutMsg: `${CASE_MARKER}: Terminal 入口不可点击`,
    });
  }
  await waitForTestIdByDom(TID_TERMINAL, {
    timeout: 30_000,
    timeoutMsg: `${CASE_MARKER}: Terminal 没有打开`,
  });
  // 0911 fix: the original form `() => async () => ...` returns a function object (always truthy), and the 45s
  // prompt wait was short-circuited into passing at once - input started before the PTY was ready, and the first batch of keys was all lost (on a slow swap machine
  // two runs failed at the same click, confirmed). Changed to a genuine async condition.
  await browser.waitUntil(
    async () => {
      const text = await terminalText();
      return /[$#]\s*$/.test(text) || /TICK|R3_TERM/u.test(text);
    },
    { timeout: 45_000, timeoutMsg: `${CASE_MARKER}: 远端 shell 提示符未出现` },
  );
}

/** Write once through the real text input path of the current window; do not run the command again because the echo failed. */
async function typeInTerminal(command: string): Promise<void> {
  const focused = await browser.execute((terminalTestId) => {
    const area = Array.from(
      document.querySelectorAll<HTMLTextAreaElement>(
        `[data-testid="${terminalTestId}"] .xterm-helper-textarea`,
      ),
    ).findLast((item) => item.closest<HTMLElement>(".xterm")?.offsetParent !== null);
    area?.focus();
    return Boolean(area && document.activeElement === area);
  }, TID_TERMINAL);
  expect(focused).toBe(true);
  // The old test resent by blocks and cleaned up with backspaces, and the recording showed input truncated and overwritten; a single paste event goes through xterm's own input handling, without modifying the system clipboard or calling the PTY directly.
  await browser.execute((text) => {
    const input = document.activeElement;
    if (
      !(input instanceof HTMLTextAreaElement) ||
      !input.classList.contains("xterm-helper-textarea")
    )
      throw new Error("Terminal input lost focus");
    const data = new DataTransfer();
    data.setData("text/plain", text);
    input.dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }),
    );
  }, command);
  try {
    await browser.waitUntil(async () => (await terminalText()).includes(command), {
      timeout: 8000,
      interval: 200,
      timeoutMsg: `${CASE_MARKER}: 终端未完整回显输入命令`,
    });
  } catch (error) {
    await writeFile(
      resolve(artifactDir, "terminal-input-failure.json"),
      JSON.stringify(
        {
          command,
          actual: await terminalText(),
          dom: await browser.execute(
            (terminalTestId) => ({
              active: document.activeElement?.outerHTML,
              rows: Array.from(
                document.querySelectorAll(`[data-testid="${terminalTestId}"] .xterm-rows`),
              ).map((row) => row.outerHTML),
            }),
            TID_TERMINAL,
          ),
        },
        null,
        2,
      ),
    );
    throw error;
  }
  await browser.execute(() => {
    const events: unknown[] = [];
    const listener = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      queueMicrotask(() =>
        events.push({
          type: event.type,
          key: event.key,
          code: event.code,
          keyCode: event.keyCode,
          prevented: event.defaultPrevented,
          target: target?.outerHTML,
          active: document.activeElement?.outerHTML,
          ctrl: event.ctrlKey,
          meta: event.metaKey,
          alt: event.altKey,
          shift: event.shiftKey,
        }),
      );
    };
    document.addEventListener("keydown", listener, true);
    document.addEventListener("keyup", listener, true);
    (window as unknown as { __terminalKeys: { read(): unknown[] } }).__terminalKeys = {
      read() {
        document.removeEventListener("keydown", listener, true);
        document.removeEventListener("keyup", listener, true);
        return events;
      },
    };
  });
  await browser.keys("Enter");
  const keys = await browser.execute(() =>
    (window as unknown as { __terminalKeys: { read(): unknown[] } }).__terminalKeys.read(),
  );
  await writeFile(resolve(artifactDir, "terminal-key-events.json"), JSON.stringify(keys, null, 2));
}

/** The panel may mount xterms of several workspaces at the same time (inactive ones hidden); read only the visible instance. */
async function terminalText(): Promise<string> {
  return browser.execute((terminalTestId) => {
    const rows = Array.from(
      document.querySelectorAll<HTMLElement>(`[data-testid="${terminalTestId}"] .xterm-rows`),
    );
    const visible = rows.filter(
      (row) => row.getClientRects().length > 0 && row.offsetParent !== null,
    );
    // Trailing whitespace padding at the end of a DOM row is not part of the command; join the soft wraps back and then check the full echo.
    return Array.from((visible.at(-1) ?? rows.at(-1))?.children ?? [])
      .map((row) => (row.textContent ?? "").replace(/\u00a0/g, " ").trimEnd())
      .join("");
  }, TID_TERMINAL);
}

async function waitTerminalIncludes(marker: string, timeout = 60_000): Promise<string> {
  let text = "";
  await browser.waitUntil(
    async () => {
      text = await terminalText();
      return text.includes(marker);
    },
    { timeout, interval: 300, timeoutMsg: `${CASE_MARKER}: Terminal 没有显示 ${marker}` },
  );
  return text;
}

function tickCount(text: string): number {
  return (text.match(/TICK-\d+/gu) ?? []).length;
}

/** The largest TICK number visible in the viewport; 0 when there is no TICK. */
function maxTick(text: string): number {
  return Math.max(0, ...Array.from(text.matchAll(/TICK-(\d+)/gu), (match) => Number(match[1])));
}

/**
 * Panel collapsed state: when collapsed AnimatedTerminalPanel wraps the Terminal in an aria-hidden container and collapses the ResizablePanel to 0px,
 * with the DOM kept mounted. Look only at the Terminal block that truly carries xterm (containing .xterm-rows); it counts as collapsed only when all are collapsed.
 */
async function isTerminalPanelHidden(): Promise<boolean> {
  return browser.execute((terminalTestId) => {
    const sections = Array.from(
      document.querySelectorAll<HTMLElement>(`[data-testid="${terminalTestId}"]`),
    ).filter((section) => section.querySelector(".xterm-rows"));
    if (sections.length === 0) return false;
    return sections.every((section) => {
      if (section.closest('[aria-hidden="true"]')) return true;
      const panel = section.closest<HTMLElement>("[data-panel]");
      return Boolean(panel) && panel!.getBoundingClientRect().height === 0;
    });
  }, TID_TERMINAL);
}

/** Panel forensics: the aria-hidden ancestor chain, the size/opacity of the containing ResizablePanel, and the toggle button state. */
async function captureTerminalPanelDiagnostics(): Promise<Record<string, unknown>> {
  return browser.execute(
    (terminalTestId, toggleTestId) => {
      const section = document.querySelector<HTMLElement>(`[data-testid="${terminalTestId}"]`);
      const ariaChain: string[] = [];
      let node: HTMLElement | null = section;
      while (node && ariaChain.length < 12) {
        if (node.hasAttribute("aria-hidden")) {
          ariaChain.push(`${node.tagName.toLowerCase()}:${node.getAttribute("aria-hidden")}`);
        }
        node = node.parentElement;
      }
      const panel =
        section?.closest<HTMLElement>("[data-panel]") ??
        section?.closest<HTMLElement>("[data-panel-id]");
      const toggle = document.querySelector<HTMLButtonElement>(`[data-testid="${toggleTestId}"]`);
      const sectionRect = section?.getBoundingClientRect();
      const sections = Array.from(
        document.querySelectorAll<HTMLElement>(`[data-testid="${terminalTestId}"]`),
      ).map((item) => {
        const ancestors: string[] = [];
        let cursor = item.parentElement;
        while (cursor && ancestors.length < 4) {
          ancestors.push(
            `${cursor.tagName.toLowerCase()}${cursor.dataset.panel !== undefined ? "[data-panel]" : ""}${cursor.hasAttribute("aria-hidden") ? `[aria-hidden=${cursor.getAttribute("aria-hidden")}]` : ""}`,
          );
          cursor = cursor.parentElement;
        }
        return {
          ancestors,
          hasXtermRows: Boolean(item.querySelector(".xterm-rows")),
          height: Math.round(item.getBoundingClientRect().height),
          panelHeight: Math.round(
            item.closest("[data-panel]")?.getBoundingClientRect().height ?? -1,
          ),
        };
      });
      return {
        ariaChain,
        sections,
        activeElement: document.activeElement?.tagName.toLowerCase() ?? null,
        panel: panel
          ? {
              flexGrow: getComputedStyle(panel).flexGrow,
              height: Math.round(panel.getBoundingClientRect().height),
              opacity: getComputedStyle(panel).opacity,
            }
          : null,
        sectionCount: document.querySelectorAll(`[data-testid="${terminalTestId}"]`).length,
        sectionHeight: sectionRect ? Math.round(sectionRect.height) : null,
        toggleCount: document.querySelectorAll(`[data-testid="${toggleTestId}"]`).length,
        toggleDisabled: toggle?.disabled ?? null,
        toggleSelected: toggle?.className.includes("bg-selected") ?? null,
      };
    },
    TID_TERMINAL,
    TID_TERMINAL_TOGGLE,
  );
}

/** Click a terminal panel header button (matching Chinese and English copy by aria-label). */
async function clickTerminalButtonByLabel(labels: string[]): Promise<void> {
  const clicked = await browser.execute(
    (terminalTestId, candidates) => {
      const buttons = Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          `[data-testid="${terminalTestId}"] button[aria-label]`,
        ),
      );
      const target = buttons.find((button) =>
        candidates.includes(button.getAttribute("aria-label") ?? ""),
      );
      target?.click();
      return Boolean(target);
    },
    TID_TERMINAL,
    labels,
  );
  if (!clicked) throw new Error(`${CASE_MARKER}: 终端面板没有找到按钮 ${labels.join("/")}`);
}

/** Close the currently active terminal tab: the tab trigger content is marked data-terminal-tab-content, and its parent carries data-active. */
async function closeActiveTerminalTab(): Promise<void> {
  const clicked = await browser.execute((terminalTestId) => {
    const contents = Array.from(
      document.querySelectorAll<HTMLElement>(
        `[data-testid="${terminalTestId}"] [data-terminal-tab-content]`,
      ),
    );
    const activeTrigger = contents
      .map((content) => content.parentElement)
      .find((trigger) => trigger?.hasAttribute("data-active"));
    const close = activeTrigger?.querySelector<HTMLButtonElement>("button");
    close?.click();
    return Boolean(close);
  }, TID_TERMINAL);
  if (!clicked) throw new Error(`${CASE_MARKER}: 没有找到激活终端 tab 的关闭按钮`);
}

describe(`${CASE_MARKER}: 远端终端长命令、跨 workspace 归属、断线恢复与关闭回收`, () => {
  let provider: SSHLifecycleProvider | null = null;
  const facts: Record<string, unknown> = {};
  let releaseLongCommand: (() => Promise<unknown>) | undefined;

  after(async () => {
    await releaseLongCommand?.().catch(() => undefined);
    await mkdir(artifactDir, { recursive: true });
    await writeFile(resolve(artifactDir, "terminal.json"), JSON.stringify(facts, null, 2));
    await provider?.tunnel.close().catch(() => undefined);
    provider = null;
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("R3A-DEV-03 A 终端长命令持续输出；切到 B 的终端 cwd 归属正确；断线恢复后 A 输出仍在；关闭终端回收远端 PTY", async function () {
    this.timeout(30 * 60_000);
    const container = process.env.SPARK_E2E_SSH_CONTAINER?.trim();
    if (!container) throw new Error(`${CASE_MARKER}: 缺少 SPARK_E2E_SSH_CONTAINER`);
    const prepared = await prepareSSHLifecycle(CASE_MARKER, { tunnelUsername: "tunnel" });
    provider = prepared.provider;
    const [workspaceA, workspaceB] = prepared.config.workspacePaths;
    const releaseFile = `.r3-terminal-${Date.now().toString(36)}.stop`;
    releaseLongCommand = () => runSSHCommand(prepared.config, `: > '${workspaceA}/${releaseFile}'`);
    const shellsBeforeA = await countRemoteShells(prepared.config, workspaceA);
    const shellsBeforeB = await countRemoteShells(prepared.config, workspaceB);

    const taskA = await connectSSHWorkspaceAndSendFirstTurn({
      caseMarker: CASE_MARKER,
      config: prepared.config,
      label: "A",
      provider,
      workspacePath: workspaceA,
    });
    const taskB = await connectSSHWorkspaceAndSendFirstTurn({
      caseMarker: CASE_MARKER,
      config: prepared.config,
      label: "B",
      provider,
      workspacePath: workspaceB,
    });
    const hosts = await readHostProcesses();

    // A: the command lasts until the case reclaims the PTY, so the fixed 90 second window cannot end before the key assertions on a slow machine.
    await selectWorkspaceTab(taskA.taskId);
    await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: taskA.identity,
      expectedPath: workspaceA,
    });
    await openTerminalAndWaitPrompt();
    await typeInTerminal(
      `pwd; i=0; while [ ! -f ${releaseFile} ]; do i=$((i+1)); echo TICK-$i; sleep 1; done; rm -f ${releaseFile}`,
    );
    const aText = await waitTerminalIncludes("TICK-3");
    expect(aText).toContain(workspaceA);
    await browser.waitUntil(
      async () => (await countRemoteShells(prepared.config, workspaceA)) > shellsBeforeA,
      {
        timeout: 30_000,
        timeoutMsg: `${CASE_MARKER}: 远端没有出现 A 的 PTY shell`,
      },
    );
    facts.shellsA = {
      before: shellsBeforeA,
      during: await countRemoteShells(prepared.config, workspaceA),
    };

    // B: after switching tabs the terminal belongs to B (cwd is B), and does not mix in A's output.
    await selectWorkspaceTab(taskB.taskId);
    await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: taskB.identity,
      expectedPath: workspaceB,
    });
    await openTerminalAndWaitPrompt();
    // The panel open state is global, but sessions are isolated by workspaceKey: after switching to B you should see B's own shell, and not A's TICK output.
    await browser.waitUntil(async () => !(await terminalText()).includes("TICK-"), {
      timeout: 15_000,
      timeoutMsg: `${CASE_MARKER}: 切到 B 后终端仍显示 A 的输出`,
    });
    // Split the marker with quotes: only the output after the shell really runs can hit it, and the input echo cannot pass for execution completing.
    await typeInTerminal('pwd; echo R3_TERM_B_"MARK"');
    const bText = await waitTerminalIncludes("R3_TERM_B_MARK", 20_000);
    expect(bText).toContain("R3_TERM_B_MARK");
    expect(bText).toContain(workspaceB);
    expect(bText).not.toContain("TICK-");
    const shellsDuringB = await countRemoteShells(prepared.config, workspaceB);
    expect(shellsDuringB).toBeGreaterThan(shellsBeforeB);
    facts.shellsB = { before: shellsBeforeB, during: shellsDuringB };

    // Switch back to A: the output keeps accumulating (the PTY keeps running on the remote).
    await selectWorkspaceTab(taskA.taskId);
    await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: taskA.identity,
      expectedPath: workspaceA,
    });
    await openTerminalAndWaitPrompt();
    const beforeSever = maxTick(await waitTerminalIncludes("TICK-", 30_000));
    let afterSwitch = beforeSever;
    // After the xterm viewport is full the number of visible rows no longer grows, and the largest number can still prove the command keeps running.
    await browser.waitUntil(
      async () => {
        afterSwitch = maxTick(await terminalText());
        return afterSwitch > beforeSever;
      },
      { timeout: 20_000, timeoutMsg: `${CASE_MARKER}: 切回 A 后输出没有继续增长` },
    );
    expect(afterSwitch).toBeGreaterThan(beforeSever);
    facts.ticksAcrossTabSwitch = { beforeSever, afterSwitch };

    // Disconnect recovery: cut Desktop's SSH session; after the automatic generation change A's terminal is still visible and keeps/retains output, without mixing in B.
    facts.severed = await severDesktopSshSessions(container);
    await browser.waitUntil(
      async () => {
        const snapshot = await readRemoteTabSnapshot(taskA.identity).catch(() => null);
        return Boolean(
          snapshot?.remoteSessionId && snapshot.remoteSessionId !== taskA.remoteSessionId,
        );
      },
      { timeout: 120_000, interval: 1000, timeoutMsg: `${CASE_MARKER}: 断连后没有自动换代` },
    );
    await selectWorkspaceTab(taskA.taskId);
    await openTerminalAndWaitPrompt();
    const recoveredText = await waitTerminalIncludes("TICK-", 60_000);
    expect(recoveredText).not.toContain("R3_TERM_B_MARK");
    facts.terminalAfterRecovery = {
      ticks: tickCount(recoveredText),
      containsDone: recoveredText.includes("R3_TERM_A_DONE"),
      remoteShellsA: await countRemoteShells(prepared.config, workspaceA),
    };
    expect(await readHostProcesses()).toEqual(hosts);

    // Collapse the panel: the product contract (Terminal.tsx / AnimatedTerminalPanel.tsx) is "closing the panel only collapses the UI and keeps the session alive,
    // and on collapse it only hides and does not unmount"; the remote PTY is not reclaimed here. 0914 fix: the old assertion required .xterm-rows to disappear from the DOM,
    // which contradicts the multi-terminal keep-alive contract in force since 2026-05 and gave stable false alarms; changed to assert the panel enters the aria-hidden hidden state, the PTY is kept,
    // and after expanding again A's output is still there.
    const shellsBeforeCollapse = await countRemoteShells(prepared.config, workspaceA);
    const maxTickBeforeCollapse = maxTick(await terminalText());
    await clickTestIdByDom(TID_TERMINAL_TOGGLE, {
      timeoutMsg: `${CASE_MARKER}: Terminal 关闭入口不可点击`,
    });
    await browser.waitUntil(() => isTerminalPanelHidden(), {
      timeout: 15_000,
      timeoutMsg: `${CASE_MARKER}: 终端面板没有收起`,
    });
    facts.panelCollapsed = await captureTerminalPanelDiagnostics();
    facts.shellsWhileCollapsed = await countRemoteShells(prepared.config, workspaceA);
    expect(facts.shellsWhileCollapsed).toBe(shellsBeforeCollapse);
    await clickTestIdByDom(TID_TERMINAL_TOGGLE, {
      timeoutMsg: `${CASE_MARKER}: Terminal 展开入口不可点击`,
    });
    await browser.waitUntil(async () => !(await isTerminalPanelHidden()), {
      timeout: 15_000,
      timeoutMsg: `${CASE_MARKER}: 终端面板没有重新展开`,
    });
    // The viewport row count changes with the panel height (xterm re-fits after collapse and expand), so the visible TICK row count cannot be used to judge keep-alive;
    // The largest visible TICK number is the tail of the output and is monotonically non-decreasing; use it to prove the same shell is still producing output.
    const reopenedText = await waitTerminalIncludes("TICK-", 30_000);
    facts.maxTickAroundCollapse = {
      before: maxTickBeforeCollapse,
      afterReopen: maxTick(reopenedText),
    };
    expect(maxTick(reopenedText)).toBeGreaterThanOrEqual(maxTickBeforeCollapse);

    // Reclaim by the terminal contract: only closing a terminal tab releases its PTY. Create a second tab (a new PTY) and then close it,
    // and the matching remote shell is reclaimed; A's first terminal and B are both unaffected.
    const shellsBeforeNewTab = await countRemoteShells(prepared.config, workspaceA);
    await clickTerminalButtonByLabel(["新建终端", "New terminal"]);
    await browser.waitUntil(
      async () => (await countRemoteShells(prepared.config, workspaceA)) > shellsBeforeNewTab,
      { timeout: 30_000, timeoutMsg: `${CASE_MARKER}: 新建终端 tab 后远端没有出现新的 PTY shell` },
    );
    await openTerminalAndWaitPrompt();
    facts.shellsWithSecondTab = await countRemoteShells(prepared.config, workspaceA);
    await closeActiveTerminalTab();
    let shellsAfterTabClose = facts.shellsWithSecondTab as number;
    await browser.waitUntil(
      async () => {
        shellsAfterTabClose = await countRemoteShells(prepared.config, workspaceA);
        return shellsAfterTabClose <= shellsBeforeNewTab;
      },
      {
        timeout: 60_000,
        interval: 2000,
        timeoutMsg: `${CASE_MARKER}: 关闭终端 tab 后远端 PTY 未回收`,
      },
    );
    facts.shellsAfterTabClose = {
      beforeNewTab: shellsBeforeNewTab,
      afterClose: shellsAfterTabClose,
    };
    expect(await waitTerminalIncludes("TICK-", 30_000)).toContain("TICK-");
    facts.shellsB_afterAClose = await countRemoteShells(prepared.config, workspaceB);
    expect(facts.shellsB_afterAClose).toBe(shellsDuringB);
  });
});
