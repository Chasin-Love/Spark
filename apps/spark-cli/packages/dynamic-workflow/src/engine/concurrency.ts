/**
 * The adaptive concurrency controller: a pure AIMD state machine over one provider key.
 *
 * Pure-package discipline: no clock reads, no I/O - `now` (ms since epoch) is always passed in by the caller; this class only answers
 * "what the cap is now, whether admission is allowed, whether this signal changed the cap". Who feeds signals and who queues (the bootstrap
 * process-level governor) live outside the package.
 *
 * The unit of measure is the **model request** (each attempt): `inFlight` = requests admitted and not yet released.
 * No ask-level counting - a subagent has at most one request in flight, so "<= N requests" is equivalent to "<= N subagents running".
 *
 * Batch damping relies on the **epoch**: each admission records the then-current epoch, each throttling verdict does epoch += 1. A 429 only
 * evaluates the current cap when its request was issued **under** the current cap (same epoch); a 429 from an old epoch evaluates a cap already
 * cut down, so it only clears the streak and refreshes the cooldown. Successes likewise: only current-epoch successes count into the streak.
 *
 * The signal methods each return the list of cap changes this signal caused (usually 0 or 1 entries; 2 when an idle reset immediately follows a throttle),
 * fanned out verbatim by the caller into `concurrency-changed` events.
 */

import type { ConcurrencyChange, ConcurrencyChangeReason } from "./types.js";

/**
 * Throttling is `cap = max(FLOOR, floor(cap x 0.75))` (the coefficient changed from 0.5 to 0.75):
 * halving overreacts to an overshoot of "just one or two more" - the gate is request-level, so one 429 says the cap is high, rarely that it is double too high.
 */
export const CONCURRENCY_DECREASE_FACTOR = 0.75;
/** The additive-increase step. */
export const CONCURRENCY_INCREASE_STEP = 1;
/**
 * The consecutive-success model-request count K needed per +1. One tier only. This value went from 40 down to 4:
 * the cost of a failed probe is only one request hitting one 429 and falling back to `lastGood` (a proven-usable level), not worth
 * spending 40 successes on one probe.
 */
export const CONCURRENCY_INCREASE_AFTER_SUCCESSES = 4;
/** There is always at least one probe running. */
export const CONCURRENCY_FLOOR = 1;
/** After a key idles this long (with nothing in flight), the learned cap is forgotten and the controller returns to the start `initial` (decision 20). */
export const CONCURRENCY_IDLE_RESET_MS = 300_000;

/** Throttling-class causes that reduce the cap. */
export type ConcurrencyThrottleReason = Extract<
  ConcurrencyChangeReason,
  "rate_limited" | "provider_overloaded" | "offpeak_queued"
>;

/** The controller read-only snapshot (for test assertions and the governor projecting `concurrency` of the run header). */
export interface ConcurrencyControllerSnapshot {
  readonly key: string;
  /** The start, also where an idle reset lands: default concurrency D. */
  readonly initial: number;
  /** The upper bound of automatic growth (set by the governor, movable anytime; always >= initial). */
  readonly growthLimit: number;
  readonly cap: number;
  /** The throttling-verdict counter; issued to a request at admission, brought back at its end for comparison. */
  readonly epoch: number;
  readonly inFlight: number;
  readonly waiters: number;
  readonly successStreak: number;
  readonly cooldownUntil?: number;
  readonly lastRequestAt?: number;
  readonly lastGood?: number;
  readonly lastBad?: number;
  /** The moment of the most recent rejection (of any epoch); no jump within five minutes of it ({@link ConcurrencyController.seed}). */
  readonly lastThrottledAt?: number;
}

export class ConcurrencyController {
  private cap: number;
  private growthLimit_: number;
  private epoch = 0;
  private inFlight = 0;
  private waiters_ = 0;
  private successStreak = 0;
  private cooldownUntil?: number;
  private lastRequestAt?: number;
  private lastGood?: number;
  private lastBad?: number;
  private lastThrottledAt?: number;

  /**
   * @param key the provider key (`${providerId}/${modelId}`), used only to fill into change events - the controller itself
   *   is agnostic to it. A constructor parameter rather than per-signal input: one controller serves one key; this is identity, not a parameter.
   * @param initial the default concurrency D (docs/dynamic-workflow/concurrency.md "Two bounds on a run"): the cap
   *   start, also where an idle reset lands. It is **not** an upper bound.
   * @param growthLimit the upper bound of automatic growth; default is `initial` (the old behavior of only falling back, never climbing past the start). The governor derives it from
   *   `max(2D, the largest upper bound among in-flight runs using this key)` and moves it anytime via {@link setGrowthLimit}.
   */
  constructor(
    readonly key: string,
    readonly initial: number,
    growthLimit: number = initial,
  ) {
    this.cap = initial;
    this.growthLimit_ = Math.max(initial, growthLimit);
  }

  snapshot(): ConcurrencyControllerSnapshot {
    return {
      key: this.key,
      initial: this.initial,
      growthLimit: this.growthLimit_,
      cap: this.cap,
      epoch: this.epoch,
      inFlight: this.inFlight,
      waiters: this.waiters_,
      successStreak: this.successStreak,
      ...(this.cooldownUntil === undefined ? {} : { cooldownUntil: this.cooldownUntil }),
      ...(this.lastRequestAt === undefined ? {} : { lastRequestAt: this.lastRequestAt }),
      ...(this.lastGood === undefined ? {} : { lastGood: this.lastGood }),
      ...(this.lastBad === undefined ? {} : { lastBad: this.lastBad }),
      ...(this.lastThrottledAt === undefined ? {} : { lastThrottledAt: this.lastThrottledAt }),
    };
  }

  /**
   * The gate (admission condition): in-flight request count below the cap and not in a Retry-After cooldown. A pure query, no idle reset -
   * the caller (the governor) calls {@link observe} first on the admission path (admission is itself a "signal"; the first
   * run after an idle hour must start from `initial` right away, decision 20).
   */
  canAdmit(now: number): boolean {
    return (
      this.inFlight < this.cap && (this.cooldownUntil === undefined || now >= this.cooldownUntil)
    );
  }

  /** An "empty signal" that only runs the idle-reset check (used before admission, before the observer passes). */
  observe(now: number): ConcurrencyChange[] {
    return this.idleReset(now);
  }

  /**
   * A request admitted: `inFlight++`, refresh `lastRequestAt`, return the epoch it belongs to (brought back at request end).
   * No idle reset here - the caller already did it in {@link observe}; redoing it here could never turn an admission
   * just judged "not idle" by observe into an idle one.
   */
  admitted(now: number): number {
    this.lastRequestAt = now;
    this.inFlight += 1;
    return this.epoch;
  }

  /**
   * A request finished successfully: `inFlight--`; only **current-epoch** successes do
   * `successStreak++` - an old-epoch success proves load at the old cap after backoff suppression, not that the new cap can go higher.
   * `successStreak >= K` **proves** the current cap usable: `lastGood = max(lastGood, cap)` (decision 40: only
   * a completed streak can set lastGood, reducing the cap cannot). Plus a waiter **and** `cap < growthLimit` -> +1.
   * With no waiters the streak still accumulates but never pays out (decision 15).
   */
  succeeded(now: number, epoch: number): ConcurrencyChange[] {
    const changes = this.idleReset(now);
    this.inFlight = Math.max(0, this.inFlight - 1);
    if (epoch !== this.epoch) return changes;
    this.successStreak += 1;
    if (this.successStreak < CONCURRENCY_INCREASE_AFTER_SUCCESSES) return changes;
    // This level is proven usable by an entire streak - whether or not anyone is waiting to climb right now.
    if (this.lastGood === undefined || this.cap > this.lastGood) this.lastGood = this.cap;
    if (this.waiters_ <= 0 || this.cap >= this.growthLimit_) return changes;
    const previous = this.cap;
    this.cap = Math.min(this.growthLimit_, previous + CONCURRENCY_INCREASE_STEP);
    this.successStreak = 0;
    changes.push(this.change(previous, "recovered"));
    return changes;
  }

  /**
   * Throttled / overloaded. Always `inFlight--`, clear the streak, and with a Retry-After push the cooldown
   * to the later of the two.
   *
   * Only a 429 with `epoch === current epoch` moves the cap: it was issued under the current cap and evaluates the current cap;
   * an old-epoch 429 is ignored (no event). Current-epoch ones split in two: throttled while probing **above** `lastGood` -> fall back to
   * `lastGood` (record `lastBad`, no coefficient cut); otherwise (`lastGood` absent or `cap <= lastGood`: the wall moved down) ->
   * `cap = max(FLOOR, floor(cap x 0.75))`, record `lastBad = old cap`, and **clear** `lastGood` - it was just
   * falsified, and the new cap has not been proven by any streak (cutting the cap sets no lastGood). After the two tiers, `epoch += 1` -
   * even with the cap already at the floor and the number unchanged, turn a page: one batch of requests can only trigger one verdict.
   */
  throttled(
    now: number,
    epoch: number,
    reason: ConcurrencyThrottleReason,
    retryAfterMs?: number,
  ): ConcurrencyChange[] {
    const changes = this.idleReset(now);
    this.inFlight = Math.max(0, this.inFlight - 1);
    this.successStreak = 0;
    // An old-epoch rejection is still recorded: it does not evaluate the current cap, but suffices to say the provider is at the wall right now (jumping looks at it).
    this.lastThrottledAt = now;
    const cooldownMs = retryAfterMs !== undefined && retryAfterMs > 0 ? retryAfterMs : undefined;
    if (cooldownMs !== undefined) {
      this.cooldownUntil = Math.max(this.cooldownUntil ?? 0, now + cooldownMs);
    }
    if (epoch !== this.epoch) return changes;

    const previous = this.cap;
    if (this.lastGood !== undefined && this.cap > this.lastGood) {
      this.lastBad = this.cap;
      this.cap = this.lastGood;
    } else {
      this.cap = Math.max(CONCURRENCY_FLOOR, Math.floor(this.cap * CONCURRENCY_DECREASE_FACTOR));
      this.lastBad = previous;
      this.lastGood = undefined;
    }
    this.epoch += 1;
    // With the cap already at the floor and no Retry-After, nothing truly changed, so no event; a throttle with a Retry-After must still let
    // the run header know "cooled down until...", so anything carrying cooldownMs always emits.
    if (previous === this.cap && cooldownMs === undefined) return changes;
    changes.push(this.change(previous, reason, cooldownMs));
    return changes;
  }

  /** A transient but non-throttling failure (timeout / 5xx / network): `inFlight--`, clear the streak, cap untouched. */
  failedTransient(now: number): ConcurrencyChange[] {
    const changes = this.idleReset(now);
    this.inFlight = Math.max(0, this.inFlight - 1);
    this.successStreak = 0;
    return changes;
  }

  /** A request ending in permanent failure / cancellation, or a ticket with a release but no terminal event: only `inFlight--`. */
  ended(now: number): ConcurrencyChange[] {
    const changes = this.idleReset(now);
    this.inFlight = Math.max(0, this.inFlight - 1);
    return changes;
  }

  /** The waiter count the governor feeds on queue changes (the cap only grows with demand). */
  waiters(now: number, count: number): ConcurrencyChange[] {
    const changes = this.idleReset(now);
    this.waiters_ = Math.max(0, count);
    return changes;
  }

  /**
   * Moves the upper bound of automatic growth (docs/dynamic-workflow/concurrency.md "Increase"). This is the only number
   * in the controller not governed by itself: the governor computes it as "the larger of 2D and the largest upper bound among in-flight runs using this key", and runs coming and going
   * or a retune all change it. Always clamped to >= initial.
   *
   * Raising changes nothing immediately: the cap keeps climbing one level at a time. Lowering below the cap pulls the cap to the new bound on the spot and emits one
   * `limit_lowered` - otherwise a high cap learned for a big run would be shared by later default runs until the idle reset.
   * Also clamps `lastGood`, clears the streak, flips the epoch: a 429 hit by a request issued under the old cap is no verdict on the new one.
   */
  setGrowthLimit(now: number, limit: number): ConcurrencyChange[] {
    const changes = this.idleReset(now);
    this.growthLimit_ = Math.max(this.initial, Math.floor(limit));
    if (this.cap <= this.growthLimit_) return changes;
    const previous = this.cap;
    this.cap = this.growthLimit_;
    if (this.lastGood !== undefined && this.lastGood > this.cap) this.lastGood = this.cap;
    this.successStreak = 0;
    this.epoch += 1;
    changes.push(this.change(previous, "limit_lowered"));
    return changes;
  }

  /**
   * Seeding (docs/dynamic-workflow/concurrency.md "Seeding"): when the user raises a run upper bound, the governor asks the
   * cap to jump straight to `min(target, growthLimit)` instead of climbing one level per K successes - 8 to 32 would take about 96
   * successes, and the user would see "the setting did not take effect".
   *
   * Clear `lastGood`: the jump point is a new start, not a probe above a proven level; otherwise the first 429 would fall all the way back to the old
   * proven level instead of cutting by coefficient (32 -> 24 -> 18 ...). Also clear `lastBad`, clear the streak, flip the epoch.
   *
   * Two cases do not jump: the target not above the cap; any rejection within five minutes (the same window as the idle reset) - jumping then is
   * knowingly charging the wall just hit, so the cap climbs one level at a time as usual.
   */
  seed(now: number, target: number): ConcurrencyChange[] {
    const changes = this.idleReset(now);
    const next = Math.min(this.growthLimit_, Math.floor(target));
    if (next <= this.cap) return changes;
    if (
      this.lastThrottledAt !== undefined &&
      now - this.lastThrottledAt < CONCURRENCY_IDLE_RESET_MS
    ) {
      return changes;
    }
    const previous = this.cap;
    this.cap = next;
    this.lastGood = undefined;
    this.lastBad = undefined;
    this.successStreak = 0;
    this.epoch += 1;
    changes.push(this.change(previous, "seeded"));
    return changes;
  }

  // ------------------------------- Internal -------------------------------

  /**
   * The idle reset (decision 20): `now - lastRequestAt >= IDLE_RESET_MS` with nothing in flight -> cap back to the start `initial`,
   * streak / cooldown / lastGood / lastBad cleared, epoch += 1. Lazily happens whenever any signal arrives (no timer).
   */
  private idleReset(now: number): ConcurrencyChange[] {
    if (
      this.lastRequestAt === undefined ||
      this.inFlight !== 0 ||
      now - this.lastRequestAt < CONCURRENCY_IDLE_RESET_MS
    ) {
      return [];
    }
    const previous = this.cap;
    // Idempotent: already at the start with clean state, do nothing (otherwise every idle signal would flip an epoch page).
    if (
      previous === this.initial &&
      this.successStreak === 0 &&
      this.cooldownUntil === undefined &&
      this.lastGood === undefined &&
      this.lastBad === undefined &&
      this.lastThrottledAt === undefined
    ) {
      return [];
    }
    this.cap = this.initial;
    this.successStreak = 0;
    this.cooldownUntil = undefined;
    this.lastGood = undefined;
    this.lastBad = undefined;
    this.lastThrottledAt = undefined;
    this.epoch += 1;
    // lastRequestAt kept: the next still-idle signal should not "reset" again; the state is at the start anyway.
    return previous === this.cap ? [] : [this.change(previous, "idle_reset")];
  }

  private change(
    previous: number,
    reason: ConcurrencyChangeReason,
    cooldownMs?: number,
  ): ConcurrencyChange {
    return {
      key: this.key,
      previous,
      next: this.cap,
      reason,
      ...(this.lastGood === undefined ? {} : { lastGood: this.lastGood }),
      ...(this.lastBad === undefined ? {} : { lastBad: this.lastBad }),
      ...(cooldownMs === undefined ? {} : { cooldownMs }),
    };
  }
}
