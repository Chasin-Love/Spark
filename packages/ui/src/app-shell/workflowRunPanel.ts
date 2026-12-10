/**
 * The workflow run details page's pure logic: Cancel availability, result/failure panel judgment, event-log row summaries.
 *
 * Extracted into pure functions because these are the only parts of the details page with "rules", and all of them can be exhaustively unit-tested
 * without rendering a React Flow canvas. The component only pastes these results onto the DOM.
 */
import {
  readWorkflowRunStopReason,
  type WorkflowRunStopReason,
} from "@/components/workflow-graph/run-status-presentation.js";
import type { WorkflowRunActor, WorkflowRunState } from "@spark/shared/zcode-protocol-v4";
import { workflowRunConcurrencyEventLine } from "@/app-shell/workflowRunThrottle.js";

/** The raw-text cap for unknown event kinds: the event log never pours a whole journal entry into the DOM. */
const UNKNOWN_PAYLOAD_MAX_LENGTH = 200;

/**
 * Cancel is available only on `running`.
 *
 * Cancellation goes through the existing v4 `cancelBackgroundWork {workId: runId}` (three entries, one implementation,
 * no second cancel RPC), and it is a noop on already-finished tasks anyway - the button is disabled in terminal states so as not to
 * offer a control that does nothing when clicked, not as a fallback. A run absent (evicted by the 8-run cap, or not yet
 * projected after a cold start) is likewise not cancellable: at that point we know nothing about its in-flight state.
 */
export function isWorkflowRunCancellable(run: WorkflowRunState | undefined): boolean {
  return run?.status === "running";
}

/**
 * Resume availability. **One source of truth**: the projected run's `resumable` state bit - computed by the CLI on the `run-settled`
 * payload by the **same predicate** as the resume gate (live and cold replay share one minting chain); the UI never derives it from
 * status + failureCode itself (the two predicates would drift: the button lit but the command rejected).
 *
 * An absent projection (evicted by the 8-run cap) is never resumable: better one button fewer than a control whose every click is rejected.
 */
export function isWorkflowRunResumable(run: WorkflowRunState | undefined): boolean {
  return run?.resumable === true;
}

type WorkflowRunResultView =
  /** The run is not in the projection: there can be no result to speak of. */
  | { kind: "absent" }
  /** pending / running: there is no result panel yet. */
  | { kind: "none" }
  /**
   * Completed. `preview` is **always absent** in this phase - script artifacts exist only in `RunSettlement.artifact`, neither
   * on the `run-settled` event (which carries only status and error) nor in the journal. So the completed state can only point to
   * the background result round in the conversation, and never invents a result view. The schema keeps the field, and it is shown faithfully once it is really filled.
   */
  | { kind: "completed"; preview?: string }
  /**
   * errored / stopped. `message` is the pre-formatted
   * original text the projection gives (just a string in the schema); `stopReason` is present only when stopped and the projection carries that key.
   */
  | {
      kind: "error";
      status: "errored" | "stopped";
      stopReason?: WorkflowRunStopReason;
      message?: string;
    };

export function workflowRunResultView(run: WorkflowRunState | undefined): WorkflowRunResultView {
  if (!run) return { kind: "absent" };
  if (run.status === "errored" || run.status === "stopped") {
    const stopReason = readWorkflowRunStopReason(run);
    return {
      kind: "error",
      status: run.status,
      ...(stopReason === undefined ? {} : { stopReason }),
      ...(run.error ? { message: run.error } : {}),
    };
  }
  if (run.status === "completed") {
    return { kind: "completed", ...(run.resultPreview ? { preview: run.resultPreview } : {}) };
  }
  return { kind: "none" };
}

/** One input row of the event log (= one item in a v4 query result). */
export interface WorkflowRunEventItem {
  sequence: number;
  type: string;
  payload: Record<string, unknown>;
  truncated?: boolean;
}

export interface WorkflowRunEventLine {
  sequence: number;
  type: string;
  /** The already-localized main label. */
  label: string;
  /** Identity and data (site instance, actor name, log body, raw error); no localization needed. */
  detail?: string;
  /** Failure/cancel coloring; everything else is default (no new visual vocabulary beyond the overlay view's four-value one). */
  tone: "default" | "failed";
  truncated?: boolean;
}

type FormatMessage = (descriptor: { id: string }, values?: Record<string, string>) => string;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `{siteId, ordinal}` -> `site@ordinal` (same shape as the engine's refToString, easy to compare against logs). */
function refText(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const { siteId, ordinal } = value;
  if (typeof siteId !== "string" || siteId.length === 0) return undefined;
  return typeof ordinal === "number" ? `${siteId}@${ordinal}` : siteId;
}

/** A non-empty string, else undefined (joinDetail drops it wholesale rather than leaving a dangling separator). */
function nonEmptyText(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function errorMessage(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  return typeof value.message === "string" && value.message.length > 0 ? value.message : undefined;
}

function joinDetail(...parts: (string | undefined)[]): string | undefined {
  const kept = parts.filter((part): part is string => part !== undefined && part.length > 0);
  return kept.length > 0 ? kept.join(" · ") : undefined;
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * The **short summary** of one report entry in the event log (not the full preview in the Results area).
 *
 * Deliberately compressed to one line on the spot here: the event log is monospace, one entry per row, and multi-line JSON would inflate the log into a second
 * artifact view. The full form (string as-is / object pretty JSON) is computed on the CLI side and placed on
 * `workflowRuns.reports[].preview`; the Results area renders that copy.
 */
function reportItemSummary(item: unknown): string | undefined {
  if (item === undefined) return undefined;
  if (typeof item === "string") {
    return item.length > 0 ? truncate(item, UNKNOWN_PAYLOAD_MAX_LENGTH) : undefined;
  }
  try {
    const serialized = JSON.stringify(item);
    return serialized === undefined ? undefined : truncate(serialized, UNKNOWN_PAYLOAD_MAX_LENGTH);
  } catch {
    // The payload is already normalized on the CLI side into a JSON-serializable shape; even if it truly cannot be read here, it must not hang a whole page of log.
    return undefined;
  }
}

/** The fallback for an unknown kind: type + truncated JSON. Neither crashing nor pretending to know it. */
function unknownDetail(payload: Record<string, unknown>): string | undefined {
  let serialized: string;
  try {
    serialized = JSON.stringify(payload);
  } catch {
    // The payload is already normalized on the CLI side into a JSON-serializable shape; even if it truly cannot be read here, one log row must not hang the panel.
    return undefined;
  }
  if (serialized === undefined || serialized === "{}") return undefined;
  return truncate(serialized, UNKNOWN_PAYLOAD_MAX_LENGTH);
}

const EVENT_KEY_PREFIX = "chat.toolCall.workflow.run.event.";

/**
 * Engine event -> one readable line.
 *
 * The vocabulary is written by the kinds the **engine actually emits**: run-started / actor-created / node-queued /
 * node-dispatched / node-repairing / node-nudged / node-settled / usage-updated / log /
 * import-cache-closed / report / escalation-raised / escalation-resolved / run-settled, plus adaptive-concurrency's
 * node-waiting / node-executing / concurrency-changed (the default branch hands those to its sibling module first). The latter two are emitted by the driver inside
 * the ask-execution boundary (the engine core is unaware of escalations), but they travel the exact same two tracks, so they live here with the rest of the family.
 * `payload` is the event object's remaining fields after removing `type` (the run service's mapping contract),
 * so the reads here use the engine's own field names, with no second reshaping.
 *
 * Every branch reads the shape defensively: payloads have been bounded, deep fields may have been shaved off,
 * and one unreadable event must never hang the whole event log.
 */
export function workflowRunEventLines(
  events: readonly WorkflowRunEventItem[],
  formatMessage: FormatMessage,
): WorkflowRunEventLine[] {
  return events.map((event) => {
    const { payload } = event;
    const base = {
      sequence: event.sequence,
      type: event.type,
      ...(event.truncated ? { truncated: event.truncated as true } : {}),
    };
    const key = (suffix: string) => ({ id: `${EVENT_KEY_PREFIX}${suffix}` });

    switch (event.type) {
      case "run-started":
        // caps does not go on this row: the concurrency figure is not actionable information.
        return { ...base, label: formatMessage(key("runStarted")), tone: "default" };

      case "actor-created": {
        const name = typeof payload.name === "string" ? payload.name : undefined;
        return {
          ...base,
          label: formatMessage(key("actorCreated")),
          ...(joinDetail(name, refText(payload.actor)) === undefined
            ? {}
            : { detail: joinDetail(name, refText(payload.actor))! }),
          tone: "default",
        };
      }

      case "node-queued": {
        const kind = typeof payload.kind === "string" ? payload.kind : undefined;
        const detail = joinDetail(refText(payload.instance), kind);
        return {
          ...base,
          label: formatMessage(key("nodeQueued")),
          ...(detail === undefined ? {} : { detail }),
          tone: "default",
        };
      }

      case "node-dispatched":
      case "node-nudged": {
        const detail = refText(payload.instance);
        return {
          ...base,
          label: formatMessage(key(event.type === "node-nudged" ? "nodeNudged" : "nodeDispatched")),
          ...(detail === undefined ? {} : { detail }),
          tone: "default",
        };
      }

      case "node-repairing": {
        const attempt = typeof payload.attempt === "number" ? String(payload.attempt) : "?";
        const detail = refText(payload.instance);
        return {
          ...base,
          label: formatMessage(key("nodeRepairing"), { attempt }),
          ...(detail === undefined ? {} : { detail }),
          tone: "default",
        };
      }

      case "node-settled": {
        const outcome =
          payload.outcome === "ok" ||
          payload.outcome === "failed" ||
          payload.outcome === "cancelled"
            ? payload.outcome
            : undefined;
        const outcomeLabel = outcome
          ? formatMessage({ id: `chat.toolCall.workflow.run.outcome.${outcome}` })
          : "";
        const detail = joinDetail(refText(payload.instance), errorMessage(payload.error));
        return {
          ...base,
          label: formatMessage(key(payload.cached === true ? "nodeSettledCached" : "nodeSettled"), {
            outcome: outcomeLabel,
          }),
          ...(detail === undefined ? {} : { detail }),
          // failed and cancelled have different semantics in the journal, but this row only needs "this step did not succeed".
          tone: outcome === "failed" || outcome === "cancelled" ? "failed" : "default",
        };
      }

      case "usage-updated": {
        // The event carries the total spent so far directly; the authoritative value is on the status header's usage row.
        const spentTokens =
          typeof payload.spentTokens === "number" ? payload.spentTokens : undefined;
        return {
          ...base,
          label: formatMessage(key("usageUpdated")),
          ...(spentTokens === undefined
            ? {}
            : { detail: `${spentTokens.toLocaleString()} tokens` }),
          tone: "default",
        };
      }

      case "log": {
        const message = typeof payload.message === "string" ? payload.message : undefined;
        return {
          ...base,
          label: formatMessage(key("log")),
          ...(message === undefined ? {} : { detail: message }),
          tone: "default",
        };
      }

      /** Control flow passed a `phase("...")` marker: give the name and the entry count (replay export still uses this formatter). */
      case "import-cache-closed": {
        // The amend-resume import cache closing: whose first write closed the door.
        // detail = the sub-agent name (if any) + instance; a door closed by world.run has no name, only an instance.
        const actorName = typeof payload.actorName === "string" ? payload.actorName : undefined;
        const detail = joinDetail(actorName, refText(payload.instance));
        return {
          ...base,
          label: formatMessage(key("importCacheClosed")),
          ...(detail === undefined ? {} : { detail }),
          tone: "default",
        };
      }

      case "phase-entered": {
        const name = typeof payload.name === "string" ? payload.name : undefined;
        const ordinal = typeof payload.ordinal === "number" ? payload.ordinal : 1;
        return {
          ...base,
          label: formatMessage(key("phaseEntered")),
          ...(name === undefined ? {} : { detail: ordinal >= 2 ? `${name} · ${ordinal}` : name }),
          tone: "default",
        };
      }

      /**
       * report and log are both fire-and-forget, but report **has a site identity** (`report#N@k` goes into the journal),
       * so this row carries the instance. The entry body has its own home (the Results area's full preview); here only a short summary is given -
       * the event log's job is "what the engine emitted, and when", not a second artifact view.
       */
      case "report": {
        const detail = joinDetail(refText(payload.instance), reportItemSummary(payload.item));
        return {
          ...base,
          label: formatMessage(key("report")),
          ...(detail === undefined ? {} : { detail }),
          tone: "default",
        };
      }

      /**
       * Escalation Q&A: an actor hits a real blocker, escalates the question to the main agent,
       * and waits inside its own ask for the answer; once the main agent answers by qid it continues in place.
       *
       * Both rows **lead with the qid**, even though the raised row's subject is "who asked what": the qid is the only correlation key
       * between the two events, and they usually sit dozens of rows apart in the log (waiting is the whole content of this feature). Without it,
       * an "answered" row would have no way to tell which question above it answers.
       *
       * The body is truncated by the detail column's existing habit (the same cap as the report summary): the event log is one entry per row,
       * and the full question text has its own home - the "pending questions" section above.
       */
      case "escalation-raised": {
        const question = typeof payload.question === "string" ? payload.question : undefined;
        // When the actor name is absent (anonymous actor), fall back to the site instance: this row would rather say `actor#1@1` than fail to say who.
        const actorName = typeof payload.actorName === "string" ? payload.actorName : undefined;
        const detail = joinDetail(
          nonEmptyText(payload.qid),
          actorName ?? refText(payload.actor),
          question === undefined ? undefined : truncate(question, UNKNOWN_PAYLOAD_MAX_LENGTH),
        );
        return {
          ...base,
          label: formatMessage(key("escalationRaised")),
          ...(detail === undefined ? {} : { detail }),
          // An escalation is not a failure: the actor did nothing wrong; it is waiting for an answer. Coloring is reserved for rows that truly did not succeed.
          tone: "default",
        };
      }

      case "escalation-resolved": {
        const answer = typeof payload.answer === "string" ? payload.answer : undefined;
        const detail = joinDetail(
          nonEmptyText(payload.qid),
          answer === undefined ? undefined : truncate(answer, UNKNOWN_PAYLOAD_MAX_LENGTH),
        );
        return {
          ...base,
          label: formatMessage(key("escalationResolved")),
          ...(detail === undefined ? {} : { detail }),
          tone: "default",
        };
      }

      case "run-settled": {
        const status =
          typeof payload.status === "string" && payload.status.length > 0
            ? payload.status
            : undefined;
        const statusLabel = status
          ? formatMessage({ id: `chat.toolCall.workflow.run.status.${status}` })
          : "";
        const detail = errorMessage(payload.error);
        return {
          ...base,
          label: formatMessage(key("runSettled"), { status: statusLabel }),
          ...(detail === undefined ? {} : { detail }),
          tone: status === "errored" || status === "stopped" ? "failed" : "default",
        };
      }

      default: {
        // The four concurrency events (node-waiting / node-executing / concurrency-changed / run-caps-changed)
        // live in the sibling workflowRunThrottle.ts (the max-lines gate).
        const concurrencyLine = workflowRunConcurrencyEventLine(event, formatMessage);
        if (concurrencyLine !== undefined) return concurrencyLine;
        // For example the engine's `compaction`, reserved for long-context compression (never emitted in v1). The moment it appears in the future,
        // this must still yield an informative row, not a blank.
        const detail = unknownDetail(payload);
        return {
          ...base,
          label: formatMessage(key("unknown"), { type: event.type }),
          ...(detail === undefined ? {} : { detail }),
          tone: "default",
        };
      }
    }
  });
}

// -- Transcript entry: step card -> actor instance --

/**
 * An openable actor instance.
 *
 * `siteId` + `ordinal` is the identity (the journal's key); `name` is display only; `sessionId` is the id of that real persistent
 * session, and the only thing the nested read-only SessionPane needs.
 *
 * `sessionId` **may be absent** (schema-optional): a progress event may arrive before the actor session is persisted, an old run
 * may have none at all, and a not-yet-started slot certainly never had one. An absent instance still opens a tab - the tab's identity is (runId, siteId, ordinal), the session id is just
 * the subscription target riding along; when absent, the tab shows a "not started yet" placeholder.
 */
export interface WorkflowActorInstance {
  siteId: string;
  ordinal: number;
  name?: string;
  sessionId?: string;
  status: WorkflowRunActor["status"];
}

// -- the actor-not-started gate --

/**
 * The three situations of an actor transcript tab relative to "whether the session exists yet".
 *
 * `unknown` is not an error branch but **the most common long-term state**: the tab deliberately has no GC and outlives the 8-run projection eviction.
 */
type WorkflowActorStartState = "notStarted" | "started" | "unknown";

/** The identity an actor transcript tab hands to the gate: the slot + the session id known at open time (may be absent). */
export interface WorkflowActorSlotRef {
  runId: string;
  siteId: string;
  ordinal: number;
  actorSessionId?: string;
}

/** The gate's verdict: the situation + the session id to subscribe to (absent = nothing to subscribe to, the panel can only hold a placeholder). */
interface WorkflowActorGate {
  state: WorkflowActorStartState;
  sessionId?: string;
}

/**
 * Slot -> whether this actor has started, and which session to subscribe to.
 *
 * An actor session is **lazily created**: the engine runs `createActorSession` only when the first ask is dispatched, so before that
 * subscribing to the session necessarily hits `fault.subscribe.sessionNotFound`, and the projection store stops at `error`
 * waiting for a manual retry - a dead panel. This selector is that gate.
 *
 * The judgment is race-free: `createActorSession` has already `await`ed the session's persistence before the first dispatch (`workflow-driver.ts`'s
 * timing is pinned by tests), so **seeing dispatched in the projection implies the session row exists, which implies the subscription necessarily hits**.
 * Conversely, `queued` does not count as started: the persistence-order guarantee hangs on pre-dispatch, and a node in the queue is no evidence the session exists.
 *
 * Lookup is by **(runId, siteId, ordinal)**: a tab can open before the actor appears
 * (a not-started pill), when there is no session id to reverse-look up. Among the three values, the `unknown` / `notStarted` boundary is still the one
 * that matters:
 *
 * - actor not in the projection, tab **has** a session id -> `unknown`, **never blocked**. When the run has been evicted by the 8-run cap or
 *   the projection is empty after a cold restore, subscribing directly is the transcript's only path; blocking it would seal off the only persistent
 *   view of a finished run.
 * - actor not in the projection, tab has **no** session id -> `notStarted`: there is nothing to subscribe to, and a placeholder is honest
 *   (the script has not reached `agent()` yet; if the run has been evicted, this slot indeed never started).
 * - actor present, no non-`queued` node at all -> `notStarted`; any present -> `started`, the subscription target taken from the projection's
 *   session id, with the one carried at tab-open as fallback. The gate reads the live projection, so it self-heals on the first node dispatch.
 *
 * A cache hit is another path that opens the gate: it emits `node-settled` directly without going through `ensureSession`, and no session is built in this lifetime.
 * The gate opens anyway, because the actor's `sessionId` in the projection is **the one holding the transcript** (the shared
 * workflow-runs-actor-session.ts): an ordinary resume's hit points back to the session this run built earlier, and a revised run's
 * import hit points at the session read in the predecessor. Only older journals (whose hits do not name a sub-agent) cannot be attributed, and the gate stays at
 * notStarted - such a hit could never prove any session anyway.
 */
export function workflowActorStartState(
  runs: readonly WorkflowRunState[] | undefined,
  slot: WorkflowActorSlotRef,
): WorkflowActorGate {
  const run = runs?.find((candidate) => candidate.runId === slot.runId);
  const actor = run?.actors.find(
    (candidate) => candidate.siteId === slot.siteId && candidate.ordinal === slot.ordinal,
  );
  const sessionId = actor?.sessionId ?? slot.actorSessionId;
  const withSession = sessionId === undefined ? {} : { sessionId };
  if (run === undefined || actor === undefined) {
    return { state: sessionId === undefined ? "notStarted" : "unknown", ...withSession };
  }
  // Attribution is compared by `siteId` + `ordinal` (the journal's key): a wrong ordinal means another instance, and
  // a world-read node has both fields absent, so it never opens the gate for anyone.
  const started = run.nodes.some(
    (node) =>
      node.actorSiteId === actor.siteId &&
      node.actorOrdinal === actor.ordinal &&
      // `queued` is the only phase that does **not** prove the session exists. Taking the complement instead of listing dispatched/repairing/
      // nudged/settled lets any phase added in the future open the gate by default - the same orientation as `unknown` not blocking.
      node.phase !== "queued",
  );
  return { state: started ? "started" : "notStarted", ...withSession };
}
