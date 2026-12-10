import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { cn } from "@/components/lib/utils.js";
import type { WorkflowTimelineModel } from "@/components/workflow-timeline/timeline-model.js";
import {
  fillDepthOf,
  fillMarksOf,
  framePath,
  spineFrameBox,
  type FrameBox,
} from "@/components/workflow-timeline/timeline-frames.js";
import {
  useFillHeadTarget,
  useFreshFills,
} from "@/components/workflow-timeline/WorkflowTimelineFills.js";

/**
 * The fill frames on the side panel (docs/dynamic-workflow/presentation.md "The pane"): the same frame as on the card, drawn vertically - same ink, same rounding,
 * same stroke. On the card the frame is computed from column geometry; here section heights vary with expand / collapse and roster opening, so vertical positions are measured from the DOM:
 * the top of the heading row (`data-fill-heading`) and the bottom of the fill's last section (`data-phase-id`), relative to the list content (scrolling included).
 * Measured after every commit, re-measured by ResizeObserver on list size changes; state is untouched when the measurement matches the last.
 *
 * Highlighting recognizes only the head (`useFillHeadTarget`, shared with the card): the heading row and pen marker carry `data-fill-head`.
 * The side panel does not indent (user revision: nesting is told by frames within frames); nested frames each tuck in 4px per level.
 *
 * Invariant: anything drawn from measured geometry must not change the next measurement. The svg sits inside the measured scroll box and was once sized by the measured
 * `clientWidth x scrollHeight`: with a fractional side-panel width (e.g. 547.55) `clientWidth` rounds up to 548, the svg ends up under 1px wider than the box,
 * producing a horizontal scrollbar (14px), then insufficient height produces a vertical one, `clientWidth` becomes 534, the svg narrows,
 * the scrollbars vanish, and 548 is measured again... the two values oscillate, "same as last" never catches it, React reports Maximum update
 * depth, and the whole side panel falls into the error boundary. So the svg's box is sized by CSS alone (1px square, overflow visible) and never eats measured sizes;
 * the measured width only feeds path computation.
 */
interface SpineFrameGeometry {
  width: number;
  boxes: Readonly<Record<string, FrameBox>>;
}

const EMPTY: SpineFrameGeometry = { width: 0, boxes: {} };

function sectionOf(root: HTMLElement, attribute: string, value: string): HTMLElement | undefined {
  return [...root.querySelectorAll<HTMLElement>(`[${attribute}]`)].find(
    (element) => element.getAttribute(attribute) === value,
  );
}

export function useSpineFillFrames(
  rootRef: RefObject<HTMLDivElement | null>,
  model: WorkflowTimelineModel,
): {
  /** The delegate hung on the list root (an empty object when there are no fills). */
  handlers: ReturnType<typeof useFillHeadTarget>["handlers"];
  /** The frame drawn right now (the head under pointer or focus). */
  active: string | undefined;
  fresh: ReadonlySet<string>;
  frames: ReactNode;
} {
  const fills = model.fills ?? [];
  const marks = fillMarksOf(model.stations, fills);
  const parents = model.holeParents ?? {};
  const fresh = useFreshFills([...fills, ...marks]);
  const [geometry, setGeometry] = useState<SpineFrameGeometry>(EMPTY);
  const any = fills.length + marks.length > 0;

  const measure = () => {
    const root = rootRef.current;
    if (root === null || !any) return;
    const rootTop = root.getBoundingClientRect().top - root.scrollTop;
    const top = (element: HTMLElement) => element.getBoundingClientRect().top - rootTop;
    const bottom = (element: HTMLElement) => top(element) + element.getBoundingClientRect().height;
    const width = root.clientWidth;
    const boxes: Record<string, FrameBox> = {};
    for (const fill of fills) {
      const heading = sectionOf(root, "data-fill-heading", fill.holeId);
      const last = model.stations[fill.to];
      const section = last === undefined ? undefined : sectionOf(root, "data-phase-id", last.id);
      if (heading === undefined || section === undefined) continue;
      boxes[fill.holeId] = spineFrameBox({
        bottom: bottom(section),
        depth: fillDepthOf(fill.holeId, fills, parents),
        headed: true,
        top: top(heading),
        width,
      });
    }
    for (const mark of marks) {
      const station = model.stations[mark.index];
      const section =
        station === undefined ? undefined : sectionOf(root, "data-phase-id", station.id);
      if (section === undefined) continue;
      boxes[mark.holeId] = spineFrameBox({
        bottom: bottom(section),
        depth: fillDepthOf(mark.holeId, fills, parents),
        headed: false,
        top: top(section),
        width,
      });
    }
    const next: SpineFrameGeometry = { boxes, width };
    setGeometry((previous) =>
      JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
    );
  };
  // The observer is created once but must always call the latest measuring version (its closure holds this frame's fills and stops).
  const measureRef = useRef(measure);
  measureRef.current = measure;
  useLayoutEffect(() => measureRef.current());
  useEffect(() => {
    const root = rootRef.current;
    if (root === null || !any || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => measureRef.current());
    observer.observe(root);
    // When sections expand / collapse, the list's own box stays but content height changes: observe along with every section. The frame's own svg is not observed.
    for (const child of root.children) if (!(child instanceof SVGElement)) observer.observe(child);
    return () => observer.disconnect();
  }, [any, rootRef]);

  const { active, handlers } = useFillHeadTarget(any);
  if (!any) return { active: undefined, fresh, frames: null, handlers };

  const frames = (
    <svg
      aria-hidden
      // The box is sized by CSS alone (see the file-header invariants); 1px square rather than 0: an empty-viewport svg does not draw at all.
      className="pointer-events-none absolute left-0 top-0 size-px overflow-visible"
      data-testid="workflow-run-fill-frames"
    >
      {[...fills, ...marks].map(({ holeId }) => {
        const box = geometry.boxes[holeId];
        const isFresh = fresh.has(holeId);
        return (
          <path
            className={cn("wf-fill-frame", isFresh && "wf-fill-frame-fresh")}
            d={box === undefined ? "" : framePath(box)}
            data-fill-frame={holeId}
            data-fill-fresh={isFresh ? "true" : undefined}
            data-fill-on={isFresh || active === holeId ? "true" : undefined}
            data-testid="workflow-run-fill-frame"
            key={holeId}
            pathLength={1}
          />
        );
      })}
    </svg>
  );
  return { active, fresh, frames, handlers };
}
