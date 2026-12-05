/**
 * Bands and rails.
 *
 * The `alongside` the analyzer reports is a **node fact**: on entering this phase, the strands of other phases not yet joined are still running.
 * Here it is folded into a **band** on screen - a contiguous stretch of phases in declaration order, internally split into several **rails**, rail 0 being the main line
 * (the bottom row), with branch rails stacked above it. It forks before the band and merges after it; arcs treat the whole band as **one node**.
 *
 * Only indices, no ids, no ink, no pixels: the timeline model and the sidebar's mini run line share the same fold, and the latter has only
 * the index space of `phaseNames`, with no display graph.
 */

/**
 * A phase stream (docs/dynamic-workflow/presentation.md "Streams"): the `from` station hands things to the `to` station while both are running. Only indices,
 * in the same index space as `alongside`.
 */
export interface StreamSpec {
  from: number;
  to: number;
}

/** A band: all stations on the closed interval `[from, to]`; `tracks[0]` is the main line. */
export interface PhaseBand {
  from: number;
  to: number;
  tracks: number[][];
}

/**
 * Fold bands. `alongside[i]` = the indices of stations parallel to station i (out-of-range, self-referencing, and unlisted ones are treated as unsaid).
 *
 * 1. Symmetrize: `alongside` can only be reported by the later one (when entering B, A is still running, and A's payload does not have B), while on screen
 *    the two stations are peers.
 * 2. Connected components of `~` with >= 2 members give an interval `[min, max]`; intersecting intervals merge; gaps inside an interval also count as members
 *    (for robustness - they do not occur without loops).
 * 3. Rails are a greedy coloring of the interval graph, in **declaration order**: each member lands on the lowest rail where no member is parallel to it,
 *    otherwise a new rail opens. The first member is therefore always on rail 0.
 * 4. With streams (`streams`), coloring treats two stations as parallel only when "neither can reach the other": a phase and each of its downstream phases are
 *    work on one line, and however simultaneously they run they belong on one rail. A band whose members all land on one rail is **dissolved** - it is not a
 *    band, the stations return to the main line, joined by stream rails (spec "Bands and tracks"). The sidebar's mini run line does not pass streams.
 */
export function foldPhaseBands(
  count: number,
  alongside: readonly (readonly number[])[],
  streams: readonly StreamSpec[] = [],
): PhaseBand[] {
  const near = Array.from({ length: Math.max(0, count) }, () => new Set<number>());
  for (let i = 0; i < near.length; i += 1) {
    for (const j of alongside[i] ?? []) {
      if (!Number.isInteger(j) || j < 0 || j >= near.length || j === i) continue;
      near[i]!.add(j);
      near[j]!.add(i);
    }
  }

  const seen = Array.from({ length: near.length }, () => false);
  const spans: { from: number; to: number }[] = [];
  for (let root = 0; root < near.length; root += 1) {
    if (seen[root] === true || near[root]!.size === 0) continue;
    let from = root;
    let to = root;
    const stack = [root];
    seen[root] = true;
    while (stack.length > 0) {
      const i = stack.pop()!;
      if (i < from) from = i;
      if (i > to) to = i;
      for (const j of near[i]!) {
        if (seen[j] === true) continue;
        seen[j] = true;
        stack.push(j);
      }
    }
    spans.push({ from, to });
  }

  spans.sort((left, right) => left.from - right.from);
  const merged: { from: number; to: number }[] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last !== undefined && span.from <= last.to) last.to = Math.max(last.to, span.to);
    else merged.push({ ...span });
  }

  const reach = streamReach(near.length, streams);
  const apart = (i: number, j: number): boolean =>
    near[i]!.has(j) && !reach[i]!.has(j) && !reach[j]!.has(i);
  return merged.flatMap((span) => {
    const tracks: number[][] = [];
    for (let i = span.from; i <= span.to; i += 1) {
      const free = tracks.find((members) => !members.some((member) => apart(i, member)));
      if (free === undefined) tracks.push([i]);
      else free.push(i);
    }
    return tracks.length > 1 ? [{ from: span.from, to: span.to, tracks }] : [];
  });
}

/** Reachable along streams: `reach[i]` = the stations reachable from station i by following streams (out-of-range and self-referencing streams are treated as unsaid). */
function streamReach(count: number, streams: readonly StreamSpec[]): Set<number>[] {
  const next = Array.from({ length: count }, () => [] as number[]);
  for (const stream of streams) {
    if (!inRange(stream.from, count) || !inRange(stream.to, count)) continue;
    if (stream.from !== stream.to) next[stream.from]!.push(stream.to);
  }
  return next.map((_, start) => {
    const reached = new Set<number>();
    const stack = [...next[start]!];
    while (stack.length > 0) {
      const i = stack.pop()!;
      if (reached.has(i)) continue;
      reached.add(i);
      stack.push(...next[i]!);
    }
    return reached;
  });
}

const inRange = (i: number, count: number): boolean => Number.isInteger(i) && i >= 0 && i < count;

/** The band station i belongs to; undefined outside a band. */
export function bandOf<T extends PhaseBand>(bands: readonly T[], i: number): T | undefined {
  return bands.find((band) => band.from <= i && i <= band.to);
}

/** The rail station i is on; always 0 (the main line) outside a band. */
export function trackOf(bands: readonly PhaseBand[], i: number): number {
  const track = bandOf(bands, i)?.tracks.findIndex((members) => members.includes(i));
  return track === undefined || track < 0 ? 0 : track;
}

/** The kind of rail segment; absent = an ordinary segment on one rail; `stream` = a phase stream between two adjacent stations on the same rail. */
export type TimelineRailKind = "fork" | "merge" | "twin" | "stream";

export interface RailSpec {
  from: number;
  to: number;
  kind?: TimelineRailKind;
}

export interface ArcSpec {
  from: number;
  to: number;
  /** Which rail's air it is drawn in: arcs on the same rail within a band use that rail's air, all others use the topmost air. */
  air: number;
  /** A non-adjacent phase stream: drawn as an arc, but it says "feeds", not a loop-back or a control jump. */
  stream?: true;
}

/** A band + its two endpoints on screen: the predecessor station where it forks and the successor station where it merges. */
export interface BoundBand extends PhaseBand {
  pred?: number;
  join?: number;
}

export interface PhaseEdgeFold {
  bands: BoundBand[];
  rails: RailSpec[];
  arcs: ArcSpec[];
}

/** A band's predecessor / merge: the immediately adjacent station is **outside the band** and has an edge to any member of the band. Between two adjacent bands it is not recognized; there it is a stretch of flat rail. */
function bindBands(
  count: number,
  bands: readonly PhaseBand[],
  edges: readonly { from: number; to: number }[],
): BoundBand[] {
  const outside = (i: number): boolean => i >= 0 && i < count && bandOf(bands, i) === undefined;
  return bands.map((band) => {
    const before = band.from - 1;
    const after = band.to + 1;
    const pred =
      outside(before) &&
      edges.some((edge) => edge.from === before && bandOf(bands, edge.to) === band);
    const join =
      outside(after) &&
      edges.some((edge) => edge.to === after && bandOf(bands, edge.from) === band);
    return {
      ...band,
      ...(join ? { join: after } : {}),
      ...(pred ? { pred: before } : {}),
    };
  });
}

/**
 * Rail segments the band grows by itself: adjacent members on the same rail (**unconditionally** - one rail is one strand; when there is a stream between them
 * it is a stream rail), forks, merges, and double segments.
 */
function bandRails(bands: readonly BoundBand[], streamed: ReadonlySet<string>): RailSpec[] {
  const rails: RailSpec[] = [];
  for (const band of bands) {
    band.tracks.forEach((members, track) => {
      for (let k = 1; k < members.length; k += 1) {
        const from = members[k - 1]!;
        const to = members[k]!;
        rails.push({
          from,
          ...(streamed.has(`${from}>${to}`) ? { kind: "stream" as const } : {}),
          to,
        });
      }
      if (band.pred !== undefined) {
        rails.push({
          from: band.pred,
          ...(track === 0 ? {} : { kind: "fork" as const }),
          to: members[0]!,
        });
      }
      if (band.join !== undefined) {
        rails.push({
          from: members[members.length - 1]!,
          ...(track === 0 ? {} : { kind: "merge" as const }),
          to: band.join,
        });
      }
    });
    // Double segment: two stations adjacent in declaration order within a band but not on the same rail. Only the test rig and the sidebar read it, and it never marches.
    for (let i = band.from; i < band.to; i += 1) {
      if (trackOf(bands, i) !== trackOf(bands, i + 1))
        rails.push({ from: i, kind: "twin", to: i + 1 });
    }
  }
  return rails;
}

/**
 * Edge → rail segments and arcs. The band eats up part of the edges: fork and merge have already made
 * "control passed through here" clear, and only what remains becomes an arc, with the arc's endpoints **re-hung** onto the band's two ends - a band is one node.
 */
export function foldPhaseEdges(
  count: number,
  folded: readonly PhaseBand[],
  edges: readonly { from: number; to: number }[],
  streams: readonly StreamSpec[] = [],
): PhaseEdgeFold {
  const bands = bindBands(count, folded, edges);
  const top = Math.max(1, ...bands.map((band) => band.tracks.length)) - 1;
  const streamed = new Set(
    streams
      .filter((stream) => inRange(stream.from, count) && inRange(stream.to, count))
      .map((stream) => `${stream.from}>${stream.to}`),
  );
  const rails = bandRails(bands, streamed);
  const arcs: ArcSpec[] = [];
  // Streams (spec "Rails" category 6 and the paragraph after it): adjacent ones on the same rail are stream rails (those within a band are already drawn by bandRails),
  // non-adjacent ones are stream arcs; a stream crossing rails within a band is not drawn - fork and merge already say both are running at the same time.
  for (const key of streamed) {
    const [from, to] = key.split(">").map(Number) as [number, number];
    if (from === to) continue;
    const source = bandOf(bands, from);
    const target = bandOf(bands, to);
    if (source === undefined && target === undefined) {
      if (to === from + 1) rails.push({ from, kind: "stream", to });
      else arcs.push({ air: top, from, stream: true, to });
      continue;
    }
    if (source === undefined || source !== target) continue;
    const track = trackOf(bands, from);
    if (track !== trackOf(bands, to)) continue;
    const members = source.tracks[track]!;
    if (members[members.indexOf(from) + 1] !== to)
      arcs.push({ air: track, from, stream: true, to });
  }
  for (const edge of edges) {
    const source = bandOf(bands, edge.from);
    const target = bandOf(bands, edge.to);
    if (source === undefined && target === undefined) {
      if (edge.to === edge.from + 1) rails.push({ from: edge.from, to: edge.to });
      else arcs.push({ air: top, from: edge.from, to: edge.to });
      continue;
    }
    if (source !== undefined && source === target) {
      const track = trackOf(bands, edge.from);
      if (track !== trackOf(bands, edge.to)) {
        // Crossing rails: a forward edge has already been said by the fork; a backward one is a self-loop of the whole band.
        if (edge.to < edge.from) arcs.push({ air: top, from: source.to, to: source.from });
        continue;
      }
      const members = source.tracks[track]!;
      // Same rail and right next to each other: the strand is already there, no need to draw it again.
      if (members[members.indexOf(edge.from) + 1] !== edge.to) {
        arcs.push({ air: track, from: edge.from, to: edge.to });
      }
      continue;
    }
    // Leaving / entering the band: the immediately adjacent one is already absorbed by the merge / fork, the rest are re-hung onto the band's two ends.
    if (source !== undefined && target === undefined && edge.to === source.to + 1) continue;
    if (source === undefined && target !== undefined && edge.from === target.from - 1) continue;
    const from = source === undefined ? edge.from : source.to;
    const to = target === undefined ? edge.to : target.from;
    if (source !== undefined && target !== undefined && source.to + 1 === target.from) {
      rails.push({ from, to });
      continue;
    }
    arcs.push({ air: top, from, to });
  }
  // A stream rail replaces the ordinary segment for the same pair of stations: only one rail is drawn between a pair of stations, and a stream says more than an ordinary segment.
  const streamRails = new Set(
    rails.filter((rail) => rail.kind === "stream").map((rail) => `${rail.from}>${rail.to}`),
  );
  return {
    arcs: dedupe(arcs, (arc) => `${arc.air}:${arc.from}>${arc.to}:${arc.stream ? "s" : ""}`),
    bands,
    rails: order(
      rails.filter(
        (rail) => rail.kind !== undefined || !streamRails.has(`${rail.from}>${rail.to}`),
      ),
    ),
  };
}

function dedupe<T extends { from: number; to: number }>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (item.from === item.to || seen.has(key(item))) return false;
    seen.add(key(item));
    return true;
  });
}

/** Rail segments sorted by left end, then right end; without a band the order is identical, segment by segment, to the one previously derived station by station. */
function order(rails: RailSpec[]): RailSpec[] {
  return dedupe(rails, (rail) => `${rail.from}>${rail.to}:${rail.kind ?? ""}`).sort(
    (left, right) => left.from - right.from || left.to - right.to,
  );
}

/** The number of arc lanes (the highest lane + 1); the render layer reserves arc height by it. */
export function arcLaneCount(arcs: readonly { lane: number }[]): number {
  return arcs.reduce((max, arc) => Math.max(max, arc.lane + 1), 0);
}

/**
 * Arc lane assignment: greedy coloring of an interval graph. Arcs go from shortest to longest span (same span keeps payload order), each landing on the **lowest free lane** -
 * "free" = the arcs already on that lane do **not intersect** it in station index (closed interval: even sharing one endpoint counts as intersecting, because two arcs'
 * vertical segments at the same station would join into one line). So: unrelated arcs share the same height; of nested arcs the inner is low and the outer high (the short one lands first, the long
 * one can only go up); only arcs that truly cross are pushed up.
 *
 * The earlier approach was "the kth arc is the kth lane": two unrelated back edges, one at each end, were also drawn one high and one low, and readers would go looking for a reason
 * that did not exist.
 */
export function assignArcLanes(
  pairs: readonly { from: number; to: number }[],
): { from: number; to: number; lane: number }[] {
  const placed: { lo: number; hi: number; lane: number }[] = [];
  return pairs.map((pair) => {
    const lo = Math.min(pair.from, pair.to);
    const hi = Math.max(pair.from, pair.to);
    const taken = new Set(
      placed
        .filter((other) => Math.max(lo, other.lo) <= Math.min(hi, other.hi))
        .map((other) => other.lane),
    );
    let lane = 0;
    while (taken.has(lane)) lane += 1;
    placed.push({ hi, lane, lo });
    return { from: pair.from, lane, to: pair.to };
  });
}

/**
 * Color separately by `air`: a rail's air holds only that rail's arcs, cross-rail arcs all live in the topmost layer of air,
 * and arcs in the two layers of air yield nothing to each other even when they intersect in x. Returns lane numbers matching the input one to one.
 */
export function assignAirLanes(arcs: readonly ArcSpec[]): number[] {
  const lanes = Array.from({ length: arcs.length }, () => 0);
  for (const air of new Set(arcs.map((arc) => arc.air))) {
    const group = arcs.flatMap((arc, at) => (arc.air === air ? [{ ...arc, at }] : []));
    assignArcLanes(group).forEach((placed, k) => {
      lanes[group[k]!.at] = placed.lane;
    });
  }
  return lanes;
}
