import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname } from "node:path";
import { TID_TASK_ARCHIVE, TID_TASK_ITEM, testId } from "@spark/shared/test-ids";
import { DEFAULT_WORKSPACE, clearAppData, clickTestIdByDom } from "#e2e/helpers/desktop-app";
import { getPassiveAgentStartupWorkspacePaths } from "#e2e/helpers/passive-agent-startup-fixture";
import { waitForSuccessfulToolCallByToolCallId } from "#e2e/helpers/conversation-session-tool";
import {
  getUpstreamRequestToolNames,
  waitForUpstreamRequest,
} from "#e2e/helpers/conversation-session-network";
import {
  approveV4Permission,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4ConversationState,
  waitForV4UserMessageContaining,
} from "#e2e/helpers/v4-conversation";
import {
  openWorkspaceDraftFromSidebar,
  waitForActiveWorkspacePath,
  waitForRestoredProjects,
} from "#e2e/helpers/workspace-agent-warmup";

/**
 * Guards spec docs/browser-use/2026-08-23-browser-guest-scope-recovery-spec.md §3.4 (BGR-013 / BGR-014).
 *
 * The side pane is stored per workspace, and switching away from a workspace unmounts the Agent tab's <webview>. After the guest is destroyed main sends
 * BrowserViewReady, and the renderer mounts the tab into the hidden browser-use shell of the current workspace (W2) and restores the page; this
 * guest is managed by main and is not the current conversation, so it is muted. Afterward, when the tab is archived/deleted/closed, BrowserViewCloseTab removes only the shell of the owning
 * workspace (W1), and W2's shell remains. Return to W2 again, and the leftover shell remounts and loads the page by itself; the old implementation, when main
 * rejected the attach with `closed`, did not close the guest, and the autoplay page went unmanaged and kept making sound.
 *
 * Criteria: the request count of the fixture server, the list and muted state of live fixture guests, and whether all webview guests newly created by main after archiving
 * were closed.
 * The fixture page makes sound continuously with WebAudio, and the guest's isCurrentlyAudible is observable.
 */
const MARKER = "E2E_AGENT_TAB_WS_SWITCH";
const TOOL_NAME = "mcp__node_repl__js";
const OPEN_TOOL_CALL_ID = "toolu_e2e_agent_tab_ws_switch_open";
const CASE_TIMEOUT_MS = 300_000;
const MAX_WARMUP_TURNS = 5;

let fixtureServer: Server | null = null;
let fixtureUrl = "";
let fixtureHits = 0;

interface FixtureGuest {
  muted: boolean;
  audible: boolean;
}

describe("Agent tab 关闭后别的 workspace 的残留壳不留下出声 guest", () => {
  before(async () => {
    fixtureServer = createServer((_request, response) => {
      fixtureHits += 1;
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(
        "<!doctype html><html><head><title>Agent tab audio</title></head><body>playing" +
          "<script>const ctx = new AudioContext(); const osc = ctx.createOscillator();" +
          "osc.connect(ctx.destination); osc.start();</script></body></html>",
      );
    });
    await new Promise<void>((resolve, reject) => {
      fixtureServer?.once("error", reject);
      fixtureServer?.listen(0, "127.0.0.1", () => resolve());
    });
    const address = fixtureServer.address() as AddressInfo;
    fixtureUrl = `http://127.0.0.1:${address.port}/agent-tab-audio`;
  });

  after(async () => {
    await new Promise<void>((resolve) =>
      fixtureServer ? fixtureServer.close(() => resolve()) : resolve(),
    );
    fixtureServer = null;
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("切走时后台副本静音；归档后回到残留壳所在 workspace 没有存活 guest", async function () {
    this.timeout(CASE_TIMEOUT_MS);
    await prepareV4ConversationE2E();
    const workspacePaths = getPassiveAgentStartupWorkspacePaths(dirname(DEFAULT_WORKSPACE), 2);
    await waitForRestoredProjects(workspacePaths, 60_000);
    const workspaceA = DEFAULT_WORKSPACE;
    const workspaceB = workspacePaths[0];
    if (!workspaceB) throw new Error("workspace fixture 不完整");
    await openWorkspaceDraftFromSidebar(workspaceA);
    await waitForActiveWorkspacePath(workspaceA);

    const taskId = await warmUpUntilBrowserUseToolExposed();

    await sendV4Prompt(`${MARKER}_TURN: open one tab. E2E_BROWSER_FIXTURE_URL:${fixtureUrl}`);
    await waitForV4UserMessageContaining(`${MARKER}_TURN`);
    await approveV4Permission();
    await waitForSuccessfulToolCallByToolCallId(OPEN_TOOL_CALL_ID, [`${MARKER}_OPEN_OK`], 90_000);
    await waitForV4AssistantMessageContaining(`${MARKER}_DONE`);
    await waitForFixtureGuests(
      (guests) => guests.length === 1 && !guests[0]!.muted,
      "Agent tab 没有在当前对话打开 fixture 页面",
    );
    const hitsAfterOpen = fixtureHits;

    // BGR-013: switch to B, and the Agent tab's guest unmounts with A's shell; Ready restores the page in B's hidden shell, and this copy
    // is managed by main and is not the current conversation, so it must be muted. It is also the leftover shell that BGR-014 needs later.
    await openWorkspaceDraftFromSidebar(workspaceB);
    await waitForActiveWorkspacePath(workspaceB);
    await browser.waitUntil(() => fixtureHits > hitsAfterOpen, {
      timeout: 30_000,
      timeoutMsg: "切到 B 后 Agent tab 没有在隐藏壳里恢复页面，残留壳前提不成立",
    });
    await waitForFixtureGuests(
      (guests) => guests.length === 1 && guests[0]!.muted,
      "切到 B 后后台恢复的 Agent tab 没有静音",
    );

    // Return to the owning workspace and task: the owning shell remounts and restores the page, and the current conversation is unmuted.
    await openWorkspaceDraftFromSidebar(workspaceA);
    await waitForActiveWorkspacePath(workspaceA);
    await selectV4TaskById(taskId, 30_000);
    await waitForFixtureGuests(
      (guests) => guests.length === 1 && !guests[0]!.muted,
      "回到所属 workspace 后 Agent tab 没有恢复页面或仍被静音",
    );

    // BGR-014: after archiving main closes the tab, removing only A's shell. Switch to B, and the leftover shell remounts and creates a new guest;
    // main rejects the attach with closed, and this guest must be closed. Archive and delete go through the same main closeSession path.
    await archiveProjectTask(taskId);
    await waitForFixtureGuests((guests) => guests.length === 0, "归档后 Agent tab 的 guest 仍存活");
    await startRecordingNewWebviewGuests();
    await openWorkspaceDraftFromSidebar(workspaceB);
    await waitForActiveWorkspacePath(workspaceB);
    // First wait until the leftover shell has really created a guest, so the negative assertion is meaningful (not relying on a fixed wait duration).
    // A rejected guest may be closed before loading the fixture page, so do not judge by URL or server request count.
    await browser.waitUntil(async () => (await readRecordedWebviewGuests()).created > 0, {
      timeout: 30_000,
      timeoutMsg: "切回 B 后残留壳没有创建 guest，本用例没有走到 closed 拒绝路径",
    });
    await browser.waitUntil(async () => (await readRecordedWebviewGuests()).alive === 0, {
      timeout: 15_000,
      timeoutMsg: "tab 已关闭，残留壳创建的 guest 仍存活（不受 main 管理，会一直出声）",
    });
  });
});

/**
 * When the first-turn request is sent the session's MCP may not yet be connected, and the tool snapshot has no Browser Use.
 * Go by observable facts: only after some warm-up turn's request has exposed the Node REPL tool is the real command sent in the next turn.
 */
async function warmUpUntilBrowserUseToolExposed(): Promise<string> {
  for (let turn = 1; turn <= MAX_WARMUP_TURNS; turn += 1) {
    const marker = `${MARKER}_WARMUP_${turn}`;
    await sendV4Prompt(`${marker}: reply with the warmup marker.`);
    const query = {
      lastUserMessageIncludes: [marker],
      excludes: ["Generate a concise title", "CRITICAL: Respond with TEXT ONLY"],
    };
    await waitForUpstreamRequest(query, `预热轮 ${turn} 没有发出请求`, 60_000);
    const state = await waitForV4ConversationState(
      (snapshot) => Boolean(snapshot.taskId) && snapshot.state === "idle",
      `预热轮 ${turn} 没有结束`,
      90_000,
    );
    if ((await getUpstreamRequestToolNames(query)).includes(TOOL_NAME)) {
      return state.taskId as string;
    }
  }
  throw new Error(`${MAX_WARMUP_TURNS} 轮预热后请求仍没有暴露 ${TOOL_NAME}`);
}

/** From this moment on record the <webview> guests newly created by the main process, to observe whether the leftover shell ever created a guest. */
async function startRecordingNewWebviewGuests(): Promise<void> {
  await browser.electron.execute((electron) => {
    const store = globalThis as typeof globalThis & {
      __e2eResidualWebviewGuests?: Electron.WebContents[];
    };
    if (store.__e2eResidualWebviewGuests) return;
    const created: Electron.WebContents[] = [];
    store.__e2eResidualWebviewGuests = created;
    electron.app.on("web-contents-created", (_event, contents) => {
      if (contents.getType() === "webview") created.push(contents);
    });
  });
}

async function readRecordedWebviewGuests(): Promise<{ created: number; alive: number }> {
  return (await browser.electron.execute(() => {
    const created =
      (
        globalThis as typeof globalThis & {
          __e2eResidualWebviewGuests?: Electron.WebContents[];
        }
      ).__e2eResidualWebviewGuests ?? [];
    return {
      created: created.length,
      alive: created.filter((contents) => !contents.isDestroyed()).length,
    };
  })) as unknown as { created: number; alive: number };
}

async function readFixtureGuests(): Promise<FixtureGuest[]> {
  return (await browser.electron.execute(
    (electron, url) =>
      electron.webContents
        .getAllWebContents()
        .filter(
          (contents) =>
            !contents.isDestroyed() &&
            contents.getType() === "webview" &&
            contents.getURL() === url,
        )
        .map((contents) => ({
          muted: contents.isAudioMuted(),
          audible: contents.isCurrentlyAudible(),
        })),
    fixtureUrl,
  )) as unknown as FixtureGuest[];
}

async function waitForFixtureGuests(
  predicate: (guests: FixtureGuest[]) => boolean,
  timeoutMsg: string,
): Promise<void> {
  await browser.waitUntil(async () => predicate(await readFixtureGuests()), {
    timeout: 30_000,
    timeoutMsg,
  });
}

async function archiveProjectTask(taskId: string): Promise<void> {
  const row = await $(`[data-testid="${testId(TID_TASK_ITEM, taskId)}"]`);
  await row.waitForDisplayed({ timeout: 15_000 });
  await row.moveTo();
  await clickTestIdByDom(testId(TID_TASK_ARCHIVE, taskId), {
    timeout: 15_000,
    timeoutMsg: "归档按钮没有出现",
  });
  await browser.waitUntil(
    () =>
      browser.execute(
        (id) =>
          Boolean(
            document
              .querySelector(`[data-testid="${id}"]`)
              ?.closest("[data-archive-confirming-task-id]"),
          ),
        testId(TID_TASK_ARCHIVE, taskId),
      ),
    { timeout: 10_000, timeoutMsg: "归档没有进入确认态" },
  );
  await clickTestIdByDom(testId(TID_TASK_ARCHIVE, taskId), {
    timeout: 10_000,
    timeoutMsg: "归档确认按钮没有出现",
  });
  await row.waitForExist({ reverse: true, timeout: 15_000 });
}
