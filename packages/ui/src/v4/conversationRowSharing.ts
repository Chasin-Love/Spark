// Conversation row structural sharing (docs/performance/conversation-row-structural-sharing.md).
//
// Bug cause: when the store received a whole snapshot / row.upserted it swapped in newly deserialized row objects, so history
// snapshots shared nothing between them; the SessionPane closure chain also retained hundreds of historical snapshots, so the same 200KB
// tool inputText was stored in the heap more than a hundred times. Here at the UI store layer the parts that are "deeply equal by value" are swapped back to
// old references, reusing only identity and not changing semantics, so it does not go into the apply of @spark/shared (the client apply adds no semantic branches).
import type { ConversationRow } from "@spark/shared/zcode-protocol-v4";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/**
 * Return a value deeply equal to next, reusing the equal parts of prev as much as possible: return prev when wholly equal, and when partly equal
 * build a new shell and hang prev's sub-values back on it (including old string references with the same content). Never modify next - it may share structure with
 * other snapshots produced by apply. Recurse only over JSON shapes (plain object / array).
 */
export function shareStructure<T>(prev: unknown, next: T): T {
  if (Object.is(prev, next)) return prev as T;
  if (Array.isArray(next)) {
    if (!Array.isArray(prev)) return next;
    let allPrev = prev.length === next.length;
    let changed = false;
    const out = next.map((item: unknown, index) => {
      const shared = index < prev.length ? shareStructure(prev[index], item) : item;
      if (shared !== item) changed = true;
      if (index >= prev.length || shared !== prev[index]) allPrev = false;
      return shared;
    });
    if (allPrev) return prev as T;
    return (changed ? out : next) as T;
  }
  if (isPlainObject(next)) {
    if (!isPlainObject(prev)) return next;
    const keys = Object.keys(next);
    let allPrev = keys.length === Object.keys(prev).length;
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const key of keys) {
      const item = next[key];
      const hasPrev = Object.hasOwn(prev, key);
      const shared = hasPrev ? shareStructure(prev[key], item) : item;
      if (shared !== item) changed = true;
      if (!hasPrev || shared !== prev[key]) allPrev = false;
      out[key] = shared;
    }
    if (allPrev) return prev as T;
    return (changed ? out : next) as T;
  }
  // Primitive value: strings with the same content are swapped back to the prev reference, so next's copy can be GC-ed.
  return (typeof next === "string" && prev === next ? prev : next) as T;
}

/**
 * The cross-store row pool: held by SessionDataLayer, with a lifetime longer than a single store (a keep-warm expiry cold open
 * creates a new store, but old snapshots may still be retained, and the new rows should reuse them). It holds only WeakRef and does not extend row lifetime.
 */
export class ConversationRowPool {
  private readonly rows = new Map<string, WeakRef<ConversationRow>>();
  private readonly registry = new FinalizationRegistry<{
    key: string;
    ref: WeakRef<ConversationRow>;
  }>(({ key, ref }) => {
    // Delete only entries that still point to a reclaimed row, to avoid wrongly deleting a new row registered later under the same key.
    if (this.rows.get(key) === ref) this.rows.delete(key);
  });

  private key(topic: string, rowId: number): string {
    return `${topic}\u0000${rowId}`;
  }

  /** Register only, no comparison: the new strings of a streaming row.delta are new anyway, and per-frame deep comparison is pure overhead. */
  remember(topic: string, row: ConversationRow): void {
    const key = this.key(topic, row.rowId);
    if (this.rows.get(key)?.deref() === row) return;
    const ref = new WeakRef(row);
    this.rows.set(key, ref);
    this.registry.register(row, { key, ref });
  }

  shareRow(topic: string, row: ConversationRow): ConversationRow {
    const prev = this.rows.get(this.key(topic, row.rowId))?.deref();
    const shared = prev ? shareStructure(prev, row) : row;
    this.remember(topic, shared);
    return shared;
  }

  /** Share row by row; when every row is the same as the row at the same position in prevWindow, reuse the prevWindow array. */
  shareWindow(
    topic: string,
    rows: ConversationRow[],
    prevWindow?: readonly ConversationRow[],
  ): ConversationRow[] {
    let allPrev = prevWindow !== undefined && prevWindow.length === rows.length;
    let changed = false;
    const out = rows.map((row, index) => {
      const shared = this.shareRow(topic, row);
      if (shared !== row) changed = true;
      if (allPrev && shared !== prevWindow![index]) allPrev = false;
      return shared;
    });
    if (allPrev) return prevWindow as ConversationRow[];
    return changed ? out : rows;
  }
}
