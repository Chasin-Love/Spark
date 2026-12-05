import type {
  ConversationRow,
  ConversationRowsPartition,
  TurnHeaderRow,
  UserInputRow,
} from "@spark/shared/zcode-protocol-v4";
import { memoizeByRows } from "@/v4/conversationProjectionStore.js";

function sortedHighspeedExpiries(rows: readonly ConversationRow[]): number[] {
  return rows
    .flatMap((row) => (row.kind === "userInput" && row.highspeed ? [row.highspeed.expiresAt] : []))
    .sort((left, right) => left - right);
}

function firstExpiryAfter(expiries: readonly number[], nowMs: number): number | undefined {
  let low = 0;
  let high = expiries.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (expiries[middle]! <= nowMs) low = middle + 1;
    else high = middle;
  }
  return expiries[low];
}

// Protocol rows are immutable, so the set of expiry times for the same rows array does not change; after caching in ascending order, a binary search by clock is enough.
const highspeedExpiriesByRows = memoizeByRows(sortedHighspeedExpiries);

/**
 * The next expiry time of a Highspeed card later than nowMs; the result is the same as taking the minimum row by row over history ++ tail.
 * Bug root cause: the timeline scanned all rows every frame to find the next expiry boundary, so the cost grew linearly with history during long-session streaming;
 * once the expiry times of the history segment are cached by reference, each frame handles only the tail turn.
 */
export function resolveNextHighspeedExpiryMsInPartition(
  partition: ConversationRowsPartition,
  nowMs: number,
): number | undefined {
  const fromHistory = firstExpiryAfter(highspeedExpiriesByRows(partition.history), nowMs);
  const fromTail = firstExpiryAfter(highspeedExpiriesByRows(partition.tail), nowMs);
  if (fromHistory === undefined) return fromTail;
  return fromTail === undefined ? fromHistory : Math.min(fromHistory, fromTail);
}

/** A userInput row with highspeed metadata and sourceCommandId; only such rows are counted and used by the fallback hint. */
export type HighspeedInputRow = UserInputRow & {
  sourceCommandId: string;
  highspeed: NonNullable<UserInputRow["highspeed"]>;
};

interface HighspeedRowsIndex {
  /** Keeps rows order. */
  inputs: HighspeedInputRow[];
  firstInputByCommandId: Map<string, UserInputRow>;
  firstHeaderByCommandId: Map<string, TurnHeaderRow>;
}

function isHighspeedInputRow(row: UserInputRow): row is HighspeedInputRow {
  return Boolean(row.sourceCommandId && row.highspeed);
}

function buildHighspeedRowsIndex(rows: readonly ConversationRow[]): HighspeedRowsIndex {
  const index: HighspeedRowsIndex = {
    inputs: [],
    firstInputByCommandId: new Map(),
    firstHeaderByCommandId: new Map(),
  };
  for (const row of rows) {
    if (row.kind === "userInput" && row.sourceCommandId) {
      if (isHighspeedInputRow(row)) index.inputs.push(row);
      if (!index.firstInputByCommandId.has(row.sourceCommandId)) {
        index.firstInputByCommandId.set(row.sourceCommandId, row);
      }
    } else if (
      row.kind === "turnHeader" &&
      row.sourceCommandId &&
      !index.firstHeaderByCommandId.has(row.sourceCommandId)
    ) {
      index.firstHeaderByCommandId.set(row.sourceCommandId, row);
    }
  }
  return index;
}

const highspeedIndexByRows = memoizeByRows(buildHighspeedRowsIndex);

/**
 * Rows query for Highspeed statistics, with the same result as scanning row by row over history ++ tail.
 * Bug root cause: the highspeed effect of SessionPane fires on every streaming frame, and previously each time it filtered all history row by row,
 * and each record to be counted then did two full-window finds. Once the history segment index is cached by reference, each frame scans only the tail turn.
 */
export function listHighspeedInputRows(
  partition: ConversationRowsPartition,
): readonly HighspeedInputRow[] {
  const history = highspeedIndexByRows(partition.history);
  const tail = highspeedIndexByRows(partition.tail);
  if (tail.inputs.length === 0) return history.inputs;
  return history.inputs.length === 0 ? tail.inputs : [...history.inputs, ...tail.inputs];
}

/** Equivalent to rows.find(userInput && sourceCommandId === id). */
export function findUserInputBySourceCommandId(
  partition: ConversationRowsPartition,
  sourceCommandId: string,
): UserInputRow | undefined {
  const history = highspeedIndexByRows(partition.history);
  const tail = highspeedIndexByRows(partition.tail);
  return (
    history.firstInputByCommandId.get(sourceCommandId) ??
    tail.firstInputByCommandId.get(sourceCommandId)
  );
}

/** Equivalent to rows.find(turnHeader && sourceCommandId === id). */
export function findTurnHeaderBySourceCommandId(
  partition: ConversationRowsPartition,
  sourceCommandId: string,
): TurnHeaderRow | undefined {
  const history = highspeedIndexByRows(partition.history);
  const tail = highspeedIndexByRows(partition.tail);
  return (
    history.firstHeaderByCommandId.get(sourceCommandId) ??
    tail.firstHeaderByCommandId.get(sourceCommandId)
  );
}
