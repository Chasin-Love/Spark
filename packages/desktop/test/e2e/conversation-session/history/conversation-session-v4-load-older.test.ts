// HLP02/M5-4 gate: seamless pagination of long history (top history reachable + prepend does not jump).
// Evidence layer L3: 21 completed turns produce >60 raw rows, going past the snapshot tail window;
// switch away and back (keep-warm expires → a fresh subscribe) gets a truncated snapshot, verifying:
// (1) Truncation is visible: data-window-row-count=60 < data-total-row-count, but "Load earlier" is not shown;
// (2) When the user scrolls toward earlier history, loadOlder is triggered automatically → all history is reachable (the first turn is visible);
// (3) The prepend anchor does not jump: the first viewport row before the page fill still stays near the viewport after the fill (does not bounce back to top/bottom).
// Full coverage of the merge/cursor semantics is at L1 (v4SessionDataLayer.test.ts loadOlder group +
// bootstrap conversation-topic-publisher rows/range golden group).
import { TID_V4_TIMELINE, TID_V4_TIMELINE_LOAD_OLDER } from "@spark/shared/test-ids";
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  getV4PaneSnapshot,
  getV4TimelineScrollState,
  prepareV4ConversationE2E,
  scrollV4TimelineToTop,
  selectV4TaskById,
  sendV4Prompt,
  startNewV4Draft,
  waitForV4ComposerText,
  waitForV4ConversationState,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

/** The keep-warm window (1s) of the E2E build's SessionDataLayer + margin. */
const KEEP_WARM_EXPIRY_MS = 2_000;

const HISTORY_TURNS = 21;
const SNAPSHOT_TAIL_RAW_ROWS = 60;
const PREPEND_ANCHOR_MAX_DELTA_PX = 48;

interface V4TimelineWindowObservation {
  firstVisibleOffsetTop: number | null;
  firstVisibleTurnId: string | null;
  renderUnitCount: number;
  totalRowCount: number;
  visibleTurnOffsets: Record<string, number>;
  windowRowCount: number;
}

function hasV4LoadOlderButton(): Promise<boolean> {
  return browser.execute(
    (loadOlderTestId) => Boolean(document.querySelector(`[data-testid="${loadOlderTestId}"]`)),
    TID_V4_TIMELINE_LOAD_OLDER,
  );
}

/**
 * Observe timeline attribute changes from inside the renderer before switching back to the session.
 *
 * Reason for the fix: the cold snapshot's 60 rows to the end of auto prefetch may last only tens of milliseconds, and under full WDIO concurrency the next
 * execute round trip would directly read 63 rows. MutationObserver keeps the real intermediate state, to avoid taking machine load
 * as a product conclusion about whether rows.window is truncated.
 */
function startV4TimelineWindowObservation(): Promise<void> {
  return browser.execute((timelineTestId) => {
    interface BrowserObservationState {
      capture: () => void;
      frame: number | null;
      observer: MutationObserver;
      samples: V4TimelineWindowObservation[];
    }
    const target = window as typeof window & {
      __forgeV4TimelineWindowObservation?: BrowserObservationState;
    };
    target.__forgeV4TimelineWindowObservation?.observer.disconnect();

    const samples: V4TimelineWindowObservation[] = [];
    const capture = () => {
      const timeline = document.querySelector<HTMLElement>(`[data-testid="${timelineTestId}"]`);
      if (!timeline) return;
      const timelineTop = timeline.getBoundingClientRect().top;
      const visibleTurnOffsets: Record<string, number> = {};
      for (const unit of timeline.querySelectorAll<HTMLElement>('[data-v4-turn-unit="true"]')) {
        const turnId = unit.dataset.turnId;
        if (!turnId) continue;
        const rect = unit.getBoundingClientRect();
        const offsetTop = rect.top - timelineTop;
        if (rect.bottom - timelineTop <= 0 || offsetTop >= timeline.clientHeight) continue;
        visibleTurnOffsets[turnId] = offsetTop;
      }
      const firstVisibleEntry =
        Object.entries(visibleTurnOffsets).sort((left, right) => left[1] - right[1])[0] ?? null;
      const sample: V4TimelineWindowObservation = {
        firstVisibleOffsetTop: firstVisibleEntry?.[1] ?? null,
        firstVisibleTurnId: firstVisibleEntry?.[0] ?? null,
        renderUnitCount: Number(timeline.dataset.renderUnitCount ?? 0),
        totalRowCount: Number(timeline.dataset.totalRowCount ?? 0),
        visibleTurnOffsets,
        windowRowCount: Number(timeline.dataset.windowRowCount ?? 0),
      };
      const previous = samples.at(-1);
      if (
        previous &&
        previous.windowRowCount === sample.windowRowCount &&
        previous.totalRowCount === sample.totalRowCount &&
        previous.firstVisibleTurnId === sample.firstVisibleTurnId &&
        Math.abs((previous.firstVisibleOffsetTop ?? 0) - (sample.firstVisibleOffsetTop ?? 0)) < 0.5
      ) {
        return;
      }
      samples.push(sample);
    };
    const observer = new MutationObserver(() => {
      capture();
      const state = target.__forgeV4TimelineWindowObservation;
      if (!state) return;
      if (state.frame !== null) cancelAnimationFrame(state.frame);
      state.frame = requestAnimationFrame(capture);
    });
    observer.observe(document.documentElement, {
      attributeFilter: ["data-render-unit-count", "data-total-row-count", "data-window-row-count"],
      attributes: true,
      childList: true,
      subtree: true,
    });
    target.__forgeV4TimelineWindowObservation = {
      capture,
      frame: null,
      observer,
      samples,
    };
    capture();
  }, TID_V4_TIMELINE);
}

async function stopV4TimelineWindowObservation(): Promise<V4TimelineWindowObservation[]> {
  return await browser.execute(async () => {
    const target = window as typeof window & {
      __forgeV4TimelineWindowObservation?: {
        capture: () => void;
        frame: number | null;
        observer: MutationObserver;
        samples: V4TimelineWindowObservation[];
      };
    };
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    const state = target.__forgeV4TimelineWindowObservation;
    if (!state) return [];
    state.capture();
    state.observer.disconnect();
    if (state.frame !== null) cancelAnimationFrame(state.frame);
    delete target.__forgeV4TimelineWindowObservation;
    return state.samples;
  });
}

function getObservedPrependAnchorState(fullRawRows: number): Promise<{
  samples: V4TimelineWindowObservation[];
  stable: boolean;
}> {
  return browser.execute(
    (expectedFullRawRows, snapshotTailRawRows, historyTurns, maxDeltaPx) => {
      const target = window as typeof window & {
        __forgeV4TimelineWindowObservation?: {
          capture: () => void;
          samples: V4TimelineWindowObservation[];
        };
      };
      const state = target.__forgeV4TimelineWindowObservation;
      if (!state) return { samples: [], stable: false };
      state.capture();
      const truncatedIndex = state.samples.findIndex(
        (sample) =>
          sample.windowRowCount === snapshotTailRawRows &&
          sample.totalRowCount === expectedFullRawRows &&
          sample.renderUnitCount > 0 &&
          sample.renderUnitCount < historyTurns,
      );
      const prefetchedIndex = state.samples.findIndex(
        (sample, index) => index > truncatedIndex && sample.windowRowCount > snapshotTailRawRows,
      );
      if (truncatedIndex < 0 || prefetchedIndex <= truncatedIndex) {
        return { samples: state.samples.slice(-12), stable: false };
      }
      // In the same React commit the virtual row DOM may be replaced first and data-window-row-count refreshed afterward;
      // so the last "60 rows" sample does not necessarily still belong to the old window. Pair by stable turnId across all samples of the truncation phase
      // and the page fill phase, to avoid taking the transition frame of attributes/DOM as the anchor baseline.
      const stable = state.samples
        .slice(truncatedIndex, prefetchedIndex)
        .some((anchorBefore) =>
          state.samples
            .slice(prefetchedIndex)
            .some((prefetched) =>
              Object.entries(anchorBefore.visibleTurnOffsets).some(
                ([turnId, beforeOffset]) =>
                  prefetched.visibleTurnOffsets[turnId] !== undefined &&
                  Math.abs(prefetched.visibleTurnOffsets[turnId] - beforeOffset) < maxDeltaPx,
              ),
            ),
        );
      return { samples: state.samples.slice(-12), stable };
    },
    fullRawRows,
    SNAPSHOT_TAIL_RAW_ROWS,
    HISTORY_TURNS,
    PREPEND_ANCHOR_MAX_DELTA_PX,
  );
}

describe("v4 HLP02 门禁：长历史无感分页（R-06）", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("尾窗截断 → 自动预取补页 → 顶部可达且 prepend 不跳", async function () {
    this.timeout(180000);
    await prepareV4ConversationE2E();

    // Multiple completed turns is a persistence semantic stable for both live/cold; no longer rely on single-turn text-block segmentation.
    for (let index = 1; index <= HISTORY_TURNS; index += 1) {
      const marker = String(index).padStart(3, "0");
      await sendV4Prompt(`E2E_V4_OLDER_HISTORY_${marker} 历史轮次`);
      await browser.waitUntil(
        async () => (await getV4TimelineScrollState()).renderUnitCount >= index,
        { timeout: 30000, timeoutMsg: `第 ${index} 个历史 turn 没有完成投影` },
      );
      // Reason for the fix: the row count reaching the threshold only proves the projection has appended, and cannot prove the previous turn's
      // command/composer settlement has finished; writing the next turn immediately would be overwritten by a late clearing submit.
      await waitForV4ConversationState(
        (snapshot) => snapshot.state === "idle" && snapshot.queueCount === 0,
        `第 ${index} 个历史 turn 没有回到 idle`,
        30_000,
      );
      await waitForV4ComposerText("", `第 ${index} 个历史 turn 后 composer 没有清空`, 30_000);
    }

    const sessionId = (await getV4PaneSnapshot()).sessionId as string;
    expect(sessionId).not.toBe("draft");

    // During the live subscription rows are appended in a streaming manner, and the client window = full; no truncation, no "Load earlier".
    const live = await getV4TimelineScrollState();
    // Reason for the fix: the pagination contract is bounded by the logical turn and the 60-row window; a provider may project
    // the same logical turn into different numbers of raw rows, so 3 rows/turn can no longer be hardcoded.
    const fullRawRows = live.totalRowCount;
    expect(fullRawRows).toBeGreaterThan(SNAPSHOT_TAIL_RAW_ROWS);
    expect(live.windowRowCount).toBe(live.totalRowCount);
    expect(live.renderUnitCount).toBe(HISTORY_TURNS);
    expect(await hasV4LoadOlderButton()).toBe(false);

    // -- Switch away + keep-warm expires → switch back gets a fresh subscribe (snapshot tail window truncated) --
    await startNewV4Draft();
    await browser.pause(KEEP_WARM_EXPIRY_MS);
    await startV4TimelineWindowObservation();
    await selectV4TaskById(sessionId);
    await waitForV4Pane(
      (s) => s.sessionId === sessionId && s.rowCount > 0,
      "切回原会话后 pane 没有绑定/收到快照",
      30000,
    );

    // (1) The cold snapshot must go through the 60/full truncated state. If the restored layout has already entered the top prefetch zone, the page fill may
    // finish before WDIO's next sampling; the renderer observer still keeps that intermediate state.
    const stateAfterSubscribe = await getV4TimelineScrollState();
    expect(await hasV4LoadOlderButton()).toBe(false);

    if (stateAfterSubscribe.windowRowCount === SNAPSHOT_TAIL_RAW_ROWS) {
      // -- (2) loadOlder is triggered automatically when the user scrolls toward earlier history --
      // scrollV4TimelineToTop already waits internally for the virtualized window to align (the scroll event is dispatched only on the next frame,
      // before alignment the DOM is still the old bottom window, and sampling would get stale rows).
      await scrollV4TimelineToTop();

      await browser.waitUntil(
        async () => (await getV4TimelineScrollState()).windowRowCount > SNAPSHOT_TAIL_RAW_ROWS,
        {
          timeout: 30000,
          timeoutMsg: "滚动到顶后 loadOlder 没有把更早的行并入窗口",
        },
      );
    } else {
      await browser.waitUntil(
        async () => (await getV4TimelineScrollState()).windowRowCount === fullRawRows,
        {
          timeout: 30000,
          timeoutMsg: "恢复期自动预取没有把更早的行并入窗口",
        },
      );
    }

    // (3) prepend anchor does not jump: anchorBefore must not be read after the scroll helper returns; the page fill may
    // have already committed during the WDIO round trip, and what is read then is the newly prepended turn, which should naturally stay in the viewport
    // above. Take the stable turnId from the truncation phase left by the renderer observer as the baseline, and conditionally wait for the DOM
    // anchor to converge; the transition frame where attributes and virtual DOM are in the same commit is excluded by the pairing logic below.
    let observedAnchorState = await getObservedPrependAnchorState(fullRawRows);
    try {
      await browser.waitUntil(
        async () => {
          observedAnchorState = await getObservedPrependAnchorState(fullRawRows);
          return observedAnchorState.stable;
        },
        {
          timeout: 15_000,
          interval: 50,
          timeoutMsg: "prepend 后虚拟列表没有恢复补页前的视口锚点",
        },
      );
    } catch (error) {
      throw new Error(`prepend 锚点采样：${JSON.stringify(observedAnchorState.samples)}`, {
        cause: error,
      });
    }

    const observations = await stopV4TimelineWindowObservation();
    const truncatedIndex = observations.findIndex(
      (sample) =>
        sample.windowRowCount === SNAPSHOT_TAIL_RAW_ROWS &&
        sample.totalRowCount === fullRawRows &&
        sample.renderUnitCount > 0 &&
        sample.renderUnitCount < HISTORY_TURNS,
    );
    expect(truncatedIndex).toBeGreaterThanOrEqual(0);

    const prefetchedIndex = observations.findIndex(
      (sample, index) => index > truncatedIndex && sample.windowRowCount > SNAPSHOT_TAIL_RAW_ROWS,
    );
    expect(prefetchedIndex).toBeGreaterThan(truncatedIndex);

    // All history has been merged: window = full order, and there is never a manual page-fill button.
    const complete = await getV4TimelineScrollState();
    expect(complete.windowRowCount).toBe(complete.totalRowCount);
    expect(complete.renderUnitCount).toBe(HISTORY_TURNS);
    expect(await hasV4LoadOlderButton()).toBe(false);

    // Top reachable: after scrolling to the top the earliest turn enters the DOM (byte for byte the same as the full replay prefix,
    // server equivalence is backed by the bootstrap rows/range golden test, and here user reachability is verified).
    await scrollV4TimelineToTop();
    await waitForV4TimelineContaining("E2E_V4_OLDER_HISTORY_001", 15000);
  });
});
