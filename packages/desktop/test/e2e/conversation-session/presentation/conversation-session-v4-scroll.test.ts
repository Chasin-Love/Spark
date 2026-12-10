// M5④ gate: long session virtual scrolling (timeline dynamic height measurement + bottom anchoring + back to bottom).
// Evidence layer L3: 14 completed turns build a stable multi-turn history, verifying
// ① bottom anchoring follows - after the stream completes the last row is visible without manual scrolling;
// ② top history is reachable - after scrollTop=0 the earliest row is visible in the DOM (the virtual window backfills correctly);
// ③ scrolling up is not pulled back by streaming - during the turn2 slow stream the user stays at the top, and scrollTop is not dragged back to the bottom by increments;
// ④ the back-to-bottom button - appears after following is released, and clicking it resumes following and sticks to the bottom.
// ⑤ fast scrolling edges - both light and dark themes are clipped by a fixed viewport, and no message appears in the blank below the input box.
// The original L1 anchoring state machine unit tests have been retired; this spec proves only the product scenarios above, and does not represent full state space coverage.
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { skipOccupationOnboardingIfPresent } from "#e2e/helpers/occupation-onboarding";
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  clickV4TimelineBackToBottom,
  getV4TimelineScrollState,
  prepareV4ConversationE2E,
  scrollV4TimelineToTop,
  selectV4TaskById,
  sendV4Prompt,
  startNewV4Draft,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

const artifactDir = resolve(process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/scroll-edges");

describe("v4 M5④ 门禁：长会话虚拟滚动", () => {
  const HISTORY_TURNS = 14;
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("50+ 行历史：底部锚定跟随 → 顶部可达 → 流式不拉回 → 回到底部", async () => {
    await skipOccupationOnboardingIfPresent();
    await prepareV4ConversationE2E();

    for (let index = 1; index <= HISTORY_TURNS; index += 1) {
      const marker = String(index).padStart(3, "0");
      await sendV4Prompt(`E2E_V4_SCROLL_HISTORY_${marker} 长会话历史`);
      await browser.waitUntil(
        async () => {
          const state = await getV4TimelineScrollState();
          // The render unit is established as soon as the user row arrives; if waiting only for the unit count, the last
          // assistant/timeline row would enter the assertion before it is materialized, and under the default CI serial load 41/42 would be read.
          return state.renderUnitCount >= index && state.windowRowCount >= index * 3;
        },
        { timeout: 30000, timeoutMsg: `第 ${index} 个 scroll history turn 未完成` },
      );
    }

    const anchored = await getV4TimelineScrollState();
    const sessionA = await waitForV4Pane(
      (snapshot) => snapshot.sessionId !== null,
      "长会话没有绑定 session id",
    );
    if (!sessionA.sessionId) throw new Error("长会话 session id 缺失");
    // Reason for the fix: this case verifies logical turn virtualization; the provider may project a single logical
    // turn into more raw rows, and binding exactly 3 rows/turn would misreport a legal projection as a scroll failure.
    expect(anchored.windowRowCount).toBeGreaterThanOrEqual(HISTORY_TURNS * 3);
    expect(anchored.renderUnitCount).toBe(HISTORY_TURNS);
    expect(anchored.following).toBe("true");
    // Virtualization takes effect: the number of rows mounted in the DOM is less than the number of projection window rows (a long session is not fully rendered).
    expect(anchored.mountedRenderUnitCount).toBeLessThan(anchored.renderUnitCount);
    // The total content height is far above the viewport (scrollable history really exists).
    expect(anchored.scrollHeight).toBeGreaterThan(anchored.clientHeight * 2);

    // SRM11: use native wheel to verify the clipping boundary during fast scrolling, and sampling must not happen only after the scroll callback settles.
    for (const theme of ["zai-light", "zai-dark"]) {
      await browser.execute((value) => {
        const actions = (window as Window & { __testActions?: { setTheme(theme: string): void } })
          .__testActions;
        if (!actions) throw new Error("theme actions missing");
        actions.setTheme(value);
      }, theme);
      await startScrollEdgeTrace();
      for (const deltaY of [-240, -320, -420, 260, -380, 300]) {
        await browser
          .action("wheel")
          .scroll({ origin: await $('[data-v4-timeline-scroll="true"]'), deltaY, duration: 0 })
          .perform();
      }
      await browser.waitUntil(async () => (await getV4TimelineScrollState()).hasBackToBottom, {
        timeout: 10000,
        timeoutMsg: "真实 wheel 没有滚离底部",
      });
      await mkdir(artifactDir, { recursive: true });
      await browser.saveScreenshot(join(artifactDir, `scroll-edges-${theme}.png`));
      await clickV4TimelineBackToBottom();
      const frames = await browser.execute(() =>
        (window as ScrollEdgeTraceWindow).__finishScrollEdgeTrace!(),
      );
      await writeFile(
        join(artifactDir, `scroll-edges-${theme}.json`),
        JSON.stringify(frames, null, 2),
      );
      expect(frames.length).toBeGreaterThan(2);
      expect(new Set(frames.map((frame) => Math.round(frame.scrollTop))).size).toBeGreaterThan(1);
      for (const frame of frames) {
        expect(frame.mask).toBe("none");
        expect(Math.abs(frame.bottomGap - 16)).toBeLessThanOrEqual(1);
        expect(Math.abs(frame.dockBottomOffset)).toBeLessThanOrEqual(1);
        expect(frame.messageInGap).toBe(false);
      }
    }

    // ── Top history reachable: after scrolling to the top the earliest row enters the DOM ──
    await scrollV4TimelineToTop();
    await waitForV4TimelineContaining("E2E_V4_SCROLL_HISTORY_001", 15000);
    await browser.waitUntil(
      async () => {
        const state = await getV4TimelineScrollState();
        return state.following === "false" && state.hasBackToBottom;
      },
      {
        timeout: 10000,
        timeoutMsg: "上滚离底后没有解除跟随/出现回到底部按钮",
      },
    );

    const savedHistoricalPosition = await getV4TimelineScrollState();
    await startNewV4Draft();
    await selectV4TaskById(sessionA.sessionId);
    await waitForV4Pane(
      (snapshot) => snapshot.sessionId === sessionA.sessionId,
      "切回长会话后 session 没有恢复",
    );
    await browser.waitUntil(
      async () => {
        const restored = await getV4TimelineScrollState();
        return (
          restored.following === "false" &&
          restored.hasBackToBottom &&
          Math.abs(restored.scrollTop - savedHistoricalPosition.scrollTop) <= 4
        );
      },
      {
        timeout: 15000,
        timeoutMsg: "切回长会话后没有恢复离底阅读位置",
      },
    );

    // ── turn2: stay at the top during the slow stream, and streaming increments must not pull it back ──
    await clickV4TimelineBackToBottom();
    await sendV4Prompt("E2E_V4_SCROLL_TURN2 保持输出");
    await waitForV4TimelineContaining("V4_SCROLL_TURN2_STREAMING", 45000);
    await waitForV4Pane((s) => s.canStop, "turn2 streaming 没有出现 stop 按钮");

    await scrollV4TimelineToTop();
    await waitForV4TimelineContaining("E2E_V4_SCROLL_HISTORY_001", 15000);
    // Sample several times within the window where streaming is still in progress: scrollTop must stay near the top (not dragged back by increments).
    for (let sample = 0; sample < 4; sample += 1) {
      await browser.pause(700);
      const during = await getV4TimelineScrollState();
      expect(during.scrollTop).toBeLessThan(200);
      expect(during.following).toBe("false");
    }
    // When the sampling window ends turn2 is still streaming (proving the sampling above happened during streaming).
    const midStream = await waitForV4Pane(() => true, "读取流式中 pane 状态失败", 5000);
    expect(midStream.canStop).toBe(true);

    // ── Back to bottom: resume following, and the completed stream text is automatically visible ──
    await clickV4TimelineBackToBottom();
    const beforeBackgroundOutput = await waitForV4Pane(
      (snapshot) => snapshot.timelineText.includes("turn2 持续输出片段"),
      "切走前没有可比较的 turn2 流式片段",
    );
    const beforeBackgroundFragmentCount =
      beforeBackgroundOutput.timelineText.match(/turn2 持续输出片段/g)?.length ?? 0;
    await startNewV4Draft();
    await browser.pause(1200);
    await selectV4TaskById(sessionA.sessionId);
    const afterBackgroundOutput = await waitForV4Pane((snapshot) => {
      const fragmentCount = snapshot.timelineText.match(/turn2 持续输出片段/g)?.length ?? 0;
      // Reason for the fix: the E2E session projection keep-warm is only 1 second; after switching away for 1.2 seconds
      // on switching back data-session-id takes effect before the new lease/snapshot. Waiting only for the session id would
      // return 0 in a transition frame where the timeline rows are still empty, misjudging background streaming as lost. Here wait at the same time for the target
      // timeline to recover and the fragment to really grow, keeping SRM03's original semantics of background output + bottom-stick recovery.
      return (
        snapshot.sessionId === sessionA.sessionId && fragmentCount > beforeBackgroundFragmentCount
      );
    }, "后台流式期间切回原 session 后投影没有恢复新增片段");
    const afterBackgroundFragmentCount =
      afterBackgroundOutput.timelineText.match(/turn2 持续输出片段/g)?.length ?? 0;
    expect(afterBackgroundFragmentCount).toBeGreaterThan(beforeBackgroundFragmentCount);
    await browser.waitUntil(
      async () => {
        const restored = await getV4TimelineScrollState();
        const distanceToBottom = Math.max(
          0,
          restored.scrollHeight - restored.clientHeight - restored.scrollTop,
        );
        return restored.following === "true" && distanceToBottom <= 48;
      },
      {
        timeout: 15000,
        timeoutMsg: "吸底 session 切回后没有定位到当前最新底部",
      },
    );
    await waitForV4TimelineContaining("V4_SCROLL_TURN2_DONE", 60000);
    await waitForV4Pane((s) => !s.canStop, "turn2 没有回到空闲态", 45000);
    const final = await getV4TimelineScrollState();
    expect(final.following).toBe("true");
    expect(final.hasBackToBottom).toBe(false);
  });
});

interface ScrollEdgeFrame {
  scrollTop: number;
  mask: string;
  bottomGap: number;
  dockBottomOffset: number;
  messageInGap: boolean;
}

type ScrollEdgeTraceWindow = Window & { __finishScrollEdgeTrace?: () => ScrollEdgeFrame[] };

async function startScrollEdgeTrace() {
  await browser.execute(() => {
    const scroll = document.querySelector<HTMLElement>('[data-v4-timeline-scroll="true"]');
    const message = scroll?.querySelector<HTMLElement>('[data-v4-timeline-message-layer="true"]');
    const dock = scroll?.querySelector<HTMLElement>('[data-v4-composer-dock="true"]');
    if (!scroll || !message || !dock) throw new Error("timeline edge elements missing");
    const frames: ScrollEdgeFrame[] = [];
    let frameId = 0;
    const capture = () => {
      const rect = scroll.getBoundingClientRect();
      const root = scroll.parentElement!.getBoundingClientRect();
      frames.push({
        scrollTop: scroll.scrollTop,
        mask: getComputedStyle(message).maskImage,
        bottomGap: root.bottom - rect.bottom,
        dockBottomOffset: rect.bottom - dock.getBoundingClientRect().bottom,
        messageInGap: document
          .elementsFromPoint(rect.x + rect.width / 2, root.bottom - 8)
          .some((element) => message.contains(element)),
      });
      frameId = requestAnimationFrame(capture);
    };
    capture();
    (window as ScrollEdgeTraceWindow).__finishScrollEdgeTrace = () => {
      cancelAnimationFrame(frameId);
      delete (window as ScrollEdgeTraceWindow).__finishScrollEdgeTrace;
      return frames;
    };
  });
}
