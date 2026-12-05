import { laneClassOf, MAIN_LANE_ID, type LaneClass, type WorkflowLaneData } from "./types.js";
import { formatNamePattern, type NamePattern } from "./name-pattern.js";

/**
 * The single policy point for lane display names.
 *
 * A station id (`actor#3`) is **identity**: the journal's key, the anchor in hover titles, the handle for troubleshooting.
 * A display name is **presentation**. When the two mix, the UI shows a lane called "actor#3" - using the key as a name.
 * Names come from only two sources: the name written in the script (shown verbatim; localizing it would rewrite the author's words),
 * and a localized fallback when analysis finds no name.
 *
 * Why the fallback must happen at render time: the projection (flow-elements.ts) is a memoized pure function, language-agnostic;
 * baking localized copy into the projection makes that text stale the moment the user switches language mid-session (the workspace/
 * unresolved lanes have always localized at render time for exactly this reason). So the projection only moves data; copy takes shape here.
 */

/**
 * Every input needed to decide a lane's display name - no id: an id is identity and never takes part in naming.
 * Both `LaneHead` and candidate lane references (`LaneRef`) satisfy this shape, so the two call sites share one policy.
 */
export interface LaneNaming {
  laneClass: LaneClass;
  /** The name given by `agent("planner")` in the script; absent when analysis cannot get the literal. */
  name?: string;
  /**
   * When the name is interpolated (`` agent(`researcher${i + 1}`) ``), the literals at both ends of the template. Ranked after `name`
   * and before the anonymous fallback: it says one more true thing than "unnamed agent", yet is not the word the author wrote verbatim.
   */
  namePattern?: NamePattern;
  /** The 1-based ordinal among several anonymous agent lanes in the same graph; absent when there is only one. */
  anonymousIndex?: number;
}

/**
 * The minimal shape of `IntlInstance["formatMessage"]`. The helper needs only this function and touches no React,
 * so the policy itself can be unit-tested with a fake formatter.
 */
export type LaneNameFormatter = (
  descriptor: { id: string },
  values?: Record<string, string | number>,
) => string;

/** Synthetic lanes are not identified by name: they are "what runs here", with fixed copy. */
const NAME_ID_BY_CLASS: Partial<Record<LaneClass, string>> = {
  unresolved: "chat.toolCall.workflow.graph.lane.unresolved",
  workspace: "chat.toolCall.workflow.graph.lane.script",
};

export function laneDisplayName(lane: LaneNaming, formatMessage: LaneNameFormatter): string {
  const classNameId = NAME_ID_BY_CLASS[lane.laneClass];
  if (classNameId !== undefined) return formatMessage({ id: classNameId });
  // The author's own words are shown verbatim: localizing them would rewrite the author's words.
  if (lane.name !== undefined) return lane.name;
  // The name is interpolated: the shape is still the author's words, so it is not localized either - only an ellipsis is added.
  const patterned = formatNamePattern(lane.namePattern);
  if (patterned !== undefined) return patterned;
  // The ordinal appears only when disambiguation is needed: with one anonymous lane in the graph, the 1 in "Unnamed agent 1" says nothing.
  return lane.anonymousIndex === undefined
    ? formatMessage({ id: "chat.toolCall.workflow.graph.lane.anonymous" })
    : formatMessage(
        { id: "chat.toolCall.workflow.graph.lane.anonymousIndexed" },
        { index: lane.anonymousIndex },
      );
}

/**
 * A reference to a lane: its identity (`id`) plus everything needed to build a display name. **Never a pre-built display string** -
 * the anonymous fallback copy takes shape only at render time via `laneDisplayName`; see the file header.
 */
export interface LaneRef extends LaneNaming {
  id: string;
}

/**
 * 1-based ordinal, handed out in lane order to "agent lanes without a name", and only when two or more coexist:
 * with one anonymous lane in the graph, the 1 in "Unnamed agent 1" has nothing to disambiguate and is just noise.
 *
 * **Lanes with a pattern count as "named"** and stay out of this count: one already says "researcher..." on its head, so hanging an
 * anonymous ordinal on it would only make the ordinals disagree with the number of anonymous lanes visible on screen. Two identical
 * patterns collide in name - the same thing as two lanes both literally called `"worker"`; no new disambiguation is owed here.
 *
 * The count is language-independent, so it belongs to this layer (and is unit-testable); the copy itself takes shape at render time.
 */
function anonymousLaneIndexes(lanes: readonly WorkflowLaneData[]): Map<string, number> {
  const anonymous = lanes.filter(
    (lane) =>
      lane.name === undefined &&
      formatNamePattern(lane.namePattern) === undefined &&
      laneClassOf(lane.id) === "agent" &&
      // The main agent's lane is never drawn: counting it would saddle the one truly anonymous lane with a pointless "1".
      lane.id !== MAIN_LANE_ID,
  );
  if (anonymous.length < 2) return new Map();
  return new Map(anonymous.map((lane, index) => [lane.id, index + 1]));
}

/**
 * Lane id -> naming material (not a display string).
 *
 * Three consumers share this one source: the graph's roster, the step card's candidate lanes, and the transcript drill-down's instance
 * selector. **They must share one source** - anonymous numbering is "the Nth anonymous lane in the graph", and computing it separately
 * would eventually disagree, showing "Unnamed agent 2" in the selector against "Unnamed agent 1" on the graph.
 *
 * It lives here rather than in the projection layer (flow-elements.ts) so consumers that draw no graph (drill-down resolution is a pure
 * function) need not pull React Flow into their dependencies for naming material. Lane ids absent from the graph fall back at the call
 * site to `{id, laneClass}`: future changes like station specialization must not crash drill-down.
 */
export function laneRefsById(lanes: readonly WorkflowLaneData[]): Map<string, LaneRef> {
  const anonymousIndexes = anonymousLaneIndexes(lanes);
  return new Map(
    lanes.map((lane) => {
      const anonymousIndex = anonymousIndexes.get(lane.id);
      return [
        lane.id,
        {
          id: lane.id,
          laneClass: laneClassOf(lane.id),
          ...(lane.name === undefined ? {} : { name: lane.name }),
          ...(lane.namePattern === undefined ? {} : { namePattern: lane.namePattern }),
          ...(anonymousIndex === undefined ? {} : { anonymousIndex }),
        },
      ];
    }),
  );
}
