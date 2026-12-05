import { createServer, type Server } from "node:http";
import { dirname } from "node:path";
import { TID_BROWSER_ADDRESS_INPUT } from "@spark/shared/test-ids";
import { DEFAULT_WORKSPACE, clearAppData, waitForWorkspaceApp } from "#e2e/helpers/desktop-app";
import {
  SMALL_AGENT_WARMUP_SCENARIO,
  getPassiveAgentStartupWorkspacePaths,
} from "#e2e/helpers/passive-agent-startup-fixture";
import {
  openWorkspaceDraftFromSidebar,
  waitForActiveWorkspacePath,
  waitForRestoredProjects,
} from "#e2e/helpers/workspace-agent-warmup";
import {
  openFirstBrowserTab,
  readBrowserTabIds,
  waitForTabCount,
} from "#e2e/helpers/browser-side-pane";

/**
 * Guards spec docs/browser-use/2026-08-23-browser-guest-scope-recovery-spec.md §5 (BGR-008 ~ BGR-010):
 * after a human Browser tab navigates to an attachment URL, switching workspace back and forth must not request that URL again.
 *
 * Three stacked causes in the old implementation: the attachment URL was written as the recovery URL before navigation; in the commit that switched the workspace away the human tab
 * attached with the current workspace, and main judged workspace-mismatch; rebind went through BrowserViewReady and in the current
 * workspace created a new hidden browser-use shell and restored the page. Every switch made one extra download.
 * Here the request count of the local server is the only criterion, without depending on logs or downloads landing on disk.
 */
describe("Browser tab 附件 URL 跨 workspace 恢复 E2E", () => {
  let fixture: AttachmentFixture | undefined;

  before(async () => {
    fixture = await startAttachmentFixture();
    await cancelGuestDownloads();
  });

  after(async () => {
    await fixture?.close();
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("BTA01: 附件只下载一次，切换 workspace 不重复请求", async function () {
    this.timeout(300_000);
    if (!fixture) throw new Error("附件服务没有启动");

    const workspacePaths = getPassiveAgentStartupWorkspacePaths(
      dirname(DEFAULT_WORKSPACE),
      SMALL_AGENT_WARMUP_SCENARIO.workspaceCount,
    );
    const workspaceA = workspacePaths[SMALL_AGENT_WARMUP_SCENARIO.activeWorkspaceIndex];
    const workspaceB = workspacePaths.find((path) => path !== workspaceA);
    if (!workspaceA || !workspaceB) throw new Error("跨 workspace 用例需要两个 workspace fixture");

    await waitForWorkspaceApp(workspaceA, 30_000);
    await waitForActiveWorkspacePath(workspaceA);
    await waitForRestoredProjects(workspacePaths);

    await openFirstBrowserTab();
    const [tabId] = await readBrowserTabIds();
    if (!tabId) throw new Error("workspace A 没有成功打开 Browser tab");

    const addressInput = await $(`[data-testid="${TID_BROWSER_ADDRESS_INPUT}"]`);
    await addressInput.setValue(fixture.attachmentUrl);
    await browser.keys("Enter");
    await browser.waitUntil(async () => fixture?.attachmentHits === 1, {
      timeout: 15_000,
      timeoutMsg: "地址栏导航后附件服务没有收到请求",
    });

    await browser.waitUntil(
      async () =>
        browser.execute(() => {
          const guest = document.querySelector("webview") as
            | (HTMLElement & { isLoading(): boolean })
            | null;
          return guest !== null && !guest.isLoading();
        }),
      { timeout: 10_000, timeoutMsg: "附件导航没有结束" },
    );
    await browser.waitUntil(
      async () => !(await $("*=This page could not be opened").isExisting()),
      {
        timeout: 10_000,
        timeoutMsg: "下载导航被误报为页面加载失败",
      },
    );

    for (let round = 0; round < 3; round += 1) {
      await openWorkspaceDraftFromSidebar(workspaceB);
      await waitForTabCount(0);
      // rebind and recovery are both async; the old implementation re-requested the attachment within about 1 second after switching away.
      await browser.pause(2000);
      await openWorkspaceDraftFromSidebar(workspaceA);
      await waitForTabCount(1);
      await browser.pause(2000);
    }

    expect(await readBrowserTabIds()).toEqual([tabId]);
    expect(fixture.attachmentHits).toBe(1);
  });
});

interface AttachmentFixture {
  attachmentUrl: string;
  readonly attachmentHits: number;
  close(): Promise<void>;
}

async function startAttachmentFixture(): Promise<AttachmentFixture> {
  let attachmentHits = 0;
  const server: Server = createServer((request, response) => {
    if (request.url?.startsWith("/logs.zip")) {
      attachmentHits += 1;
      response.writeHead(200, {
        "content-type": "application/zip",
        "content-disposition": 'attachment; filename="logs.zip"',
      });
      response.end("zip");
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("附件服务没有拿到端口");
  return {
    attachmentUrl: `http://127.0.0.1:${address.port}/logs.zip?response-content-disposition=attachment`,
    get attachmentHits() {
      return attachmentHits;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Cancel the guest download, to avoid popping up the native save dialog; the request has already reached the server, so the count is unaffected. */
async function cancelGuestDownloads(): Promise<void> {
  await browser.electron.execute((electron) => {
    const hooked = new WeakSet<object>();
    const hook = (session: Electron.Session) => {
      if (hooked.has(session)) return;
      hooked.add(session);
      session.on("will-download", (event) => event.preventDefault());
    };
    for (const contents of electron.webContents.getAllWebContents()) hook(contents.session);
    electron.app.on("web-contents-created", (_event, contents) => hook(contents.session));
  });
}
