import type { TimelineStation } from "./timeline-model.js";
import { fillContains, type HoleParents, type TimelineFill } from "./timeline-holes.js";
import {
  HEAD_ROW,
  MARK_X,
  RAIL_ROW,
  STATION_WIDTH,
  stationX,
  type TimelineLayout,
} from "./timeline-geometry.js";

/**
 * A fill's frame (docs/dynamic-workflow/presentation.md "Holes on the timeline", "Filled with phases" and
 * "The stroke"): a 1px line with radius 8, surrounding what one fill wrote, drawn only when the pointer is on its **head** (or keyboard
 * focus is on the head); during the two seconds after a fill joins the run it draws itself once. The line is **one stroke**: starting from the top edge's start point and going clockwise
 * once around back to the start - for a fill with a head the start is the pen's x (the head is a legend, the line emerges from the right end of the name and closes on the pen), and one without a head
 * starts from the top-left corner. Pure geometry, no React, no DOM.
 *
 * Reason for the fix (real testing 2026-09-29): the earlier "region" was a tinted ground, lit whenever the pointer landed on any station / pill inside the fill,
 * flashing all the way when sweeping across a card; nested fills stacked into two shades like a panel; and on the side panel there was nothing at all.
 */

/** How far the frame extends past the columns it surrounds on both sides. */
export const FRAME_OUTSET = 8;
/** How far each level of nested frames starting at the same column pulls inward. */
export const FRAME_NEST_INSET = 4;
/** The frame's corner radius. */
export const FRAME_RADIUS = 8;
/** The room left for the line on both sides of the head row. */
export const FRAME_LEGEND_GAP = 4;

/** The frame's bounding rectangle (integer pixels); `start` is the pen's x on the top edge; absent means starting from the top-left corner. */
export interface FrameBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  start?: number;
}

export interface TimelineFrame {
  holeId: string;
  box: FrameBox;
  /** The moment of the fill: the fresh state (two seconds) is computed from it. */
  filledAt?: number;
}

/**
 * The path drawn in one stroke: from `start` on the top edge, going right, clockwise once around, back to `start`. A 1px line lands on half pixels
 * to stay sharp: the rectangle is pulled in by half a pixel. The caller gives `pathLength` 1, and the dash offset running from 1 to 0 is "drawing it out".
 */
export function framePath(box: FrameBox, radius = FRAME_RADIUS): string {
  const x0 = box.x0 + 0.5;
  const y0 = box.y0 + 0.5;
  const x1 = box.x1 - 0.5;
  const y1 = box.y1 - 0.5;
  const r = Math.max(0, Math.min(radius, (x1 - x0) / 2, (y1 - y0) / 2));
  const start = Math.min(Math.max(box.start ?? x0 + r, x0 + r), x1 - r);
  return [
    `M${start},${y0}`,
    `H${x1 - r}`,
    `Q${x1},${y0} ${x1},${y0 + r}`,
    `V${y1 - r}`,
    `Q${x1},${y1} ${x1 - r},${y1}`,
    `H${x0 + r}`,
    `Q${x0},${y1} ${x0},${y1 - r}`,
    `V${y0 + r}`,
    `Q${x0},${y0} ${x0 + r},${y0}`,
    `H${start}`,
  ].join(" ");
}

/** No-phase fills: those whose hole's own station carries a pen mark and is not in `fills` (their frame surrounds only their own column). */
export interface FillMark {
  holeId: string;
  index: number;
  filledAt?: number;
}

export function fillMarksOf(
  stations: readonly Pick<TimelineStation, "hole">[],
  fills: readonly Pick<TimelineFill, "holeId">[],
): FillMark[] {
  const headed = new Set(fills.map((fill) => fill.holeId));
  return stations.flatMap((station, index) => {
    const hole = station.hole;
    if (hole?.state !== "filled" || headed.has(hole.siteId)) return [];
    return [
      {
        holeId: hole.siteId,
        index,
        ...(hole.filledAt === undefined ? {} : { filledAt: hole.filledAt }),
      },
    ];
  });
}

/** How many levels of fills start at the same column as `fill` and also wrap it: the frame pulls inward per level. */
function sameStartDepth(
  fill: TimelineFill,
  fills: readonly TimelineFill[],
  parents: HoleParents,
): number {
  return fills.filter(
    (other) =>
      other.holeId !== fill.holeId &&
      other.from === fill.from &&
      fillContains(other.holeId, fill.holeId, parents),
  ).length;
}

/** How many levels of fills wrap `holeId` (the side panel's frame pulls inward by it). */
export function fillDepthOf(
  holeId: string,
  fills: readonly Pick<TimelineFill, "holeId">[],
  parents: HoleParents,
): number {
  return fills.filter(
    (other) => other.holeId !== holeId && fillContains(other.holeId, holeId, parents),
  ).length;
}

/**
 * The frame on the card. For a fill with a head: x from the first column's left edge − 8 to the last column's right edge + 8, y from the head row's midline to 8px below the tallest pill column
 * (if those columns have no pills - for instance when the card is collapsed - to 4px below the rail row / platform row); nested frames starting at the same column pull in 4px on the left, right, and
 * bottom per level. For a no-phase fill: its column, from 4px above the rail row to 8px below its pills, starting from the top-left corner. Always clamped to
 * the timeline's canvas (so the first and last columns' frames do not get half a line cropped by the scroll layer).
 */
export function timelineFrames({
  columnHeight,
  fills,
  height,
  inset,
  layout,
  parents,
  stations,
  width,
}: {
  fills: readonly TimelineFill[];
  stations: readonly Pick<TimelineStation, "hole" | "track">[];
  layout: Pick<TimelineLayout, "pillsTop" | "rowY">;
  /** The height of station i's pill column (0 when there are no pills). */
  columnHeight: (index: number) => number;
  height: number;
  width: number;
  inset: number;
  parents: HoleParents;
}): TimelineFrame[] {
  const bottomOf = (from: number, to: number): number => {
    let tallest = 0;
    for (let i = from; i <= to; i += 1) tallest = Math.max(tallest, columnHeight(i));
    // Pill column top = rail row (or platform row) bottom + 8, so with no pills pillsTop − 4 is 4px below that row.
    return tallest > 0 ? layout.pillsTop + tallest + FRAME_OUTSET : layout.pillsTop - 4;
  };
  const clamp = (box: FrameBox): FrameBox => ({
    ...box,
    x0: Math.max(0, box.x0),
    x1: Math.min(width, box.x1),
    y0: Math.max(0, box.y0),
    y1: Math.min(height, box.y1),
  });
  const frames: TimelineFrame[] = fills.map((fill) => {
    const k = sameStartDepth(fill, fills, parents) * FRAME_NEST_INSET;
    return {
      holeId: fill.holeId,
      box: clamp({
        x0: stationX(fill.from, inset) - FRAME_OUTSET + k,
        x1: stationX(fill.to, inset) + STATION_WIDTH + FRAME_OUTSET - k,
        y0: HEAD_ROW / 2,
        y1: bottomOf(fill.from, fill.to) - k,
        start: stationX(fill.from, inset) + MARK_X,
      }),
      ...(fill.filledAt === undefined ? {} : { filledAt: fill.filledAt }),
    };
  });
  for (const mark of fillMarksOf(stations, fills)) {
    const rowY = layout.rowY[stations[mark.index]?.track ?? 0] ?? layout.rowY[0]!;
    frames.push({
      holeId: mark.holeId,
      box: clamp({
        x0: stationX(mark.index, inset) - FRAME_OUTSET,
        x1: stationX(mark.index, inset) + STATION_WIDTH + FRAME_OUTSET,
        y0: rowY - RAIL_ROW / 2 - 4,
        y1: bottomOf(mark.index, mark.index),
      }),
      ...(mark.filledAt === undefined ? {} : { filledAt: mark.filledAt }),
    });
  }
  return frames;
}

/** The gap the head row cuts into the top edge (the legend): one rectangle per row, giving 4px on each side. Not cut when the width cannot be measured (0). */
export function legendGaps(
  rows: readonly { left: number; width: number }[],
): { x: number; width: number }[] {
  return rows
    .filter((row) => row.width > 0)
    .map((row) => ({ x: row.left - FRAME_LEGEND_GAP, width: row.width + 2 * FRAME_LEGEND_GAP }));
}

/**
 * The side panel's frame: x from 8 to the list's right edge − 12, each nesting level pulling in 4px; a fill with a title starts from the title's midline and ends 4px below its last
 * section, with the stroke starting at the rail's x (21, the pen covering that stretch); a no-phase fill surrounds its own section, pulling in 2px top and bottom, starting from the top-left corner.
 * Vertical positions are measured by the caller from the DOM (section expanding / collapsing changes them).
 */
export const SPINE_FRAME_LEFT = 8;
export const SPINE_FRAME_RIGHT = 12;
export const SPINE_RAIL_X = 21;

export function spineFrameBox({
  bottom,
  depth,
  headed,
  top,
  width,
}: {
  /** The top of the title row (with a head) or the top of the section (without), relative to the list content. */
  top: number;
  /** The bottom of the last section. */
  bottom: number;
  width: number;
  depth: number;
  headed: boolean;
}): FrameBox {
  const k = depth * FRAME_NEST_INSET;
  return headed
    ? {
        x0: SPINE_FRAME_LEFT + k,
        x1: width - SPINE_FRAME_RIGHT - k,
        y0: Math.round(top + HEAD_ROW / 2),
        y1: Math.round(bottom + 4),
        start: SPINE_RAIL_X,
      }
    : {
        x0: SPINE_FRAME_LEFT + k,
        x1: width - SPINE_FRAME_RIGHT - k,
        y0: Math.round(top + 2),
        y1: Math.round(bottom - 2),
      };
}
