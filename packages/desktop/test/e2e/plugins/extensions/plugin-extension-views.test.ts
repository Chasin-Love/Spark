// PLM-EXT-2B: extension views, context composition and generation rate (docs/plugins/extension-host.md §7.2, §8, §9, §10, §15, §16.11).
// Isolated HOME: fixture plugins are copied into the E2E HOME and loaded via plugins.dirs in ~/.spark/cli/config.json.
// Messages are sent through replay: E2E_PROVIDER_REPLAY_FIXTURE_PATH points to common.json and plugin-extension-views.json,
// and the prompt carries E2E_SLOW_STREAM, matching the existing controlled slow stream (one text segment at 8s / 16s / 24s, ending at 90s).
// Runtime evidence comes from Main logs (the [extension-host] / [extensions] prefixes and the fixture-written E2E_VIEW_*) and the view page DOM.
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { TID_CHAT_CONTEXT_USAGE_TRIGGER, TID_TASK_ITEM, testId } from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  getE2EAppDataPaths,
  setCurrentElectronRendererContentSize,
} from "#e2e/helpers/desktop-app";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart-runtime";
import {
  clickSlot,
  closeActiveSidePaneTab,
  createExtensionLog,
  openLauncher,
  openLauncherView,
  readActiveSidePaneTab,
  readSlot,
  readViewPane,
  waitForSlot,
  waitForViewPage,
  waitForViewPane,
  writePluginDirsConfig,
} from "#e2e/helpers/extension-host-views";
import {
  UPSTREAM_PROVIDER_ID,
  UPSTREAM_SECONDARY_MODEL,
  ensureUpstreamModelForE2E,
} from "#e2e/helpers/upstream-provider";
import {
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  sendV4Prompt,
  switchV4Model,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";
import {
  capturePluginManualReview,
  requirePluginManualReview,
  setPluginPresentation,
} from "#e2e/helpers/plugin-management-lifecycle";

const CASE_ID = "PLM-EXT-2B";
// WDIO runs with packages/desktop as cwd; paths resolve against cwd and stay valid after the spec is promoted and moved.
const FIXTURE_ROOT = resolve(process.cwd(), "test/e2e/fixtures/fs/plugins/plugin-extension-views");
const PLUGINS = ["e2e-ext-view", "e2e-ext-factory"];
const VIEW_PLUGIN = "e2e-ext-view@inline";
const CONTEXT_VIEW = `${VIEW_PLUGIN}/context`;
const FACTORY_VIEW = "e2e-ext-factory@inline/factory";
const TPS_ITEM = `${VIEW_PLUGIN}/tps`;
const SILENT_ITEM = `${VIEW_PLUGIN}/silent`;
/** The usage reported by provider-basic's slow-stream fixture (same as the original PLM-EXT-2C). */
const SLOW_STREAM_USAGE = { input: 120, output: 12 };
const PROMPT = `E2E_SLOW_STREAM E2E_EXT_VIEW_TPS: Reply with exactly "deepseek-e2e-ok" and no other text.`;

const evidence: Record<string, unknown> = {};
const log = createExtensionLog();

/** The "used" figure of the App input box's usage ring: the first number in the aria-label 「上下文已用 N / 总量 M」 / "Context usage N of M". */
async function readComposerContextUsed(): Promise<number | null> {
  const label = await browser.execute(
    (id) =>
      document.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.getAttribute("aria-label"),
    TID_CHAT_CONTEXT_USAGE_TRIGGER,
  );
  const first = label?.match(/\d[\d,.\s]*/)?.[0];
  return first ? Number(first.replace(/\D/g, "")) : null;
}

function fixtureHome(): string {
  return join(getE2EAppDataPaths().homeDir, "fixtures", "extension-views");
}

async function seedExtensionFixtures(): Promise<void> {
  const target = fixtureHome();
  await mkdir(target, { recursive: true });
  for (const name of PLUGINS) {
    await cp(join(FIXTURE_ROOT, name), join(target, name), { recursive: true, force: true });
  }
  await writePluginDirsConfig(
    PLUGINS.map((name) => join(target, name)),
    PLUGINS.map((name) => `${name}@inline`),
  );
}

/** The Renderer's screen session report logs (`[extension-slots] workbench report {...}`), in order of appearance. */
function parseWorkbenchReports(
  lines: readonly string[],
): Array<{ sessions: number; drafts: number }> {
  const marker = "[extension-slots] workbench report ";
  return lines
    .filter((line) => line.includes(marker))
    .map((line) => JSON.parse(line.slice(line.indexOf(marker) + marker.length)));
}

/** The render result the fixture page reports (the JSON after E2E_VIEW_RENDERED). */
async function readRenderedReports(): Promise<Array<Record<string, unknown>>> {
  return (await log.lines())
    .filter((line) => line.includes("E2E_VIEW_RENDERED "))
    .map((line) => JSON.parse(line.slice(line.indexOf("{", line.indexOf("E2E_VIEW_RENDERED")))));
}

describe("PLM-EXT-2B 扩展视图、context 组成与生成速率", () => {
  after(async () => {
    await writeFile(
      join(process.env.SPARK_E2E_ARTIFACT_DIR ?? process.cwd(), "plm-ext-2b-evidence.json"),
      JSON.stringify(evidence, null, 2),
    ).catch(() => undefined);
    await clearAppData();
  });

  it("草稿预演、换模型、生成速率、views.open、写法二与扩展进程换代", async function () {
    this.timeout(600000);
    requirePluginManualReview();
    expect(process.env.E2E_PROVIDER_CAPTURE_MODE).toBe("replay");
    await seedExtensionFixtures();
    await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE, {
      afterElectronProcessExit: () => log.mark(),
    });
    await prepareV4ConversationE2E();
    await setCurrentElectronRendererContentSize(1400, 900);
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });
    await log.waitFor(
      (line) => line.includes(`[${VIEW_PLUGIN}] activated in`),
      "the view fixture should activate",
      60000,
    );
    evidence.notDeclared = await log.waitFor(
      (line) => line.includes("E2E_VIEW_OPEN_NOT_DECLARED"),
      "views.open with an undeclared id should fail locally",
    );
    expect(evidence.notDeclared).toContain("E2E_VIEW_OPEN_NOT_DECLARED not-declared");
    await waitForSlot(TPS_ITEM, (slot) => slot.text.includes("E2E tps"), "tps slot idle text");
    // Previously asserted by PLM-EXT-2C: a slot entry whose manifest declares it but whose extension never sets text does not show (§6).
    expect(await readSlot(SILENT_ITEM)).toBeNull();

    // (a) Draft: open the view from the launch page's "Extensions" section; the tab shows the first request's rehearsal.
    await openLauncherView(`${VIEW_PLUGIN}/open-view`);
    const pane = await waitForViewPane(
      CONTEXT_VIEW,
      (item) => item.phase === "running" && item.displayed,
      "context view should be running",
    );
    evidence.draftPane = pane;
    expect(pane.scope).toBe("session");
    expect(pane.gen).toBe("1");
    // The open callback of style one (§16.11): called once when the instance opens, with a scope matching the tab.
    evidence.didOpen = await log.waitFor(
      (line) => line.includes(`E2E_VIEW_DID_OPEN instance=${pane.instance}`),
      "onDidOpen should run when the view instance opens",
    );
    expect(evidence.didOpen).toContain("scope=session");
    const draftPage = await waitForViewPage(
      CONTEXT_VIEW,
      (page) => page.dataset.phase === "draft-preview",
      "the draft view should show the draft preview",
    );
    evidence.draftPage = draftPage;
    const categories = (draftPage.dataset.categories ?? "").split(",");
    expect(categories).toContain("system_prompt");
    expect(categories).toContain("system_tool_schemas");
    // Previously asserted by PLM-EXT-2C: context.get's categories carry entries (tool names, skill names, instruction files).
    evidence.draftItems = draftPage.dataset.items;
    expect(Number(draftPage.dataset.items)).toBeGreaterThan(0);
    const draftReport = (await readRenderedReports()).find(
      (report) => report.phase === "draft-preview",
    );
    evidence.draftReport = draftReport;
    expect(Number(draftReport?.systemPromptTokens)).toBeGreaterThan(0);
    expect(Number(draftReport?.systemToolTokens)).toBeGreaterThan(0);
    const draftSessionId = draftPage.dataset.sessionId ?? "";
    expect(draftSessionId).toMatch(/^sess_/);
    // The rehearsal has no side effects: the draft stays a draft, and the task list has no such session.
    const afterPreview = await getV4PaneSnapshot();
    evidence.afterPreviewPane = afterPreview.sessionId;
    expect(afterPreview.sessionId === null || afterPreview.sessionId === "draft").toBe(true);
    expect(await $(`[data-testid="${testId(TID_TASK_ITEM, draftSessionId)}"]`).isExisting()).toBe(
      false,
    );
    expect(await readActiveSidePaneTab()).toBe(`extension-view:${CONTEXT_VIEW}`);

    // (b) Switching models in the draft: Window Host re-issues a context.onDidChange, and the view re-rehearses with the new model.
    const firstModel = draftPage.dataset.model ?? "";
    await ensureUpstreamModelForE2E(UPSTREAM_SECONDARY_MODEL);
    await switchV4Model(UPSTREAM_PROVIDER_ID, UPSTREAM_SECONDARY_MODEL, "");
    const switchedPage = await waitForViewPage(
      CONTEXT_VIEW,
      (page) => page.dataset.model === UPSTREAM_SECONDARY_MODEL,
      "the view should show the newly selected draft model",
    );
    evidence.modelSwitch = { from: firstModel, to: switchedPage.dataset.model };
    expect(switchedPage.dataset.phase).toBe("draft-preview");
    expect(firstModel).not.toBe(UPSTREAM_SECONDARY_MODEL);
    evidence.draftModelChangeLog = await log.waitFor(
      (line) => line.includes("context changed by draft model"),
      "the window host should report the draft model change",
    );

    // (c) Send a message: during streaming composer.status shows the estimated tok/s, switching to the exact value afterwards.
    // Also capture the draft first-send handoff: from sending to the pane becoming a formal session, this session stays in the screen session report the whole time (§16.11).
    const linesBeforeSend = (await log.lines()).length;
    await sendV4Prompt(PROMPT);
    const streaming = await waitForSlot(
      TPS_ITEM,
      (slot) => slot.label.includes("E2E_TPS streaming"),
      "composer.status should show a streaming tok/s",
      90000,
    );
    evidence.streaming = streaming;
    expect(streaming.text).toMatch(/\d+\.\d{2} tok\/s/);
    // During streaming the contribution table only moves incrementally: record the current snapshot log line count and compare at the end.
    const snapshotLinesBefore = (await log.lines()).filter((line) =>
      line.includes("contributions snapshot"),
    ).length;
    const final = await waitForSlot(
      TPS_ITEM,
      (slot) => slot.label.includes("E2E_TPS final"),
      "composer.status should switch to the final tok/s",
      150000,
    );
    evidence.final = final;
    expect(final.text).toMatch(/\d+\.\d{2} tok\/s/);
    // Previously asserted by PLM-EXT-2C: the final event carries this request's model (the one switched to in the draft), the provider's output tokens and time to first token.
    expect(final.label).toContain(UPSTREAM_SECONDARY_MODEL);
    expect(final.label).toMatch(new RegExp(`out=${SLOW_STREAM_USAGE.output} ttft=\\d+`));
    const snapshotLinesAfter = (await log.lines()).filter((line) =>
      line.includes("contributions snapshot"),
    ).length;
    evidence.snapshotLinesDuringStream = snapshotLinesAfter - snapshotLinesBefore;
    expect(snapshotLinesAfter - snapshotLinesBefore).toBe(0);
    evidence.tpsLog = (await log.lines()).filter((line) => line.includes("E2E_VIEW_TPS"));
    await waitForV4Pane(
      (snapshot) => Boolean(snapshot.sessionId && snapshot.sessionId !== "draft"),
      "the draft should become a session after the first send",
      60000,
    );
    await log.waitFor(
      (line) => line.includes('[extension-slots] workbench report {"sessions":1,"drafts":0}'),
      "the workbench report should switch from the draft to the session",
    );
    const handoffLines = (await log.lines()).slice(linesBeforeSend);
    const handoffReports = parseWorkbenchReports(handoffLines);
    evidence.handoffReports = handoffReports;
    evidence.handoffWorkbenchEvents = handoffLines.filter((line) =>
      line.includes("E2E_VIEW_WORKBENCH"),
    );
    // Before the fix: for about 260ms after the warmed-up session was promoted and before the formal sessionId arrived, the report was empty (sessions=0).
    expect(handoffReports.length).toBeGreaterThan(0);
    expect(handoffReports.every((report) => report.sessions === 1)).toBe(true);
    expect(handoffLines.some((line) => line.includes("E2E_VIEW_WORKBENCH []"))).toBe(false);
    const requestPage = await waitForViewPage(
      CONTEXT_VIEW,
      (page) =>
        page.dataset.phase === "request" && (page.dataset.categories ?? "").includes("messages"),
      "the view should refresh to the request composition with messages",
      120000,
    );
    evidence.requestPage = requestPage;
    expect(requestPage.dataset.sessionId).toBe(draftSessionId);
    // Previously asserted by PLM-EXT-2C (§11 total alignment): context.get's providerContextTokens equals the input ring's "used",
    // both computed by the CLI with the same function from the same provider usage (input + this reply's output).
    const providerPage = await waitForViewPage(
      CONTEXT_VIEW,
      (page) => page.dataset.phase === "request" && Boolean(page.dataset.providerContextTokens),
      "context.get should carry providerContextTokens after the provider usage arrives",
      120000,
    );
    let ringUsed: number | null = null;
    await browser.waitUntil(
      async () => {
        ringUsed = await readComposerContextUsed();
        return ringUsed === SLOW_STREAM_USAGE.input + SLOW_STREAM_USAGE.output;
      },
      { timeout: 30000, interval: 300, timeoutMsg: "the composer ring should show the usage" },
    );
    evidence.providerContextTokens = { page: providerPage.dataset.providerContextTokens, ringUsed };
    expect(Number(providerPage.dataset.providerContextTokens)).toBe(ringUsed);
    const afterSend = await readViewPane(CONTEXT_VIEW);
    // After the draft sends its first message, the tab is kept and the instance is not rebuilt (same session).
    expect(afterSend?.instance).toBe(pane.instance);

    // (d) Calling views.open from a command: switch to another tab first, then click composer.status, and the tab returns to the foreground.
    await openLauncher();
    expect(await readActiveSidePaneTab()).not.toBe(`extension-view:${CONTEXT_VIEW}`);
    await clickSlot(TPS_ITEM);
    await browser.waitUntil(
      async () => (await readActiveSidePaneTab()) === `extension-view:${CONTEXT_VIEW}`,
      { timeout: 20000, timeoutMsg: "views.open should focus the context view tab" },
    );
    evidence.openedByCommand = await log.waitFor(
      (line) => line.includes("E2E_VIEW_OPENED_BY_COMMAND"),
      "the command should finish after the ack",
    );
    expect(evidence.openedByCommand).toContain("scope=session");
    evidence.openAck = await log.waitFor(
      (line) => line.includes("views.open acked") && line.includes("ok=true"),
      "the window host should log the views.open ack",
    );

    // App environment (§16.11): on activation env.get returns the language the Renderer has already reported; the first event after
    // subscribing to env.onDidChange is this current value; the case receives one more after switching to zh-CN.
    const envGet = await log.waitFor(
      (line) => line.includes("E2E_VIEW_ENV_GET"),
      "env.get should settle during activation",
    );
    evidence.envGet = envGet;
    const envEvents = (await log.lines()).filter((line) => line.includes("E2E_VIEW_ENV_CHANGED"));
    evidence.envInitial = envEvents[0];
    if (envGet.includes("locale=")) {
      const activationLocale = envGet.slice(envGet.indexOf("locale=") + "locale=".length).trim();
      expect(envEvents[0]).toContain(`E2E_VIEW_ENV_CHANGED locale=${activationLocale}`);
    } else {
      // Before the Renderer has reported, env.get throws host-unavailable, and the first event is pushed when the report arrives.
      expect(envGet).toContain("E2E_VIEW_ENV_GET error=host-unavailable");
      expect(envEvents.length).toBeGreaterThan(0);
    }
    expect(envEvents.some((line) => line.includes("E2E_VIEW_ENV_CHANGED locale=zh-CN"))).toBe(true);

    // (g) Dark and light themes, Chinese and English screenshots: the view tab and composer.status.
    const linesBeforeLocaleSwitch = (await log.lines()).length;
    const screenshots: string[] = [];
    for (const [locale, theme] of [
      ["zh-CN", "zai-light"],
      ["zh-CN", "zai-dark"],
      ["en-US", "zai-light"],
      ["en-US", "zai-dark"],
    ] as const) {
      await setPluginPresentation({ locale, theme, width: 1400, height: 900 });
      // Previously asserted by PLM-EXT-2C: the page follows the host's theme and language via hostContext.
      await waitForViewPage(
        CONTEXT_VIEW,
        (page) =>
          page.dataset.phase === "request" &&
          page.dataset.locale === locale &&
          page.dataset.theme === (theme === "zai-dark" ? "dark" : "light"),
        `the view should follow ${locale} ${theme}`,
      );
      screenshots.push(await capturePluginManualReview(CASE_ID, `view-${locale}-${theme}`));
    }
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });
    // After switching the App language the extension receives env.onDidChange: first en-US, then zh-CN after switching back (only logs after the switch count).
    await browser.waitUntil(
      async () => {
        const events = (await log.lines())
          .slice(linesBeforeLocaleSwitch)
          .filter((line) => line.includes("E2E_VIEW_ENV_CHANGED"))
          .map((line) => line.slice(line.indexOf("locale=") + "locale=".length).trim());
        evidence.envSwitched = events;
        return events.join(",") === "en-US,zh-CN";
      },
      {
        timeout: 20000,
        interval: 500,
        timeoutMsg: "env.onDidChange should follow the app language",
      },
    );

    // (e) Style two: the plugin's own MCP server, activated by onView on first open.
    await openLauncherView("e2e-ext-factory@inline/open-factory");
    await waitForViewPane(
      FACTORY_VIEW,
      (item) => item.phase === "running" && item.displayed,
      "factory view should be running",
    );
    const factoryPage = await waitForViewPage(
      FACTORY_VIEW,
      (page) => page.text.includes("E2E factory pong"),
      "factory view page should call its own server",
    );
    evidence.factoryPage = factoryPage;
    expect(factoryPage.dataset.scope).toBe("session");
    await log.waitFor(
      (line) => line.includes("[e2e-ext-factory@inline] activating (onView:factory)"),
      "the factory extension should activate on view",
    );
    screenshots.push(await capturePluginManualReview(CASE_ID, "factory-zh-CN-zai-light"));

    // (f) Kill the extension process: it restarts at gen + 1, and the view tab rebuilds at the new generation.
    await browser.execute((id) => {
      document
        .querySelector<HTMLElement>(`[data-side-pane-tab-id="extension-view:${id}"]`)
        ?.click();
    }, CONTEXT_VIEW);
    const state = JSON.parse(
      await readFile(join(fixtureHome(), "e2e-ext-view-state.json"), "utf8"),
    ) as { pid: number };
    evidence.gen1Pid = state.pid;
    process.kill(state.pid, "SIGKILL");
    const rebuilt = await waitForViewPane(
      CONTEXT_VIEW,
      (item) => item.gen === "2" && item.phase === "running",
      "the view should be rebuilt with gen 2",
      60000,
    );
    evidence.rebuiltPane = rebuilt;
    expect(rebuilt.instance).not.toBe(pane.instance);
    const rebuiltPage = await waitForViewPage(
      CONTEXT_VIEW,
      (page) => page.dataset.phase === "request",
      "the rebuilt view should render the composition again",
    );
    evidence.rebuiltPage = rebuiltPage.dataset;
    screenshots.push(await capturePluginManualReview(CASE_ID, "rebuilt-gen2-zh-CN-zai-light"));
    evidence.screenshots = screenshots;

    // Previously asserted by PLM-JARVIS-2: closing the view tab removes the view from the panel; the extension receives this instance's onDidClose.
    await closeActiveSidePaneTab();
    await browser.waitUntil(async () => (await readViewPane(CONTEXT_VIEW)) === null, {
      timeout: 15000,
      interval: 300,
      timeoutMsg: "the context view should close",
    });
    evidence.viewClosed = await log.waitFor(
      (line) => line.includes(`E2E_VIEW_CLOSED instance=${rebuilt.instance}`),
      "the extension should see onDidClose for the closed view",
    );

    evidence.lifecycle = (await log.lines()).filter((line) =>
      /status=|paired|activated|snapshot|static table|declarations|view prepared|view closed|view opened|pump|views\.open|workbench report|env report|E2E_VIEW_(CONTEXT_CHANGED|WORKBENCH|CLOSED|DID_OPEN|ENV)|E2E_FACTORY/.test(
        line,
      ),
    );
  });
});
