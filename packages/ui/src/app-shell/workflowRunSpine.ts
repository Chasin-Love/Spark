import type {
  TimelineInk,
  WorkflowTimelineModel,
} from "@/components/workflow-timeline/timeline-model.js";

/**
 * The spine's layout (docs/dynamic-workflow/presentation.md "The spine"): translates the timeline model into the vertical tracks to draw **per section**
 * and the **joint rows** between sections. Pure functions, only indices and pixels, no React, no DOM - the render pieces
 * just draw what it says.
 *
 * Laid out like a commit graph: tracks on the left, text on the right, the two never sharing a column. Track t's vertical rail sits at `x = 21 + pitch*t`,
 * and the whole spine's text starts from one column (`39 + gutter`, `gutter = pitch*(T - 1)`, T being the widest band's track count) - whichever
 * track a station stands on, only its lamp moves, never its text. Previously a section head yielded only to **its own** track (`39 + 12*track`), so another track
 * crossing the section ran over the station name; with more tracks, the main line's station names got crossed one by one.
 *
 * Forks and joins happen **between** two stations, so each gets its own joint row (`SPINE_JOINT_PX`) instead of squeezing into an adjacent section's head:
 * every band has one fork row hung before its first section and one join row hung after its last. Previously the curve was drawn on the band's first section's top 13px,
 * and the join on the joining station's top or the last section's **bottom** - when a band began at the first station the fork dropped in from outside the list, and when a band ended at the last station the join was drawn
 * below the last pill, joining back into a main track that had ended long ago.
 *
 * A band with no predecessor has an **open** fork row (`open`): the main track does not come from a previous station but starts a round cap 4px above the row - a root;
 * a band with no joining station has an open join row too, the main track closing 4px below the row - a sink (the TAIL / STUB on the card).
 * Bug cause (2026-09-24, on a real machine): the first version drew joint rows only when a predecessor / joining station existed, with strands starting and ending on their own lamps;
 * when the whole workflow was one band and each strand had only one station (four phases in pairwise parallel), every strand had zero length
 * and the spine showed only four dangling lamps. Open joint rows live in their own rows and never press onto section heads or pills, so they are always drawn.
 *
 * A strand's vertical track runs from the fork row's bottom to the join row's top. The vertical rail is still split per section into upper half, lower half and the full-section
 * `full`, stretching with the section's expand/collapse, with nothing to measure.
 */

/** The joint row's height. */
export const SPINE_JOINT_PX = 16;
/** The main-line vertical rail's x (center). */
export const SPINE_TRACK_X = 21;
/** With at most this many branch tracks the pitch is 12; beyond that it tightens to 8. */
const WIDE_PITCH_BRANCHES = 4;

/**
 * One vertical rail segment: `above` = section top to the lamp, `below` = lamp to section bottom, `full` = passing through the whole section. `stream` = it is one half of a stream rail:
 * at the section boundary it yields the chevron's notch, and the `below` half is responsible for drawing the chevron inside the notch (presentation.md "The spine").
 */
export interface SpineRailPiece {
  track: number;
  ink: TimelineInk;
  position: "above" | "below" | "full";
  stream?: true;
}

/** One joint row: the main track passes straight through (its ink is the ink of the main segment crossing it), each branch gets one curve. */
export interface SpineJoint {
  main: TimelineInk;
  branches: { track: number; ink: TimelineInk }[];
  /** Open ends: a fork row with no predecessor (root), a join row with no joining station (sink) - the main track sticks only a short stub out of the row. */
  open?: true;
}

export interface SpineSection {
  rails: SpineRailPiece[];
  /** The fork row hung **before** this section (this section is some band's first section). */
  fork?: SpineJoint;
  /** The join row hung **after** this section (this section is some band's last section). */
  merge?: SpineJoint;
}

export interface SpineLayout {
  /** The spacing between two adjacent tracks. */
  pitch: number;
  /** The extra width the text column yields compared to the no-band case: `pitch*(T - 1)`; 0 when there are no bands. */
  gutter: number;
  sections: SpineSection[];
}

export function spineLayout(model: WorkflowTimelineModel): SpineLayout {
  const { bands, rails, stations } = model;
  const widest = Math.max(1, ...bands.map((band) => band.tracks.length));
  const pitch = widest - 1 <= WIDE_PITCH_BRANCHES ? 12 : 8;
  const bandAt = (i: number) => bands.find((band) => band.from <= i && i <= band.to);
  // A two-station segment only says "these two stations run in parallel", and the spine draws nothing; fork / join segments are drawn by joint rows, not inside sections either. Stream rails, like ordinary segments,
  // are drawn in two halves, just with one notch extra.
  const plain = rails.filter((rail) => rail.kind === undefined || rail.kind === "stream");
  const railOf = (from: number, to: number) =>
    plain.find((rail) => rail.from === from && rail.to === to);
  const plainInk = (from: number, to: number): TimelineInk => railOf(from, to)?.ink ?? "faint";
  const streamMark = (from: number, to: number) =>
    railOf(from, to)?.kind === "stream" ? { stream: true as const } : {};

  const sections: SpineSection[] = stations.map((_, i) => {
    const band = bandAt(i);
    if (band === undefined) {
      // Stations outside any band: as before, the previous station draws the lower half, the next station the upper half; an absent neighbor leaves blank. Of fork / join segments,
      // the main-line one (kind absent) joins here as usual, while the branch ones belong to the joint row.
      const pieces: SpineRailPiece[] = [];
      const above = plain.find((rail) => rail.to === i);
      const below = plain.find((rail) => rail.from === i);
      if (above !== undefined)
        pieces.push({ ink: above.ink, position: "above", ...streamMark(above.from, i), track: 0 });
      if (below !== undefined)
        pieces.push({ ink: below.ink, position: "below", ...streamMark(i, below.to), track: 0 });
      return { rails: pieces };
    }
    const pieces: SpineRailPiece[] = [];
    band.tracks.forEach((track, t) => {
      const members = track.stations;
      const at = members.indexOf(i);
      if (at >= 0) {
        // Its own track: the upper half connects to the previous member or the fork row, the lower half to the next member or the join row.
        const previous = members[at - 1];
        const next = members[at + 1];
        pieces.push({
          ink: previous === undefined ? track.entry : plainInk(previous, i),
          position: "above",
          ...(previous === undefined ? {} : streamMark(previous, i)),
          track: t,
        });
        pieces.push({
          ink: next === undefined ? track.exit : plainInk(i, next),
          position: "below",
          ...(next === undefined ? {} : streamMark(i, next)),
          track: t,
        });
        return;
      }
      // Other tracks pass through this whole section: before the first member it is entry ink, after the last member it is exit ink, and in between it is that segment's ink.
      // The main track crossing a branch station is this same one.
      const before = members.filter((member) => member < i).pop();
      const after = members.find((member) => member > i);
      const ink =
        before === undefined
          ? track.entry
          : after === undefined
            ? track.exit
            : plainInk(before, after);
      pieces.push({ ink, position: "full", track: t });
    });
    return { rails: pieces };
  });

  for (const band of bands) {
    const main = band.tracks[0]!;
    const branches = (end: "entry" | "exit") =>
      band.tracks.slice(1).map((track, k) => ({ ink: track[end], track: k + 1 }));
    sections[band.from]!.fork = {
      branches: branches("entry"),
      main: main.entry,
      ...(band.pred === undefined ? { open: true as const } : {}),
    };
    sections[band.to]!.merge = {
      branches: branches("exit"),
      main: main.exit,
      ...(band.join === undefined ? { open: true as const } : {}),
    };
  }
  return { gutter: pitch * (widest - 1), pitch, sections };
}
