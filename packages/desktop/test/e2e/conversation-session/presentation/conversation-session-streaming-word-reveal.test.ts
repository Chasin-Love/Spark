import { clearAppData } from "#e2e/helpers/desktop-app";
import { startConversationModelProviderReplayServer } from "#e2e/helpers/model-provider-replay";
import {
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
} from "#e2e/helpers/v4-conversation";

const CASE = "conversation-session-streaming-word-reveal";
/** The fragments of each segment in the fixture, used to confirm the completed-state text is complete. */
const TEXT_FRAGMENTS = [
  "节奏要能看清楚",
  "列表项四",
  "不能落在后面",
  "The burst sentence still spreads out.",
] as const;
/** The markers of each segment in the fixture, used to assign units to segments: slow segment, list segment, fast segment, burst segment after a pause. */
const SEGMENT_MARKERS = ["慢速段", "列表项", "快速段", "突发段"] as const;
const SLOW = 0;
const FAST = 2;
const BURST = 3;
/** The body fragment of the second-round fixture. */
const SECOND_ROUND_FRAGMENT = "Second round fades in too.";

interface RevealMount {
  text: string;
  tag: string;
  state: string;
  /** The delay scheduled on --forge-reveal-delay. */
  delay: number;
  /** The actual duration of the opacity transition at mount time; -1 when there is no transition. */
  duration: number;
  at: number;
  fading: boolean;
  paragraph: Element | null;
}

interface MarkerMount {
  state: string;
  fading: boolean;
  duration: number;
  /** The text fragment of the li at mount time, used to locate which item's bullet it is. */
  item: string;
}

interface StoredRevealProbe {
  mounts: RevealMount[];
  markerMounts: MarkerMount[];
  settle: { changed: number; inDelay: number; inDelayKept: number; durationKept: number };
  observer: MutationObserver;
  markers: string[];
}

interface SegmentTiming {
  count: number;
  medianDuration: number;
  medianDelay: number;
  maxDelay: number;
}

interface RevealProbeResult {
  /** The number of newly mounted units marked new (word spans and inline code). */
  newUnits: number;
  /** Of these, the number that really carry an opacity CSSTransition after mounting - this is 0 when the CSS did not take effect. */
  newUnitsWithTransition: number;
  /** The schedule statistics of each segment, with indices corresponding to SEGMENT_MARKERS. */
  segments: SegmentTiming[];
  /** Units that contain Chinese characters but more than one character; should be empty when Chinese is split by character. */
  multiCharHanUnits: string[];
  /** Inline code fades in as one unit. */
  inlineCode: { newMounted: number; withTransition: number };
  /** List bullet / number: the color transition on li::marker. */
  markers: { newMounted: number; withTransition: number };
  /** The schedule of the segment that arrives as a whole-sentence burst after a pause. */
  burst: { count: number; monotonic: boolean; spreadMs: number };
  /** When a unit goes from new to settled during the delay, whether the fade-in is still there and whether the duration is unchanged. */
  settleDuringDelay: {
    changed: number;
    inDelay: number;
    inDelayKept: number;
    durationKept: number;
  };
  sample: { text: string; delay: number; duration: number } | null;
  /** A unit newly mounted as settled: it appears directly without going through a fade-in. */
  settledMounts: { text: string; paragraph: string }[];
  /** The state of each bullet at mount time and the item it belongs to. */
  markerItems: { state: string; item: string; fading: boolean }[];
}

/**
 * SWR01 per-character / per-word reveal.
 *
 * This case watches the links that most easily fail silently and that static checks cannot find:
 * 1. whether the rehype plugin really enters the pipeline and produces units, and whether rehype-sanitize strips it;
 * 2. "units are generated but no CSS rule consumes them" - this is how the Streamdown built-in animation failed back then,
 *    so assert that an opacity CSSTransition exists after mounting, rather than that the element exists;
 * 3. progress is recorded per block: later paragraphs must start fading in from the first unit, and must not be swallowed by the previous paragraph's progress;
 * 4. Chinese is split by character; inline code fades in as one unit; list bullets (li::marker) fade in following the first character;
 * 5. only the lag scales with arrival speed: the fast segment's lag is clearly below the 250ms cap; the fade-in duration is 300ms for both fast and slow segments;
 * 6. when a whole sentence arrives as a burst after a pause, the schedule spreads the sentence out, delays increase monotonically, rather than jumping at once;
 * 7. when a unit becomes settled during the delay and the inline delay is removed, the already scheduled fade-in is not canceled and its duration is unchanged.
 *
 * The streaming window is very narrow and polling would miss it, so the probe attaches a MutationObserver before sending,
 * counting only newly mounted nodes and attribute changes from new → settled.
 */
describe("SWR01 streaming word reveal", () => {
  let replay: Awaited<ReturnType<typeof startConversationModelProviderReplayServer>>;

  before(async function () {
    this.timeout(240000);
    replay = await startConversationModelProviderReplayServer(CASE);
    await clearAppData();
    await prepareV4ConversationE2E();
  });

  after(async () => {
    await replay?.stop();
  });

  it("按到达速度调节节奏，逐字淡入、突发铺开，行内 code 与列表圆点同步淡入，完成态无残留", async function () {
    this.timeout(120000);
    await browser.execute(
      (markers: string[]) => {
        const mounts: RevealMount[] = [];
        const markerMounts: MarkerMount[] = [];
        const byElement = new WeakMap<Element, RevealMount>();
        const settle = { changed: 0, inDelay: 0, inDelayKept: 0, durationKept: 0 };
        // getAnimations forces a style computation; when @starting-style takes effect the transition can be obtained here (including the delay phase).
        const opacityTransition = (el: Element) =>
          el
            .getAnimations()
            .find(
              (animation): animation is CSSTransition =>
                animation instanceof CSSTransition && animation.transitionProperty === "opacity",
            );
        const markerTransition = (el: Element) =>
          el
            .getAnimations({ subtree: true })
            .find(
              (animation): animation is CSSTransition =>
                animation instanceof CSSTransition &&
                animation.transitionProperty === "color" &&
                (animation.effect as KeyframeEffect | null)?.pseudoElement === "::marker",
            );
        const durationOf = (transition: CSSTransition | undefined) => {
          const duration = transition?.effect?.getTiming().duration;
          return typeof duration === "number" ? duration : -1;
        };
        const inspectUnit = (el: HTMLElement) => {
          const state = el.getAttribute("data-forge-reveal") ?? "";
          const delay = Number.parseFloat(el.style.getPropertyValue("--forge-reveal-delay"));
          const transition = state === "new" ? opacityTransition(el) : undefined;
          const mount: RevealMount = {
            text: el.textContent ?? "",
            tag: el.tagName.toLowerCase(),
            state,
            delay: Number.isFinite(delay) ? delay : 0,
            duration: durationOf(transition),
            at: performance.now(),
            fading: transition !== undefined,
            paragraph: el.closest("p, li"),
          };
          mounts.push(mount);
          byElement.set(el, mount);
        };
        const inspectMarker = (el: HTMLElement) => {
          const state = el.getAttribute("data-forge-reveal-marker") ?? "";
          const transition = state === "new" ? markerTransition(el) : undefined;
          markerMounts.push({
            state,
            fading: transition !== undefined,
            duration: durationOf(transition),
            item: (el.textContent ?? "").slice(0, 12),
          });
        };
        const observer = new MutationObserver((records) => {
          for (const record of records) {
            if (record.type === "attributes") {
              const target = record.target as HTMLElement;
              if (record.oldValue !== "new") continue;
              if (target.getAttribute("data-forge-reveal") !== "settled") continue;
              const mount = byElement.get(target);
              if (!mount) continue;
              settle.changed += 1;
              if (performance.now() - mount.at < mount.delay) {
                settle.inDelay += 1;
                const kept = opacityTransition(target);
                if (kept) {
                  settle.inDelayKept += 1;
                  if (Math.abs(durationOf(kept) - mount.duration) < 0.5) settle.durationKept += 1;
                }
              }
              continue;
            }
            for (const node of record.addedNodes) {
              if (!(node instanceof HTMLElement)) continue;
              if (node.hasAttribute("data-forge-reveal")) inspectUnit(node);
              if (node.hasAttribute("data-forge-reveal-marker")) inspectMarker(node);
              node.querySelectorAll<HTMLElement>("[data-forge-reveal]").forEach(inspectUnit);
              node
                .querySelectorAll<HTMLElement>("[data-forge-reveal-marker]")
                .forEach(inspectMarker);
            }
          }
        });
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["data-forge-reveal"],
          attributeOldValue: true,
        });
        const probe: StoredRevealProbe = { mounts, markerMounts, settle, observer, markers };
        (window as unknown as { __revealProbe: StoredRevealProbe }).__revealProbe = probe;
      },
      [...SEGMENT_MARKERS],
    );

    await sendV4Prompt("E2E_WORD_REVEAL: 输出几段节奏不同的中英混合正文用于逐字浮现验证。");
    await waitForV4AssistantMessageContaining(TEXT_FRAGMENTS[3]);
    // After the completed state switches to static the plugin exits the pipeline and all units disappear; use that as the signal that streaming has ended.
    await browser.waitUntil(
      () =>
        browser.execute(
          () =>
            document.querySelectorAll("[data-forge-reveal], [data-forge-reveal-marker]").length ===
            0,
        ),
      { timeout: 30000, timeoutMsg: "完成态仍残留逐字浮现单元" },
    );

    const probe = await browser.execute((burstIndex: number): RevealProbeResult => {
      const stored = (window as unknown as { __revealProbe: StoredRevealProbe }).__revealProbe;
      stored.observer.disconnect();
      const median = (values: number[]) => {
        if (values.length === 0) return -1;
        const sorted = [...values].sort((left, right) => left - right);
        return sorted[Math.floor(sorted.length / 2)] ?? -1;
      };
      // After the completed state is rebuilt the old paragraphs are detached from the document, but their textContent is still the last streaming frame, usable for assigning segments.
      const segmentIndex = (mount: RevealMount) => {
        const text = mount.paragraph?.textContent ?? "";
        return stored.markers.findIndex((marker) => text.includes(marker));
      };
      const fresh = stored.mounts.filter((mount) => mount.state === "new");
      const han = /\p{Script=Han}/u;
      const code = fresh.filter((mount) => mount.tag === "code");
      const markers = stored.markerMounts.filter((mount) => mount.state === "new");
      const segments = stored.markers.map((_, index) => {
        const units = fresh.filter((mount) => segmentIndex(mount) === index);
        const delays = units.map((mount) => mount.delay);
        return {
          count: units.length,
          medianDuration: median(units.map((mount) => mount.duration)),
          medianDelay: median(delays),
          maxDelay: delays.length > 0 ? Math.max(...delays) : -1,
        };
      });
      const burstDelays = fresh
        .filter((mount) => segmentIndex(mount) === burstIndex)
        .map((mount) => mount.delay);
      const first = fresh[0];
      return {
        newUnits: fresh.length,
        newUnitsWithTransition: fresh.filter((mount) => mount.fading).length,
        segments,
        multiCharHanUnits: fresh
          .filter(
            (mount) =>
              mount.tag === "span" && han.test(mount.text) && Array.from(mount.text).length > 1,
          )
          .map((mount) => mount.text),
        inlineCode: {
          newMounted: code.length,
          withTransition: code.filter((mount) => mount.fading).length,
        },
        markers: {
          newMounted: markers.length,
          withTransition: markers.filter((mount) => mount.fading).length,
        },
        burst: {
          count: burstDelays.length,
          monotonic: burstDelays.every(
            (delay, index) => index === 0 || delay >= (burstDelays[index - 1] ?? delay),
          ),
          spreadMs: burstDelays.length > 0 ? (burstDelays.at(-1) ?? 0) - (burstDelays[0] ?? 0) : 0,
        },
        settleDuringDelay: { ...stored.settle },
        sample: first ? { text: first.text, delay: first.delay, duration: first.duration } : null,
        settledMounts: stored.mounts
          .filter((mount) => mount.state === "settled")
          .slice(0, 40)
          .map((mount) => ({
            text: mount.text,
            paragraph: (mount.paragraph?.textContent ?? "").slice(0, 16),
          })),
        markerItems: stored.markerMounts.map((mount) => ({
          state: mount.state,
          item: mount.item,
          fading: mount.fading,
        })),
      };
    }, BURST);

    console.log("[SWR01] reveal probe:", JSON.stringify(probe));

    expect(probe.newUnits).toBeGreaterThan(0);
    // Units present while the transition is absent is the very picture of "no CSS rule consumes it", and it must be pinned down here.
    expect(probe.newUnitsWithTransition).toBeGreaterThanOrEqual(Math.ceil(probe.newUnits * 0.9));
    // Every segment must have new units fading in: later paragraphs must not be swallowed by the previous paragraph's progress.
    for (const segment of probe.segments) expect(segment.count).toBeGreaterThan(0);
    expect(probe.multiCharHanUnits).toEqual([]);
    expect(probe.inlineCode.newMounted).toBeGreaterThan(0);
    expect(probe.inlineCode.withTransition).toBeGreaterThan(0);
    // The fixture has two unordered and two ordered list items, and every bullet / number must carry a color transition.
    expect(probe.markers.newMounted).toBeGreaterThanOrEqual(4);
    expect(probe.markers.withTransition).toBe(probe.markers.newMounted);

    // Only the lag scales with arrival speed: the fast segment's lag must be clearly below the 250ms cap (with fixed parameters it would always sit at the cap).
    // The fade-in duration is fixed at 300ms, the same for fast and slow segments: it was once scaled by speed down to 120ms, each character got only 2–3 frames of fade, and it looked like no animation.
    const slow = probe.segments[SLOW];
    const fast = probe.segments[FAST];
    expect(slow?.medianDuration ?? -1).toBeGreaterThanOrEqual(290);
    expect(fast?.medianDuration ?? -1).toBeGreaterThanOrEqual(290);
    expect(fast?.medianDelay ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(150);
    for (const segment of probe.segments) expect(segment.maxDelay).toBeLessThanOrEqual(255);

    // The burst sentence must be spread out: delays increase monotonically and span a range, rather than jumping at once.
    expect(probe.burst.count).toBeGreaterThanOrEqual(10);
    expect(probe.burst.monotonic).toBe(true);
    expect(probe.burst.spreadMs).toBeGreaterThanOrEqual(40);

    // For a unit that becomes settled during the delay, the fade-in must still be there and the duration must be unchanged.
    expect(probe.settleDuringDelay.inDelay).toBeGreaterThan(0);
    expect(probe.settleDuringDelay.inDelayKept).toBe(probe.settleDuringDelay.inDelay);
    expect(probe.settleDuringDelay.durationKept).toBe(probe.settleDuringDelay.inDelayKept);

    const text = await browser.execute(() =>
      Array.from(document.querySelectorAll<HTMLElement>(".group\\/assistant-row"))
        .map((row) => row.innerText)
        .join("\n"),
    );
    for (const fragment of TEXT_FRAGMENTS) expect(text).toContain(fragment);
  });

  /*
   * Regression: Streamdown's processor cache generates its key from the name of the rehype plugin function, one shared copy for the whole App.
   * The plugin instances were all named streamingRevealRehypePlugin, so the second streaming message hit the cache and got the first message's
   * plugin instance and its finished state (incremental=false), and all characters were treated as settled and appeared directly.
   * The previous case covers only the first message after the App starts, so here ask a second round in the same session.
   */
  it("同一会话的第二轮回复同样逐字淡入", async function () {
    this.timeout(120000);
    await browser.execute(() => {
      // settledLater: the number of times already mounted units go from new to settled in later frames, representing this message's progress advancing.
      const counts = { fresh: 0, fading: 0, settled: 0, settledLater: 0 };
      const inspect = (el: HTMLElement) => {
        const state = el.getAttribute("data-forge-reveal");
        if (state === "settled") {
          counts.settled += 1;
          return;
        }
        if (state !== "new") return;
        counts.fresh += 1;
        const fading = el
          .getAnimations()
          .some(
            (animation) =>
              animation instanceof CSSTransition && animation.transitionProperty === "opacity",
          );
        if (fading) counts.fading += 1;
      };
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          if (record.type === "attributes") {
            const target = record.target as HTMLElement;
            if (record.oldValue === "new" && target.getAttribute("data-forge-reveal") === "settled")
              counts.settledLater += 1;
            continue;
          }
          for (const node of record.addedNodes) {
            if (!(node instanceof HTMLElement)) continue;
            if (node.hasAttribute("data-forge-reveal")) inspect(node);
            node.querySelectorAll<HTMLElement>("[data-forge-reveal]").forEach(inspect);
          }
        }
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-forge-reveal"],
        attributeOldValue: true,
      });
      (
        window as unknown as {
          __secondRoundProbe: { counts: typeof counts; observer: MutationObserver };
        }
      ).__secondRoundProbe = { counts, observer };
    });

    await sendV4Prompt("E2E_SECOND_ROUND_REVEAL: 再输出一段正文，验证第二轮也逐字淡入。");
    await waitForV4AssistantMessageContaining(SECOND_ROUND_FRAGMENT);
    await browser.waitUntil(
      () => browser.execute(() => document.querySelectorAll("[data-forge-reveal]").length === 0),
      { timeout: 30000, timeoutMsg: "第二轮完成态仍残留逐字浮现单元" },
    );

    const counts = await browser.execute(() => {
      const stored = (
        window as unknown as {
          __secondRoundProbe: {
            counts: { fresh: number; fading: number; settled: number; settledLater: number };
            observer: MutationObserver;
          };
        }
      ).__secondRoundProbe;
      stored.observer.disconnect();
      return stored.counts;
    });
    console.log("[SWR01] second round probe:", JSON.stringify(counts));

    // The fixture has about 40 units, and the second round must also fade in character by character.
    expect(counts.fresh).toBeGreaterThanOrEqual(20);
    expect(counts.fading).toBeGreaterThanOrEqual(Math.ceil(counts.fresh * 0.9));
    // The second round's own progress must advance: already mounted units become settled in later frames. When sharing the first message's plugin instance,
    // the second round's progress is written into the first message's state and never committed, every frame treats the whole paragraph as new, and this count is 0;
    // if the first message ended with incremental=false, the second round would mount everything as settled with no animation at all.
    expect(counts.settledLater).toBeGreaterThanOrEqual(Math.ceil(counts.fresh * 0.5));
  });
});
