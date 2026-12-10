// PLM-EXT-P2B: plugin entries - the main navigation nav.primary and the file viewer file.viewer (docs/plugins/extension-host.md §16.3-§16.5).
// Isolated HOME: two pure-JS fixture plugins (test/e2e/fixtures/fs/plugins/plugin-extension-entries/) copied into the E2E HOME,
// loaded via plugins.dirs in ~/.spark/cli/config.json:
// - e2e-ext-entries (extension): a view entry for nav.primary; file.viewer opens a view for .E2EVIEW (uppercase, verifying case insensitivity).
// - e2e-mcp-viewer (MCP App only): a surface entry for nav.primary; file.viewer opens a page for .e2edoc and calls open_document.
// The formal session is created with replay: the prompt carries upstream-e2e-ok, matching plugin-extension-entries-1 in plugin-extension-entries.json.
// Runtime evidence: Main logs ([extension-host] / [extensions] / [extension-slots] / the fixture's E2E_ENTRY_*),
// the DOM of the view and the MCP App page, and the call records written by the MCP server.
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { TID_NAV_PRIMARY_ITEM, TID_WORKSPACE_FILE_TREE_ROW, testId } from "@spark/shared/test-ids";
import { DEFAULT_WORKSPACE, clearAppData, getE2EAppDataPaths } from "#e2e/helpers/desktop-app";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart-runtime";
import {
  createExtensionLog,
  openLauncher,
  readActiveSidePaneTab,
  waitForViewPage,
  waitForViewPane,
  writePluginDirsConfig,
} from "#e2e/helpers/extension-host-views";
import { openProjectFileTree } from "#e2e/helpers/project-sidebar";
import {
  approveV4Permission,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";
import {
  capturePluginManualReview,
  requirePluginManualReview,
  setPluginPresentation,
} from "#e2e/helpers/plugin-management-lifecycle";

const CASE_ID = "PLM-EXT-P2B";
// WDIO runs with packages/desktop as cwd; paths resolve against cwd and stay valid after the spec is promoted and moved.
const FIXTURE_ROOT = resolve(
  process.cwd(),
  "test/e2e/fixtures/fs/plugins/plugin-extension-entries",
);
const PLUGINS = ["e2e-ext-entries", "e2e-mcp-viewer"];
const EXT_PLUGIN = "e2e-ext-entries@inline";
const MCP_PLUGIN = "e2e-mcp-viewer@inline";
const NAV_VIEW_ITEM = `${EXT_PLUGIN}/nav`;
const NAV_SURFACE_ITEM = `${MCP_PLUGIN}/panel`;
const NAV_VIEW = `${EXT_PLUGIN}/nav`;
const FILE_VIEW = `${EXT_PLUGIN}/file`;
const FILE_DIR = "e2e-entries";
const VIEW_FILE = `${FILE_DIR}/notes.e2eview`;
const DOC_FILE = `${FILE_DIR}/report.e2edoc`;
const XLSX_FILE = `${FILE_DIR}/sheet.xlsx`;
const PROMPT = `E2E_EXT_ENTRIES: Reply with exactly "upstream-e2e-ok" and no other text.`;

const evidence: Record<string, unknown> = {};
const log = createExtensionLog();

function fixtureHome(): string {
  return join(getE2EAppDataPaths().homeDir, "fixtures", "extension-entries");
}

async function seedFixtures(): Promise<void> {
  const target = fixtureHome();
  await mkdir(target, { recursive: true });
  for (const name of PLUGINS) {
    await cp(join(FIXTURE_ROOT, name), join(target, name), { recursive: true, force: true });
  }
  await writePluginDirsConfig(
    PLUGINS.map((name) => join(target, name)),
    PLUGINS.map((name) => `${name}@inline`),
  );
  const dir = join(DEFAULT_WORKSPACE, FILE_DIR);
  await mkdir(dir, { recursive: true });
  await writeFile(join(DEFAULT_WORKSPACE, VIEW_FILE), "E2E extension viewer file\n");
  await writeFile(join(DEFAULT_WORKSPACE, DOC_FILE), "E2E MCP App viewer file\n");
  // The content is not a real xlsx: only routing is verified (falls back to the built-in preview when the official panel is not in the E2E profile).
  await writeFile(join(DEFAULT_WORKSPACE, XLSX_FILE), "not a real workbook\n");
}

interface NavItem {
  id: string;
  target: string;
  text: string;
  stopped: boolean;
  label: string;
  /** A nav entry has no selected state: it must not carry aria-pressed (only "Automation" and "Plugin market" have one). */
  pressable: boolean;
}

async function readNavItems(): Promise<NavItem[]> {
  return browser.execute(
    (itemTestId) =>
      Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${itemTestId}"]`)).map(
        (element) => ({
          id: element.dataset.extensionItem ?? "",
          target: element.dataset.extensionTarget ?? "",
          text: element.textContent ?? "",
          stopped: element.dataset.extensionHostStopped === "true",
          label: element.getAttribute("aria-label") ?? "",
          pressable: element.hasAttribute("aria-pressed"),
        }),
      ),
    TID_NAV_PRIMARY_ITEM,
  );
}

async function waitForNavItems(
  predicate: (items: NavItem[]) => boolean,
  message: string,
  timeout = 30000,
): Promise<NavItem[]> {
  let items: NavItem[] = [];
  await browser.waitUntil(
    async () => {
      items = await readNavItems();
      return predicate(items);
    },
    { timeout, interval: 300, timeoutMsg: `${message}: ${JSON.stringify(items)}` },
  );
  return items;
}

/** Before screenshots, move the pointer to the window's top-left corner: the file tree entry would keep the project row's hover card open and block the view. */
async function capture(label: string): Promise<string> {
  await browser.action("pointer").move({ x: 2, y: 2, origin: "viewport" }).perform();
  await browser.pause(300);
  return capturePluginManualReview(CASE_ID, label);
}

/** Expected order of nav entries: compare titles by the renderer's sort rule for the same language, breaking ties by plugin id (§16.4). */
async function expectedNavOrder(items: NavItem[], locale: string): Promise<string[]> {
  return browser.execute(
    (entries, lang) =>
      [...entries]
        .sort(
          (a, b) =>
            a.text.localeCompare(b.text, lang) ||
            (a.id.split("/")[0]! < b.id.split("/")[0]! ? -1 : 1),
        )
        .map((entry) => entry.id),
    items.map((item) => ({ id: item.id, text: item.text })),
    locale,
  );
}

async function clickNavItem(itemId: string): Promise<void> {
  const clicked = await browser.execute(
    (itemTestId, id) => {
      const element = document.querySelector<HTMLElement>(
        `[data-testid="${itemTestId}"][data-extension-item="${id}"]`,
      );
      element?.click();
      return Boolean(element);
    },
    TID_NAV_PRIMARY_ITEM,
    itemId,
  );
  expect(clicked).toBe(true);
}

/** Whether the left main navigation's 「插件市场」 ("Plugin market") button is selected: used to confirm a nav entry did not switch the main view. */
async function readMainView(): Promise<{ pluginStore: boolean; automations: boolean }> {
  return browser.execute(() => ({
    pluginStore:
      document
        .querySelector('[data-testid="plugin-store-sidebar-open"]')
        ?.getAttribute("aria-pressed") === "true",
    automations:
      document
        .querySelector('[data-testid="automations-open"], [data-testid="sidebar-automations-open"]')
        ?.getAttribute("aria-pressed") === "true",
  }));
}

/** The body dataset of the E2E MCP panel page across all sandbox guests (there may be several copies while tabs are kept alive). */
async function readMcpPanelPages(): Promise<Array<Record<string, string>>> {
  return (await browser.electron.execute(async (electron) => {
    const pages: Array<Record<string, string>> = [];
    for (const guest of electron.webContents.getAllWebContents()) {
      if (guest.isDestroyed() || !guest.getURL().startsWith("spark-sandbox://")) continue;
      for (const frame of guest.mainFrame.framesInSubtree) {
        if (!frame.url.startsWith("spark-sandbox://plugin-")) continue;
        const dataset = (await frame
          .executeJavaScript(
            `document.querySelector("h1")?.textContent === "E2E MCP panel" ? { ...document.body.dataset } : null`,
          )
          .catch(() => null)) as Record<string, string> | null;
        if (dataset) pages.push(dataset);
      }
    }
    return pages;
  })) as Array<Record<string, string>>;
}

async function waitForMcpPanelPage(
  predicate: (page: Record<string, string>) => boolean,
  message: string,
  timeout = 60000,
): Promise<Record<string, string>> {
  let pages: Array<Record<string, string>> = [];
  let found: Record<string, string> | undefined;
  await browser.waitUntil(
    async () => {
      pages = await readMcpPanelPages();
      found = pages.find(predicate);
      return Boolean(found);
    },
    { timeout, interval: 500, timeoutMsg: `${message}: ${JSON.stringify(pages)}` },
  );
  return found!;
}

async function clickFileTreeRow(relativePath: string): Promise<void> {
  const path = join(DEFAULT_WORKSPACE, relativePath);
  await browser.waitUntil(
    () =>
      browser.execute(
        (id) => {
          const row = Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).find(
            (element) => element.dataset.testid === id && element.getBoundingClientRect().width > 0,
          );
          row?.scrollIntoView({ block: "center" });
          row?.click();
          return Boolean(row);
        },
        testId(TID_WORKSPACE_FILE_TREE_ROW, path),
      ),
    { timeout: 15000, interval: 300, timeoutMsg: `file tree row not found: ${relativePath}` },
  );
}

/** Return to the file manager tab (opening the viewer replaced the current tab with the viewer). */
async function activateFileManagerTab(): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute(() => {
        const tab = document.querySelector<HTMLElement>('[data-side-pane-tab-id^="file-manager"]');
        tab?.click();
        return Boolean(tab);
      }),
    { timeout: 15000, interval: 300, timeoutMsg: "file manager tab should exist" },
  );
}

async function readMcpViewerCalls(): Promise<Array<{ tool: string; path: string }>> {
  const raw = await readFile(join(fixtureHome(), "e2e-mcp-viewer-calls.jsonl"), "utf8").catch(
    () => "",
  );
  return raw
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { tool: string; path: string });
}

/** Wait for open_document to reach the MCP server; approve any permission request that appears midway (page tool calls are granted by the session permission rules). */
async function waitForOpenDocument(path: string): Promise<void> {
  const deadline = Date.now() + 60000;
  let approvals = 0;
  for (;;) {
    if ((await readMcpViewerCalls()).some((call) => call.path === path)) break;
    if (Date.now() > deadline) throw new Error(`open_document did not reach the server: ${path}`);
    const permissionOpen = await browser.execute(() =>
      Array.from(document.querySelectorAll<HTMLElement>('[role="listbox"]')).some((element) =>
        /Permission required|需要权限/.test(element.getAttribute("aria-label") ?? ""),
      ),
    );
    if (permissionOpen) {
      await approveV4Permission();
      approvals += 1;
    }
    await browser.pause(500);
  }
  evidence.openDocumentApprovals = approvals;
}

async function readExtensionHostPid(): Promise<{ pid: number; activatedAt: number }> {
  return JSON.parse(await readFile(join(fixtureHome(), "e2e-ext-entries-state.json"), "utf8")) as {
    pid: number;
    activatedAt: number;
  };
}

/** Kill the extension process repeatedly until the crash budget is exhausted (§12.1: backoff 1s, 2s, 4s, stopping after the 4th crash). Returns the stopped log line. */
async function stopExtensionHost(): Promise<string> {
  const linesBefore = (await log.lines()).length;
  for (let crash = 1; crash <= 4; crash += 1) {
    const state = await readExtensionHostPid();
    process.kill(state.pid, "SIGKILL");
    if (crash === 4) break;
    await browser.waitUntil(
      async () => {
        const next = await readExtensionHostPid().catch(() => state);
        return next.activatedAt > state.activatedAt;
      },
      { timeout: 60000, interval: 500, timeoutMsg: `the extension host should restart (${crash})` },
    );
  }
  let stopped = "";
  await browser.waitUntil(
    async () => {
      stopped =
        (await log.lines())
          .slice(linesBefore)
          .find((line) => /\[extension-host\] gen=\d+ status=stopped/.test(line)) ?? "";
      return Boolean(stopped);
    },
    {
      timeout: 60000,
      interval: 500,
      timeoutMsg: "the extension host should stop after the budget",
    },
  );
  return stopped;
}

describe("PLM-EXT-P2B 插件入口：主导航与文件查看器", () => {
  after(async () => {
    await writeFile(
      join(process.env.SPARK_E2E_ARTIFACT_DIR ?? process.cwd(), "plm-ext-p2b-evidence.json"),
      JSON.stringify(evidence, null, 2),
    ).catch(() => undefined);
    await clearAppData();
  });

  it("主导航：视图与 MCP App 条目、根草稿与正式会话、扩展进程停止", async function () {
    this.timeout(600000);
    requirePluginManualReview();
    expect(process.env.E2E_PROVIDER_CAPTURE_MODE).toBe("replay");
    await seedFixtures();
    await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE, {
      afterElectronProcessExit: () => log.mark(),
    });
    await prepareV4ConversationE2E();
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });
    await log.waitFor(
      (line) => line.includes(`[${EXT_PLUGIN}] activated in`),
      "the entries extension should activate",
      60000,
    );
    evidence.staticTable = await log.waitFor(
      (line) => line.includes("[extensions]") && /static table rev=\d+ .*items=/.test(line),
      "the window host should read the static table",
    );

    // (a) Both nav entries sit after "Plugin market", sorted by title; screenshots in dark and light themes, Chinese and English.
    const zhItems = await waitForNavItems(
      (items) =>
        items.some((item) => item.id === NAV_VIEW_ITEM) &&
        items.some((item) => item.id === NAV_SURFACE_ITEM),
      "nav.primary should list both fixture entries",
    );
    evidence.navItemsZh = zhItems;
    expect(zhItems.find((item) => item.id === NAV_VIEW_ITEM)?.text).toContain("E2E 导航视图");
    expect(zhItems.find((item) => item.id === NAV_SURFACE_ITEM)?.text).toContain("E2E MCP 面板");
    expect(zhItems.map((item) => item.id)).toEqual(await expectedNavOrder(zhItems, "zh-CN"));
    evidence.navAfterPluginStore = await browser.execute((itemTestId) => {
      const store = document.querySelector('[data-testid="plugin-store-sidebar-open"]');
      const first = document.querySelector(`[data-testid="${itemTestId}"]`);
      return Boolean(
        store && first && store.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING,
      );
    }, TID_NAV_PRIMARY_ITEM);
    expect(evidence.navAfterPluginStore).toBe(true);
    const screenshots: string[] = [];
    for (const [locale, theme] of [
      ["zh-CN", "zai-light"],
      ["zh-CN", "zai-dark"],
      ["en-US", "zai-light"],
      ["en-US", "zai-dark"],
    ] as const) {
      await setPluginPresentation({ locale, theme, width: 1400, height: 900 });
      const items = await waitForNavItems(
        (current) =>
          locale === "en-US"
            ? current.some((item) => item.text.includes("E2E nav view"))
            : current.some((item) => item.text.includes("E2E 导航视图")),
        `nav.primary titles should follow ${locale}`,
      );
      evidence[`navItems-${locale}`] = items.map((item) => item.text);
      expect(items.map((item) => item.id)).toEqual(await expectedNavOrder(items, locale));
      screenshots.push(await capture(`nav-${locale}-${theme}`));
    }
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });

    // (b) Navigate → extension view tab; the main view does not switch and there is no selected state.
    await clickNavItem(NAV_VIEW_ITEM);
    const navPane = await waitForViewPane(
      NAV_VIEW,
      (pane) => pane.phase === "running" && pane.displayed,
      "the nav view tab should be running",
    );
    evidence.navViewPane = navPane;
    const navPage = await waitForViewPage(
      NAV_VIEW,
      (page) => page.dataset.ready === "1",
      "the nav view page should render",
    );
    evidence.navViewPage = navPage.dataset;
    expect(navPage.dataset.viewId).toBe("nav");
    expect(navPage.dataset.inputKind).toBe("");
    expect(await readActiveSidePaneTab()).toBe(`extension-view:${NAV_VIEW}`);
    expect(await readMainView()).toEqual({ pluginStore: false, automations: false });
    evidence.navViewOpenLog = await log.waitFor(
      (line) => line.includes("E2E_ENTRY_VIEW_OPEN view=nav") && line.includes("input=null"),
      "the nav view instance should open without input",
    );
    expect((await readNavItems()).every((item) => !item.pressable)).toBe(true);
    screenshots.push(await capture("nav-view-zh-CN-zai-light"));

    // (c) Navigate → MCP App page, root draft path: clicking while parked on the plugin market (a session with no conversation pane)
    // first enters the root draft, returns to the conversation, then opens the page once the warmed-up session is ready.
    await browser.execute(() =>
      document.querySelector<HTMLElement>('[data-testid="plugin-store-sidebar-open"]')?.click(),
    );
    await browser.waitUntil(async () => (await readMainView()).pluginStore, {
      timeout: 15000,
      timeoutMsg: "the plugin store main view should open",
    });
    await clickNavItem(NAV_SURFACE_ITEM);
    evidence.draftSurfaceLog = await log.waitFor(
      (line) =>
        line.includes("[extension-slots] open surface") &&
        line.includes(NAV_SURFACE_ITEM.split("/")[0]!) &&
        line.includes('"path":"draft"'),
      "the surface entry should take the root draft path",
    );
    await browser.waitUntil(async () => !(await readMainView()).pluginStore, {
      timeout: 15000,
      timeoutMsg: "the root draft path should return to the conversation",
    });
    await waitForV4Pane((snapshot) => snapshot.sessionId === "draft", "the pane should be a draft");
    const draftPage = await waitForMcpPanelPage(
      (page) => page.ready === "1",
      "the MCP App page should open in the root draft",
    );
    evidence.draftPanelPage = draftPage;
    const draftTab = (await readActiveSidePaneTab()) ?? "";
    evidence.draftPanelTab = draftTab;
    expect(draftTab.startsWith("plugin-ui:")).toBe(true);
    expect(draftTab).toContain(encodeURIComponent(MCP_PLUGIN));
    screenshots.push(await capture("nav-surface-draft-zh-CN-zai-light"));

    // (d) Navigate → MCP App page, formal session: after sending a replay message, open it in the focused pane's formal session.
    await sendV4Prompt(PROMPT);
    const session = await waitForV4Pane(
      (snapshot) => Boolean(snapshot.sessionId && snapshot.sessionId !== "draft"),
      "the draft should become a session after the first send",
      60000,
    );
    const sessionId = session.sessionId ?? "";
    evidence.sessionId = sessionId;
    await openLauncher();
    expect((await readActiveSidePaneTab())?.startsWith("plugin-ui:")).toBe(false);
    await clickNavItem(NAV_SURFACE_ITEM);
    evidence.sessionSurfaceLog = await log.waitFor(
      (line) =>
        line.includes("[extension-slots] open surface") &&
        line.includes('"path":"session"') &&
        line.includes(sessionId),
      "the surface entry should open in the focused session",
    );
    await browser.waitUntil(
      async () => {
        const active = (await readActiveSidePaneTab()) ?? "";
        return active.startsWith("plugin-ui:") && active.includes(encodeURIComponent(sessionId));
      },
      { timeout: 20000, timeoutMsg: "the MCP App tab should belong to the session" },
    );
    evidence.sessionPanelTab = await readActiveSidePaneTab();
    await waitForMcpPanelPage((page) => page.ready === "1", "the session MCP App page should run");

    // (h) Extension process stopped: kill the extension process repeatedly until the budget is exhausted. The view entry shows 「扩展已停止」 ("Extension stopped") and 「重新加载」 ("Reload"),
    // while the MCP App entry opens its page as usual (the assertion moved here from P2a).
    evidence.stoppedLog = await stopExtensionHost();
    const stoppedItems = await waitForNavItems(
      (items) => items.some((item) => item.id === NAV_VIEW_ITEM && item.stopped),
      "the view entry should show the stopped state",
    );
    evidence.stoppedNavItems = stoppedItems;
    const stoppedView = stoppedItems.find((item) => item.id === NAV_VIEW_ITEM)!;
    expect(stoppedView.text).toContain("E2E 导航视图");
    expect(stoppedView.text).toContain("已停止");
    expect(stoppedView.text).toContain("重新加载");
    expect(stoppedView.label).toContain("扩展已停止");
    expect(stoppedItems.find((item) => item.id === NAV_SURFACE_ITEM)?.stopped).toBe(false);
    for (const [locale, theme] of [
      ["zh-CN", "zai-light"],
      ["en-US", "zai-dark"],
    ] as const) {
      await setPluginPresentation({ locale, theme, width: 1400, height: 900 });
      screenshots.push(await capture(`nav-stopped-${locale}-${theme}`));
    }
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });
    await openLauncher();
    await clickNavItem(NAV_SURFACE_ITEM);
    await browser.waitUntil(
      async () => ((await readActiveSidePaneTab()) ?? "").startsWith("plugin-ui:"),
      { timeout: 20000, timeoutMsg: "the MCP App entry should still open while stopped" },
    );
    await waitForMcpPanelPage(
      (page) => page.ready === "1",
      "the MCP App page should still run while the extension host is stopped",
    );
    evidence.surfaceWhileStoppedTab = await readActiveSidePaneTab();
    // Clicking the stopped view entry = reload: clears the budget and restarts, and the entry returns to its normal state.
    await clickNavItem(NAV_VIEW_ITEM);
    evidence.reloadLog = await log.waitFor(
      (line) => line.includes("reload requested; crash budget reset"),
      "the stopped entry should reload the extension host",
    );
    await waitForNavItems(
      (items) => items.some((item) => item.id === NAV_VIEW_ITEM && !item.stopped),
      "the view entry should recover after reload",
      60000,
    );
    evidence.navScreenshots = screenshots;
  });

  it("文件查看器：view 与 surface 查看器、.xlsx 路由与扩展进程停止", async function () {
    this.timeout(600000);
    const screenshots: string[] = [];
    // (e) file.viewer's view: .e2eview (manifest writes .E2EVIEW) → extension view tab, one per file, view.input carrying the file.
    await openProjectFileTree(DEFAULT_WORKSPACE);
    await clickFileTreeRow(FILE_DIR);
    await clickFileTreeRow(VIEW_FILE);
    const fileTabId = `extension-view:${FILE_VIEW}:file:${VIEW_FILE}`;
    await browser.waitUntil(async () => (await readActiveSidePaneTab()) === fileTabId, {
      timeout: 20000,
      timeoutMsg: `the file viewer tab should open: ${fileTabId}`,
    });
    const filePane = await waitForViewPane(
      FILE_VIEW,
      (pane) => pane.phase === "running" && pane.displayed,
      "the file viewer tab should be running",
    );
    evidence.fileViewPane = filePane;
    const filePage = await waitForViewPage(
      FILE_VIEW,
      (page) => page.dataset.ready === "1",
      "the file viewer page should render",
    );
    evidence.fileViewPage = filePage.dataset;
    expect(filePage.dataset.viewId).toBe("file");
    expect(filePage.dataset.inputKind).toBe("file");
    expect(filePage.dataset.inputPath).toBe(VIEW_FILE);
    expect(filePage.dataset.inputWorkspace).toBe(DEFAULT_WORKSPACE);
    evidence.fileTabTitle = await browser.execute(
      (id) => document.querySelector(`[data-side-pane-tab-id="${id}"]`)?.textContent ?? "",
      fileTabId,
    );
    expect(evidence.fileTabTitle).toContain("notes.e2eview");
    evidence.fileViewOpenLog = await log.waitFor(
      (line) =>
        line.includes("E2E_ENTRY_VIEW_OPEN view=file") && line.includes(`"path":"${VIEW_FILE}"`),
      "the file viewer instance should receive view.input",
    );
    screenshots.push(await capture("file-view-zh-CN-zai-light"));

    // (f) file.viewer's surface: .e2edoc → MCP App page (one tab per file); once the page is ready the host calls open_document.
    await activateFileManagerTab();
    await clickFileTreeRow(DOC_FILE);
    await waitForOpenDocument(DOC_FILE);
    evidence.mcpViewerCalls = await readMcpViewerCalls();
    const docPage = await waitForMcpPanelPage(
      (page) => page.openedPath === DOC_FILE,
      "the MCP App viewer page should receive the open_document result",
    );
    evidence.docPanelPage = docPage;
    const docTab = (await readActiveSidePaneTab()) ?? "";
    evidence.docPanelTab = docTab;
    expect(docTab.startsWith("plugin-ui:")).toBe(true);
    expect(docTab).toContain("report.e2edoc");
    screenshots.push(await capture("file-surface-zh-CN-zai-light"));

    // (g) .xlsx still goes through the built-in official route first: the official spreadsheets plugin takes over, and the plugin-declared viewer does not.
    // Fix reason: this assertion was originally written as "no official plugin, fall back", because the dev machine repo root's local
    // .spark/config.json disabled the official plugin and entered E2E via project config discovery
    // (the "Known issues" section of docs/testing/conversation-session-e2e-development-workflow.md). In a clean environment the official plugin
    // is enabled by default, and the correct behavior is the official route opening the spreadsheets page.
    await activateFileManagerTab();
    const linesBeforeXlsx = (await log.lines()).length;
    await clickFileTreeRow(XLSX_FILE);
    await browser.waitUntil(
      async () => String((await readActiveSidePaneTab()) ?? "").includes("spreadsheets%40forge"),
      { timeout: 30000, timeoutMsg: ".xlsx should open in the official spreadsheets page" },
    );
    evidence.xlsxActiveTab = await readActiveSidePaneTab();
    const xlsxLines = (await log.lines())
      .slice(linesBeforeXlsx)
      .filter((line) => line.includes("file viewer"));
    evidence.xlsxLines = xlsxLines;
    expect(String(evidence.xlsxActiveTab).startsWith("plugin-ui:")).toBe(true);
    expect(xlsxLines.some((line) => line.includes("file viewer routed"))).toBe(false);

    // Extension process stopped: the view viewer cannot open and does not join selection; .e2eview falls back to the built-in preview (inside the file manager tab).
    evidence.stoppedAgainLog = await stopExtensionHost();
    await waitForNavItems(
      (items) => items.some((item) => item.id === NAV_VIEW_ITEM && item.stopped),
      "the view entry should show the stopped state again",
    );
    await activateFileManagerTab();
    const linesBeforeStoppedView = (await log.lines()).length;
    await clickFileTreeRow(VIEW_FILE);
    await browser.waitUntil(
      async () => String(await readActiveSidePaneTab()).startsWith("file-manager"),
      { timeout: 15000, timeoutMsg: "the .e2eview file should stay in the file manager preview" },
    );
    evidence.viewFileWhileStoppedTab = await readActiveSidePaneTab();
    expect(
      (await log.lines())
        .slice(linesBeforeStoppedView)
        .some((line) => line.includes("file viewer routed")),
    ).toBe(false);
    await clickNavItem(NAV_VIEW_ITEM);
    await waitForNavItems(
      (items) => items.some((item) => item.id === NAV_VIEW_ITEM && !item.stopped),
      "the view entry should recover after the second reload",
      60000,
    );
    evidence.fileScreenshots = screenshots;
    evidence.lifecycle = (await log.lines()).filter((line) =>
      /status=|static table|declarations|view prepared|view opened|open surface|file viewer|E2E_ENTRY|office-viewer/.test(
        line,
      ),
    );
  });
});
