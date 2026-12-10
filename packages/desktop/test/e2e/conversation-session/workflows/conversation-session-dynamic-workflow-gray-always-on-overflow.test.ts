import { releaseControlledReplay } from "#e2e/helpers/controlled-replay";
import { clearAppData, pinE2ELocale } from "#e2e/helpers/desktop-app";
import {
  approveV4Permission,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4PermissionDialog,
} from "#e2e/helpers/v4-conversation";
import { getLatestUpstreamToolResultByToolCallId } from "#e2e/helpers/conversation-session-network";

// Timeline overflow and parallel structure (docs/dynamic-workflow/presentation.md, "Drawing the timeline": "Rails and
// arcs」「Stream rails」「Past six participants」「Overflow: the ledge」；「The timeline model」「The run
// pane」「The spine」）：
// Six stages, wider than the session column. "铺开" (spread) runs nine subagents in parallel, six of them typed asks that only reply without submitting; after one urging round
// the run engine judges failure (the script catches it, the run continues); "产出" (produce) and "消化" (digest) are two channel-linked futures,
// the pipeline making the two stations one stream rail; "起草" (draft) and "复核" (review) loop twice, review -> draft forming a back arc; finally "收尾" (wrap up).
//
// The filename carries `gray-always-on`: the config mock gateway issues alwaysOn by filename, and only then are the workflow tools in the toolset.
// case-local replay decides only model calls; compile, confirmation window, run engine, subagent sessions, pipeline and completion notification go through the product chain.
// Two running spots are suspended on controlled streams: the producer's second question and the digester's first question hang at the same time (both stations running, the stream flowing);
// the reviewer's second round hangs (loop round two, camera centered on the running station). Release only after the assertions are done, not raced by delay.
const RUN_NAME = "E2E 检查流水线";
const STATION_NAMES = ["铺开", "产出", "消化", "起草", "复核", "收尾"];
const CHECKERS = ["一", "二", "三", "四", "五", "六", "七", "八", "九"].map((n) => `检查员${n}`);
const FAILED_CHECKERS = CHECKERS.slice(3);

let runId = "";

interface TimelineSnapshot {
  digest: { x: number; y: number; width: number; height: number; expanded: string | null };
  runStatus: string | null;
  stations: Array<{ text: string; title: string; status: string; folded: boolean }>;
  rails: Array<{
    from: string;
    to: string;
    kind: string | null;
    ink: string | null;
    chevrons: string | null;
    flowing: number;
  }>;
  arcs: Array<{ from: string; to: string; ink: string | null; stream: boolean }>;
  roster: {
    flag: string | null;
    pills: Array<{ name: string; status: string }>;
    more: { count: string | null; text: string; failed: string | null; faces: number } | null;
  } | null;
  ledges: Record<
    "left" | "right",
    { lamps: Array<{ index: number; label: string }>; more: string | null } | null
  >;
  scroller: { scrollLeft: number; clientWidth: number; scrollWidth: number } | null;
  scrollbar: { trackWidth: number; thumbWidth: number } | null;
}

/** Read out in one pass every state to assert on this run card's timeline (on failure the whole set goes into the error, for comparison against the screenshot). */
async function readTimeline(id: string): Promise<TimelineSnapshot | null> {
  return browser.execute((runIdArg: string) => {
    const digest = document.querySelector<HTMLElement>(
      `[data-workflow-run-digest="true"][data-workflow-run-id="${runIdArg}"]`,
    );
    if (digest === null) return null;
    const all = (selector: string, root: ParentNode = digest) =>
      Array.from(root.querySelectorAll<HTMLElement>(selector));
    const rect = digest.getBoundingClientRect();
    const firstPills = digest.querySelector<HTMLElement>('[data-testid="workflow-timeline-pills"]');
    const moreRow = firstPills?.querySelector<HTMLElement>(
      '[data-testid="workflow-roster-more-row"]',
    );
    const ledge = (side: "left" | "right") => {
      const root = digest.querySelector<HTMLElement>(
        `[data-testid="workflow-timeline-ledge-${side}"]`,
      );
      if (root === null) return null;
      return {
        lamps: all('[data-testid="workflow-timeline-ledge-lamp"]', root).map((lamp) => ({
          index: Number(lamp.getAttribute("data-station-index")),
          label: lamp.getAttribute("aria-label") ?? "",
        })),
        more:
          root.querySelector('[data-testid="workflow-timeline-ledge-more"]')?.textContent ?? null,
      };
    };
    const scroller = digest.querySelector<HTMLElement>(
      '[data-testid="workflow-timeline-scroller"]',
    );
    const track = digest.querySelector<HTMLElement>('[data-testid="workflow-timeline-scrollbar"]');
    const thumb = track?.querySelector<HTMLElement>(
      '[data-testid="workflow-timeline-scrollbar-thumb"]',
    );
    return {
      digest: {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        expanded: digest.getAttribute("data-expanded"),
      },
      runStatus: digest.getAttribute("data-workflow-run-status"),
      stations: all('[data-testid="workflow-timeline-station"]').map((station) => ({
        text: station.textContent ?? "",
        title:
          station
            .querySelector('[data-testid="workflow-timeline-station-head"]')
            ?.getAttribute("title") ?? "",
        status: station.getAttribute("data-station-status") ?? "",
        folded: station.getAttribute("data-station-folded") === "true",
      })),
      rails: all('[data-testid="workflow-timeline-rail"]').map((rail) => {
        const chevrons = rail.querySelector('[data-testid="workflow-stream-chevrons"]');
        return {
          from: rail.getAttribute("data-rail-from") ?? "",
          to: rail.getAttribute("data-rail-to") ?? "",
          kind: rail.getAttribute("data-rail-kind"),
          ink: rail.getAttribute("data-rail-ink"),
          chevrons: chevrons?.getAttribute("data-stream-ink") ?? null,
          flowing: chevrons?.querySelectorAll(".wf-stream-flow").length ?? 0,
        };
      }),
      arcs: all('[data-testid="workflow-timeline-arc"]').map((arc) => ({
        from: arc.getAttribute("data-arc-from") ?? "",
        to: arc.getAttribute("data-arc-to") ?? "",
        ink: arc.getAttribute("data-arc-ink"),
        stream: arc.getAttribute("data-arc-stream") === "true",
      })),
      roster:
        firstPills === null || firstPills === undefined
          ? null
          : {
              flag: firstPills.getAttribute("data-station-roster"),
              pills: all('[data-testid="workflow-agent-pill"]', firstPills).map((pill) => ({
                name: (pill.textContent ?? "").trim(),
                status: pill.getAttribute("data-agent-status") ?? "",
              })),
              more:
                moreRow === null || moreRow === undefined
                  ? null
                  : {
                      count: moreRow.getAttribute("data-more-count"),
                      text: moreRow.textContent ?? "",
                      failed:
                        moreRow.querySelector('[data-testid="workflow-more-failed"]')
                          ?.textContent ?? null,
                      faces:
                        moreRow.querySelector('[data-testid="workflow-more-deck"]')
                          ?.childElementCount ?? 0,
                    },
            },
      ledges: { left: ledge("left"), right: ledge("right") },
      scroller:
        scroller === null
          ? null
          : {
              scrollLeft: scroller.scrollLeft,
              clientWidth: scroller.clientWidth,
              scrollWidth: scroller.scrollWidth,
            },
      scrollbar:
        track === null || thumb === null || thumb === undefined
          ? null
          : {
              trackWidth: track.getBoundingClientRect().width,
              thumbWidth: thumb.getBoundingClientRect().width,
            },
    };
  }, id);
}

/** Poll the timeline until the condition holds; on timeout write the last snapshot into the log. */
async function waitForTimeline(
  predicate: (snapshot: TimelineSnapshot) => boolean,
  message: string,
  timeout = 120000,
): Promise<TimelineSnapshot> {
  let last: TimelineSnapshot | null = null;
  try {
    await browser.waitUntil(
      async () => {
        last = await readTimeline(runId);
        return last !== null && predicate(last);
      },
      { timeout, interval: 250, timeoutMsg: message },
    );
  } catch (error) {
    // wdio's timeout error is reported inside the timer, so replacing its message never reaches the report: the snapshot goes into the log, the original error rethrown as-is.
    console.log(`${message}\n最后一次时间线快照：${JSON.stringify(last)}`);
    throw error;
  }
  return last!;
}

function railOf(snapshot: TimelineSnapshot, from: number, to: number) {
  return snapshot.rails.find((rail) => rail.from === String(from) && rail.to === String(to));
}

function arcOf(snapshot: TimelineSnapshot, from: number, to: number) {
  return snapshot.arcs.find((arc) => arc.from === String(from) && arc.to === String(to));
}

/** Each lamp on the ledge: the label is "站名 · 状态" (station name - status), and the corresponding station is collapsed in the content. */
function expectLedgeConsistent(snapshot: TimelineSnapshot, side: "left" | "right") {
  const ledge = snapshot.ledges[side]!;
  for (const lamp of ledge.lamps) {
    expect(lamp.label).toBe(
      `${STATION_NAMES[lamp.index]} · ${statusWord(snapshot.stations[lamp.index]!.status)}`,
    );
    expect(snapshot.stations[lamp.index]!.folded).toBe(true);
  }
  // At most three lamps, the rest folded into `+n` (presentation.md, "Overflow: the ledge"). Stations collapsed on the ledge's side: counted from that side's
  // edge, up to the first open station.
  const ordered = side === "left" ? snapshot.stations : [...snapshot.stations].reverse();
  const open = ordered.findIndex((station) => !station.folded);
  const foldedOnSide = open === -1 ? ordered.length : open;
  expect(ledge.lamps.length).toBe(Math.min(3, foldedOnSide));
  if (foldedOnSide > 3) expect(ledge.more).toBe(`+${foldedOnSide - 3}`);
  else expect(ledge.more).toBeNull();
}

function statusWord(status: string): string {
  return (
    { done: "已完成", failed: "已失败", running: "运行中", pending: "待开始" }[status] ?? status
  );
}

describe("动态工作流 · 时间线溢出、名册与并行结构", () => {
  before(async () => {
    await prepareV4ConversationE2E();
    // Assert the Chinese copy: the UI language is pinned, not following the host system language (English by default in the container).
    await pinE2ELocale("zh-CN");
  });
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWV-01 九人一站折成五枚钉住的失败药丸加「还有 4 个 ✕ 1」；产出与消化之间是流动的流轨；点「还有」打开侧板落到这一站，名单列全九人", async function () {
    this.timeout(300000);
    await sendV4Prompt("E2E_DWV_START 用工作流检查九项、流水线消化条目、起草复核两轮后定稿。");
    await waitForV4PermissionDialog();
    await approveV4Permission();

    await browser.waitUntil(
      async () =>
        (await getLatestUpstreamToolResultByToolCallId("toolu_dwv_create"))?.isError === false,
      { timeout: 60000, timeoutMsg: "CreateWorkflow 未执行成功" },
    );
    const toolResult = await getLatestUpstreamToolResultByToolCallId("toolu_dwv_create");
    const launched = /started in the background with ID: (\S+?)\./.exec(toolResult?.content ?? "");
    expect(launched).not.toBeNull();
    runId = launched![1]!;

    // First suspension: the producer's second question and the digester's first question both hang, both stations running.
    const live = await waitForTimeline(
      (snapshot) =>
        snapshot.stations.length === 6 &&
        snapshot.stations[1]?.status === "running" &&
        snapshot.stations[2]?.status === "running" &&
        railOf(snapshot, 1, 2)?.ink === "march" &&
        (snapshot.roster?.more?.failed ?? null) !== null,
      "产出 / 消化没有同时进入运行态，或「铺开」没有折成名册",
    );
    expect(live.runStatus).toBe("running");
    expect(
      await $(
        `[data-workflow-run-digest="true"][data-workflow-run-id="${runId}"] [data-testid="workflow-card-name"]`,
      ).getText(),
    ).toBe(RUN_NAME);
    expect(live.stations.map((station) => station.text)).toEqual(
      STATION_NAMES.map((name) => expect.stringContaining(name)),
    );

    // Roster (presentation.md, "Past six participants"): a settled station pins its failure first, then follows participant order;
    // of six failures five are pinned, the sixth failure and three completions hide inside "还有 4 个" (4 more), and the red x1 counts only hidden failures.
    expect(live.roster!.flag).toBe("true");
    expect(live.roster!.pills).toHaveLength(5);
    for (const pill of live.roster!.pills) {
      expect(pill.status).toBe("failed");
      expect(FAILED_CHECKERS).toContain(pill.name);
    }
    expect(live.roster!.more).toEqual({
      count: "4",
      text: expect.stringContaining("还有 4 个"),
      failed: "1",
      faces: 3,
    });
    // A station's lamp follows the fold rule: all settled with any failure means failed (the script catching it does not change the node's outcome).
    expect(live.stations[0]!.status).toBe("failed");

    // Stream rails (presentation.md, "Stream rails"): produce -> digest replaces the ordinary rail; when both ends are running, three chevrons
    // light up in turn in warning color; the back arc has had neither end visited yet, so it is faint.
    const stream = railOf(live, 1, 2)!;
    expect(stream.kind).toBe("stream");
    expect(stream.chevrons).toBe("march");
    expect(stream.flowing).toBe(3);
    expect(railOf(live, 0, 1)?.kind).toBeNull();
    expect(arcOf(live, 4, 3)).toEqual({ from: "4", to: "3", ink: "faint", stream: false });

    // Click "还有 4 个" (4 more): the run side panel opens, landing on "铺开" (spread), the gate opens, and the roster lists only the four unpinned, grouped by failed then completed.
    await $(
      `[data-workflow-run-digest="true"][data-workflow-run-id="${runId}"] [data-testid="workflow-roster-more-row"]`,
    ).click();
    const section = await $(
      '[data-testid="workflow-run-phases"] [data-testid="workflow-run-phase"][data-phase-open="true"]:has([data-testid="workflow-roster-more-row"][data-door="open"])',
    );
    await section.waitForExist({ timeout: 30000 });
    expect(await section.$('[data-testid="workflow-run-phase-toggle"]').getText()).toContain(
      "铺开",
    );
    const door = await section.$('[data-testid="workflow-roster-more-row"]');
    expect(await door.getAttribute("aria-expanded")).toBe("true");
    expect(await door.getAttribute("data-more-count")).toBe("4");
    const roll = await section.$('[data-testid="workflow-roster-roll"]');
    await roll.waitForExist({ timeout: 10000 });
    const pane = await browser.execute(() => {
      const root = document.querySelector(
        '[data-testid="workflow-run-phase"][data-phase-open="true"]:has([data-testid="workflow-roster-roll"])',
      );
      const names = (scope: string) =>
        Array.from(
          root?.querySelectorAll<HTMLElement>(`${scope} [data-testid="workflow-agent-pill"]`) ?? [],
        ).map((pill) => ({
          text: pill.textContent ?? "",
          status: pill.getAttribute("data-agent-status") ?? "",
        }));
      return {
        pins: names('[data-testid="workflow-roster-pins"]'),
        roll: names('[data-testid="workflow-roster-roll"]'),
        groups: Array.from(
          root?.querySelectorAll<HTMLElement>('[data-testid="workflow-roll-heading"]') ?? [],
        ).map((heading) => ({
          group: heading.getAttribute("data-roll-group"),
          // Count and word live in two spans (the count bold), with no space between their textContent: strip whitespace before comparing.
          text: (heading.textContent ?? "").replace(/\s+/g, ""),
        })),
      };
    });
    expect(pane.groups).toEqual([
      { group: "failed", text: "1个已失败" },
      { group: "done", text: "3个已完成" },
    ]);
    expect(pane.pins).toHaveLength(5);
    expect(pane.roll.map((pill) => pill.status)).toEqual(["failed", "done", "done", "done"]);
    // The pinned five plus the four in the roster are exactly the nine inspectors, each appearing once.
    const listed = [...pane.pins, ...pane.roll].map(
      (pill) => CHECKERS.find((name) => pill.text.includes(name)) ?? pill.text,
    );
    expect([...listed].sort()).toEqual([...CHECKERS].sort());

    await releaseControlledReplay("dwv-produce-2");
    await releaseControlledReplay("dwv-digest-1");
  });

  it("DWV-02 循环第二轮：回弧变实、起草站写「⟳ 2」，镜头居中运行站、早先的站折上左檐并有滚动条；点檐上的灯滚回去，卡片原地不动", async function () {
    this.timeout(300000);
    // Second suspension: the reviewer's second round hangs, the running one is "复核" (review) (index 4).
    const held = await waitForTimeline(
      (snapshot) =>
        snapshot.stations[4]?.status === "running" &&
        snapshot.stations[3]?.title === "起草 · 已到访 2 次" &&
        arcOf(snapshot, 4, 3)?.ink === "strong" &&
        snapshot.ledges.left !== null &&
        snapshot.scroller !== null &&
        // The camera scroll is animated: in a mid-way snapshot the lamp nearest the content may have folded into "+n" once settled, becoming unclickable below.
        // So wait for the camera to land centered on the running station (index 4) (presentation.md, "Camera").
        Math.abs(
          snapshot.scroller.scrollLeft - (4 * 192 - (snapshot.scroller.clientWidth - 168) / 2),
        ) <= 1,
      "复核没有进入第二轮运行态，或镜头没有落到运行站、把早先的站折到左檐",
    );

    // Back arc (presentation.md, "Rails and arcs", "Ink"): the source station visited and the target already in round two means strong;
    // stations on the loop write their round, the station head title saying "已到访 2 次" (visited 2 times).
    expect(arcOf(held, 4, 3)).toEqual({ from: "4", to: "3", ink: "strong", stream: false });
    expect(held.stations[3]!.title).toBe("起草 · 已到访 2 次");
    // Both ends of the stream rail have finished: entries have passed but none are passing now, so it is strong, no longer flowing.
    expect(railOf(held, 1, 2)).toEqual(
      expect.objectContaining({ kind: "stream", ink: "strong", chevrons: "strong", flowing: 0 }),
    );

    // Ledge (presentation.md, "Overflow: the ledge"): stations whose lamps scrolled out of the viewport fold onto the left ledge, its lamps matching the collapsed stations one to one.
    const scroller = held.scroller!;
    expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
    expectLedgeConsistent(held, "left");
    expect(held.stations[4]!.folded).toBe(false);
    // Scrollbar: thumb length = viewport^2 / content, at least 24px.
    expect(held.scrollbar).not.toBeNull();
    const thumb = Math.max(24, scroller.clientWidth ** 2 / scroller.scrollWidth);
    expect(Math.abs(held.scrollbar!.thumbWidth - thumb)).toBeLessThanOrEqual(1.5);

    // Click the ledge lamp nearest the content: the camera brings that station back into view. The timeline scrolls itself; the card's position and size do not change, and it is not folded.
    const target = held.ledges.left!.lamps.at(-1)!.index;
    // The camera's landing point: that station centered (presentation.md, "Camera", `index x 192 - (clientWidth - 168) / 2`, clamped at 0).
    const landing = Math.max(0, target * 192 - (scroller.clientWidth - 168) / 2);
    await $(
      `[data-workflow-run-digest="true"][data-workflow-run-id="${runId}"] [data-testid="workflow-timeline-ledge-lamp"][data-station-index="${target}"]`,
    ).click();
    const moved = await waitForTimeline(
      (snapshot) =>
        snapshot.scroller !== null &&
        Math.abs(snapshot.scroller.scrollLeft - landing) <= 1 &&
        snapshot.stations[target]?.folded === false &&
        !(snapshot.ledges.left?.lamps ?? []).some((lamp) => lamp.index === target),
      `点檐上的灯后「${STATION_NAMES[target]}」没有滚回视野`,
      30000,
    );
    expect(moved.digest).toEqual(held.digest);
    if (moved.ledges.left !== null) expectLedgeConsistent(moved, "left");
    if (moved.ledges.right !== null) expectLedgeConsistent(moved, "right");

    await releaseControlledReplay("dwv-review-2");
    await waitForTimeline((snapshot) => snapshot.runStatus === "completed", "run 没有到达完成态");
    await waitForV4AssistantMessageContaining("E2E_DWV_DONE", 120000);
  });
});
