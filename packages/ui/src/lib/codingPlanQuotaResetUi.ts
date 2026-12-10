import type {
  CodingPlanResetStatusSnapshot,
  CodingPlanResetType,
  UsageQuotaLimit,
} from "@spark/shared";

// The animation duration of the progress bar recovering from the current usage back to 100%, following the existing 500ms ease-out.
export const CODING_PLAN_QUOTA_RESET_PROGRESS_DURATION_MS = 500;
// How long the "quota reset" hint stays after completion, then auto-collapses (the quota bar stays at 100%).
export const CODING_PLAN_QUOTA_RESET_DONE_DISPLAY_MS = 2_600;
// An automatic/operational reset first synthesizes a short "resetting" stretch on the Composer trigger, then switches to "reset".
// The backend has no processing signal; here the client only restores the feel of one "processing → reset" transition.
export const CODING_PLAN_QUOTA_RESET_AUTOMATIC_PROCESSING_MS = 1_000;
const FIVE_HOURS_MS = 5 * 60 * 60 * 1_000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1_000;

// The period by which the "next reset time" is optimistically rewritten after completion: five-hour quota by 5 hours, weekly quota by 7 days.
export function resolveCodingPlanQuotaResetDurationMs(resetType: CodingPlanResetType): number {
  return resetType === "WEEK" ? WEEK_MS : FIVE_HOURS_MS;
}

// available: the server has issued a usable five-hour reset opportunity.
// processing: the user has started a manual redemption and is waiting for the use + status reconciliation.
// completed: status has returned the server-side used_at; an automatic/operational reset never passes through processing.
export type CodingPlanQuotaResetUiStatus = "available" | "processing" | "completed";

export interface CodingPlanQuotaResetUiEntry {
  status: CodingPlanQuotaResetUiStatus;
  /** Remaining reset opportunities; completed carries the valid ones left in the same status snapshot, processing keeps the pre-click snapshot. */
  opportunityCount: number;
  /** The expiry time of the earliest reset opportunity; null when none remain. */
  opportunityExpiresAt: number | null;
  /** When the local manual redemption started; null for automatic/operational resets. */
  startedAt: number | null;
  /** The server-side latest_{five_hour,week}_reset_history.used_at. */
  completedAt: number | null;
  /** When the client first observed the current completedAt; used only for the short hint and the animation. */
  observedAt: number | null;
  /** Before the entitlement refresh succeeds, temporarily overriding the quota to 100% is allowed. */
  quotaOverridePending: boolean;
  nextResetAt: number | null;
  /** The idempotency key that a retry of the same failure must reuse; cleared after a successful reconciliation. */
  idempotencyKey: string | null;
  error: string | null;
}

export interface CodingPlanQuotaResetCelebrationState {
  sourceKey: string | null;
  /** Confetti has already been fired from the trigger for this used_at; the same completion must not replay on rerenders/polls. */
  celebratedCompletedAt: number | null;
}

/** Independent reset states of the five-hour and weekly quotas under the same source. */
export interface CodingPlanQuotaResetUiEntries {
  fiveHour: CodingPlanQuotaResetUiEntry | null;
  week: CodingPlanQuotaResetUiEntry | null;
}

/** Five-hour and weekly share one reset state machine, distinguished by type only when reading the opportunity/history fields. */
export const CODING_PLAN_QUOTA_RESET_TYPES = [
  "FIVE_HOUR",
  "WEEK",
] as const satisfies readonly CodingPlanResetType[];

export function advanceCodingPlanQuotaResetCelebration(
  previous: CodingPlanQuotaResetCelebrationState | null,
  input: {
    sourceKey: string | null;
    completedAt: number | null;
    /** The short-hint window of an automatic/operational completion (empty startedAt); a manual reset's confetti comes from the button itself and the trigger stays out of it. */
    automaticCompletion: boolean;
  },
): {
  state: CodingPlanQuotaResetCelebrationState;
  shouldCelebrate: boolean;
} {
  // A manual redemption also passes through processing, so "seen processing" can no longer be the trigger's confetti basis,
  // otherwise a manual reset would stack both the button's and the trigger's animations. The trigger recognizes only an automatic completion's new used_at;
  // the trail is cleared on a source switch, so no double confetti between Team/personal plans and no missed automatic-reset animation.
  const sourceChanged = previous?.sourceKey !== input.sourceKey;
  const celebratedCompletedAt = sourceChanged ? null : (previous?.celebratedCompletedAt ?? null);
  const shouldCelebrate = Boolean(
    input.sourceKey &&
    input.automaticCompletion &&
    input.completedAt !== null &&
    input.completedAt !== celebratedCompletedAt,
  );

  return {
    state: {
      sourceKey: input.sourceKey,
      celebratedCompletedAt: shouldCelebrate ? input.completedAt : celebratedCompletedAt,
    },
    shouldCelebrate,
  };
}

function createAvailableEntry(
  opportunityCount: number,
  opportunityExpiresAt: number,
  idempotencyKey: string | null,
): CodingPlanQuotaResetUiEntry {
  return {
    status: "available",
    opportunityCount,
    opportunityExpiresAt,
    startedAt: null,
    completedAt: null,
    observedAt: null,
    quotaOverridePending: false,
    nextResetAt: null,
    idempotencyKey,
    error: null,
  };
}

function createCompletedEntry(
  previous: CodingPlanQuotaResetUiEntry | null,
  completedAt: number,
  observedAt: number,
  manualStartedAt: number | null,
  nextResetMs: number,
  remainingOpportunities: ReadonlyArray<{ expireAt: number }>,
): CodingPlanQuotaResetUiEntry {
  const isSameCompletion = previous?.status === "completed" && previous.completedAt === completedAt;
  return {
    status: "completed",
    // Bugfix: the completed state used to zero out the opportunity count/expiry. When the same type holds multiple opportunities, after redeeming one the remaining cards wait
    // for the next status to yield back to available before recovering: in between, the popover row rendered an empty expiry as "expires in 0 min 0 s",
    // another click was silently ignored by reset(), and only reopening the popover triggered an immediate correction. Completion and the opportunity balance are two orthogonal
    // dimensions of one status snapshot; here the remaining valid opportunities are kept as they are (the caller has already sorted by expiry ascending),
    // and whether another redemption is possible is decided uniformly by hasUsableCodingPlanQuotaResetOpportunity.
    opportunityCount: remainingOpportunities.length,
    opportunityExpiresAt: remainingOpportunities[0]?.expireAt ?? null,
    // Bugfix: the manual click and the completion history may be observed by different entries. Relying only on the current source's processing
    // would make the Composer misjudge a manual reset started from the settings page as an automatic one, doubling the Tooltip and the fireworks.
    // Reconciling the same completion history again must also keep the original classification and never degrade into an automatic completion on the next poll.
    startedAt: isSameCompletion
      ? previous.startedAt
      : previous?.status === "processing"
        ? previous.startedAt
        : manualStartedAt,
    completedAt,
    // An automatic/operational reset may be discovered by polling up to 60 seconds after its used_at.
    // The short hint must count from the first observation; a repeated poll of the same used_at must not extend it.
    observedAt: isSameCompletion ? (previous.observedAt ?? observedAt) : observedAt,
    quotaOverridePending: isSameCompletion ? previous.quotaOverridePending : true,
    nextResetAt: completedAt + nextResetMs,
    idempotencyKey: null,
    error: null,
  };
}

/**
 * Applies the server status to the shared UI state of the window.
 *
 * Old history with has_unread_history=false must not enter completed on first mount,
 * otherwise the client would wrongly overwrite a historical reset from hours ago into the current 100% remaining quota.
 *
 * resetType decides whether the five-hour or the weekly quota's opportunity/history is read. has_unread_history is a single cursor
 * shared by both reset types, so only the type with the latest used_at "owns" this unread flag: otherwise one
 * weekly reset would misjudge a stale five-hour history as just completed, and vice versa.
 */
export function applyCodingPlanQuotaResetStatus(
  previous: CodingPlanQuotaResetUiEntry | null,
  status: CodingPlanResetStatusSnapshot,
  now: number,
  manualStartedAt: number | null = null,
  resetType: CodingPlanResetType = "FIVE_HOUR",
): CodingPlanQuotaResetUiEntry | null {
  const availableResets =
    resetType === "WEEK" ? status.availableWeekResets : status.availableFiveHourResets;
  const latestUsedAt =
    (resetType === "WEEK"
      ? status.latestWeekResetHistory?.usedAt
      : status.latestFiveHourResetHistory?.usedAt) ?? null;
  const otherUsedAt =
    (resetType === "WEEK"
      ? status.latestFiveHourResetHistory?.usedAt
      : status.latestWeekResetHistory?.usedAt) ?? null;
  // The shared has_unread_history belongs only to the type with the latest used_at; on a tie it belongs to the current type,
  // so that with fresh history at least one type enters the completed state, and the two never grab it at the same time.
  const ownsUnread =
    status.hasUnreadHistory &&
    latestUsedAt !== null &&
    (otherUsedAt === null || latestUsedAt >= otherUsedAt);
  const validOpportunities = availableResets
    .filter((item) => Number.isFinite(item.expireAt) && item.expireAt > now)
    .sort((left, right) => left.expireAt - right.expireAt);
  // The sticky completed state of the same used_at and the shared manual-trail attribution take effect only when "there is no new opportunity".
  // The backend may issue another opportunity inside the same reset cycle (used_at unchanged); if the completed state kept winning, the new opportunity
  // would be swallowed by the UI forever, and only relogging (clearing the window's in-memory state) would reveal the entry. A valid opportunity arriving counts as
  // entering a new cycle and returns to AVAILABLE. ownsUnread (a just-discovered unread completion) is unaffected: the completion hint
  // and the quota correction play first, and the yield happens on the round after history/read; the processing reconciliation is unaffected too: while the opportunity
  // balance is >0, the manual /use confirmation loop must still see completed.
  const hasValidOpportunity = validOpportunities.length > 0;
  // Bugfix: processing used to treat "used_at non-empty" as success. When redeeming again from COMPLETED (with N cards left),
  // the pre-click baseline is the previous card's used_at; the status reading after /use lags (still the previous used_at, and unread may also
  // not be cleared) and would be taken as a second success: the popover plays the success feedback early, the balance still shows the old value, and the shared trail stops at
  // completedAt=null, so the next click is silently blocked by the cross-entry double-redemption guard. processing trusts only the
  // manualStartedAt given by the manual trail (the hook returns it only when used_at differs from the pre-click baseline); reading the baseline means keep waiting,
  // and if 4 reconciliations see no new used_at, the hook takes the failure-recovery path.
  const shouldComplete = Boolean(
    latestUsedAt !== null &&
    (previous?.status === "processing"
      ? manualStartedAt !== null
      : ownsUnread ||
        ((manualStartedAt !== null ||
          (previous?.status === "completed" && previous.completedAt === latestUsedAt)) &&
          !hasValidOpportunity)),
  );
  if (shouldComplete && latestUsedAt !== null) {
    return createCompletedEntry(
      previous,
      latestUsedAt,
      now,
      manualStartedAt,
      resolveCodingPlanQuotaResetDurationMs(resetType),
      validOpportunities,
    );
  }

  // During a manual use, the status poll may still read the pre-consumption snapshot (used_at empty or still the pre-click baseline). Then it stays
  // processing: only a new used_at different from the baseline confirms success, and an old opportunity must not roll it back to clickable.
  if (previous?.status === "processing") {
    return previous;
  }

  const earliest = validOpportunities[0];
  if (earliest) {
    return createAvailableEntry(
      validOpportunities.length,
      earliest.expireAt,
      previous?.status === "available" ? previous.idempotencyKey : null,
    );
  }

  return null;
}

/**
 * The single judgment of "can still redeem": not processing, count > 0, and the earliest opportunity expires after now.
 * It applies equally to available and to a completed carrying remaining opportunities; the badge, the title-side "Reset", the popover row and
 * the reset() admission all defer to it, instead of each judging by status === "available" on its own.
 */
export function hasUsableCodingPlanQuotaResetOpportunity(
  entry: CodingPlanQuotaResetUiEntry | null,
  now: number,
): boolean {
  return Boolean(
    entry &&
    entry.status !== "processing" &&
    entry.opportunityCount > 0 &&
    entry.opportunityExpiresAt !== null &&
    entry.opportunityExpiresAt > now,
  );
}

/**
 * The completion moment of the quota title's side action: returns null while redeemable opportunities remain (showing the clickable "Reset" that opens the popover),
 * otherwise returns completedAt (completed shows "Reset done").
 * Bugfix: after completed started carrying remaining opportunities, passing entry.completedAt directly would make the title
 * show "Reset done" while the same type still has cards, and the user could no longer open the popover from the title to redeem the remaining cards.
 */
export function resolveCodingPlanQuotaResetActionCompletedAt(controller: {
  entry: CodingPlanQuotaResetUiEntry | null;
  opportunityVisible: boolean;
}): number | null {
  return controller.opportunityVisible ? null : (controller.entry?.completedAt ?? null);
}

export function startCodingPlanQuotaResetManualUse(
  entry: CodingPlanQuotaResetUiEntry | null,
  idempotencyKey: string,
  now: number,
): CodingPlanQuotaResetUiEntry | null {
  // The remaining opportunities carried by completed can likewise be redeemed directly (completed → processing); its idempotencyKey
  // was cleared on completion, and below it is replaced with this round's new key, never reusing the previous card's key.
  if (!entry || !hasUsableCodingPlanQuotaResetOpportunity(entry, now)) {
    return entry;
  }

  return {
    ...entry,
    status: "processing",
    // During processing, keep the pre-click opportunity snapshot, so a failure can be restored losslessly and the idempotency key reused.
    opportunityCount: entry.opportunityCount,
    opportunityExpiresAt: entry.opportunityExpiresAt,
    startedAt: now,
    completedAt: null,
    observedAt: null,
    quotaOverridePending: false,
    nextResetAt: null,
    idempotencyKey: entry.idempotencyKey ?? idempotencyKey,
    error: null,
  };
}

export function failCodingPlanQuotaResetManualUse(
  entry: CodingPlanQuotaResetUiEntry | null,
  error: string,
): CodingPlanQuotaResetUiEntry | null {
  if (!entry || entry.status !== "processing") {
    return entry;
  }

  return {
    ...entry,
    status: "available",
    // Failure recovery must keep the pre-click opportunity count and expiry, otherwise the entry would vanish
    // and the user could not retry the same redemption with the original idempotency key.
    opportunityCount: entry.opportunityCount,
    opportunityExpiresAt: entry.opportunityExpiresAt,
    startedAt: null,
    completedAt: null,
    observedAt: null,
    quotaOverridePending: false,
    nextResetAt: null,
    error,
  };
}

export function resolveCodingPlanQuotaResetRemainingPercentage(
  remainingPercentage: number | null,
  entry: CodingPlanQuotaResetUiEntry | null,
): number | null {
  return entry?.status === "completed" && entry.quotaOverridePending ? 100 : remainingPercentage;
}

/**
 * Merges the opportunity badges of the five-hour and weekly quotas: one gift badge, counts added together,
 * and the countdown takes the earliest-expiring tier among the visible opportunities; when one tier expires/hides, it automatically falls back to the remaining tier.
 * It affects only the badge display; the reset buttons stay independent per type.
 */
export function mergeCodingPlanQuotaResetOpportunityBadges(
  items: ReadonlyArray<{
    count: number;
    expiresAt: number | null;
    visible: boolean;
  }>,
): { count: number; expiresAt: number | null; visible: boolean } {
  const visibleItems = items.filter((item) => item.visible && item.count > 0);
  return {
    count: visibleItems.reduce((sum, item) => sum + item.count, 0),
    expiresAt:
      visibleItems
        .map((item) => item.expiresAt)
        .filter((value): value is number => value !== null)
        .sort((left, right) => left - right)[0] ?? null,
    visible: visibleItems.length > 0,
  };
}

export function completeCodingPlanQuotaResetEntitlementRefresh(
  entry: CodingPlanQuotaResetUiEntry | null,
  completedAt: number,
): CodingPlanQuotaResetUiEntry | null {
  if (
    entry?.status !== "completed" ||
    entry.completedAt !== completedAt ||
    !entry.quotaOverridePending
  ) {
    return entry;
  }
  return { ...entry, quotaOverridePending: false };
}

export function resolveCodingPlanQuotaResetLimit(
  limit: UsageQuotaLimit | null | undefined,
  entry: CodingPlanQuotaResetUiEntry | null,
): UsageQuotaLimit | null {
  if (!limit) {
    return null;
  }
  if (entry?.status !== "completed") {
    return limit;
  }
  if (!entry.quotaOverridePending) {
    // After a reset the quota pool has no active window (a new window starts only from the next prompt), so the real
    // quota read back may lack nextResetTime. The entitlement refresh lands almost on the same tick as the completion, and the optimistic rewrite lives only a few hundred
    // milliseconds, so the "reset time" would flash and vanish. During the completed state, keep showing completedAt + period as the fallback;
    // the moment the server gives a real window (the user has sent a new message) it yields. percentage is no longer overridden; the refresh wins.
    return limit.nextResetTime == null && entry.nextResetAt !== null
      ? { ...limit, nextResetTime: entry.nextResetAt }
      : limit;
  }

  return {
    ...limit,
    // The quota interface's percentage is the used share; the UI's completed state overrides it to 0% used, i.e. 100% remaining.
    percentage: 0,
    nextResetTime: entry.nextResetAt ?? limit.nextResetTime,
  };
}

// available is carried by the gift badge + the "Reset" button, so the toolbar Tooltip is not opened.
// A manual reset already shows loading on the button itself and plays fireworks on success; showing a
// processing/completed Tooltip here too would double the feedback. Only an automatic/operational completion (empty startedAt) keeps the short hint.
export function resolveCodingPlanQuotaResetStatusVisible(
  entry: CodingPlanQuotaResetUiEntry | null,
  now: number,
  doneDisplayMs: number = CODING_PLAN_QUOTA_RESET_DONE_DISPLAY_MS,
): boolean {
  if (entry?.status !== "completed" || entry.startedAt !== null || entry.observedAt === null) {
    return false;
  }
  return now - entry.observedAt < doneDisplayMs;
}

// The synthesized phases of the automatic/operational reset hint on the Composer trigger:
// - processing: about 1 second after the first observation, show "Resetting", restoring the feel of server-side processing (the backend has no processing signal).
// - completed: then switch to "Reset done" and keep it until the user hovers the trigger to view the quota panel, after which the component collapses it.
// Returns null when dismissed=true (already collapsed by hover) or when it is not an automatic completion (manual startedAt non-empty / not completed / not observed).
export type CodingPlanQuotaResetAutomaticPhase = "processing" | "completed";

export function resolveCodingPlanQuotaResetAutomaticPhase(
  entry: CodingPlanQuotaResetUiEntry | null,
  now: number,
  dismissed: boolean,
  processingMs: number = CODING_PLAN_QUOTA_RESET_AUTOMATIC_PROCESSING_MS,
): CodingPlanQuotaResetAutomaticPhase | null {
  if (dismissed) {
    return null;
  }
  if (entry?.status !== "completed" || entry.startedAt !== null || entry.observedAt === null) {
    return null;
  }
  return now - entry.observedAt < processingMs ? "processing" : "completed";
}

/**
 * Clears the stale replay-confetti arm: when the armed used_at is no longer the currently effective automatic completion
 * (its observedAt nulled by cross-window suppression, or replaced by a newer used_at), the arm must be cleared,
 * otherwise another window hovering the panel would still fire confetti from the "Reset done" position, breaking "play only once across windows".
 */
export function pruneCodingPlanQuotaResetConfettiArms(
  arms: Record<CodingPlanResetType, number | null>,
  automaticCompletedAtByType: Record<CodingPlanResetType, number | null>,
): Record<CodingPlanResetType, number | null> {
  let changed = false;
  const next = { ...arms };
  for (const resetType of CODING_PLAN_QUOTA_RESET_TYPES) {
    const armed = next[resetType];
    if (armed !== null && automaticCompletedAtByType[resetType] !== armed) {
      next[resetType] = null;
      changed = true;
    }
  }
  return changed ? next : arms;
}
