import type { ReactNode } from "react";
import type { TimelineArc, TimelineBand, TimelineInk, TimelineStation } from "./timeline-model.js";
import {
  ARC_BASE,
  ARC_LANE,
  arcEnds,
  arcTerminalOffsets,
  bandAt,
  bandForkX,
  bandMergeX,
  lampX,
  type TimelineLayout,
} from "./timeline-geometry.js";
import { MarchLight } from "./WorkflowMarchLight.js";
import { STREAM_GAP, StreamChevrons } from "./WorkflowStreamChevrons.js";

/**
 * Arc layer: the timeline's only SVG layer, drawing only
 * non-adjacent edges. From the source station's lamp rising to its own arc lane, running across to the target station, and dropping onto the target's lamp, arrow pointing down. A station's arc ends -
 * landing and takeoff treated alike - each take one slot, 10px apart (`arcTerminalOffsets`: those whose far end is on the left go left, on the right go right,
 * and on each side the lowest lane is outermost), so an outgoing vertical segment does not pass through an incoming arrow. On first appearance it is drawn from source to target
 * (`pathLength=1` makes dashoffset independent of geometry); afterwards only the ink color changes; an edge being walked gets a still light on top
 * (`MarchLight`: brightening toward the lamp end), leaving motion to the lamp itself.
 *
 * With a band the band is **one node**: a source in the band takes off from the band's merge point, and a target in the band
 * lands on the band's fork point (the landing moved up to 4px, where there is no lamp to stop at). An arc's height comes from its own **air** (`arc.air`): arcs within a band on the same rail
 * live in that rail's air, while cross-rail and band-level arcs all live in the topmost layer of air. Rail segments also move into this layer (`children`).
 *
 * A band-level arc's vertical segment goes all the way to **the endpoint's own row**: a source that is a station takes off from its lamp's row, a source that is a band takes off
 * from the merge point on the main line; landing is the same, the fork point on the main line or the target's lamp row. Rule three of the Loops board says vertical segments "pass through branch rows, taking the columns those
 * rows leave empty" - stopping beside the topmost rail row passes through nothing, and a whole row opens up between the main-line lamp and its own arc,
 * reading as broken. The design canvas generator stopping at `rowY[R−1]` is a shortcut, not a design.
 */
const INK_STROKE: Record<TimelineInk, string> = {
  faint: "var(--color-workflow-trace)",
  march: "var(--color-workflow-trace-strong)",
  strong: "var(--color-workflow-trace-strong)",
};

export function WorkflowTimelineArcs({
  arcs,
  bands,
  children,
  height,
  layout,
  markerId,
  stations,
  width,
}: {
  arcs: readonly TimelineArc[];
  bands: readonly TimelineBand[];
  /** All the stations (not the segment the draft cut): arc indices point into it, and each station's rail must be read. */
  stations: readonly TimelineStation[];
  layout: TimelineLayout;
  width: number;
  height: number;
  markerId: string;
  children?: ReactNode;
}) {
  const terminals = arcTerminalOffsets(arcs, bands, stations);
  const { inset, rowY } = layout;
  const rowOf = (track: number): number => rowY[track] ?? rowY[0]!;
  const trackOf = (index: number): number => stations[index]?.track ?? 0;
  // The whole layer is decoration and takes no pointer. Reason for the fix (real testing 2026-09-29): this SVG spans the whole timeline and is drawn after the fill head,
  // swallowing all hover and click on the head row - the frame would not light up and clicking the head could not open the side panel. Stations and pills draw above it, so nobody noticed before.
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute left-0 top-0 overflow-visible"
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      width={width}
    >
      <defs>
        {(["faint", "strong"] as const).map((ink) => (
          <marker
            id={`${markerId}-${ink}`}
            key={ink}
            markerHeight="6"
            markerWidth="6"
            orient="auto-start-reverse"
            refX="7"
            refY="4"
            viewBox="0 0 8 8"
          >
            <path d="M0,0.5 L7,4 L0,7.5 Z" fill={INK_STROKE[ink]} />
          </marker>
        ))}
      </defs>
      {children}
      {arcs.map((arc, j) => {
        // An arc on the same rail within a band lives entirely in that rail's air, with both ends still lamps; the other arcs treat the band as one node (`arcEnds`).
        const { fromBand, toBand } = arcEnds(arc, bands, stations);
        const source = bandAt(bands, arc.from);
        const target = bandAt(bands, arc.to);
        const ly = rowOf(arc.air) - ARC_BASE - ARC_LANE * arc.lane;
        // Both ends on lamps each take their own slot; the fork point and merge point are one point, not a row of lamps, and take no slot (offset always 0).
        const xa =
          fromBand && source !== undefined
            ? bandMergeX(source, inset)
            : lampX(arc.from, inset) + terminals.takeoff[j]!;
        const xb =
          toBand && target !== undefined
            ? bandForkX(target, inset)
            : lampX(arc.to, inset) + terminals.landing[j]!;
        const sign = xb < xa ? -1 : 1;
        // Takeoff and landing both hug **the endpoint's own row**: for a band it is the merge / fork point on the main line, for a station it is its lamp's row.
        const ya = fromBand ? rowY[0]! - 3 : rowOf(trackOf(arc.from)) - 7;
        const yb = toBand ? rowY[0]! - 4 : rowOf(trackOf(arc.to)) - 9;
        const tail = `V${yb}`;
        // Stream arc (presentation.md "Stream rails"): the horizontal segment breaks at the middle, giving way to a group of chevrons pointing in the arc's direction.
        const mid = (xa + xb) / 2;
        const across = arc.stream
          ? `H${mid - (STREAM_GAP / 2) * sign} M${mid + (STREAM_GAP / 2) * sign},${ly} H${xb - 8 * sign}`
          : `H${xb - 8 * sign}`;
        const path = `M${xa},${ya} V${ly + 8} Q${xa},${ly} ${xa + 8 * sign},${ly} ${across} Q${xb},${ly} ${xb},${ly + 8} ${tail}`;
        const ink = arc.ink === "march" ? "strong" : arc.ink;
        return (
          <g
            data-arc-from={arc.from}
            data-arc-ink={arc.ink}
            data-arc-stream={arc.stream ? "true" : undefined}
            data-arc-to={arc.to}
            data-testid="workflow-timeline-arc"
            key={`${arc.from}-${arc.to}-${arc.air}`}
          >
            <path
              className="wf-ink wf-draw"
              d={path}
              fill="none"
              markerEnd={`url(#${markerId}-${ink})`}
              pathLength={1}
              stroke={INK_STROKE[ink]}
              strokeWidth={1}
            />
            {arc.stream ? (
              <StreamChevrons
                direction={sign < 0 ? "left" : "right"}
                ink={arc.ink}
                x={mid}
                y={ly}
              />
            ) : null}
            {arc.ink === "march" && !arc.stream ? (
              // The marching edge's light is cut 6px short, stopping at the arrow root.
              <MarchLight
                d={`${path.slice(0, -tail.length)}V${yb - 6}`}
                from={{ x: xa, y: ya }}
                id={`${markerId}-lit-${j}`}
                to={{ x: xb, y: yb - 6 }}
              />
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}
