// Pure logic for merging transcript → in-memory records (hydration). Split out of highspeedTurnStore: the store is only the state owner
// and query layer, and the merge basis is gathered here for separate understanding and testing. This module does not touch store state, and all reads are injected through
// context, so it forms no runtime circular dependency with the store (only compile-time-erased type imports remain).
import type { HighspeedMessageMeta } from "@spark/shared";
import type {
  HighspeedTranscriptRow,
  HighspeedTurnMetrics,
  HighspeedTurnRecord,
} from "@/highspeed/highspeedTurnStore.js";

const METRIC_KEYS = [
  "outputTokens",
  "durationMs",
  "modelDurationMs",
  "toolDurationMs",
  "otherDurationMs",
  "regularTps",
  "highspeedTps",
  "savedDurationMs",
] as const satisfies readonly (keyof HighspeedTurnMetrics)[];

/** Result of hydrating a batch of transcript rows; the store applies it in order and then sends only one notification. */
export interface HighspeedHydrationPlan {
  /** Records to be stored, in transcript order; `existed` distinguishes replacing an existing record from a new registration. */
  records: Array<{ record: HighspeedTurnRecord; existed: boolean }>;
  /** Card-level TPS to be written. */
  cardTps: Array<[cardId: string, highspeedTps: number]>;
  /** Number of rows that changed; 0 means the whole batch has no change, and the caller need not notify subscribers. */
  changedRows: number;
}

export interface HighspeedHydrationContext {
  sessionId: string;
  now: number;
  findRecord(sourceCommandId: string): HighspeedTurnRecord | null;
  getCardTps(cardId: string): number | undefined;
}

type HydratableRow = HighspeedTranscriptRow & {
  sourceCommandId: string;
  highspeed: HighspeedMessageMeta;
};

function sameMetrics(a: HighspeedTurnMetrics | undefined, b: HighspeedTurnMetrics | undefined) {
  if (!a || !b) return a === b;
  return METRIC_KEYS.every((key) => a[key] === b[key]);
}

/**
 * Merges the transcript's authoritative meta into a (possibly existing) record. The transcript/CLI persistence is the authoritative fact for cross-device recovery:
 * completed-state fields override temporary runtime values; when the meta is still in the running state it never clears already-completed fields.
 * Returns null when no field changes, so the caller skips the notification.
 */
function mergeTranscriptRow(
  existing: HighspeedTurnRecord | null,
  sessionId: string,
  row: HydratableRow,
  now: number,
  highspeedTpsOfCard: number | undefined,
): HighspeedTurnRecord | null {
  const meta = row.highspeed;
  const base: HighspeedTurnRecord = existing ?? {
    sessionId,
    sourceCommandId: row.sourceCommandId,
    card: {
      cardId: meta.cardId,
      ...(meta.ownerKey ? { ownerKey: meta.ownerKey } : {}),
      taskId: meta.taskId,
      provider: meta.provider,
      model: meta.model,
      issuedAt: meta.issuedAt,
      expiresAt: meta.expiresAt,
      ...(meta.regularTps !== undefined ? { regularTps: meta.regularTps } : {}),
    },
    createdAt: row.createdAt,
  };
  let next = base;
  if (next.card.ownerKey !== meta.ownerKey)
    next = { ...next, card: { ...next.card, ownerKey: meta.ownerKey } };
  // regularTps sampled at send time is a persistent fact; fill it in when the in-memory record lacks it.
  if (meta.regularTps !== undefined && next.card.regularTps !== meta.regularTps) {
    next = { ...next, card: { ...next.card, regularTps: meta.regularTps } };
  }
  if (meta.outputTokens !== undefined && meta.durationMs !== undefined) {
    const metrics: HighspeedTurnMetrics = {
      ...next.metrics,
      outputTokens: Math.max(0, Math.floor(meta.outputTokens)),
      durationMs: Math.max(0, meta.durationMs),
      ...(meta.modelDurationMs !== undefined
        ? { modelDurationMs: Math.max(0, meta.modelDurationMs) }
        : {}),
      ...(meta.toolDurationMs !== undefined
        ? { toolDurationMs: Math.max(0, meta.toolDurationMs) }
        : {}),
      ...(meta.otherDurationMs !== undefined
        ? { otherDurationMs: Math.max(0, meta.otherDurationMs) }
        : {}),
      regularTps: meta.regularTps ?? next.metrics?.regularTps ?? next.card.regularTps ?? 0,
    };
    if (!sameMetrics(next.metrics, metrics)) {
      next = { ...next, completedAt: next.completedAt ?? now, metrics };
    }
  }
  // Same basis as markHighspeedTurnMetricsPersisted: savedDurationMs can be stored only after the card-level TPS is obtained; already-marked ones are not repeated.
  const highspeedTps = meta.highspeedTps ?? highspeedTpsOfCard;
  if (
    meta.savedDurationMs !== undefined &&
    next.metrics &&
    highspeedTps &&
    next.metricsPersistedAt === undefined
  ) {
    next = {
      ...next,
      metricsPersistedAt: now,
      metrics: {
        ...next.metrics,
        highspeedTps,
        savedDurationMs: Math.max(0, meta.savedDurationMs),
      },
    };
  }
  return existing && next === base ? null : next;
}

/**
 * Cold start recovery and cross-device catch-up: the renderer may not be present at expiry, so the in-memory store has no chance to register/close out this card;
 * a remote-control Renderer may also register the running row first, with the desktop persisting the completed state into the transcript only afterwards.
 * userInput.highspeed in the transcript is a persistent fact, merged idempotently by sourceCommandId (spec §8).
 * Bug root cause: the old implementation did continue directly on an existing sourceCommandId, so late outputTokens/durationMs/
 * highspeedTps/savedDurationMs could never be absorbed, and the remote side's card-level TPS, saved time and auto-share candidate could not be closed out.
 */
export function planHighspeedTranscriptHydration(
  rows: readonly HighspeedTranscriptRow[],
  context: HighspeedHydrationContext,
): HighspeedHydrationPlan {
  const plan: HighspeedHydrationPlan = { records: [], cardTps: [], changedRows: 0 };
  // Later rows in the same batch must see the record and card-level TPS just produced by earlier rows, on the same basis as the old implementation that stored one by one.
  const stagedByCommandId = new Map<string, number>();
  const stagedCardTps = new Map<string, number>();
  for (const row of rows) {
    const meta = row.highspeed;
    if (!meta || !row.sourceCommandId) continue;
    const sourceCommandId = row.sourceCommandId;
    const stagedIndex = stagedByCommandId.get(sourceCommandId);
    const staged = stagedIndex === undefined ? undefined : plan.records[stagedIndex];
    const existing = staged?.record ?? context.findRecord(sourceCommandId);
    let changed = false;
    let cardTps = stagedCardTps.get(meta.cardId) ?? context.getCardTps(meta.cardId);
    // The guard uses the same basis as setHighspeedCardTps: non-positive or non-finite values are not stored and do not count as a change.
    if (
      meta.highspeedTps !== undefined &&
      Number.isFinite(meta.highspeedTps) &&
      meta.highspeedTps > 0 &&
      cardTps !== meta.highspeedTps
    ) {
      stagedCardTps.set(meta.cardId, meta.highspeedTps);
      plan.cardTps.push([meta.cardId, meta.highspeedTps]);
      cardTps = meta.highspeedTps;
      changed = true;
    }
    const merged = mergeTranscriptRow(
      existing,
      context.sessionId,
      { ...row, sourceCommandId, highspeed: meta },
      context.now,
      cardTps,
    );
    if (merged) {
      if (stagedIndex !== undefined && staged) {
        plan.records[stagedIndex] = { record: merged, existed: staged.existed };
      } else {
        stagedByCommandId.set(sourceCommandId, plan.records.length);
        plan.records.push({ record: merged, existed: existing !== null });
      }
      changed = true;
    }
    if (changed) plan.changedRows += 1;
  }
  return plan;
}
