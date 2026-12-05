/**
 * The dwf run details page's adaptive-concurrency observation surface (docs/dynamic-workflow/concurrency.md "Protocol and UI"):
 * the run header's concurrency/cooldown readings, and the event-log rows for the four events `node-waiting` / `node-executing` / `concurrency-changed` /
 * `run-caps-changed`. The sub-agent badge is **not** here: it has only three states and one word (decision 39), rendered directly from the protocol's
 * actor states.
 *
 * The display rules share the event types with workflowRunPanel.ts, and additionally record locally the **first-received moment** of a state.
 * The protocol carries only relative quantities (`cooldownMs` - the engine has no clock), so the deadline can only be derived by the UI from
 * "the moment this state was first seen". Registration is by object identity (WeakMap): the reducer keeps the same object
 * reference for an unchanged `concurrency`, and once a new event replaces it, it is a new object, re-registered. This is not in the protocol because it is a local observation, not an engine fact.
 */
import type { WorkflowRunConcurrency, WorkflowRunState } from "@spark/shared/zcode-protocol-v4";
import { isWorkflowRunConfigurable } from "@/components/workflow-timeline/workflowRunSettings.js";
import type { WorkflowRunEventItem, WorkflowRunEventLine } from "./workflowRunPanel.js";

const MS_PER_SECOND = 1_000;
const I18N_PREFIX = "chat.toolCall.workflow.run.";
const EVENT_KEY_PREFIX = `${I18N_PREFIX}event.`;

type FormatMessage = (descriptor: { id: string }, values?: Record<string, string>) => string;

/**
 * Throttle reason -> the i18n key of its short label (reason is an open string; only the known few kinds are mapped here, the rest
 * folded into "transient error"; a completely unfamiliar value is displayed as-is - unrecognized does not mean undisplayed).
 */
const REASON_LABEL_KEY: Readonly<Record<string, string>> = {
  rate_limited: "throttle.reason.rateLimited",
  provider_overloaded: "throttle.reason.overloaded",
  offpeak_queued: "throttle.reason.offpeak",
  server_error: "throttle.reason.transient",
  network_error: "throttle.reason.transient",
  timeout: "throttle.reason.transient",
  stream_idle_timeout: "throttle.reason.transient",
  stale_connection: "throttle.reason.transient",
  proxy_error: "throttle.reason.transient",
};

export function throttleReasonLabel(reason: string, formatMessage: FormatMessage): string {
  const key = REASON_LABEL_KEY[reason];
  return key === undefined ? reason : formatMessage({ id: `${I18N_PREFIX}${key}` });
}

// -- received-moment registration --

const concurrencyReceivedAt = new WeakMap<WorkflowRunConcurrency, number>();

function stamp<T extends object>(registry: WeakMap<T, number>, subject: T, now: number): number {
  const seen = registry.get(subject);
  if (seen !== undefined) return seen;
  registry.set(subject, now);
  return now;
}

// -- run header --

interface WorkflowRunConcurrencyView {
  /**
   * The number on the chip: the effective **bound** `min(cap, limit ?? D)` (docs/dynamic-workflow/concurrency.md
   * "Two bounds on a run") - the shared bucket's cap and this run's own bound, whichever is smaller. It is an upper bound, not the count
   * in flight right now (so the chip's wording is "max concurrency"); which of the two bounds is in effect is not the reading's question to answer.
   */
  cap: number;
  ceiling: number;
  /** The cooldown deadline (epoch ms); absent when there is no cooldown or it has expired. */
  cooldownUntil?: number;
}

/**
 * The run header's concurrency reading (docs/dynamic-workflow/concurrency.md "What the user sees"). `ceiling` is the default
 * concurrency D, a reference line rather than a cap: this run's bound `bound = limit ?? D`, the reading `min(cap, bound)`. One of two presence conditions:
 * the shared bucket presses the run below its own bound (`effective < bound`), or the run has its own bound (`bound != D`, higher or lower
 * both count - a run tuned above the default also deserves to have its bound seen). A run on the default whose shared cap is no lower than D
 * has nothing to say - the shared cap growing above D automatically is the same, the reading still comes out D after the min.
 * Cooldown derives a deadline from the received moment + `cooldownMs`, absent once expired - the UI does not show a time that has already passed.
 */
export function workflowRunConcurrencyView(
  concurrency: WorkflowRunConcurrency | undefined,
  now: number,
): WorkflowRunConcurrencyView | undefined {
  if (concurrency === undefined) return undefined;
  const bound = concurrency.limit ?? concurrency.ceiling;
  const effective = Math.min(concurrency.cap, bound);
  if (effective >= bound && bound === concurrency.ceiling) return undefined;
  const view: WorkflowRunConcurrencyView = { cap: effective, ceiling: concurrency.ceiling };
  if (concurrency.cooldownMs !== undefined) {
    const until = stamp(concurrencyReceivedAt, concurrency, now) + concurrency.cooldownMs;
    if (until > now) view.cooldownUntil = until;
  }
  return view;
}

/**
 * The run header's concurrency chip: the reading is present **and** the run is configurable (docs/dynamic-workflow/concurrency.md "What the
 * user sees"). The chip states a bound, and the control that changes that bound is Configure, so the two come and go together.
 *
 * Fix reason: the old chip looked only at the reading; on a finished run `cap` / `limit` are kept as-is in the reduction (terminal states strip only the cooldown),
 * so a run with nothing in flight would forever wear "concurrency 4", reading like a live reading. A finished run has nothing left running under this bound,
 * and a superseded run's bound belongs to its successor; stopped / errored keep it, because a resume or retry still runs under that bound.
 */
export function workflowRunConcurrencyChip(
  run: WorkflowRunState | undefined,
  now: number,
): WorkflowRunConcurrencyView | undefined {
  if (!isWorkflowRunConfigurable(run)) return undefined;
  return workflowRunConcurrencyView(run?.concurrency, now);
}

// -- event log --

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function refText(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const { siteId, ordinal } = value;
  if (typeof siteId !== "string" || siteId.length === 0) return undefined;
  return typeof ordinal === "number" ? `${siteId}@${ordinal}` : siteId;
}

/** The reading of engine caps (`{ maxConcurrency }`); unreadable means "?", the same fallback as previous/next. */
function capsMaxConcurrency(value: unknown): string {
  if (!isRecord(value)) return "?";
  return typeof value.maxConcurrency === "number" ? String(value.maxConcurrency) : "?";
}

/**
 * The four concurrency events (node-waiting / node-executing / concurrency-changed / run-caps-changed) -> event-log rows;
 * all other kinds return undefined (handed back to the main table's default fallback). The same discipline as workflowRunEventLines' other branches:
 * payloads read defensively, one unreadable event never hangs the whole page. All tone default: waiting is not a failure, and neither is a cap change -
 * the first three are the runtime self-adjusting, the last is the user adjusting it.
 */
export function workflowRunConcurrencyEventLine(
  event: WorkflowRunEventItem,
  formatMessage: FormatMessage,
): WorkflowRunEventLine | undefined {
  const { payload } = event;
  const base = {
    sequence: event.sequence,
    type: event.type,
    ...(event.truncated ? { truncated: event.truncated as true } : {}),
    tone: "default" as const,
  };
  const withDetail = (label: string, detail: string | undefined): WorkflowRunEventLine => ({
    ...base,
    label,
    ...(detail === undefined ? {} : { detail }),
  });
  switch (event.type) {
    // node-waiting: cause=slot is queueing at the gate, with nothing more to say; cause=backoff carries the runner's
    // backoff reason and duration - the badge does not show these details; the event log is their only landing spot.
    case "node-waiting": {
      if (payload.cause !== "backoff") {
        return withDetail(
          formatMessage({ id: `${EVENT_KEY_PREFIX}nodeWaitingSlot` }),
          refText(payload.instance),
        );
      }
      const reason =
        typeof payload.reason === "string" ? throttleReasonLabel(payload.reason, formatMessage) : "?";
      const seconds =
        typeof payload.delayMs === "number"
          ? String(Math.ceil(payload.delayMs / MS_PER_SECOND))
          : "?";
      return withDetail(
        formatMessage({ id: `${EVENT_KEY_PREFIX}nodeWaitingBackoff` }, { reason, seconds }),
        refText(payload.instance),
      );
    }
    case "node-executing":
      return withDetail(
        formatMessage({ id: `${EVENT_KEY_PREFIX}nodeExecuting` }),
        refText(payload.instance),
      );
    case "concurrency-changed": {
      const previous = typeof payload.previous === "number" ? String(payload.previous) : "?";
      const next = typeof payload.next === "number" ? String(payload.next) : "?";
      const key = typeof payload.key === "string" && payload.key.length > 0 ? payload.key : undefined;
      return withDetail(
        formatMessage({ id: `${EVENT_KEY_PREFIX}concurrencyChanged` }, { previous, next }),
        key,
      );
    }
    // run-caps-changed: while the run is in flight, the user changed this run's **own** bound (taking effect in place, without starting another run).
    // Said in two rows apart from the one above: `concurrency-changed` is the governor pressing the shared bucket (a provider-key matter), while this one is
    // the user's decision. No detail - it belongs to no provider key and no instance.
    case "run-caps-changed":
      return withDetail(
        formatMessage(
          { id: `${EVENT_KEY_PREFIX}runCapsChanged` },
          {
            previous: capsMaxConcurrency(payload.previous),
            next: capsMaxConcurrency(payload.caps),
          },
        ),
        undefined,
      );
    default:
      return undefined;
  }
}
