import { arcLaneCount } from "./timeline-bands.js";
import type { TimelineArc, TimelineBand, TimelineStation } from "./timeline-model.js";

/**
 * The horizontal timeline's geometry constants. Identical word for word to the design canvas:
 * station width 168, station gap 24, the lamp landing at station left edge + 17 (the pill avatar column). A separate file because the eave's
 * pure geometry reads them, and it should not in turn depend on render components.
 */
export const STATION_WIDTH = 168;
export const STATION_GAP = 24;
export const STATION_PITCH = STATION_WIDTH + STATION_GAP;
/** The distance from the lamp center to the station's left edge: outer margin 12 + radius 5. */
export const MARK_X = 17;

/** Rail row height. */
export const RAIL_ROW = 24;
/** The height difference between two adjacent arc lanes. */
export const ARC_LANE = 14;
/**
 * The height of the lowest arc lane above the rail midline. It must fit: corner radius 8 + the landing vertical segment (the arrow is 5.25 long, plus a few pixels of straight line so
 * the arrow looks like it drops from above). It used to be 16: after the corner radius took 8, the vertical segment was left at −1px - the last stretch actually went up one pixel,
 * `marker-end` followed it pointing up, and the arrow "disappeared".
 */
export const ARC_BASE = 26;
/** The spacing between two adjacent arc ends (takeoff or landing) on the same lamp. */
export const TERMINAL_PITCH = 10;
export const PILL_HEIGHT = 32;
export const PILL_GAP = 6;

/**
 * Platform row: exists only on a timeline with a band,
 * a 24px row, to which the station head (name + metadata) moves from the rail row - the main line is right above it, and only stations on branch rails need
 * a leader.
 */
export const PLATFORM_ROW = 24;
/** The left edge of the name on the platform: the same value as the lamp's outer margin, so the lamp, name, and pill avatar line up into one vertical spine. */
export const CAPTION_X = 12;
/** The distance of the fork point from the first station's left edge; each higher layer of branch rail shifts another 8 left. */
export const FORK_BACK = 16;
/** The distance of the merge point from the merge station's left edge (negative = to its left). */
export const MERGE_BACK = 10;
/** The length of the tail when there is no predecessor, and the length of the stub when there is no merge station. */
export const TAIL = 4;
export const STUB = 6;

/**
 * The fill's head row (docs/dynamic-workflow/presentation.md "Holes on the timeline"): exists only on a timeline with fills,
 * 24px, sitting above the arc lanes - the 12px pen aligned to the x of the first new lamp, the name and `· T` following, no background and no line.
 */
export const HEAD_ROW = 24;
/** The extra width a tail hole takes after the last station: a fading dashed stub while open, and room for the head to land once filled. */
export const TAIL_STUB = 40;

export function timelineWidth(count: number, inset = 0, tail = false): number {
  return count === 0
    ? 0
    : (count - 1) * STATION_PITCH + STATION_WIDTH + inset + (tail ? TAIL_STUB : 0);
}

/** The left edge of station i. */
export function stationX(index: number, inset = 0): number {
  return index * STATION_PITCH + inset;
}

/** The lamp center of station i. */
export function lampX(index: number, inset = 0): number {
  return stationX(index, inset) + MARK_X;
}

/** The x where a band forks on the main line; a band starting at station 0 has no room on the left and lands at 4 (the whole timeline shifts right by `inset`). */
export function bandForkX(band: Pick<TimelineBand, "from">, inset = 0): number {
  return band.from === 0 ? TAIL : stationX(band.from, inset) - FORK_BACK;
}

/** The x where a band merges on the main line; with no merge station it lands 6px past the last station's slot end - still where strands meet. */
export function bandMergeX(band: Pick<TimelineBand, "join" | "to">, inset = 0): number {
  return band.join === undefined
    ? stationX(band.to, inset) + STATION_WIDTH + STUB
    : stationX(band.join, inset) - MERGE_BACK;
}

/** The band station i belongs to; undefined outside a band (the same-named function in `timeline-bands.ts` only recognizes index bands, here it is the model's band). */
export function bandAt(bands: readonly TimelineBand[], index: number): TimelineBand | undefined {
  return bands.find((band) => band.from <= index && index <= band.to);
}

/**
 * Where the two ends of an arc hang. An arc on the same rail within a band
 * has lamps at both ends (`inTrack`); other arcs treat the band as one node: a source in the band takes off from the band's merge point (`fromBand`), a target in the
 * band lands on the band's fork point (`toBand`). A band's self-loop also has both ends in the same band, but its `air` is the topmost layer of air,
 * and its landing is always on rail 0, so it is not recognized as `inTrack`.
 */
export interface ArcEnds {
  inTrack: boolean;
  fromBand: boolean;
  toBand: boolean;
}

export function arcEnds(
  arc: Pick<TimelineArc, "air" | "from" | "to">,
  bands: readonly TimelineBand[],
  stations: readonly Pick<TimelineStation, "track">[],
): ArcEnds {
  const source = bandAt(bands, arc.from);
  const target = bandAt(bands, arc.to);
  const trackOf = (index: number): number => stations[index]?.track ?? 0;
  const inTrack =
    source !== undefined &&
    source === target &&
    trackOf(arc.from) === arc.air &&
    trackOf(arc.to) === arc.air;
  return {
    fromBand: !inTrack && source !== undefined,
    inTrack,
    toBand: !inTrack && target !== undefined,
  };
}

/**
 * Arc end slots: the two ends of an arc on a lamp - the source station's **takeoff**, the target station's **landing** -
 * are both arc ends of that station. A station's arc ends each take one slot, `TERMINAL_PITCH` apart, centered on the lamp center; a station with only one arc end still uses the
 * lamp center, so a timeline with no conflicts stays pixel for pixel unchanged.
 *
 * Before, only landings were staggered and takeoffs were always at the lamp center: when a station had both incoming and outgoing arcs, the outgoing vertical segment passed right through the incoming arrow,
 * the two vertical segments stacked into one line and the arrow got stuck halfway (the two stations, branch A and branch B, in testfield's "workflow stress test"). Lanes separate two arcs
 * sharing a station in y, but cannot manage x.
 *
 * Slot order, left to right: first the arc ends whose far end is to the **left** of this station, then those whose far end is to the **right**; within each side the **lowest lane is
 * outermost**. An arc's vertical and horizontal segments form an L opening toward the far end: leftward ones go on the left, rightward ones on the right, the two sides' Ls back to back and never
 * meeting; within the same side, if the one that turns low stood inside, the vertical segment of the one that turns high would pass through its horizontal segment - this is exactly the lane closed-interval argument turned
 * ninety degrees. A band's fork and merge points take no slot: the fork point has only landings and the merge point only takeoffs, and vertical segments at the same point share one line like a strand,
 * with no arrow ever pressed beneath.
 *
 * Returns two columns of offsets matching `arcs` one to one (px, relative to the lamp center); the side whose endpoint is not a lamp is always 0.
 */
export function arcTerminalOffsets(
  arcs: readonly Pick<TimelineArc, "air" | "from" | "lane" | "to">[],
  bands: readonly TimelineBand[],
  stations: readonly Pick<TimelineStation, "track">[],
): { takeoff: number[]; landing: number[] } {
  const takeoff = arcs.map(() => 0);
  const landing = arcs.map(() => 0);
  interface Terminal {
    arc: number;
    end: "takeoff" | "landing";
    /** −1 when the far end is on the left, 1 on the right. */
    side: -1 | 1;
    lane: number;
  }
  const byStation = new Map<number, Terminal[]>();
  const add = (station: number, terminal: Terminal): void => {
    const list = byStation.get(station) ?? [];
    list.push(terminal);
    byStation.set(station, list);
  };
  arcs.forEach((arc, j) => {
    const ends = arcEnds(arc, bands, stations);
    if (!ends.fromBand) {
      add(arc.from, { arc: j, end: "takeoff", lane: arc.lane, side: arc.to > arc.from ? 1 : -1 });
    }
    if (!ends.toBand) {
      add(arc.to, { arc: j, end: "landing", lane: arc.lane, side: arc.from > arc.to ? 1 : -1 });
    }
  });
  for (const list of byStation.values()) {
    // Arcs on the same station and in the same layer of air pairwise intersect (closed interval), so their lanes must differ; a stable sort lets arc order break ties.
    list.sort(
      (left, right) =>
        left.side - right.side || (left.side < 0 ? left.lane - right.lane : right.lane - left.lane),
    );
    list.forEach((terminal, k) => {
      const offset = (k - (list.length - 1) / 2) * TERMINAL_PITCH;
      if (terminal.end === "takeoff") takeoff[terminal.arc] = offset;
      else landing[terminal.arc] = offset;
    });
  }
  return { landing, takeoff };
}

/** The timeline's rows: each rail's midline, the platform row, the top of the pill columns, and the overall right shift. */
export interface TimelineLayout {
  /** Each rail's midline y, index = rail number; `rowY[0]` is the main line (the bottom row). */
  rowY: number[];
  /** The platform row's midline; without a band it degrades to the main-line row - the station head is then still on the rail row. */
  capY: number;
  /** The top of the pill columns. */
  pillsTop: number;
  /** How much the whole rail shifts right: 12 when a band starts at station 0 (the fork needs somewhere to land), otherwise 0. */
  inset: number;
  /** There is a band on screen. */
  banded: boolean;
}

/**
 * Row layout: top to bottom `t = R−1 … 0`, each rail first reserves its own **air** (arc lanes), then a 24px rail
 * row; the main line therefore lands at the bottom, right next to the platform row. Air is counted by the number
 * of arc lanes in that layer of air: with no arcs the topmost layer reserves 6px of breathing room and the rest
 * 0. Without a band R = 1, and the whole formula degrades pixel for pixel back to the old "arc lanes + rail row".
 */
export function timelineLayout(
  arcs: readonly TimelineArc[],
  bands: readonly TimelineBand[],
  /** A timeline with fills: first reserve the head row (`HEAD_ROW`) at the very top, and the whole formula otherwise shifts down unchanged. */
  heads = false,
): TimelineLayout {
  const banded = bands.length > 0;
  const tracks = banded ? Math.max(2, ...bands.map((band) => band.tracks.length)) : 1;
  const rowY: number[] = [];
  let y = heads ? HEAD_ROW : 0;
  for (let t = tracks - 1; t >= 0; t -= 1) {
    const lanes = arcLaneCount(arcs.filter((arc) => arc.air === t));
    // The highest lane's top line lands at y = 8: rowY = air + RAIL_ROW/2 = 8 + ARC_BASE + ARC_LANE × (lanes − 1).
    const air =
      lanes === 0
        ? t === tracks - 1
          ? 6
          : 0
        : 8 + ARC_BASE - RAIL_ROW / 2 + ARC_LANE * (lanes - 1);
    y += air;
    rowY[t] = y + RAIL_ROW / 2;
    y += RAIL_ROW;
  }
  const capY = banded ? y + PLATFORM_ROW / 2 : rowY[0]!;
  if (banded) y += PLATFORM_ROW;
  return {
    banded,
    capY,
    inset: banded && bands.some((band) => band.from === 0) ? CAPTION_X : 0,
    pillsTop: y + 8,
    rowY,
  };
}
