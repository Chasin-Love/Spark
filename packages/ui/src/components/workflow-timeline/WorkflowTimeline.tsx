import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { cn } from "@/components/lib/utils.js";
import { laneDisplayName } from "@/components/workflow-graph/lane-name.js";
import { phaseDisplayName } from "@/components/workflow-graph/phase-name.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type { TimelinePill, TimelineStation, WorkflowTimelineModel } from "./timeline-model.js";
import { ROSTER_PINS_CARD, rosterMore, stationRosterOf } from "./roster-model.js";
import { useTypewriter } from "./use-typewriter.js";
import { WorkflowAgentPill } from "./WorkflowAgentPill.js";
import { WorkflowMoreRow } from "./WorkflowMoreRow.js";
import {
  PILL_GAP,
  PILL_HEIGHT,
  RAIL_ROW,
  STATION_PITCH,
  STATION_WIDTH,
  stationX,
  timelineLayout,
  timelineWidth,
} from "./timeline-geometry.js";
import { WorkflowTimelineArcs } from "./WorkflowTimelineArcs.js";
import {
  WorkflowTimelineFills,
  useFillHeadTarget,
  useFreshFills,
} from "./WorkflowTimelineFills.js";
import type { TimelineFill } from "./timeline-holes.js";
import { timelineFrames } from "./timeline-frames.js";
import { WorkflowStationPlatform, WorkflowStationRow } from "./WorkflowTimelineStation.js";
import { WorkflowTimelineLamps, WorkflowTimelineTracks } from "./WorkflowTimelineTracks.js";
import {
  NO_FOLD,
  flightAfterScroll,
  foldStations,
  ledgeStubWidth,
  railKey,
  stationCameraLeft,
  timelineMaskStyle,
  type CameraFlight,
} from "./timeline-ledge.js";
import { useTimelineViewport } from "./use-timeline-viewport.js";
import { slideClass, slideStyle, useFillGrowth } from "./use-fill-growth.js";
import {
  WorkflowLedge,
  WorkflowTimelineScrollbar,
  prefersReducedMotion,
} from "./WorkflowTimelineLedge.js";

export { STATION_GAP, STATION_PITCH, STATION_WIDTH, timelineWidth } from "./timeline-geometry.js";

/**
 * Horizontal timeline: one rail, stations on the rail,
 * pills hanging under the stations, arcs in the air above the rail. Pure DOM + one SVG layer (arcs only), no canvas library.
 *
 * Geometry constants are identical word for word to the design canvas (`timeline-geometry.ts`): station width 168, station gap 24 (five stations = 936, fitting into the 960
 * session column), rail row 24, arc lane spacing 14. The lamp lands on the pill avatar column (station left edge + 17), the name lands on the sub-agent name column (station left edge + 34)
 * - the station head is a pill with no background.
 *
 * When wider than the container it scrolls freely: stations whose lamps scroll out of the viewport fold onto the **eave** on that side - the same lamp, 16px each,
 * landing on the clean ground at the viewport edge; the rail row fades 40px beside the eave, pills fade only at the viewport's true boundary; position lives in a 2px scrollbar at the bottom.
 * The native scrollbar is hidden, the right edge no longer gets a gradient, and the header no longer needs a rank band. The camera still aims at the running station; while the camera is flying the target station does not fold
 * (the viewport was measured before scrollTo, and counting it as out of view by a stale position mid-flight is a false alarm).
 *
 * A draft (`model.draft`) is written by the pen: stations are revealed one by one in declaration order, rail segments stretch out from the left,
 * lamps land, names are written out character by character, and the cursor follows the pen, blinking once it catches up with the flow. Stations the pen has not reached are not yet on the rail.
 */
function stationHeight(station: TimelineStation): number {
  // A station past the threshold is five pinned pills plus an "n more" row: that row is the sixth
  // pill, so a station is never taller than six pills.
  const roster = stationRosterOf(station, ROSTER_PINS_CARD);
  const n = roster === undefined ? station.pills.length : roster.pinned.length + 1;
  return n === 0 ? 0 : n * PILL_HEIGHT + (n - 1) * PILL_GAP;
}

/**
 * The timeline's overall height (arc lanes + rail row + platform row + the tallest column of pills). When the turn-tail summary expands /
 * collapses, the outer frame's height transitions between two values, so it must be computable outside rendering - the row layout is therefore
 * a pure function in `timeline-geometry.ts`. The 8px of padding at the end is the scrollbar's home (6px under the pills, 2px thick,
 * 4px on hover) - it overlays the padding against the bottom edge and does not change the height.
 */
export function timelineHeight(model: WorkflowTimelineModel): number {
  const rows = timelineLayout(model.arcs, model.bands, hasFillHeads(model));
  return rows.pillsTop + Math.max(0, ...model.stations.map(stationHeight)) + 8;
}

/** Only a timeline with fills has the head row (docs/dynamic-workflow/presentation.md "Holes on the timeline"). */
function hasFillHeads(model: Pick<WorkflowTimelineModel, "fills">): boolean {
  return (model.fills?.length ?? 0) > 0;
}

/** The interval between pills landing in sequence (same value as the design canvas). */
export const PILL_STAGGER_MS = 30;

function pillName(pill: TimelinePill, format: Parameters<typeof laneDisplayName>[1]): string {
  return pill.runtimeName ?? laneDisplayName(pill.lane, format);
}

export interface WorkflowTimelineProps {
  model: WorkflowTimelineModel;
  className?: string;
  /** Click a station; absent means the station head is not a control - the click bubbles to the host (the turn-tail summary's whole-block toggle). */
  onSelectStation?: (station: TimelineStation) => void;
  /**
   * Click the roster station's "n more" row: open run details, landing on this station. Gated separately from the station head's
   * `onSelectStation`: in the turn-tail summary the station head is still part of the whole-block toggle, while that row
   * is a door. Absent means that row is static.
   */
  onOpenMore?: (station: TimelineStation) => void;
  /** Click a pill (with a session opens the transcript, without opens a placeholder); absent means not clickable. */
  onOpenPill?: (pill: TimelinePill) => void;
  /**
   * Click the script pill: open the whole run's script transcript,
   * landing on this station; absent means the script pill is not clickable. Gated separately from `onOpenPill`, each for its own lane.
   */
  onOpenWorkspace?: (pill: TimelinePill) => void;
  /**
   * Click a fill's head (docs/dynamic-workflow/presentation.md "Holes on the timeline"): open the side panel, landing on the fill's
   * title (the first station it wrote). Absent means the head is not a control.
   */
  onOpenFill?: (fill: TimelineFill) => void;
}

export const WorkflowTimeline = memo(function WorkflowTimeline({
  className,
  model,
  onOpenFill,
  onOpenMore,
  onOpenPill,
  onOpenWorkspace,
  onSelectStation,
}: WorkflowTimelineProps) {
  const { intl } = useSparkIntl();
  const format = intl.formatMessage.bind(intl);
  const markerId = useId();
  const scrollRef = useRef<HTMLDivElement>(null);
  // The scroll-layer element also goes into state: on the draft's first frame n === 0 returns null, and the scroll layer mounts one frame later - the viewport hook depends on the element,
  // so the listener attaches once the element appears (depending on the ref object, the first frame's null would make it never attach).
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const attachScroller = useCallback((element: HTMLDivElement | null) => {
    scrollRef.current = element;
    setScroller(element);
  }, []);
  // One flight of the camera: recorded at takeoff, cleared on landing or when the user takes over; during flight the target station does not fold.
  const [flight, setFlight] = useState<CameraFlight | undefined>(undefined);

  const { arcs } = model;
  const draft = model.draft !== undefined;
  const fullNames = model.stations.map((station) => phaseDisplayName(station.naming, format));
  const pen = useTypewriter(draft ? fullNames : undefined);
  const stations = draft ? model.stations.slice(0, pen.visible) : model.stations;
  const n = stations.length;
  const rails = draft ? model.rails.filter((rail) => rail.to < n) : model.rails;
  // Row layout: when there is a band the main line lands on the bottom
  // row, branches stack above it, and station heads move to the platform row; without a band the whole formula degrades pixel for pixel back to the old "arc lanes + rail row",
  // the DOM also takes the original branch.
  // Fills (docs/dynamic-workflow/presentation.md "Holes on the timeline"): with a head there is one extra 24px row on top; a tail
  // hole adds 40px after the last station; which **head** (`data-fill-head`, the pen mark of a no-phase fill too) the pointer or keyboard focus lands on is worked out by delegation from the root node,
  // and that one frame is drawn accordingly. Stations and pills light up nothing - see timeline-frames.ts for why this was fixed.
  const fills = (model.fills ?? []).filter((fill) => fill.to < n);
  const layout = timelineLayout(model.arcs, model.bands, fills.length > 0);
  const { banded, inset, pillsTop } = layout;
  const top = layout.rowY[0]! - RAIL_ROW / 2;
  const width = timelineWidth(n, inset, model.tailStub !== undefined);
  const height = timelineHeight(draft ? { ...model, stations } : model);
  const frames = timelineFrames({
    columnHeight: (i) => stationHeight(stations[i]!),
    fills,
    height,
    inset,
    layout,
    parents: model.holeParents ?? {},
    stations,
    width,
  });
  const fillTarget = useFillHeadTarget(frames.length > 0);
  const fresh = useFreshFills(frames);
  // Growth: when a fill joins the run, stations inserted to the right of the column slide open (`use-fill-growth.ts`).
  const slide = useFillGrowth(model);
  // Pills land station by station from left to right, top to bottom within a station: the kth pill is delayed k × 30 ms (the "n more" row queues too).
  let pillOrdinal = 0;
  const nextDelay = () => {
    const delay = PILL_STAGGER_MS * pillOrdinal;
    pillOrdinal += 1;
    return delay;
  };
  // Rail segments are looked up by **a pair of stations**: in a band one station can grow a main-line segment,
  // a fork segment, and a double segment at the same time.
  const railByPair = useMemo(
    () => new Map(rails.map((rail) => [railKey(rail.from, rail.to), rail])),
    [rails],
  );

  // Viewport: where it is scrolled to, how wide, how wide the content is. When it cannot be measured (jsdom) all three are 0, and nothing below folds.
  const viewport = useTimelineViewport(scroller, width);
  // After every scroll sample, settle the flight: landing or deviating ends it. Decided by position only, no timer.
  useEffect(() => {
    setFlight((current) => flightAfterScroll(current, viewport.scrollLeft));
  }, [viewport.scrollLeft]);
  const overflow = viewport.clientWidth > 0 && viewport.scrollWidth > viewport.clientWidth;
  const fold = overflow
    ? foldStations(n, viewport.scrollLeft, viewport.clientWidth, flight?.index, inset)
    : NO_FOLD;
  const folded = useMemo(() => new Set([...fold.left, ...fold.right]), [fold]);
  // The mask has two bands: the rail band fades beside the eave, the pill band fades only at the viewport's true boundary.
  const mask = overflow
    ? timelineMaskStyle(fold, pillsTop - 8, {
        left: viewport.scrollLeft > 0,
        right: viewport.scrollLeft < viewport.scrollWidth - viewport.clientWidth - 1,
      })
    : undefined;

  const scrollTo = useCallback((left: number) => {
    const element = scrollRef.current;
    if (element === null) return;
    element.scrollTo({ behavior: prefersReducedMotion() ? "auto" : "smooth", left });
  }, []);
  // The lamp on the eave: the camera brings that station back to center (same rule as the camera for a running station).
  const selectFolded = useCallback(
    (index: number) =>
      scrollTo(stationCameraLeft(index, scrollRef.current?.clientWidth ?? 0, inset)),
    [inset, scrollTo],
  );
  // When focus is on a station head or a lamp on the eave, ← → each scroll one station.
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const target = event.target as HTMLElement;
      if (target.closest("[data-testid='workflow-timeline-station'], .wf-ledge") === null) return;
      const element = scrollRef.current;
      if (element === null || element.scrollWidth <= element.clientWidth) return;
      event.preventDefault();
      scrollTo(element.scrollLeft + (event.key === "ArrowLeft" ? -STATION_PITCH : STATION_PITCH));
    },
    [scrollTo],
  );

  // Camera: when wider than the container, scroll the focus station into view; once the user has scrolled themselves it stops grabbing (re-anchors only when the focus station changes).
  // In a run the focus is the running station (centered); in a draft the focus follows the pen - the newest revealed station hugs the right edge.
  // The draft's landing is index·PITCH + STATION_WIDTH − clientWidth: it must not add one extra station gap (that overshoots by 24px and only lands right by relying on the browser's clamping).
  const focusIndex = draft ? (n > 0 ? n - 1 : undefined) : model.runningIndex;
  useEffect(() => {
    const element = scrollRef.current;
    if (element === null || focusIndex === undefined) return;
    if (element.scrollWidth <= element.clientWidth) return;
    const left = draft
      ? Math.max(0, stationX(focusIndex, inset) + STATION_WIDTH - element.clientWidth)
      : stationCameraLeft(focusIndex, element.clientWidth, inset);
    // Takeoff: the target is clamped to the scrollable range; already being on the target does not count as flying.
    const target = Math.min(left, element.scrollWidth - element.clientWidth);
    const from = element.scrollLeft;
    setFlight(Math.abs(from - target) <= 1 ? undefined : { from, index: focusIndex, target });
    element.scrollTo({ behavior: prefersReducedMotion() ? "auto" : "smooth", left });
  }, [draft, focusIndex, inset]);

  if (n === 0) return null;

  const stationTitleOf = (phaseId: string): string => {
    const station = model.stations.find((candidate) => candidate.id === phaseId);
    return station === undefined ? phaseId : phaseDisplayName(station.naming, format);
  };
  const stationTitle = (station: TimelineStation): string => {
    const name = phaseDisplayName(station.naming, format);
    return station.onLoop && station.rounds > 0
      ? `${name} · ${intl.formatMessage({ id: "chat.toolCall.workflow.timeline.rounds" }, { count: station.rounds })}`
      : name;
  };

  const renderPill = (pill: TimelinePill) => {
    const enterDelayMs = nextDelay();
    const label = pillName(pill, format);
    // Sub-agent pills in a live run are always openable: with a session open the transcript, for one not yet started
    // open the placeholder of the same tab - the slot identity (`pill.slot`) is its handle. No run, no slot.
    // Script pills use the same opening grammar: in a live run having a handle
    // makes it openable, landing on the first card of this station. It has no hue, so the hover outline falls back to border-hover (the pill's own rule).
    const open =
      onOpenPill !== undefined && pill.slot !== undefined
        ? {
            label: format({ id: "chat.toolCall.workflow.timeline.openAgent" }, { name: label }),
            onOpen: () => onOpenPill(pill),
            testId: "workflow-timeline-pill-open",
          }
        : onOpenWorkspace !== undefined && pill.workspace !== undefined
          ? {
              label: format(
                { id: "chat.toolCall.workflow.timeline.openScript" },
                { phase: stationTitleOf(pill.workspace.phaseId) },
              ),
              onOpen: () => onOpenWorkspace(pill),
              testId: "workflow-timeline-workspace-open",
            }
          : undefined;
    return (
      <WorkflowAgentPill
        enterDelayMs={enterDelayMs}
        key={pill.key}
        avatarIndex={pill.avatarIndex}
        laneClass={pill.laneClass}
        name={label}
        status={pill.status}
        {...(open === undefined ? {} : { open })}
      />
    );
  };

  const ledgeProps = {
    nameOf: (index: number) => fullNames[index]!,
    onSelect: selectFolded,
    rails: railByPair,
    stations,
    top,
  };

  return (
    <div
      className={cn("wf-motion wf-timeline min-w-0", className)}
      data-testid="workflow-timeline"
      onKeyDown={onKeyDown}
      {...fillTarget.handlers}
    >
      {/* The eaves and the scrollbar are laid over the scroll layer, positioned relative to it (not to the outer frame with padding). */}
      <div className="relative">
        <div
          className="wf-scroller overflow-x-auto overflow-y-hidden"
          data-testid="workflow-timeline-scroller"
          data-timeline-fade={
            fold.left.length > 0 && fold.right.length > 0
              ? "both"
              : fold.left.length > 0
                ? "left"
                : fold.right.length > 0
                  ? "right"
                  : undefined
          }
          ref={attachScroller}
          style={mask}
        >
          <div className="relative" style={{ height, width }}>
            {/* The filled box (below everything) and the head (on the head row): docs/dynamic-workflow/presentation.md "Holes on the timeline". */}
            <WorkflowTimelineFills
              active={fillTarget.active}
              fills={fills}
              frames={frames}
              fresh={fresh}
              height={height}
              inset={inset}
              width={width}
              {...(onOpenFill === undefined ? {} : { onOpenFill })}
            />
            <WorkflowTimelineArcs
              arcs={arcs}
              bands={model.bands}
              height={height}
              layout={layout}
              markerId={markerId}
              stations={model.stations}
              width={width}
            >
              {/* When there are bands the track also goes into this SVG layer: forks and joins are curves, which a DOM border cannot draw. */}
              {banded ? (
                <WorkflowTimelineTracks
                  folded={folded}
                  layout={layout}
                  model={{ bands: model.bands, rails, stations }}
                />
              ) : null}
            </WorkflowTimelineArcs>

            {banded ? (
              <WorkflowTimelineLamps
                draft={draft}
                folded={folded}
                layout={layout}
                stations={stations}
                {...(slide === undefined ? {} : { slide })}
              />
            ) : null}

            {banded ? (
              <WorkflowStationPlatform
                folded={folded}
                fullNames={fullNames}
                layout={layout}
                stations={stations}
                titleOf={stationTitle}
                {...(slide === undefined ? {} : { slide })}
                {...(onSelectStation === undefined ? {} : { onSelectStation })}
              />
            ) : (
              <WorkflowStationRow
                draft={draft}
                folded={folded}
                fresh={fresh}
                fullNames={fullNames}
                pen={pen}
                rails={railByPair}
                stations={stations}
                titleOf={stationTitle}
                top={top}
                width={width}
                {...(slide === undefined ? {} : { slide })}
                {...(model.tailStub === undefined ? {} : { tailStub: model.tailStub })}
                {...(onSelectStation === undefined ? {} : { onSelectStation })}
              />
            )}

            {stations.map((station, i) => {
              const roster = stationRosterOf(station, ROSTER_PINS_CARD);
              // With a roster there is still something to say: when all of a station's pills are culled by the cap, the "n more" row remains instead of vanishing into thin air.
              if (station.pills.length === 0 && roster === undefined) return null;
              return (
                <div
                  className={cn(
                    "absolute flex flex-col",
                    station.ghost && "wf-ghost",
                    slideClass(i, slide),
                  )}
                  data-fill={station.fill}
                  data-station-roster={roster === undefined ? undefined : "true"}
                  data-testid="workflow-timeline-pills"
                  key={station.id}
                  style={{
                    ...slideStyle(i, slide),
                    gap: PILL_GAP,
                    left: stationX(i, inset),
                    top: pillsTop,
                    width: STATION_WIDTH,
                  }}
                >
                  {roster === undefined ? (
                    station.pills.map(renderPill)
                  ) : (
                    // Roster station: the five pinned ones reuse the pill wiring, followed by one row
                    // "n more" - click it to open run details, landing on this station (`onOpenMore`, its own door).
                    <>
                      {roster.pinned.map(renderPill)}
                      <WorkflowMoreRow
                        enterDelayMs={nextDelay()}
                        more={rosterMore(roster)}
                        {...(onOpenMore === undefined ? {} : { onOpen: () => onOpenMore(station) })}
                      />
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        {/* Edge eaves (appended to "Edge eaves"): stops folded to the two sides of the viewport, a row of lights lands on the track row, and the content under the eaves has been cleared by the mask. */}
        <WorkflowLedge
          indexes={fold.left}
          side="left"
          stubWidth={ledgeStubWidth(fold, "left", viewport.scrollLeft, viewport.clientWidth, inset)}
          {...ledgeProps}
        />
        <WorkflowLedge
          indexes={fold.right}
          side="right"
          stubWidth={ledgeStubWidth(
            fold,
            "right",
            viewport.scrollLeft,
            viewport.clientWidth,
            inset,
          )}
          {...ledgeProps}
        />
        {overflow ? <WorkflowTimelineScrollbar scrollRef={scrollRef} viewport={viewport} /> : null}
      </div>
    </div>
  );
});
