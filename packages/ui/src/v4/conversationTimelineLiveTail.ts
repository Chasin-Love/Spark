import type { BotTopicPreparation } from "@spark/shared";
import type { ConversationRow } from "@spark/shared/forge-protocol-v4";
import {
  sameItems,
  type ConversationTurnRenderUnit,
  type ConversationTurnRenderUnitsPartition,
} from "@/v4/conversationTurnRenderUnits.js";
import { withTopicPreparationMessages } from "@/v4/topicPreparationRenderUnits.js";

// The result when the preparation message is attached to the last history item (tail turn empty), cached by the history array: the same material reuses the same array,
// so downstream derivations cached by history reference are not invalidated every time.
const topicPreparationHistories = new WeakMap<
  readonly ConversationTurnRenderUnit[],
  {
    pending: readonly BotTopicPreparation[];
    history: readonly ConversationTurnRenderUnit[];
  }
>();

/**
 * The bot topic preparation message is attached to the last of all units, with a result identical to calling
 * withTopicPreparationMessages on history ++ tail. When there is no material in preparation the result is necessarily empty, and is returned directly without scanning rows
 * (the common case of streaming frames); when there is material it is computed over the whole window only during bot topic preparation.
 */
export function withTopicPreparationUnits(
  units: ConversationTurnRenderUnitsPartition,
  rows: readonly ConversationRow[],
  items: readonly BotTopicPreparation[],
): ConversationTurnRenderUnitsPartition {
  if (items.length === 0) return units;
  const all = [...units.history, ...units.tail];
  const merged = withTopicPreparationMessages(all, rows, items);
  if (merged === all) return units;
  if (units.tail.length > 0 || units.history.length === 0) {
    return { history: units.history, tail: merged.slice(units.history.length) };
  }
  const pending = merged.at(-1)?.topicPreparations ?? [];
  const cached = topicPreparationHistories.get(units.history);
  if (cached && sameItems(cached.pending, pending)) return { history: cached.history, tail: [] };
  topicPreparationHistories.set(units.history, { pending, history: merged });
  return { history: merged, tail: [] };
}

export interface ConversationTimelineLiveTailSplit {
  virtualizedUnits: readonly ConversationTurnRenderUnit[];
  liveUnit: ConversationTurnRenderUnit | null;
  liveUnitIndex: number | null;
}

/**
 * If the running turn kept living in an absolutely positioned virtual row, the body DOM would grow taller first,
 * and ResizeObserver would only backfill totalSize/scrollTop on the next frame, making the end-of-turn ChatLoading jump back and forth.
 * The last turn is always placed in the normal-flow live tail; other turns still belong to the virtual list, with only one tail turn resident.
 * Bugfix: the parent container used to switch by isRunning, so after Stop the whole turn remounted and the process area faded in again from transparent.
 * The container is decided by turn position, so the terminal state reuses the existing components; the old turn enters the virtual history only when a new turn appears.
 *
 * The input is partitioned as "history + tail turn": the last running turn is usually the only tail-turn unit, and then the virtual list uses
 * the history array directly, whose reference does not change between streaming frames, so the virtualizer and the catalog are not rebuilt on every token.
 */
export function splitConversationTimelineLiveTail(
  units: ConversationTurnRenderUnitsPartition,
): ConversationTimelineLiveTailSplit {
  const { history, tail } = units;
  const liveUnit = tail.at(-1) ?? history.at(-1);
  if (!liveUnit) {
    return {
      virtualizedUnits: tail.length === 0 ? history : [...history, ...tail],
      liveUnit: null,
      liveUnitIndex: null,
    };
  }
  return {
    virtualizedUnits:
      tail.length === 0
        ? history.slice(0, -1)
        : tail.length === 1
          ? history
          : [...history, ...tail.slice(0, -1)],
    liveUnit,
    liveUnitIndex: history.length + tail.length - 1,
  };
}

/**
 * The summary of the last turn of the timeline (spec: docs/ui/side-pane-full-view.md).
 * The run state, run duration and final answer are taken from the same render unit, for one-shot use by the full-view popup,
 * avoiding inconsistent timing when the run state and the answer come from two data sources.
 */
export interface ConversationLatestTurnSummary {
  /** The turnId of the last turn; unchanged during the run and after it ends within the same turn. */
  readonly turnKey: string | null;
  readonly running: boolean;
  /** The duration of the last work segment while running, with the same value as the streaming message "Working N s". */
  readonly workDurationMs: number | undefined;
  /** The final answer of an ended turn; null while running or when the answer is not complete. */
  readonly answer: { readonly rowId: number; readonly text: string } | null;
}

export function resolveConversationLatestTurnSummary(
  units: readonly ConversationTurnRenderUnit[],
): ConversationLatestTurnSummary {
  const unit = units.at(-1);
  if (!unit) return { turnKey: null, running: false, workDurationMs: undefined, answer: null };
  const running = unit.isRunning;
  const row = unit.latestAssistantTextRow;
  return {
    turnKey: unit.key,
    running,
    workDurationMs: running ? unit.workSegments?.at(-1)?.workStatus?.durationMs : undefined,
    answer:
      !running && row?.state === "complete" && row.text.trim()
        ? { rowId: row.rowId, text: row.text }
        : null,
  };
}

export function isSameConversationLatestTurnSummary(
  a: ConversationLatestTurnSummary,
  b: ConversationLatestTurnSummary,
): boolean {
  return (
    a.turnKey === b.turnKey &&
    a.running === b.running &&
    a.workDurationMs === b.workDurationMs &&
    a.answer?.rowId === b.answer?.rowId &&
    a.answer?.text === b.answer?.text
  );
}
