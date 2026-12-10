// PLM-EXT-P2C: the plugin group composer.mention of the input box's `@` panel (docs/plugins/extension-host.md §16.6).
// Isolated HOME: two pure-JS fixture plugins (test/e2e/fixtures/fs/plugins/plugin-extension-mention/) copied into the E2E HOME,
// loaded via plugins.dirs in ~/.spark/cli/config.json:
// - e2e-ext-mention (extension): the entry items point to the extension command search. The shorter the query, the slower the command returns (1.5 more seconds per missing character),
//   so fast typing makes stale results arrive late, verifying only the latest one is used.
// - e2e-mcp-mention (MCP only): the entry docs point to the app-visible tool mention_search, which CLI plugins/mentionItems calls.
//   The first call pops an approval in the session: deny first (the group shows an error), then 「始终允许」 ("Always allow") (candidates appear, no more asking).
// Sending uses replay: the prepare round and the insert round match plugin-extension-mention.json by their own markers;
// assert the provider request carries the selected candidate's insertText verbatim.
// Runtime evidence: Main logs ([extensions] / [extension-host] / the fixture's E2E_MENTION_*), the `@` panel DOM,
// the input box's canonical markdown (Lexical E2E bridge), the MCP server's call records, and provider request captures.
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { TID_PROMPT_SUGGESTION_PANEL, TID_V4_COMPOSER_INPUT } from "@spark/shared/test-ids";
import { DEFAULT_WORKSPACE, clearAppData, getE2EAppDataPaths } from "#e2e/helpers/desktop-app";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart-runtime";
import { createExtensionLog, writePluginDirsConfig } from "#e2e/helpers/extension-host-views";
import { waitForUpstreamNetworkCapture } from "#e2e/helpers/upstream-capture";
import {
  approveV4PermissionAlways,
  clickV4Send,
  clickV4SlashOption,
  denyV4PermissionWithFeedback,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4Pane,
  waitForV4PermissionDialog,
} from "#e2e/helpers/v4-conversation";
import {
  capturePluginManualReview,
  requirePluginManualReview,
  setPluginPresentation,
} from "#e2e/helpers/plugin-management-lifecycle";

const CASE_ID = "PLM-EXT-P2C";
// WDIO runs with packages/desktop as cwd; paths resolve against cwd and stay valid after the spec is promoted and moved.
const FIXTURE_ROOT = resolve(
  process.cwd(),
  "test/e2e/fixtures/fs/plugins/plugin-extension-mention",
);
const PLUGINS = ["e2e-ext-mention", "e2e-mcp-mention"];
const EXT_PLUGIN = "e2e-ext-mention@inline";
const MCP_PLUGIN = "e2e-mcp-mention@inline";
const EXT_ITEM = `${EXT_PLUGIN}/items`;
const MCP_ITEM = `${MCP_PLUGIN}/docs`;
const EXT_SECTION = `extension:${EXT_ITEM}`;
const MCP_SECTION = `extension:${MCP_ITEM}`;
// The query picks letters unlikely to match file, session or plugin names, leaving only the plugin group in the `@` panel.
const SLOW_QUERY = "qx";
const FAST_QUERY = "qxjv";
const CHOSEN = `ext:${EXT_ITEM}:${FAST_QUERY}-2`;
const CHOSEN_INSERT = `E2E_MENTION_INSERT[${FAST_QUERY}#2]`;
// The MCP group's three queries: deny, always allow, and no more asking after allowing.
const MCP_DENIED_QUERY = "jzq";
const MCP_ALLOWED_QUERY = "jzqk";
const MCP_AGAIN_QUERY = "jzqkw";
const SETUP_PROMPT = `E2E_EXT_MENTION_SETUP: Reply with exactly "upstream-e2e-ok" and no other text.`;
const REPLY_PROMPT = `Reply with exactly "upstream-e2e-ok" and no other text.`;

const evidence: Record<string, unknown> = {};
const log = createExtensionLog();

function fixtureHome(): string {
  return join(getE2EAppDataPaths().homeDir, "fixtures", "extension-mention");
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
}

interface MentionGroupReading {
  panelOpen: boolean;
  header: string | null;
  status: string | null;
  statusText: string;
  options: Array<{ id: string; text: string }>;
}

/** Read one group in the `@` panel: group name, status row (loading / error) and candidate rows (by data-section-id). */
async function readMentionGroup(sectionId: string): Promise<MentionGroupReading> {
  return browser.execute(
    (panelTestId, id) => {
      const panel = document.querySelector<HTMLElement>(`[data-testid="${panelTestId}"]`);
      const rows = Array.from(
        panel?.querySelectorAll<HTMLElement>("[data-section-id]") ?? [],
      ).filter((element) => element.dataset.sectionId === id);
      const header = rows.find((element) =>
        element.dataset.testid?.startsWith("prompt-suggestion-section"),
      );
      const status = rows.find((element) => element.dataset.status);
      return {
        panelOpen: Boolean(panel),
        header: header?.textContent ?? null,
        status: status?.dataset.status ?? null,
        statusText: status?.textContent ?? "",
        options: rows
          .filter((element) => element.dataset.optionId)
          .map((element) => ({
            id: element.dataset.optionId ?? "",
            text: element.textContent ?? "",
          })),
      };
    },
    TID_PROMPT_SUGGESTION_PANEL,
    sectionId,
  );
}

async function waitForMentionGroup(
  sectionId: string,
  predicate: (group: MentionGroupReading) => boolean,
  message: string,
  timeout = 30000,
): Promise<MentionGroupReading> {
  let latest: MentionGroupReading | null = null;
  try {
    await browser.waitUntil(
      async () => {
        latest = await readMentionGroup(sectionId);
        return predicate(latest);
      },
      { timeout, interval: 200, timeoutMsg: message },
    );
  } catch (error) {
    const sections = await browser.execute(
      (panelTestId) => [
        ...new Set(
          Array.from(
            document
              .querySelector(`[data-testid="${panelTestId}"]`)
              ?.querySelectorAll<HTMLElement>("[data-section-id]") ?? [],
          ).map((element) => element.dataset.sectionId ?? ""),
        ),
      ],
      TID_PROMPT_SUGGESTION_PANEL,
    );
    await capturePluginManualReview(CASE_ID, `group-missing-${sectionId.split("/").pop()}`).catch(
      () => undefined,
    );
    throw new Error(`${message}: ${JSON.stringify({ latest, sections })}`, { cause: error });
  }
  return latest!;
}

/** The input box's canonical markdown (what gets sent) and the plugin mention block. */
async function readComposer(): Promise<{ markdown: string; chips: string[] }> {
  return browser.execute((inputTestId) => {
    const input = document.querySelector<HTMLElement>(`[data-testid="${inputTestId}"]`);
    const bridge = (input as HTMLElement & { __forgeLexicalInputE2E?: { getText: () => string } })
      ?.__forgeLexicalInputE2E;
    return {
      markdown: bridge?.getText() ?? "",
      chips: Array.from(
        input?.querySelectorAll<HTMLElement>('[data-mention-category="extensions"]') ?? [],
      ).map((element) => element.textContent ?? ""),
    };
  }, TID_V4_COMPOSER_INPUT);
}

/** Type after moving the cursor to the end of the input box (the editor already regained focus in a rAF after selecting the candidate). */
async function typeAtComposerEnd(text: string): Promise<void> {
  await focusAppWindow();
  await browser.execute((inputTestId) => {
    const input = document.querySelector<
      HTMLElement & { __forgeLexicalInputE2E?: { focus: () => void } }
    >(`[data-testid="${inputTestId}"]`);
    input?.__forgeLexicalInputE2E?.focus();
  }, TID_V4_COMPOSER_INPUT);
  await browser.keys(text.split(""));
}

async function readMcpCalls(): Promise<Array<{ event: string; query?: string }>> {
  const raw = await readFile(join(fixtureHome(), "e2e-mcp-mention-calls.jsonl"), "utf8").catch(
    () => "",
  );
  return raw
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { event: string; query?: string });
}

/**
 * Make the page always treat itself as focused (CDP Emulation.setFocusEmulationEnabled), and wait for the document to gain focus.
 * The `@` panel only opens while the editor has a selection, and keyboard selection on the approval card also needs focus.
 * Fix reason: other E2E runs in parallel on the same machine (other worktrees) steal the foreground, the editor focus falls through, and the panel never opens
 * (runtime evidence: document.hasFocus() === false, activeElement is body; after switching to the foreground it is immediately stolen again).
 * Focus emulation does not depend on the operating system's foreground window and does not compete with other runs.
 */
async function focusAppWindow(): Promise<void> {
  await browser.electron.execute(async (electron) => {
    const window = electron.BrowserWindow.getAllWindows().find(
      (candidate) => !candidate.isDestroyed() && candidate.isVisible(),
    );
    if (!window) throw new Error("no visible app window");
    if (!window.webContents.debugger.isAttached()) window.webContents.debugger.attach("1.3");
    await window.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", {
      enabled: true,
    });
  });
  await browser.waitUntil(() => browser.execute(() => document.hasFocus()), {
    timeout: 15000,
    interval: 300,
    timeoutMsg: "the page should have focus under focus emulation",
  });
}

/**
 * Write the `@` query with the cursor at the end. Clear, focus, then write, one frame each:
 * Fix reason: focusing with old text present makes the browser restore the cursor to its old position, and the trigger computes a half query from the text before the cursor
 * (runtime logs: when reopening `@jzq` after approval, the extension first receives q="jz"), so the tool entry pops an extra approval.
 * Focusing after clearing has no `@`, so nothing is queried; the final setText lets Lexical place the selection at the end.
 */
async function writeMentionQuery(query: string): Promise<void> {
  await focusAppWindow();
  const written = await browser.executeAsync(
    (inputTestId, text, done: (result?: string) => void) => {
      const input = document.querySelector<
        HTMLElement & {
          __forgeLexicalInputE2E?: { focus: () => void; setText: (value: string) => void };
        }
      >(`[data-testid="${inputTestId}"]`);
      const bridge = input?.__forgeLexicalInputE2E;
      if (!input?.isContentEditable || !bridge) {
        done("not-editable");
        return;
      }
      bridge.setText("");
      requestAnimationFrame(() => {
        bridge.focus();
        requestAnimationFrame(() => {
          bridge.setText(text);
          done("ok");
        });
      });
    },
    TID_V4_COMPOSER_INPUT,
    `@${query}`,
  );
  if (written !== "ok") {
    throw new Error(`the composer should accept the @ query ${query}: ${written}`);
  }
}

/** After writing the `@` query, wait for the panel to open; if it does not open, attach the focus and input box state and take a screenshot for diagnosis. */
async function setMentionQuery(query: string): Promise<void> {
  await writeMentionQuery(query);
  try {
    await browser.waitUntil(
      () =>
        browser.execute(
          (panelTestId) => Boolean(document.querySelector(`[data-testid="${panelTestId}"]`)),
          TID_PROMPT_SUGGESTION_PANEL,
        ),
      { timeout: 15000, interval: 200, timeoutMsg: `the @ panel should open for ${query}` },
    );
  } catch (error) {
    const state = await browser.execute((inputTestId) => {
      const input = document.querySelector<HTMLElement>(`[data-testid="${inputTestId}"]`);
      return {
        hasFocus: document.hasFocus(),
        active: (document.activeElement as HTMLElement | null)?.dataset.testid ?? null,
        inComposer: Boolean(input?.contains(document.activeElement)),
        editable: input?.isContentEditable ?? null,
        anchor: window.getSelection()?.anchorNode?.textContent ?? null,
        anchorOffset: window.getSelection()?.anchorOffset ?? null,
        composers: document.querySelectorAll(`[data-testid="${inputTestId}"]`).length,
      };
    }, TID_V4_COMPOSER_INPUT);
    await capturePluginManualReview(CASE_ID, `panel-missing-${query}`).catch(() => undefined);
    throw new Error(`@ panel did not open: ${JSON.stringify(state)}`, { cause: error });
  }
}

/**
 * The approval card replaces the input box, and switching language or theme closes the panel; reopen with the same query. The key is unchanged, nothing is resent, and the existing results show directly.
 */
const reopenMentionQuery = setMentionQuery;

async function capture(label: string): Promise<string> {
  await browser.pause(300);
  return capturePluginManualReview(CASE_ID, label);
}

describe("PLM-EXT-P2C 输入框 @ 面板的插件分组", () => {
  after(async () => {
    await writeFile(
      join(process.env.SPARK_E2E_ARTIFACT_DIR ?? process.cwd(), "plm-ext-p2c-evidence.json"),
      JSON.stringify(evidence, null, 2),
    ).catch(() => undefined);
    await clearAppData();
  });

  it("MCP 工具分组（先跑：之后的查询不再弹审批）：首次调用在会话里弹审批，拒绝显示组内错误，始终允许后显示候选项", async function () {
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
      "the mention extension should activate",
      60000,
    );
    evidence.staticTable = await log.waitFor(
      (line) => line.includes("[extensions]") && /static table rev=\d+ .*items=/.test(line),
      "the window host should read the static table",
    );
    // Send a message first so the draft becomes a formal session: 「始终允许本项目」 ("Always allow for this project") is written into project rules only in a persisted session.
    // Runtime evidence: after choosing 「始终允许本项目」 ("Always allow for this project") in a draft (warmed-up session), the CLI logs
    // `Project permission update skipped without persisted session`, and the same session's next call still asks.
    await sendV4Prompt(SETUP_PROMPT);
    const session = await waitForV4Pane(
      (snapshot) =>
        Boolean(snapshot.sessionId && snapshot.sessionId !== "draft") &&
        snapshot.timelineText.includes("upstream-e2e-ok"),
      "the setup message should create a session",
      60000,
    );
    evidence.sessionId = session.sessionId;
    // The MCP server starts with the session: wait for the session to list its tools before querying, otherwise the first query fails because the tool is not listed yet.
    await browser.waitUntil(
      async () => (await readMcpCalls()).some((call) => call.event === "listed"),
      {
        timeout: 60000,
        interval: 500,
        timeoutMsg: "the session should list the mention MCP tools",
      },
    );

    // (b1) Deny: the group shows 「已拒绝调用插件工具」 ("Plugin tool call denied"); the extension group is unaffected.
    await writeMentionQuery(MCP_DENIED_QUERY);
    await waitForV4PermissionDialog();
    await capture("mcp-mention-approval-zh-CN-zai-light");
    await focusAppWindow();
    expect(await denyV4PermissionWithFeedback("")).toBe(true);
    evidence.deniedLog = await log.waitFor(
      (line) =>
        line.includes("mention items error") &&
        line.includes(`entry=${MCP_ITEM}`) &&
        line.includes("code=plugin_mention_tool_denied"),
      "the window host should report the denied tool call",
    );
    // The panel closes when the approval card replaces the input box; reopening the panel with the same query does not resend and shows the denial result directly.
    await reopenMentionQuery(MCP_DENIED_QUERY);
    const denied = await waitForMentionGroup(
      MCP_SECTION,
      (group) => group.status === "notice",
      "the MCP group should show the denied state",
    );
    evidence.deniedGroup = denied;
    expect(denied.header).toContain("E2E 文档");
    expect(denied.statusText).toContain("已拒绝调用插件工具");
    const extensionBesideDenied = await waitForMentionGroup(
      EXT_SECTION,
      (group) => group.options.length === 3,
      "the extension group should still show its candidates",
    );
    evidence.extensionBesideDenied = extensionBesideDenied.options.map((option) => option.id);
    expect(
      await waitForV4PermissionDialog(2000)
        .then(() => true)
        .catch(() => false),
    ).toBe(false);
    await capture("mcp-mention-denied-zh-CN-zai-light");
    await setPluginPresentation({ locale: "en-US", theme: "zai-dark", width: 1400, height: 900 });
    await reopenMentionQuery(MCP_DENIED_QUERY);
    await waitForMentionGroup(
      MCP_SECTION,
      (group) => group.statusText.includes("denied"),
      "the denied state should follow en-US",
    );
    await capture("mcp-mention-denied-en-US-zai-dark");
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });

    // (b2) Always allow: candidates appear; later queries no longer ask.
    await writeMentionQuery(MCP_ALLOWED_QUERY);
    await waitForV4PermissionDialog();
    await focusAppWindow();
    await approveV4PermissionAlways();
    await reopenMentionQuery(MCP_ALLOWED_QUERY);
    const allowed = await waitForMentionGroup(
      MCP_SECTION,
      (group) =>
        group.options.some((option) => option.id === `ext:${MCP_ITEM}:${MCP_ALLOWED_QUERY}-1`),
      "the MCP group should show the tool's candidates after approval",
    );
    evidence.allowedGroup = allowed;
    await setMentionQuery(MCP_AGAIN_QUERY);
    const again = await waitForMentionGroup(
      MCP_SECTION,
      (group) =>
        group.options.some((option) => option.id === `ext:${MCP_ITEM}:${MCP_AGAIN_QUERY}-1`),
      "the next query should not ask again",
    );
    evidence.againGroup = again;
    expect(
      await waitForV4PermissionDialog(1000)
        .then(() => true)
        .catch(() => false),
    ).toBe(false);
    for (const [locale, theme] of [
      ["zh-CN", "zai-light"],
      ["en-US", "zai-dark"],
    ] as const) {
      await setPluginPresentation({ locale, theme, width: 1400, height: 900 });
      await reopenMentionQuery(MCP_AGAIN_QUERY);
      await waitForMentionGroup(
        MCP_SECTION,
        (group) => (group.header ?? "").includes(locale === "en-US" ? "E2E docs" : "E2E 文档"),
        `the MCP group title should follow ${locale}`,
      );
      await capture(`mcp-mention-items-${locale}-${theme}`);
    }
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });
    const calls = await readMcpCalls();
    evidence.mcpCalls = calls;
    // The denied call never reached the server; the two approved ones did.
    expect(calls.filter((call) => call.event === "call").map((call) => call.query)).toEqual([
      MCP_ALLOWED_QUERY,
      MCP_AGAIN_QUERY,
    ]);
    evidence.lifecycle = (await log.lines()).filter((line) =>
      /static table|mention items|E2E_MENTION|activated in/.test(line),
    );
  });

  it("扩展命令分组：快速输入只采用最新结果，选中插入 insertText，发送后请求里有原文", async function () {
    this.timeout(600000);

    // (a1) Slow query: the command receives { query: "qx" } and answers only 3 seconds later. Before the result comes back the group has no qx candidates
    // (the previous case already queried, so the group holds the last adopted result; with no result it shows loading).
    const linesBeforeSlow = (await log.lines()).length;
    await setMentionQuery(SLOW_QUERY);
    evidence.slowQueryLog = await log.waitFor(
      (line) => line.includes(`E2E_MENTION_QUERY q="${SLOW_QUERY}"`),
      "the extension command should receive the slow query",
    );
    expect(String(evidence.slowQueryLog)).toContain("scope=session");
    const pending = await readMentionGroup(EXT_SECTION);
    evidence.pendingGroup = pending;
    expect(pending.header).toContain("E2E 条目");
    expect(pending.options.some((option) => option.id.includes(`:${SLOW_QUERY}-`))).toBe(false);
    await capture("mention-pending-zh-CN-zai-light");

    // (a2) Fast typing: the new query returns immediately, and the group shows its candidates.
    await setMentionQuery(FAST_QUERY);
    const fast = await waitForMentionGroup(
      EXT_SECTION,
      (group) => group.options.some((option) => option.id === CHOSEN),
      "the extension group should show the latest query's candidates",
    );
    evidence.fastGroup = fast;
    expect(fast.options.map((option) => option.id)).toEqual(
      [1, 2, 3].map((n) => `ext:${EXT_ITEM}:${FAST_QUERY}-${n}`),
    );

    // (a3) The old query's result arrives late: it is dropped, and the group still shows the newest query's candidates.
    evidence.slowDoneLog = await log.waitFor(
      (line) => line.includes(`E2E_MENTION_DONE q="${SLOW_QUERY}"`),
      "the slow query should finish after the fast one",
    );
    const queryOrder = (await log.lines())
      .slice(linesBeforeSlow)
      .filter((line) => line.includes("E2E_MENTION_"));
    evidence.queryOrder = queryOrder;
    const fastDone = queryOrder.findIndex((line) =>
      line.includes(`E2E_MENTION_DONE q="${FAST_QUERY}"`),
    );
    const slowDone = queryOrder.findIndex((line) =>
      line.includes(`E2E_MENTION_DONE q="${SLOW_QUERY}"`),
    );
    expect(fastDone).toBeGreaterThanOrEqual(0);
    expect(slowDone).toBeGreaterThan(fastDone);
    // Each input sends exactly one query (no empty-string query when the panel first opens).
    expect(
      queryOrder
        .filter((line) => line.includes("E2E_MENTION_QUERY"))
        .map((line) => /q="([^"]*)"/.exec(line)?.[1]),
    ).toEqual([SLOW_QUERY, FAST_QUERY]);
    // A late result travels back to the Renderer through Window Host: wait a short while before reading, confirming it did not overwrite anything.
    await browser.pause(1500);
    const afterStale = await readMentionGroup(EXT_SECTION);
    evidence.afterStaleGroup = afterStale;
    expect(afterStale.options.map((option) => option.id)).toEqual(fast.options.map((o) => o.id));
    for (const [locale, theme] of [
      ["zh-CN", "zai-light"],
      ["zh-CN", "zai-dark"],
      ["en-US", "zai-light"],
      ["en-US", "zai-dark"],
    ] as const) {
      await setPluginPresentation({ locale, theme, width: 1400, height: 900 });
      await reopenMentionQuery(FAST_QUERY);
      await waitForMentionGroup(
        EXT_SECTION,
        (group) =>
          (group.header ?? "").includes(locale === "en-US" ? "E2E items" : "E2E 条目") &&
          group.options.length === 3,
        `the extension group title should follow ${locale}`,
      );
      await capture(`mention-items-${locale}-${theme}`);
    }
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });
    await reopenMentionQuery(FAST_QUERY);
    await waitForMentionGroup(
      EXT_SECTION,
      (group) => group.options.some((option) => option.id === CHOSEN),
      "the extension group should still be open",
    );

    // (a4) Select: the mention block is inserted, and the input box's markdown is the insertText verbatim (followed by a space).
    await focusAppWindow();
    expect(await clickV4SlashOption(CHOSEN)).toBe(true);
    await browser.waitUntil(async () => (await readComposer()).markdown === `${CHOSEN_INSERT} `, {
      timeout: 10000,
      timeoutMsg: `the composer markdown should be the insertText: ${JSON.stringify(await readComposer())}`,
    });
    const composer = await readComposer();
    evidence.composerAfterChoose = composer;
    expect(composer.chips).toEqual([`E2E ${FAST_QUERY} #2`]);
    await capture("mention-chip-zh-CN-zai-light");

    // (a5) Send (replay): the provider request carries the insertText verbatim.
    await typeAtComposerEnd(REPLY_PROMPT);
    await browser.waitUntil(
      async () => (await readComposer()).markdown === `${CHOSEN_INSERT} ${REPLY_PROMPT}`,
      {
        timeout: 10000,
        timeoutMsg: `the composer should hold the chip and the prompt: ${JSON.stringify(await readComposer())}`,
      },
    );
    await clickV4Send();
    const request = await waitForUpstreamNetworkCapture(CHOSEN_INSERT);
    evidence.requestPath = request.path;
    // The request body is JSON: quotes in the prompt are escaped, so compare with the same escaping.
    expect(JSON.stringify(request.requestJson)).toContain(
      JSON.stringify(`${CHOSEN_INSERT} ${REPLY_PROMPT}`).slice(1, -1),
    );
    await waitForV4Pane(
      (snapshot) =>
        snapshot.timelineText.includes(`E2E ${FAST_QUERY} #2`) ||
        snapshot.timelineText.includes(CHOSEN_INSERT),
      "the sent message with the mention should appear in the timeline",
      60000,
    );
    await capture("mention-sent-zh-CN-zai-light");
  });
});
