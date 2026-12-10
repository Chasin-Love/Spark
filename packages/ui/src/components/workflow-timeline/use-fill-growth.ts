import { useEffect, useState, type CSSProperties } from "react";
import { STATION_PITCH } from "./timeline-geometry.js";
import type { WorkflowTimelineModel } from "./timeline-model.js";

/**
 * Fill growth (docs/dynamic-workflow/presentation.md "Holes on the timeline", "Growth"): when a fill joins the run,
 * stations inserted to the right of the column slide open by the inserted width - a 320ms transform, which lands in the new position when done (the new position is the layout position,
 * and the animation starts only from −width). The new stations themselves land with `wf-land` / `wf-rail-grow` and the region's two fresh seconds, both elsewhere.
 *
 * The model has no time and no history, so "how many stations were inserted" is worked out by the component comparing two frames: newly appearing fill heads + the station count increase.
 * The first frame has no previous frame, so a timeline opened cold with an already filled hole does not slide. The camera does not move: the fill's first station has the same index and the same x as the hole,
 * and an unchanged `scrollLeft` means "the camera stays on the waiting station's x". Under reduced-motion the animation of `.wf-slide` is none, and new rows appear directly.
 */
export const SLIDE_MS = 320;

export interface FillSlide {
  /** Stations with an index greater than it slide. */
  after: number;
  /** The inserted width (px): stations slide from −shift to 0. */
  shift: number;
  /** A new key on every growth, so two consecutive growths each play once. */
  key: number;
}

interface SeenShape {
  key: string;
  stations: number;
  fills: readonly string[];
}

function shapeOf(model: WorkflowTimelineModel): SeenShape {
  const fills = (model.fills ?? []).map((fill) => fill.holeId);
  return {
    key: `${model.stations.map((station) => station.id).join("\u0000")}\u0001${fills.join("\u0000")}`,
    stations: model.stations.length,
    fills,
  };
}

/** What grew from the previous frame to this one: only a new fill head plus an increased station count counts as growth. */
export function fillGrowth(
  previous: Pick<SeenShape, "stations" | "fills">,
  model: WorkflowTimelineModel,
): Pick<FillSlide, "after" | "shift"> | undefined {
  const grown = (model.fills ?? []).filter((fill) => !previous.fills.includes(fill.holeId));
  const delta = model.stations.length - previous.stations;
  if (grown.length === 0 || delta <= 0) return undefined;
  return { after: Math.max(...grown.map((fill) => fill.to)), shift: delta * STATION_PITCH };
}

export function useFillGrowth(model: WorkflowTimelineModel): FillSlide | undefined {
  const shape = shapeOf(model);
  const [seen, setSeen] = useState(shape);
  const [slide, setSlide] = useState<FillSlide | undefined>(undefined);
  // Derived during render (React's "derive state from props" pattern): when the shape differs from the previous frame, record this frame in place, and if there is growth start a slide.
  if (seen.key !== shape.key) {
    const growth = fillGrowth(seen, model);
    setSeen(shape);
    if (growth !== undefined) setSlide((current) => ({ ...growth, key: (current?.key ?? 0) + 1 }));
  }
  // Once the animation finishes (or never played under reduced-motion) take the class off, so stations re-mounted later do not play it again.
  useEffect(() => {
    if (slide === undefined) return undefined;
    const timer = setTimeout(() => setSlide(undefined), SLIDE_MS);
    return () => clearTimeout(timer);
  }, [slide]);
  return slide;
}

export function slideClass(index: number, slide: FillSlide | undefined): string | undefined {
  return slide !== undefined && index > slide.after ? "wf-slide" : undefined;
}

export function slideStyle(index: number, slide: FillSlide | undefined): CSSProperties {
  return slide !== undefined && index > slide.after
    ? ({ "--wf-slide": `${-slide.shift}px` } as CSSProperties)
    : {};
}
