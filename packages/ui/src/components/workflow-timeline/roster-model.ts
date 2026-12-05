import type { StepRunStatus } from "@/components/workflow-graph/types.js";
import type { TimelinePill, TimelineStation } from "./timeline-model.js";

/**
 * Phase roster: when a station's participants pass the threshold, the pill column
 * is replaced by "a few pinned pills + the rest". Only the pure partition is done here - who is pinned, who is the rest, how many in each status - the same rule on all four surfaces: card, turn-tail summary,
 * confirmation window, and side panel (invariant 1). The card folds "the rest" into one "n more" row (appended note "five pills and a door",
 * `rosterMore`); the side panel treats the same row as a door, behind which is a list grouped by status (appended note "a door and a roll of names", `rosterRoll`).
 *
 * Sub-agents the cap cannot list (`station.unlisted`) have no pills, but the threshold, the total, the counts, and "n more" must all count
 * them: a station's numbers do not shrink as its sub-agents leave the table, only the rows get fewer.
 */

/** With this many participants or fewer it is still a pill column (six pills = 222 px, already taller than the roster). */
export const ROSTER_THRESHOLD = 6;
/** The number of pills pinned on the card: five + one "n more" row = the height of six pills. */
export const ROSTER_PINS_CARD = 5;
/** The number of pills pinned on the side panel (filling a column, with room to name more). */
export const ROSTER_PINS_PANE = 5;
/** The number of faces stacked on the "n more" row. */
export const ROSTER_DECK = 3;

export type RosterCounts = Record<StepRunStatus, number>;

/**
 * Those outside the table (`station.unlisted`): sub-agents the reduction cannot list under the cap, with no pill, no face, no row.
 * The roster only **counts** them - a station's numbers must not shrink as its sub-agents leave the table. `settled` is those known to have finished,
 * `failed ⊆ settled`; the remaining `actors − settled` still have to run.
 */
export interface RosterUnlisted {
  actors: number;
  settled: number;
  failed: number;
}

const NO_UNLISTED: RosterUnlisted = { actors: 0, failed: 0, settled: 0 };

export interface StationRoster {
  /** Pinned pills: asking → running → failed → filled in participant order, slots never empty. */
  pinned: TimelinePill[];
  /** The remaining participants (not pinned): in participant order. Those outside the table are not here - they have no pill. */
  rest: TimelinePill[];
  /** All participants (pinned and outside-table both counted) counted by status; static pills count as pending. */
  counts: RosterCounts;
  /** Those outside the table; zero when none are missing. */
  unlisted: RosterUnlisted;
  total: number;
}

/** Static (no run) is pixel-identical to pending, and counts as one category too. */
export function pillStatusOf(pill: Pick<TimelinePill, "status">): StepRunStatus {
  return pill.status ?? "pending";
}

/** Instance key (`siteId@ordinal`): pending questions attach to the asker by it; synthetic lanes have none. */
export function pillInstanceKey(pill: Pick<TimelinePill, "instance">): string | undefined {
  return pill.instance === undefined
    ? undefined
    : `${pill.instance.siteId}@${pill.instance.ordinal}`;
}

export function rosterCounts(pills: readonly TimelinePill[]): RosterCounts {
  const counts: RosterCounts = { done: 0, failed: 0, pending: 0, running: 0 };
  for (const pill of pills) counts[pillStatusOf(pill)] += 1;
  return counts;
}

/**
 * Add those outside the table into a count: only the `settled` part has an outcome (failed go into failed, the rest done), the rest
 * have not finished running and go into pending. Sub-agents rejected at birth, or evicted while queued, are also in `actors` - recording them as done
 * is the one false sentence the cap cannot say. The count row and the whole station's count share this one rule, so the two always agree.
 */
function addUnlisted(counts: RosterCounts, unlisted: RosterUnlisted): RosterCounts {
  counts.done += unlisted.settled - unlisted.failed;
  counts.failed += unlisted.failed;
  counts.pending += Math.max(0, unlisted.actors - unlisted.settled);
  return counts;
}

/** Attention order: the stack of faces on the "n more" row shows the most pressing first; the list's groups are ordered by it too. */
export const ATTENTION_ORDER: readonly StepRunStatus[] = ["failed", "running", "pending", "done"];
const ATTENTION_RANK: Record<StepRunStatus, number> = {
  failed: 0,
  running: 1,
  pending: 2,
  done: 3,
};

/** Stable attention sort: within the same tier, participant order is kept. */
function byAttention(pills: readonly TimelinePill[]): TimelinePill[] {
  return pills
    .map((pill, index) => ({ index, pill }))
    .sort(
      (left, right) =>
        ATTENTION_RANK[pillStatusOf(left.pill)] - ATTENTION_RANK[pillStatusOf(right.pill)] ||
        left.index - right.index,
    )
    .map((entry) => entry.pill);
}

/**
 * Pin order asking → running → failed → participant order: running ones have no cap, however many are running they all get pinned. Participant
 * order is kept within a bucket, so a running pin only yields when it stops itself - pins change one at a time, the column never flips wholesale. A finished
 * run has neither asking nor running pills, and this order itself degrades to failed → participant order, needing no extra liveness input.
 */
export function stationRoster(
  pills: readonly TimelinePill[],
  options: { pins: number; unlisted?: RosterUnlisted },
): StationRoster | undefined {
  const unlisted = options.unlisted ?? NO_UNLISTED;
  // The threshold is judged on **in-table + outside-table**: with only four pills left and three hundred evicted stations behind them, it is still a roster - otherwise that row
  // would vanish, and three hundred sub-agents would not exist on screen.
  const total = pills.length + unlisted.actors;
  if (total <= ROSTER_THRESHOLD) return undefined;
  const counts = addUnlisted(rosterCounts(pills), unlisted);

  const pinned: TimelinePill[] = [];
  const pin = (pill: TimelinePill) => {
    if (pinned.length < options.pins && !pinned.includes(pill)) pinned.push(pill);
  };
  for (const pill of pills) if (pill.asking === true) pin(pill);
  for (const pill of pills) if (pillStatusOf(pill) === "running") pin(pill);
  for (const pill of pills) if (pillStatusOf(pill) === "failed") pin(pill);
  for (const pill of pills) pin(pill);

  const rest = pills.filter((pill) => !pinned.includes(pill));
  return { counts, pinned, rest, total, unlisted };
}

/**
 * A station's roster: the outside-table cell is taken from the station (`station.unlisted`), so the card and the side panel read the same value,
 * and neither has to dig through `run.unlistedByPhase` itself.
 */
export function stationRosterOf(
  station: Pick<TimelineStation, "pills" | "unlisted">,
  pins: number,
): StationRoster | undefined {
  return stationRoster(station.pills, {
    pins,
    // `nodesSettled` in the station's cell speaks of nodes, while the roster counts people: it goes only into the fraction, not here.
    ...(station.unlisted === undefined
      ? {}
      : {
          unlisted: {
            actors: station.unlisted.actors,
            failed: station.unlisted.failed,
            settled: station.unlisted.settled,
          },
        }),
  });
}

/** The count row on that row when the door is closed: everything behind the door - the in-table rest, plus those outside the table with no pills. */
export function rosterRestCounts(roster: StationRoster): RosterCounts {
  return addUnlisted(rosterCounts(roster.rest), roster.unlisted);
}

/** The content of the "n more" row on the card (appended note "five pills and a door"). */
export interface RosterMore {
  /** The number of participants not pinned (outside-table ones count too - they are behind this row as well). */
  count: number;
  /** The stacked faces: the first few of the rest in attention order (failed → running → pending → done). Outside-table ones have no face. */
  deck: TimelinePill[];
  /** The number of failed hidden behind this row (pinned ones do not count, outside-table failures do) - the only status this row on the card ever speaks. */
  failed: number;
}

export function rosterMore(roster: StationRoster, deck: number = ROSTER_DECK): RosterMore {
  const pinnedFailed = roster.pinned.filter((pill) => pillStatusOf(pill) === "failed").length;
  return {
    count: roster.rest.length + roster.unlisted.actors,
    deck: byAttention(roster.rest).slice(0, deck),
    // `counts.failed` already includes outside-table failures; subtracting the pinned ones gives "how many are still hidden behind this row".
    failed: roster.counts.failed - pinnedFailed,
  };
}

/** A group in the side panel list: the remaining participants of the same status, in participant order. */
export interface RollGroup {
  status: StepRunStatus;
  pills: TimelinePill[];
}

/** The list behind the door: the rest grouped by status, group order being attention order, empty groups absent. */
export function rosterRoll(roster: StationRoster): RollGroup[] {
  return ATTENTION_ORDER.map((status) => ({
    pills: roster.rest.filter((pill) => pillStatusOf(pill) === status),
    status,
  })).filter((group) => group.pills.length > 0);
}
