import type { CSSProperties } from "react";
import { lampX, stationX, STATION_WIDTH } from "./timeline-geometry.js";

/**
 * The eave's pure geometry: one rail compressed at both ends.
 *
 * The timeline scrolls freely; stations whose lamps scroll past the viewport edge **fold** onto the eave on that side - the same 10px lamp, 16px each,
 * with small rail segments of the same ink between them, landing on the clean ground at the viewport edge. The rail row fades 40px beside the eave; pills fade only at the viewport boundary.
 * Folding is a fixed point: the wider the eave (the more lamps), the more stations it presses under, so compute repeatedly until the set stops changing.
 *
 * Everything is in viewport coordinates (x = the station's lamp center − scrollLeft). No React, no DOM.
 */
export const LEDGE_LAMP = 10;
export const LEDGE_PITCH = 16;
export const LEDGE_PAD = 8;
export const LEDGE_FADE = 40;
export const LEDGE_MAX_LAMPS = 3;
/** The width taken by the `+n` count. */
const LEDGE_MORE = 26;
/** A short rail segment from the eave to the content side shorter than this is not drawn (it would be a dot). */
const STUB_MIN = 6;
/** The minimum length of the scrollbar thumb. */
const THUMB_MIN = 24;

export interface TimelineFold {
  /** Stations folded onto the left eave (ascending). */
  left: number[];
  /** Stations folded onto the right eave (ascending). */
  right: number[];
}

export const NO_FOLD: TimelineFold = { left: [], right: [] };

/** The width one side's eave takes (including padding on both sides; 0 lamps = no eave). */
export function ledgeWidth(count: number): number {
  if (count <= 0) return 0;
  const lamps = Math.min(count, LEDGE_MAX_LAMPS) * LEDGE_PITCH - (LEDGE_PITCH - LEDGE_LAMP);
  return LEDGE_PAD + lamps + (count > LEDGE_MAX_LAMPS ? LEDGE_MORE : 0) + LEDGE_PAD;
}

/**
 * The fold set: stations whose lamps are under "eave + fade"; iterated to a fixed point. When the viewport was not measured (width 0) nothing folds.
 * `keep` is the station the camera is flying toward: the viewport was measured before `scrollTo`, and during the few hundred milliseconds of smooth scrolling in flight
 * it counts as out of view by the stale scrollLeft - but it is about to come in, and flashing a lamp on the eave would be a false alarm, so neither side takes it.
 * `inset` is the rightward shift of the whole rail when there is a band: the lamps move with it, and the fold criterion moves with it.
 */
export function foldStations(
  count: number,
  scrollLeft: number,
  clientWidth: number,
  keep?: number,
  inset = 0,
): TimelineFold {
  if (count === 0 || clientWidth <= 0) return NO_FOLD;
  const xs = Array.from({ length: count }, (_, i) => lampX(i, inset) - scrollLeft);
  let left: number[] = [];
  let right: number[] = [];
  for (let pass = 0; pass < 8; pass += 1) {
    const lw = left.length === 0 ? 0 : ledgeWidth(left.length) + LEDGE_FADE;
    const rw = right.length === 0 ? 0 : ledgeWidth(right.length) + LEDGE_FADE;
    const nextLeft = xs.flatMap((x, i) => (x < lw && i !== keep ? [i] : []));
    const nextRight = xs.flatMap((x, i) =>
      x > clientWidth - rw && i !== keep && !nextLeft.includes(i) ? [i] : [],
    );
    if (nextLeft.length === left.length && nextRight.length === right.length) break;
    left = nextLeft;
    right = nextRight;
  }
  return left.length === 0 && right.length === 0 ? NO_FOLD : { left, right };
}

/** The lamps shown on the eave (at most three, those toward the content end first) and the count. */
export function ledgeLamps(
  indexes: readonly number[],
  side: "left" | "right",
): { shown: number[]; more: number } {
  const more = Math.max(0, indexes.length - LEDGE_MAX_LAMPS);
  const shown =
    more === 0
      ? [...indexes]
      : side === "left"
        ? indexes.slice(more)
        : indexes.slice(0, LEDGE_MAX_LAMPS);
  return { shown, more };
}

/**
 * The width of the short rail segment between the eave and the first open station: for the left eave from the eave's inner edge to 6px before that station's lamp; for the right eave from the last open
 * station's **slot end** (not the lamp - otherwise it would cut across its station head text) to the eave's inner edge. Shorter than 6 is not drawn.
 */
export function ledgeStubWidth(
  fold: TimelineFold,
  side: "left" | "right",
  scrollLeft: number,
  clientWidth: number,
  inset = 0,
): number {
  const indexes = side === "left" ? fold.left : fold.right;
  if (indexes.length === 0) return 0;
  const inner = ledgeWidth(indexes.length) - LEDGE_PAD;
  let width: number;
  if (side === "left") {
    const open = indexes[indexes.length - 1]! + 1;
    width = lampX(open, inset) - scrollLeft - STUB_MIN - inner;
  } else {
    const open = indexes[0]! - 1;
    width = clientWidth - inner - (stationX(open, inset) + STATION_WIDTH - scrollLeft);
  }
  return width < STUB_MIN ? 0 : Math.round(width);
}

/** Whether there is still content outside on each side of the viewport (left: scrolled past; right: not scrolled to the end). */
export interface EdgeOverflow {
  left: boolean;
  right: boolean;
}

/**
 * The scroll layer's mask, in **two horizontal bands** (user revision: pills fade only at the true boundary, moving in step with their station's lamp):
 *   - Rail band (arc air + rail row, height `railBand`): on the side with an eave, fully transparent under the eave, then 40px fading to opaque - the eave must land on
 *     a clean ground; on a side with no eave but overflow, 40px fading from the viewport edge (station head text is not cut hard).
 *   - Pill band (the remaining height): fades 40px only at the viewport edge, and only when that side really has content outside. Pills do not fold with lamps
 *     (both sides symmetric), lit under the eave, bright all the way to the boundary.
 * The two layers of mask each take one band (no-repeat, cut apart by position / size), composited by default add = union. When neither side overflows there is no mask.
 */
export function timelineMaskStyle(
  fold: TimelineFold,
  railBand: number,
  edges: EdgeOverflow,
): CSSProperties | undefined {
  if (!edges.left && !edges.right) return undefined;
  const edgeLeft = edges.left ? `transparent 0px, #000 ${LEDGE_FADE}px` : "#000 0px";
  const edgeRight = edges.right
    ? `#000 calc(100% - ${LEDGE_FADE}px), transparent 100%`
    : "#000 100%";
  const railLeft =
    fold.left.length > 0
      ? `transparent ${ledgeWidth(fold.left.length) + LEDGE_PAD}px, #000 ${ledgeWidth(fold.left.length) + LEDGE_PAD + LEDGE_FADE}px`
      : edgeLeft;
  const railRight =
    fold.right.length > 0
      ? `#000 calc(100% - ${ledgeWidth(fold.right.length) + LEDGE_PAD + LEDGE_FADE}px), transparent calc(100% - ${ledgeWidth(fold.right.length) + LEDGE_PAD}px)`
      : edgeRight;
  const image = `linear-gradient(90deg, ${railLeft}, ${railRight}), linear-gradient(90deg, ${edgeLeft}, ${edgeRight})`;
  const size = `100% ${railBand}px, 100% calc(100% - ${railBand}px)`;
  const position = `0 0, 0 ${railBand}px`;
  return {
    WebkitMaskImage: image,
    WebkitMaskPosition: position,
    WebkitMaskRepeat: "no-repeat, no-repeat",
    WebkitMaskSize: size,
    maskImage: image,
    maskPosition: position,
    maskRepeat: "no-repeat, no-repeat",
    maskSize: size,
  };
}

/** The scrollbar thumb: length = viewport² / content (not shorter than 24), position by scroll ratio; absent when not overflowing. */
export function scrollbarThumb(
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
): { left: number; width: number } | undefined {
  if (clientWidth <= 0 || scrollWidth <= clientWidth) return undefined;
  const width = Math.max(THUMB_MIN, (clientWidth * clientWidth) / scrollWidth);
  const range = scrollWidth - clientWidth;
  const left = ((clientWidth - width) * Math.min(Math.max(scrollLeft, 0), range)) / range;
  return { left: Math.round(left), width: Math.round(width) };
}

/**
 * One flight of the camera: `scrollTo(target)` has been issued and has not landed yet. During flight `index` does not fold.
 * `from` is the scrollLeft sampled last time - smooth scrolling only approaches the target monotonically, so "farther than last time" means the user took over.
 */
export interface CameraFlight {
  index: number;
  /** The landing clamped by `scrollWidth − clientWidth`. */
  target: number;
  from: number;
}

/**
 * After one scroll sample, is the flight still on: landing (±1px) or deviating (the user took over) ends it, otherwise record this position and keep flying.
 * Decided by scroll position only, no timer - a smooth scroll interrupted by the user never reaches the target, and a timer fallback would make the target station miss folding.
 */
export function flightAfterScroll(
  flight: CameraFlight | undefined,
  scrollLeft: number,
): CameraFlight | undefined {
  if (flight === undefined) return undefined;
  const distance = Math.abs(scrollLeft - flight.target);
  if (distance <= 1) return undefined;
  if (distance > Math.abs(flight.from - flight.target) + 1) return undefined;
  return scrollLeft === flight.from ? flight : { ...flight, from: scrollLeft };
}

/** Camera: the scrollLeft that scrolls a station to the exact middle of the viewport (the left end not below 0). A lamp on the eave, once clicked, takes this path. */
export function stationCameraLeft(index: number, clientWidth: number, inset = 0): number {
  return Math.max(0, stationX(index, inset) - (clientWidth - STATION_WIDTH) / 2);
}

/**
 * The lookup key for rail segments: **a pair of stations**, not the start. A station in a band can grow several segments at the same time -
 * one on the main line, one at the fork, one double segment - and looking up by start would get whichever was ordered first.
 */
export function railKey(from: number, to: number): string {
  return `${from}>${to}`;
}
