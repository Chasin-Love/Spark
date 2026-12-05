// PLM-EXT-2A: extension process infrastructure and slots (docs/plugins/extension-host.md §6, §12, §15, §16.1, §16.2).
// Isolated HOME: fixture plugins are copied into the E2E HOME and loaded via plugins.dirs in ~/.spark/cli/config.json.
// Runtime evidence comes from Main logs (the [extension-host] prefix) and the state files the fixtures write.
import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  TID_CHAT_CONTEXT_USAGE_TRIGGER,
  TID_CHAT_MODEL_SELECT_TRIGGER,
  TID_V4_MODEL_CONFIG,
  TID_EXTENSION_COMPOSER_STATUS,
  TID_SIDE_PANE_EXTENSIONS,
  TID_SIDE_PANE_EXTENSIONS_STOPPED,
  TID_SIDE_PANE_EXTENSION_PROBLEM,
  TID_SIDE_PANE_EXTENSION_VIEW_ITEM,
} from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  getE2EAppDataPaths,
  setCurrentElectronRendererContentSize,
} from "#e2e/helpers/desktop-app";
import { resolveE2EStorageRoot } from "#e2e/helpers/e2e-runtime-paths";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart-runtime";
import { ensureSidePaneEntryVisible } from "#e2e/helpers/browser-side-pane";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";
import {
  capturePluginManualReview,
  requirePluginManualReview,
  setPluginPresentation,
} from "#e2e/helpers/plugin-management-lifecycle";

const CASE_ID = "PLM-EXT-2A";
// WDIO runs with packages/desktop as cwd; paths resolve against cwd and stay valid after the spec is promoted and moved.
const FIXTURE_ROOT = resolve(
  process.cwd(),
  "test/e2e/fixtures/fs/plugins/plugin-extension-host-runtime",
);
const PLUGINS = ["e2e-ext-status", "e2e-ext-hang", "e2e-ext-invalid", "e2e-ext-incompatible"];
const STATUS_ITEM = "e2e-ext-status@inline/status";
const READY_TEXT = "E2E ok";
const HANG_TEXT = "E2E hang";
const HANG_ITEM = "e2e-ext-hang@inline/hang";
/** Launch page view entry (static declaration): shows as usual after the extension process stops, with the label changed to 「扩展已停止」 ("Extension stopped") and the action changed to reload. */
const PANEL_ITEM = "e2e-ext-status@inline/open-panel";
/** Entry referencing an undeclared view: only it is unavailable, and the problem row carries the field path. */
const BROKEN_ITEM_PATH = 'slots["sidePane.launcher"][1].target.view';
/** Network variables injected only by the settings page (the PROXY / NO_PROXY / CA keys in main/extensionHostSupervisor.ts). */
const SETTINGS_NETWORK_ENV = new Set([
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "http_proxy",
  "https_proxy",
  "NO_PROXY",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
]);
/** Matches EXTENSION_HOST_ENV_ALLOWLIST in main/extensionHostSupervisor.ts, plus the process label. */
const ENV_ALLOWLIST = new Set([
  "PATH",
  "HOME",
  "USERPROFILE",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "SystemRoot",
  "windir",
  "APPDATA",
  "LOCALAPPDATA",
  "NODE_ENV",
  "SPARK_PROCESS_LABEL",
]);
/**
 * Keys the system injects at child process spawn, not from the Window Host's environment (see docs/plugins/extension-host.md §12.1):
 * on macOS Chromium's child process launcher writes MACH_PORT_RENDEZVOUS_PEER_VALDATION, and CoreFoundation writes __CF_USER_TEXT_ENCODING.
 */
const PLATFORM_INJECTED_ENV = new Set([
  "MACH_PORT_RENDEZVOUS_PEER_VALDATION",
  "__CF_USER_TEXT_ENCODING",
]);

const evidence: Record<string, unknown> = {};
/** Only look for logs after this line: the first launch before seeding also has an extension process (with no plugins). */
let logCursor = 0;

function fixtureHome(): string {
  return join(getE2EAppDataPaths().homeDir, "fixtures", "extension-host");
}

async function seedExtensionFixtures(): Promise<void> {
  const target = fixtureHome();
  await mkdir(target, { recursive: true });
  for (const name of PLUGINS) {
    await cp(join(FIXTURE_ROOT, name), join(target, name), { recursive: true, force: true });
  }
  const configPath = join(getE2EAppDataPaths().homeDir, ".spark", "cli", "config.json");
  const config = JSON.parse(await readFile(configPath, "utf8").catch(() => "{}")) as Record<
    string,
    unknown
  >;
  const plugins = (config.plugins ?? {}) as Record<string, unknown>;
  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(
    configPath,
    JSON.stringify(
      {
        ...config,
        plugins: {
          ...plugins,
          enabled: true,
          dirs: PLUGINS.map((name) => join(target, name)),
          enabledPlugins: {
            ...((plugins.enabledPlugins ?? {}) as Record<string, boolean>),
            ...Object.fromEntries(PLUGINS.map((name) => [`${name}@inline`, true])),
          },
        },
      },
      null,
      2,
    ),
  );
}

async function readMainLog(): Promise<string[]> {
  const logDir =
    process.env.SPARK_E2E_RUNTIME_LOG_DIR?.trim() || join(resolveE2EStorageRoot(), "v2", "logs");
  const names = (await readdir(logDir).catch(() => [] as string[]))
    .filter((name) => name.endsWith(".log"))
    .sort();
  const lines: string[] = [];
  for (const name of names) {
    lines.push(...(await readFile(join(logDir, name), "utf8")).split("\n"));
  }
  return lines.filter((line) => line.includes("[extension-host]") || line.includes("[extensions]"));
}

async function waitForLog(
  predicate: (line: string) => boolean,
  message: string,
  timeout = 30000,
): Promise<string> {
  let found = "";
  await browser.waitUntil(
    async () => {
      found = (await readMainLog()).slice(logCursor).find(predicate) ?? "";
      return Boolean(found);
    },
    { timeout, interval: 500, timeoutMsg: message },
  );
  return found;
}

async function readStatusState(): Promise<{ pid: number; envKeys: string[]; activatedAt: number }> {
  return JSON.parse(await readFile(join(fixtureHome(), "e2e-ext-status-state.json"), "utf8"));
}

async function readSlotText(itemId: string): Promise<string | null> {
  return browser.execute(
    (testId, id) =>
      document.querySelector<HTMLElement>(`[data-testid="${testId}"][data-extension-item="${id}"]`)
        ?.textContent ?? null,
    TID_EXTENSION_COMPOSER_STATUS,
    itemId,
  );
}

async function waitForSlotText(itemId: string, text: string | null, timeout = 30000) {
  await browser.waitUntil(async () => (await readSlotText(itemId)) === text, {
    timeout,
    interval: 250,
    timeoutMsg: `composer.status ${itemId} should be ${text ?? "absent"}`,
  });
}

async function clickSlot(itemId: string): Promise<void> {
  await browser.execute(
    (testId, id) => {
      document
        .querySelector<HTMLElement>(`[data-testid="${testId}"][data-extension-item="${id}"]`)
        ?.click();
    },
    TID_EXTENSION_COMPOSER_STATUS,
    itemId,
  );
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForGenRunning(gen: number, timeout = 30000): Promise<void> {
  await waitForLog(
    (line) => line.includes(`[extension-host] gen=${gen} status=running`),
    `extension host gen=${gen} should be running`,
    timeout,
  );
}

/** Open the right panel's launch page. A narrow window collapses the panel but keeps its DOM, so judge by "visible", not by "exists". */
async function openLauncher(): Promise<void> {
  await ensureSidePaneEntryVisible();
  await browser.waitUntil(
    async () => {
      if (await $('[data-side-pane-open-tab-item="browser"]').isDisplayed()) return true;
      // After narrow-screen collapse the DOM still exists; send the real shortcut per platform, so Windows does not stay invisible after receiving macOS's Meta.
      await browser.execute(() => {
        const mac = navigator.platform.startsWith("Mac");
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "b",
            code: "KeyB",
            altKey: true,
            metaKey: mac,
            ctrlKey: !mac,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      return false;
    },
    { timeout: 15000, interval: 1000, timeoutMsg: "side pane launcher should be visible" },
  );
}

async function runReloadFromCommandCenter(): Promise<void> {
  // Narrow screens keep the collapsed sidebar's DOM, and clicking search directly is blocked by the content; open the command center with the actual shortcut.
  await browser.keys([process.platform === "darwin" ? "Meta" : "Control", "k"]);
  const input = $('[role="dialog"] [cmdk-input]');
  await input.waitForDisplayed({ timeout: 10000 });
  await input.setValue(">重新加载扩展");
  await browser.waitUntil(
    async () =>
      browser.execute(() => {
        const item = Array.from(
          document.querySelectorAll<HTMLElement>('[role="dialog"] [cmdk-item]'),
        ).find((element) => /重新加载扩展|Reload extensions/.test(element.textContent ?? ""));
        if (!item) return false;
        item.click();
        return true;
      }),
    { timeout: 10000, timeoutMsg: "command center should list 重新加载扩展" },
  );
}

interface LauncherRow {
  item: string | undefined;
  text: string | null;
  title: string | null;
}

/** A row of one kind (problem row or view entry) in the launch page's "Extensions" section. */
async function readLauncherRows(testId: string): Promise<LauncherRow[]> {
  return browser.execute(
    (rowTestId) =>
      Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${rowTestId}"]`)).map(
        (row) => ({
          item: row.dataset.sidePaneOpenTabItem,
          text: row.textContent,
          title: row.getAttribute("title"),
        }),
      ),
    testId,
  );
}

function findRow(rows: LauncherRow[], item: string): LauncherRow | undefined {
  return rows.find((row) => row.item === item);
}

describe("PLM-EXT-2A 扩展进程基础设施与插槽", () => {
  after(async () => {
    await writeFile(
      join(process.env.SPARK_E2E_ARTIFACT_DIR ?? process.cwd(), "plm-ext-2a-evidence.json"),
      JSON.stringify(evidence, null, 2),
    ).catch(() => undefined);
    await clearAppData();
  });

  it("插槽、问题行、崩溃恢复、卡死预算、重新加载、环境变量与退出收口", async function () {
    this.timeout(420000);
    requirePluginManualReview();
    await seedExtensionFixtures();
    await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE, {
      afterElectronProcessExit: async () => {
        logCursor = (await readMainLog()).length;
      },
    });
    // Configure the upstream model and enter a real draft: the draft has a warmed-up session, and composer.status's click scope is the session.
    await prepareV4ConversationE2E();
    await setCurrentElectronRendererContentSize(1400, 900);
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });

    // (a) After activation, composer.status shows to the left of the usage ring.
    await waitForSlotText(STATUS_ITEM, READY_TEXT, 60000);
    // The ring does not render when the draft has no usage data; the slot sits right before the model control group (ring, model selector).
    const layout = await browser.execute(
      (slotTestId, ringTestId, configTestId, modelTestId, id) => {
        const slot = document.querySelector<HTMLElement>(
          `[data-testid="${slotTestId}"][data-extension-item="${id}"]`,
        );
        const ring = document.querySelector<HTMLElement>(`[data-testid="${ringTestId}"]`);
        const model = document.querySelector<HTMLElement>(`[data-testid="${modelTestId}"]`);
        let next = slot?.nextElementSibling ?? null;
        while (next && next.getAttribute("data-testid") === slotTestId) {
          next = next.nextElementSibling;
        }
        return {
          beforeModelControls: next?.getAttribute("data-testid") === configTestId,
          ringPresent: Boolean(ring),
          slotRight: slot?.getBoundingClientRect().right ?? null,
          ringLeft: ring?.getBoundingClientRect().left ?? null,
          modelLeft: model?.getBoundingClientRect().left ?? null,
          ringFollowsSlot: ring
            ? Boolean(slot && slot.compareDocumentPosition(ring) & Node.DOCUMENT_POSITION_FOLLOWING)
            : null,
        };
      },
      TID_EXTENSION_COMPOSER_STATUS,
      TID_CHAT_CONTEXT_USAGE_TRIGGER,
      TID_V4_MODEL_CONFIG,
      TID_CHAT_MODEL_SELECT_TRIGGER,
      STATUS_ITEM,
    );
    evidence.layout = layout;
    expect(layout.beforeModelControls).toBe(true);
    if (layout.ringPresent) expect(layout.ringFollowsSlot).toBe(true);
    for (const right of [layout.ringLeft, layout.modelLeft]) {
      if (layout.slotRight !== null && right !== null) {
        expect(layout.slotRight).toBeLessThanOrEqual(right + 1);
      }
    }
    await waitForLog(
      (line) => line.includes("[e2e-ext-status@inline] activated in"),
      "activation log",
    );
    await waitForLog(
      (line) => /\[extension-host\] gen=1 contributions snapshot gen=1 rev=\d+/.test(line),
      "contributions snapshot log",
    );
    await waitForLog(
      (line) => line.includes("[extensions]") && line.includes("contributions snapshot gen=1"),
      "window host snapshot relay log",
    );
    // Static declarations belong to Window Host (§16.1): it reads manifests to build the static table and hands only legal, compatible extension declarations to the extension process.
    // The static table contains every plugin in the plugin manifests (the isolated HOME also has built-in plugins without extension); only 2 extensions are legal and compatible.
    const staticTableLine = await waitForLog(
      (line) =>
        line.includes("[extensions]") &&
        /static table rev=\d+ plugins=\d+ extensions=2 /.test(line),
      "the window host should build the static table from every inventory plugin",
    );
    evidence.staticTableLog = staticTableLine;
    expect(Number(/plugins=(\d+)/.exec(staticTableLine)?.[1])).toBeGreaterThanOrEqual(
      PLUGINS.length,
    );
    evidence.declarationsLog = await waitForLog(
      (line) =>
        line.includes("[extensions]") && line.includes("declarations pushed gen=1 extensions=2"),
      "the window host should push only valid, compatible extensions",
    );
    // An unknown slot id only logs a diagnostic; an entry referencing an undeclared view only makes itself unavailable (never handed to the extension process).
    evidence.ignoredSlotLog = await waitForLog(
      (line) =>
        line.includes("manifest ignored e2e-ext-status@inline") &&
        line.includes('slots["future.slot"]'),
      "an unknown slot id should be ignored with a diagnostic",
    );
    evidence.unusableItemLog = await waitForLog(
      (line) => line.includes("E2E_EXT_UNUSABLE_ITEM not-declared"),
      "the unusable item should not reach the extension host",
    );

    // Clicking executes the command: scoped to the current session (the warmed-up session for a draft), and the extension writes text into that session.
    await clickSlot(STATUS_ITEM);
    await waitForSlotText(STATUS_ITEM, "E2E #1");
    evidence.commandLog = await waitForLog(
      (line) => line.includes("E2E_EXT_COMMAND_RUN") && line.includes("clicks=1"),
      "command run log",
    );
    expect(evidence.commandLog).toContain("scope=session");

    // Runtime guardrails: ctx frozen, process.exit intercepted, undeclared ids throw not-declared, uncaught errors attributed to the plugin.
    const guardLines = (await readMainLog()).slice(logCursor);
    evidence.guards = guardLines.filter((line) =>
      /E2E_EXT_(CTX_FROZEN|EXIT_BLOCKED|NOT_DECLARED)|E2E_EXT_UNCAUGHT/.test(line),
    );
    expect(guardLines.some((line) => line.includes("E2E_EXT_CTX_FROZEN true"))).toBe(true);
    expect(guardLines.some((line) => line.includes("E2E_EXT_EXIT_BLOCKED internal"))).toBe(true);
    expect(guardLines.some((line) => line.includes("E2E_EXT_NOT_DECLARED not-declared"))).toBe(
      true,
    );
    await waitForLog(
      (line) =>
        line.includes("[e2e-ext-status@inline] uncaught exception") &&
        line.includes("E2E_EXT_UNCAUGHT"),
      "uncaught error should be logged with the plugin id",
    );

    // (e) Environment variables are only the allowlisted keys, plus the network variables injected by the settings page. Proxy, No Proxy and CA are not in the allowlist and only come from
    // the settings page (same as the CLI): in capture mode WDIO writes its own proxy and CA into the isolated HOME's setting.json, so they can
    // appear here. "None at all when the settings page is left empty" is asserted by PLM-EXT-H3 (plugin-extension-network).
    const envLine = await waitForLog((line) => line.includes("E2E_EXT_ENV_KEYS"), "env keys log");
    const envKeys = JSON.parse(
      envLine.slice(envLine.indexOf("[", envLine.indexOf("E2E_EXT_ENV_KEYS"))),
    ) as string[];
    evidence.envKeys = envKeys;
    const unexpected = envKeys.filter(
      (key) =>
        !ENV_ALLOWLIST.has(key) &&
        !PLATFORM_INJECTED_ENV.has(key) &&
        !SETTINGS_NETWORK_ENV.has(key),
    );
    evidence.envNotAllowlisted = envKeys.filter((key) => !ENV_ALLOWLIST.has(key));
    expect(unexpected).toEqual([]);
    expect(envKeys.some((key) => /OTEL|TELEMETRY|OAUTH|SECRET|TOKEN|BIGMODEL/i.test(key))).toBe(
      false,
    );
    expect(envKeys).toContain("SPARK_PROCESS_LABEL");

    // (d) The launch page's "Extensions" section: illegal manifest (hover carries the field path), incompatible version, unavailable entry.
    await openLauncher();
    await $(`[data-testid="${TID_SIDE_PANE_EXTENSIONS}"]`).waitForExist({ timeout: 15000 });
    const assertProblemRows = (problems: LauncherRow[]) => {
      const invalid = findRow(problems, "extension-problem:e2e-ext-invalid@inline");
      const incompatible = findRow(problems, "extension-problem:e2e-ext-incompatible@inline");
      const unusableItem = findRow(problems, "extension-problem:e2e-ext-status@inline");
      expect(invalid?.text).toContain("清单非法");
      expect(invalid?.title).toContain("extension.contributes.commands[0].titel");
      expect(incompatible?.text).toContain("版本不兼容");
      expect(incompatible?.title).toContain("^2.0.0");
      // An unavailable entry only affects itself: the same plugin's composer.status and launch page entries work as usual.
      expect(unusableItem?.text).toContain("清单非法");
      expect(unusableItem?.title).toContain(BROKEN_ITEM_PATH);
    };
    const problems = await readLauncherRows(TID_SIDE_PANE_EXTENSION_PROBLEM);
    evidence.problems = problems;
    assertProblemRows(problems);
    // Static entries: while the extension process runs, they are plain "Open" rows.
    const panelRunning = findRow(
      await readLauncherRows(TID_SIDE_PANE_EXTENSION_VIEW_ITEM),
      `extension-view:${PANEL_ITEM}`,
    );
    evidence.panelRowRunning = panelRunning;
    expect(panelRunning?.text).toContain("E2E 状态面板");
    expect(panelRunning?.text).not.toContain("扩展已停止");

    // (g) Dark and light themes, Chinese and English screenshots: the slot and the launch page section (the section sits at the bottom of the launch page, scroll it into view first).
    await browser.execute((testId) => {
      document.querySelector(`[data-testid="${testId}"]`)?.scrollIntoView({ block: "center" });
    }, TID_SIDE_PANE_EXTENSIONS);
    const screenshots: string[] = [];
    for (const [locale, theme] of [
      ["zh-CN", "zai-light"],
      ["zh-CN", "zai-dark"],
      ["en-US", "zai-light"],
      ["en-US", "zai-dark"],
    ] as const) {
      await setPluginPresentation({ locale, theme, width: 1400, height: 900 });
      screenshots.push(await capturePluginManualReview(CASE_ID, `slots-${locale}-${theme}`));
    }
    evidence.screenshots = screenshots;

    // When the toolbar narrows, extension entries collapse first (icon only): whenever any other level collapses, extension entries must already be collapsed.
    // 900px can still fit the full toolbar on some Windows environments; use a narrower viewport to establish the overflow precondition and keep the collapse assertion.
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 500, height: 900 });
    await browser.waitUntil(
      async () =>
        browser.execute(
          (testId) =>
            Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)).every(
              (element) => element.dataset.composerCompact === "true",
            ),
          TID_EXTENSION_COMPOSER_STATUS,
        ),
      { timeout: 10000, timeoutMsg: "extension items should collapse first in a narrow toolbar" },
    );
    const collapse = await browser.execute(() =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-composer-collapse-priority]")).map(
        (element) => ({
          priority: element.dataset.composerCollapsePriority,
          compact: element.dataset.composerCompact ?? null,
        }),
      ),
    );
    evidence.narrowCollapse = collapse;
    screenshots.push(await capturePluginManualReview(CASE_ID, "composer-narrow-zh-CN-zai-light"));
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });

    // (b) Kill the extension process: it restarts at gen + 1, and the slot text is set again by the extension (dynamic values clear with the process).
    const first = await readStatusState();
    evidence.gen1Pid = first.pid;
    process.kill(first.pid, "SIGKILL");
    await waitForLog(
      (line) =>
        line.includes("[extension-host] gen=1 extension host exited") &&
        line.includes("intent=crash"),
      "gen=1 exit should be logged as a crash",
    );
    await waitForGenRunning(2);
    await browser.waitUntil(async () => (await readStatusState()).pid !== first.pid, {
      timeout: 30000,
      timeoutMsg: "extension should activate again in the new process",
    });
    await waitForSlotText(STATUS_ITEM, READY_TEXT);

    // (c) Hang: a dead-loop command is judged hung and restarted after about 15 seconds (counts against the budget).
    const hangStartedAt = Date.now();
    await waitForSlotText(HANG_ITEM, HANG_TEXT);
    await clickSlot(HANG_ITEM);
    await waitForLog(
      (line) => line.includes("[extension-host] gen=2 unresponsive"),
      "busy loop should be detected",
      30000,
    );
    evidence.hangDetectedMs = Date.now() - hangStartedAt;
    expect(evidence.hangDetectedMs as number).toBeLessThan(25000);
    await waitForGenRunning(3);
    await waitForSlotText(HANG_ITEM, HANG_TEXT);

    // 3rd crash: the last automatic restart, backoff 4s.
    await clickSlot(HANG_ITEM);
    await waitForLog(
      (line) => line.includes("[extension-host] gen=3 restarting in 4000ms (restart 3/3)"),
      "the third crash should use the last backoff step",
      30000,
    );
    await waitForGenRunning(4);
    await waitForSlotText(HANG_ITEM, HANG_TEXT);

    // 4th crash: more than 3 automatic restarts within 5 minutes, the budget is exhausted, the extension process stops.
    await clickSlot(HANG_ITEM);
    await waitForLog(
      (line) => line.includes("[extension-host] gen=4 status=stopped"),
      "crash budget should be exhausted",
      30000,
    );
    await waitForSlotText(STATUS_ITEM, null);
    await openLauncher();
    await $(`[data-testid="${TID_SIDE_PANE_EXTENSIONS_STOPPED}"]`).waitForExist({ timeout: 15000 });
    evidence.stoppedRow = await browser.execute(
      (testId) => document.querySelector(`[data-testid="${testId}"]`)?.textContent ?? "",
      TID_SIDE_PANE_EXTENSIONS_STOPPED,
    );
    expect(evidence.stoppedRow).toContain("扩展已停止");
    expect(await $(`[data-testid="${TID_SIDE_PANE_EXTENSIONS_STOPPED}"]`).isDisplayed()).toBe(true);
    // After the extension process stops, static declarations work as usual (§16.1): problem rows are all there; entries targeting the extension still show but are unavailable,
    // with the label 「扩展已停止」 ("Extension stopped") and the action changed to 「重新加载」 ("Reload").
    const stoppedProblems = await readLauncherRows(TID_SIDE_PANE_EXTENSION_PROBLEM);
    evidence.problemsWhileStopped = stoppedProblems;
    assertProblemRows(stoppedProblems);
    const panelStopped = findRow(
      await readLauncherRows(TID_SIDE_PANE_EXTENSION_VIEW_ITEM),
      `extension-view:${PANEL_ITEM}`,
    );
    evidence.panelRowStopped = panelStopped;
    expect(panelStopped?.text).toContain("E2E 状态面板");
    expect(panelStopped?.text).toContain("扩展已停止");
    expect(panelStopped?.text).toContain("重新加载");
    await browser.execute((testId) => {
      document.querySelector(`[data-testid="${testId}"]`)?.scrollIntoView({ block: "center" });
    }, TID_SIDE_PANE_EXTENSIONS_STOPPED);
    for (const [locale, theme] of [
      ["zh-CN", "zai-light"],
      ["en-US", "zai-dark"],
    ] as const) {
      await setPluginPresentation({ locale, theme, width: 1400, height: 900 });
      screenshots.push(await capturePluginManualReview(CASE_ID, `stopped-${locale}-${theme}`));
    }
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });

    // The command center's 「重新加载扩展」 ("Reload extension"): clears the budget and restarts, usable even while stopped.
    await runReloadFromCommandCenter();
    await waitForLog(
      (line) => line.includes("reload requested; crash budget reset"),
      "reload should reach the supervisor",
    );
    await waitForGenRunning(5);
    await waitForSlotText(STATUS_ITEM, READY_TEXT);
    await $(`[data-testid="${TID_SIDE_PANE_EXTENSIONS_STOPPED}"]`).waitForExist({
      reverse: true,
      timeout: 15000,
    });
    // Reloading re-reads the static table; once the extension process recovers, the entry returns to 「打开」 ("Open").
    await waitForLog(
      (line) => line.includes("[extensions]") && /static table rev=\d+ .*\(reload\)/.test(line),
      "reload should re-read the static table",
    );
    const panelReloaded = findRow(
      await readLauncherRows(TID_SIDE_PANE_EXTENSION_VIEW_ITEM),
      `extension-view:${PANEL_ITEM}`,
    );
    evidence.panelRowReloaded = panelReloaded;
    expect(panelReloaded?.text).not.toContain("扩展已停止");

    // (f) Quit the app: the extension process ends within the quit convergence, leaving no residual process.
    const last = await readStatusState();
    evidence.gen5Pid = last.pid;
    let aliveAfterQuit: boolean | null = null;
    await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE, {
      afterElectronProcessExit: () => {
        aliveAfterQuit = isAlive(last.pid);
      },
    });
    evidence.aliveAfterQuit = aliveAfterQuit;
    expect(aliveAfterQuit).toBe(false);
    evidence.disposeLog = await waitForLog(
      (line) =>
        line.includes("[extension-host] gen=5 extension host exited") &&
        line.includes("intent=dispose"),
      "gen=5 should exit through the quit barrier",
    );
    evidence.lifecycle = (await readMainLog())
      .slice(logCursor)
      .filter((line) =>
        /status=|forked|paired|exited|unresponsive|budget|reload|activated|snapshot|static table|declarations|manifest/.test(
          line,
        ),
      );
  });
});
