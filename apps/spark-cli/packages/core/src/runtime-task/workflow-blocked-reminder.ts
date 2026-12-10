// ============================================================
// The reminder clock for "the run still owes a decision, and the main agent is idle"
// ============================================================
// docs/dynamic-workflow/transcript-and-notifications.md「Reminding an idle main agent」。
//
// An escalated question and a blank each send only one notification and wake one round. That round may be wasted: a request failure, the app exiting, the model wrapping up without answering,
// or a round that carried several and missed one - none of this leaves a trace on the run side, and the parked branch has no timeout. So this does not look at
// "whether the notification was delivered", only at the state: **the session is idle, and some run it has in flight still has an open decision**, and when the time comes it tells the main agent once more.
//
// Three disciplines:
//   - What is measured is the **idle duration** (counted from the command queue draining, reset to zero when any round starts), not how long the decision has been open - while a round is running,
//     the original notification is either already before the model's eyes or queued after this round, and stuffing in another beside it is just a duplicate.
//   - What is open is **read fresh when the time comes** (the host's `readOpen`, that is, the run snapshot's pendingQuestions and the waiting holes).
//     No copy of the open set is kept here; the only thing remembered is how many times each run has been reminded, and open-set events are used only to forget this number.
//   - Each run gets at most as many reminders as {@link WORKFLOW_BLOCKED_REMINDER_DELAYS_MS}, **counted on enqueue**: when the provider
//     keeps failing, the cost is two rounds of reminders and then silence, not a retry loop.
//
// This file is a pure state machine: the clock, the timers, and "who is in flight / what is open / how to send" are all passed in by the host
// (the runtime-side host is in runtime/methods/dynamic-workflow-blocked-reminder.ts).

import type { DynamicWorkflowRunHole, DynamicWorkflowRunPendingQuestion } from "@spark/contracts";

const MINUTE_MS = 60_000;

/**
 * The idle duration each of the two reminders requires: the first is 15 minutes; the second is another 30 idle minutes after the round the first one woke has ended.
 * The index = the number of times the run has already been reminded, and out of range means "no more reminders".
 */
export const WORKFLOW_BLOCKED_REMINDER_DELAYS_MS: readonly [number, number] = [
  15 * MINUTE_MS,
  30 * MINUTE_MS,
];

/** The decisions a run has open right now. `holes` contains only those that are `waiting`.*/
export interface WorkflowOpenDecisions {
  questions: readonly DynamicWorkflowRunPendingQuestion[];
  holes: readonly DynamicWorkflowRunHole[];
  /** The run's draft file (the snapshot's `scriptPath`); the reminder copy uses it to tell the model where to read the blank's context.*/
  draftPath?: string;
}

/** A reminder that should be sent. `ordinal` starts from 1 and `total` is the cap; `now` is the time it fired (the same clock is used to compute waiting durations).*/
export interface WorkflowBlockedReminder {
  runId: string;
  open: WorkflowOpenDecisions;
  ordinal: number;
  total: number;
  now: number;
}

export interface WorkflowBlockedReminderHost {
  /** The workflow runs this session has in flight right now (read fresh at each evaluation, not cached).*/
  liveRunIds(): readonly string[];
  /** Whether the session is idle right now (no running, queued or reserved turn). The last check when the time comes.*/
  isIdle(): boolean;
  /** Read the decisions this run has open right now; `undefined` when none are open. It may throw - the clock skips this run.*/
  readOpen(runId: string): Promise<WorkflowOpenDecisions | undefined>;
  /** Send one reminder. Synchronous, and does not throw.*/
  remind(reminder: WorkflowBlockedReminder): void;
  /** Where a failure to read the snapshot goes (silent when absent).*/
  onReadError?(runId: string, error: unknown): void;
  now?(): number;
  /** Schedule a timer and return a cancel function. Defaults to `setTimeout`, and does not hold the process back from exiting.*/
  setTimer?(callback: () => void, delayMs: number): () => void;
}

function defaultSetTimer(callback: () => void, delayMs: number): () => void {
  const timer = setTimeout(callback, delayMs);
  // A 15-minute reminder clock should not be the reason a headless process is slow to exit.
  timer.unref?.();
  return () => clearTimeout(timer);
}

export class WorkflowBlockedReminderClock {
  /** The number of times each run has been reminded (0 means absent). This is the only state of this class that survives across idle periods.*/
  private readonly sent = new Map<string, number>();
  /** The start of the current idle period; `undefined` = the session is not in an idle period (a round is running, or it has never been idle).*/
  private idleSince: number | undefined;
  private cancelTimer: (() => void) | undefined;
  /** Incremented on every clock stop / reschedule; the fire callback and the continuation of the snapshot read use it to judge whether they have been voided.*/
  private epoch = 0;
  private stopped = false;

  constructor(
    private readonly host: WorkflowBlockedReminderHost,
    private readonly delays: readonly number[] = WORKFLOW_BLOCKED_REMINDER_DELAYS_MS,
  ) {}

  /** A round starts (from any source): the clock stops and the idle duration is voided.*/
  sessionBusy(): void {
    this.idleSince = undefined;
    this.disarm();
  }

  /**
   * The command queue drains. A no-op when already in an idle period: draining an empty queue is not a round, and must not flush the idle duration back to zero.
   */
  sessionIdle(): void {
    if (this.stopped || this.idleSince !== undefined) return;
    this.idleSince = this.now();
    this.arm(0);
  }

  /** The user sends a message (a prompt, or steered into a running round): every run gets a fresh pair of reminders.*/
  userSpoke(): void {
    this.sent.clear();
  }

  /**
   * This run's open set changed (raised / resolved / reached / filled): it gets a fresh pair of reminders. If the session is idle
   * the idle clock also restarts from this moment - otherwise on a session that has already been idle for three hours, the new pair would never be scheduled because "15 minutes have long passed"
   * .
   */
  openSetChanged(runId: string): void {
    this.sent.delete(runId);
    if (this.stopped || this.idleSince === undefined) return;
    this.idleSince = this.now();
    this.arm(0);
  }

  /** The session closes: after this no entry point schedules a clock or sends anything.*/
  stop(): void {
    this.stopped = true;
    this.idleSince = undefined;
    this.disarm();
  }

  private now(): number {
    return this.host.now?.() ?? Date.now();
  }

  private disarm(): void {
    this.epoch += 1;
    this.cancelTimer?.();
    this.cancelTimer = undefined;
  }

  /** The idle duration this run's next reminder requires; `undefined` once the count is used up.*/
  private delayFor(runId: string): number | undefined {
    return this.delays[this.sent.get(runId) ?? 0];
  }

  /**
   * The runs in flight right now; in passing, forget the counts of runs no longer in flight - the same id being re-armed by a resume later is a new life,
   * counted from the 1st time.
   */
  private liveRuns(): readonly string[] {
    const live = this.host.liveRunIds();
    if (this.sent.size > 0) {
      const alive = new Set(live);
      for (const runId of [...this.sent.keys()]) {
        if (!alive.has(runId)) this.sent.delete(runId);
      }
    }
    return live;
  }

  /** Schedule the next fire: the smallest delay greater than `reached` among the runs in flight. If there is none, schedule nothing.*/
  private arm(reached: number): void {
    this.disarm();
    if (this.idleSince === undefined) return;
    let next: number | undefined;
    for (const runId of this.liveRuns()) {
      const delay = this.delayFor(runId);
      if (delay === undefined || delay <= reached) continue;
      if (next === undefined || delay < next) next = delay;
    }
    if (next === undefined) return;
    const epoch = this.epoch;
    const target = next;
    const wait = Math.max(0, this.idleSince + target - this.now());
    const setTimer = this.host.setTimer ?? defaultSetTimer;
    this.cancelTimer = setTimer(() => {
      void this.expire(epoch, target);
    }, wait);
  }

  /** The idle duration reached `reached`: read fresh the open set of each due run, and send one for each that is still open.*/
  private async expire(epoch: number, reached: number): Promise<void> {
    if (epoch !== this.epoch || this.stopped) return;
    this.cancelTimer = undefined;
    // The last check: the clock should already have been stopped by the start of that round, and this only guards against a wiring miss somewhere.
    if (!this.host.isIdle()) return;

    const due: { runId: string; open: WorkflowOpenDecisions }[] = [];
    for (const runId of this.liveRuns()) {
      const delay = this.delayFor(runId);
      if (delay === undefined || delay > reached) continue;
      try {
        const open = await this.host.readOpen(runId);
        if (open !== undefined && open.questions.length + open.holes.length > 0) {
          due.push({ runId, open });
        }
      } catch (error) {
        this.host.onReadError?.(runId, error);
      }
    }
    // A round arrived (or the session closed) during the snapshot read: this firing is voided. That round either carries the notification itself, or restarts the clock after it ends.
    if (epoch !== this.epoch) return;

    const now = this.now();
    for (const { runId, open } of due) {
      const ordinal = (this.sent.get(runId) ?? 0) + 1;
      // Count on enqueue, record before sending: `remind` synchronously wakes a round and stops the clock via sessionBusy.
      this.sent.set(runId, ordinal);
      this.host.remind({ runId, open, ordinal, total: this.delays.length, now });
    }
    // No round started because of it (none was due and still open, or the entry point dropped the notification): schedule the later delay, if there is one.
    if (epoch === this.epoch) this.arm(reached);
  }
}
