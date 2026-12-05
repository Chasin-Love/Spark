import { useEffect, useLayoutEffect, useState } from "react";

/**
 * The scroll viewport's three numbers (scrollLeft / clientWidth / scrollWidth) and the "scrolling" flag.
 * Scroll events are coalesced per frame; size changes go through ResizeObserver (watching both the container and the content layer, since a draft's pen widens the content with every station revealed).
 * In jsdom nothing can be measured (width 0), and consumers fold nothing accordingly - static test results stay pixel for pixel unchanged.
 *
 * It depends on the **element** rather than a ref object: a draft's first frame has no stations and the scroll layer mounts one frame later,
 * and an effect depending on a ref object returns early on the first frame's null and never runs again - the listener was never attached, the viewport was left with only that one stale measurement at a width change,
 * and the newest station was permanently folded onto the right eave. The element is handed in by the consumer through a callback ref into state: wire up when it appears, tear down when it leaves.
 *
 * When the measured numbers did not change it does not swap the object: ResizeObserver and
 * scroll callbacks each building a new object used to make the timeline render a wasted round; during the idle spinning of an empty draft these redundant updates together
 * added to React's nested-update count.
 */
export interface TimelineViewport {
  scrollLeft: number;
  clientWidth: number;
  scrollWidth: number;
  /** Scrolled within the last 800ms (the scrollbar shows by it). */
  scrolling: boolean;
}

const SCROLLING_MS = 800;
const EMPTY: TimelineViewport = { clientWidth: 0, scrollLeft: 0, scrollWidth: 0, scrolling: false };

function measure(element: HTMLElement): Omit<TimelineViewport, "scrolling"> {
  return {
    clientWidth: element.clientWidth,
    scrollLeft: element.scrollLeft,
    scrollWidth: element.scrollWidth,
  };
}

/** Merge one measurement into the previous viewport; if the three numbers and scrolling are all unchanged return the previous one, so React skips this render. */
function merge(
  previous: TimelineViewport,
  measured: Omit<TimelineViewport, "scrolling">,
  scrolling = previous.scrolling,
): TimelineViewport {
  return previous.clientWidth === measured.clientWidth &&
    previous.scrollLeft === measured.scrollLeft &&
    previous.scrollWidth === measured.scrollWidth &&
    previous.scrolling === scrolling
    ? previous
    : { ...measured, scrolling };
}

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function useTimelineViewport(
  /** The scroll layer element; null while not yet mounted (a draft's first frame) or already unmounted. */
  element: HTMLElement | null,
  /** A handle for content changes (station count, width): when it changes, measure again. */
  contentKey: number,
): TimelineViewport {
  const [viewport, setViewport] = useState<TimelineViewport>(EMPTY);

  useIsomorphicLayoutEffect(() => {
    if (element === null) return;
    setViewport((previous) => merge(previous, measure(element)));
  }, [element, contentKey]);

  useEffect(() => {
    if (element === null) return;
    let frame: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        setViewport((previous) => merge(previous, measure(element), true));
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = undefined;
          setViewport((previous) =>
            previous.scrolling ? { ...previous, scrolling: false } : previous,
          );
        }, SCROLLING_MS);
      });
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        setViewport((previous) => merge(previous, measure(element)));
      });
      observer.observe(element);
      const content = element.firstElementChild;
      if (content !== null) observer.observe(content);
    }
    return () => {
      element.removeEventListener("scroll", onScroll);
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (timer !== undefined) clearTimeout(timer);
      observer?.disconnect();
    };
  }, [element]);

  return viewport;
}
