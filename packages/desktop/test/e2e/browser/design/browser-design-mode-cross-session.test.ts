import type { Server } from "node:http";
import { TID_BROWSER_DESIGN_TOOLBAR, TID_TASK_ITEM, testId } from "@spark/shared/test-ids";
import { clearAppData, clickTestIdByDom } from "#e2e/helpers/desktop-app";
import { openFirstBrowserTab } from "#e2e/helpers/browser-side-pane";
import {
  enableDesignPlugin,
  closeFixtureServer,
  countAttachments,
  navigateBrowser,
  countElementTokens,
  deleteLastElementToken,
  selectGuestElement,
  waitForElementTokens,
  startFixtureServer,
  waitForReadyAttachment,
} from "#e2e/helpers/browser-design-mode";
import { waitForUpstreamRequest } from "#e2e/helpers/conversation-session-network";
import {
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  sendV4Prompt,
  startNewV4Draft,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";

// BU-E2E-022 (docs/browser-use/2026-11-03-browser-design-mode-spec.md section 4):
// The reference screenshot of a picked element follows the reference: when the same input box switches between sessions it is not duplicated, and after the reference is removed none remains.
// Pick in session A → create session B (B has none) → switch back to A: still 1 element reference + 1 element-1.png;
// switching back and forth once more gives the same result; after removing the reference in A the screenshot is gone too. When A sends another turn, the ambient block declares design mode available (desktop input).
// In split screen the two input boxes each carry their own image attachment hook, and do not go through the switching path here (see the BU-E2E-022 note in the coverage matrix).

const PIN_SHOT = "element-1.png";

const FIXTURE_HTML = `<!doctype html>
<html data-zcode-design><head><title>E2E design cross session</title></head>
<body><button id="cta">E2E_CROSS_SESSION_CTA</button></body></html>`;

let fixtureServer: Server | null = null;
let fixtureOrigin = "";

describe("BU-E2E-022：设计工具点选引用的截图跨会话切换不重复、不残留", () => {
  before(async () => {
    ({ server: fixtureServer, origin: fixtureOrigin } = await startFixtureServer(
      (_request, response) => {
        response.setHeader("content-type", "text/html; charset=utf-8");
        response.end(FIXTURE_HTML);
      },
    ));
  });

  after(async () => {
    await closeFixtureServer(fixtureServer);
    fixtureServer = null;
    await clearAppData();
  });

  it("A 点选，切到 B 再切回 A 截图只有一张；移除引用后截图全部撤掉", async function () {
    this.timeout(300_000);
    await prepareV4ConversationE2E();
    await enableDesignPlugin();

    // Session A: send one turn first, to get a formal session in the sidebar that can be switched back to.
    const sessionA = await startSessionWithOneTurn("E2E_DESIGN_CROSS_SESSION_A");

    await openFirstBrowserTab();
    await navigateBrowser(`${fixtureOrigin}/design`, "E2E design cross session", fixtureOrigin);
    await waitForDesignToolbar();

    // Pick in A: 1 element reference + element-1.png.
    await selectGuestElement(fixtureOrigin, "#cta");
    await waitForElementTokens(1, "会话 A 点选后输入框里没有元素 token");
    await waitForReadyAttachment(PIN_SHOT);

    // Create session B: B does not have this reference.
    await startNewV4Draft();
    const sessionB = await startSessionWithOneTurn("E2E_DESIGN_CROSS_SESSION_B");
    await expectComposer({ contexts: null, shots: 0 }, "新建会话 B 后");

    // Switch back to A: still 1 context + 1 screenshot, not duplicated; switching back and forth once more is the same.
    await openSession(sessionA);
    await expectComposer({ contexts: "1", shots: 1 }, "切回会话 A 后（不应重复）");
    await openSession(sessionB);
    await expectComposer({ contexts: null, shots: 0 }, "再切到会话 B");
    await openSession(sessionA);
    await expectComposer({ contexts: "1", shots: 1 }, "第二次切回会话 A（不应重复）");

    // Remove the reference in A's input box: the reference and screenshot are withdrawn together, leaving none (including any extra ones created during switching).
    await deleteLastElementToken();
    await expectComposer({ contexts: null, shots: 0 }, "在 A 移除引用后（不应留孤儿截图）");

    // With desktop input the ambient block declares design mode available (Host injects inputOrigin desktop by clientMode,
    // and a phone remote-controlling the same session does not carry this line). A's browser tab belongs to A, and A's next turn sendText carries the ambient block.
    await sendV4Prompt('E2E_DESIGN_AMBIENT_DESKTOP: Reply with exactly "upstream-e2e-ok".');
    await waitForUpstreamRequest(
      {
        includes: [
          "E2E_DESIGN_AMBIENT_DESKTOP",
          "- The user has the in-app browser open with",
          "- Design mode: available.",
        ],
      },
      "桌面输入的上游请求里没有内置浏览器 ambient 块或「Design mode: available」",
      45_000,
    );
  });
});

async function startSessionWithOneTurn(marker: string): Promise<string> {
  await sendV4Prompt(`${marker}: Reply with exactly "upstream-e2e-ok".`);
  await waitForV4Pane(
    (snapshot) =>
      snapshot.sessionId !== "draft" &&
      !snapshot.canStop &&
      snapshot.timelineText.includes(marker) &&
      snapshot.timelineText.includes("upstream-e2e-ok"),
    `${marker} 的第一轮没有完成`,
    60_000,
  );
  const sessionId = (await getV4PaneSnapshot()).sessionId;
  if (!sessionId || sessionId === "draft") throw new Error(`${marker} 没有拿到 sessionId`);
  return sessionId;
}

async function waitForDesignToolbar(): Promise<void> {
  await $(`[data-testid="${TID_BROWSER_DESIGN_TOOLBAR}"]`).waitForDisplayed({
    timeout: 15_000,
    timeoutMsg: "设计稿页面没有出现设计工具行",
  });
}

async function openSession(sessionId: string): Promise<void> {
  await clickTestIdByDom(testId(TID_TASK_ITEM, sessionId), {
    timeout: 15_000,
    timeoutMsg: `侧栏没有会话 ${sessionId}`,
  });
  await waitForV4Pane((snapshot) => snapshot.sessionId === sessionId, `没有切回会话 ${sessionId}`);
}

/**
 * Read the input box after 3 stable seconds: the context count (data-count, null when absent) and the number of design-pin-1.png attachments.
 * First wait for the expected value to appear, then pause 3 seconds and read again, to confirm it is not a transient value during switching (duplicate attachments are added asynchronously).
 */
async function expectComposer(
  expected: { contexts: string | null; shots: number },
  label: string,
): Promise<void> {
  const read = async () => ({
    contexts: (await countElementTokens()) === 0 ? null : String(await countElementTokens()),
    shots: await countAttachments(PIN_SHOT),
  });
  let last = await read();
  try {
    await browser.waitUntil(
      async () => {
        last = await read();
        return last.contexts === expected.contexts && last.shots === expected.shots;
      },
      { timeout: 15_000 },
    );
    await browser.pause(3_000);
    last = await read();
  } catch {
    // Falls through to the unified error below
  }
  if (last.contexts !== expected.contexts || last.shots !== expected.shots) {
    throw new Error(
      `${label}：期望上下文 ${expected.contexts ?? "无"} 条、${PIN_SHOT} ${expected.shots} 张；实际上下文 ${last.contexts ?? "无"}、截图 ${last.shots} 张`,
    );
  }
}
