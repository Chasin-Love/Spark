// ============================================================
// RunEvent -> session-event payload (bounding + derived fields)
// ============================================================
// Split out of dynamic-workflow-run-launch.ts (the max-lines gate): the launch body emits events, cold replay mints payloads, and both roads pass
// the same function here, so the two-side payloads are byte-identical (apps/spark-cli/packages/dynamic-workflow/docs/
// execution-engine.md "Events"). Pure function: touches neither journal nor runtime.

import {
  boundDynamicWorkflowRunEventPayload,
  type DynamicWorkflowRunEvent,
  type DynamicWorkflowRunProgressPayload,
} from "@spark/contracts";
import type { ActorRef, RunEvent } from "@spark/dynamic-workflow";
import { isResumableSettlement } from "./dynamic-workflow-run-observation.js";
import { mintActorSessionId } from "./workflow-driver.js";

/**
 * The RunEvent -> protocol-event mapping (**this comment is the contract**): `type` takes the event discriminant, `payload` is the same
 * event object minus `type`, bounded by {@link boundDynamicWorkflowRunEventPayload}.
 * Deliberately not reshaping field names - the reading end (the detail-page event log) interprets payload by event kind, and the engine vocabulary is exactly that schema.
 *
 * The kinds the engine actually emits: run-started / actor-created / node-queued / node-dispatched /
 * node-repairing / node-nudged / node-settled / usage-updated / log / report / phase-entered /
 * run-settled。
 * (`executing` is not an observable event; `compaction` is never emitted in v1.) Two more are emitted by the **driver**
 * and walk the same two tracks: escalation-raised / escalation-resolved (the escalation bridge in workflow-driver.ts).
 *
 * Adding an event kind is zero-change **in this function**, exactly what "not reshaping field names" buys: `type` takes the discriminant,
 * payload is the rest, and there is no per-kind branch here to miss. **But the downstream does have one per-kind switch**:
 * `applyWorkflowRunEvent` in `zcode-protocol-v4/product-projection.ts` reduces kind by kind, and its
 * `eventType` parameter is `string`, not `RunEvent["type"]`, so tsc does not report a missed branch - when adding an event kind,
 * go read that switch; do not count on the compiler.
 */
export function toProtocolEvent(sequence: number, event: RunEvent): DynamicWorkflowRunEvent {
  const { type, ...rest } = event;
  const { payload, truncated } = boundDynamicWorkflowRunEventPayload(
    rest as Record<string, unknown>,
  );
  return { sequence, type, payload, ...(truncated ? { truncated } : {}) };
}

/**
 * RunEvent -> session-event payload. `payload` and {@link toProtocolEvent} share one serialization,
 * and the derived fields live outside payload, preserving the engine-event original.
 *
 * Putting the derived fields **outside** payload is intentional: payload must stay exactly "what the engine emitted", otherwise the event log
 * would be showing our processed product. Neither field is an observable fact on its own, but without them the downstream can only rebuild a contract of its own:
 *
 *   - `actorSessionId`: a Boundary-C event carries no session id (the driver mints it). Having the
 *     renderer assemble it by (runId, actorRef) would copy the sanitize contract into the UI layer; here we call
 *     the **same function** that mints it, so the two sides cannot drift (tests pin equality). **Supplemented on every event that names a sub-agent**
 *     (see {@link actorSessionRefOf}): actor-created, plus the ask `node-dispatched` that repeats the birth fact
 *     and the cache-hit ask `node-settled` - the read face collects a running instance with its sub-agent into the bounded
 *     table from the dispatch, and from these two points the sub-agent sessionId back at this-run sessions; that id can only come from here.
 *   (There used to be a second derived field `spentTokens`: the old budget-updated emitted only the remainder. Now usage-updated
 *   carries the total spent itself, produced in the same synchronous step as dwf_run.spent_tokens, and no derivation is needed.)
 */
export function toProgressPayload(input: {
  event: RunEvent;
  runId: string;
  sequence: number;
  toolCallId?: string;
  /** The run anchor inputId; derived only on actor-created / run-settled (the two moments of sub-agent ownership). */
  launchInputId?: string;
  /** The predecessor of an amendment run; derived only on `run-started` (the card "adjusted from run X"). */
  resumedFrom?: string;
  /**
   * The process default concurrency D at the moment this payload is minted (the key name predates the "default concurrency" concept, kept for old-end compatibility); derived on
   * `run-started` and `run-caps-changed` (docs/dynamic-workflow/concurrency.md
   * 「Two bounds on a run」）。
   *
   * The engine event carries only its own `caps.maxConcurrency`, while "is this number worth showing" requires comparing it against the default -
   * and the default is a host fact (the machine core count) the engine neither sees nor should see. The projection side records this-run own cap from `caps.maxConcurrency !==
   * concurrencyCeiling` (higher or lower alike), and the UI concurrency chip then takes
   * min(shared cap, this-run cap).
   *
   * An in-place retune emits `run-caps-changed` with the **new** caps, and the criterion is the same: unequal to the default writes the
   * cap down, equal clears it (= lifting this-run own bound). So both event kinds must get the same default value, namely this one.
   */
  concurrencyCeiling?: number;
  /**
   * This-run sub-agent model (canonical picker string); derived only on `run-started`, and **present only when set**.
   * Unlike `concurrencyCeiling`, it needs no comparison against any default:
   * the engine does not know this thing exists at all (the model face lives entirely on the host side), so absence means "sub-agents run on the session model".
   * Cold replay gives the same key from the same `run-launched` event, so the two-side payloads are byte-identical.
   */
  subagentModel?: string;
  /**
   * The binding table of this-run script-named models (name -> canonical string); used only on `actor-created` (deriving `model`) and ask
   * `node-dispatched` (deriving `actorModel`): when the persona named a model, give that sub-agent canonical string
   * (docs/dynamic-workflow/presentation.md "Reduction"). Same reasoning as
   * `subagentModel`: the engine records only the name and does not know what it resolves to; the mapping is a host fact.
   */
  modelBindings?: Record<string, string>;
  /**
   * The type-argument source text of a hole (site id -> `Verdict`); derives `type` only on `hole-reached`
   * (docs/execution-engine.md "Holes"). The engine event does not carry it - the type is a compile-time fact and the engine knows only the site id;
   * the read faces (the notification emitter, the timeline type badge) need to speak it at the arrival moment. Unfound means no enrichment, and the UI falls back to showing
   * the payload `holes[].type`.
   */
  holeTypeOf?: (siteId: string) => string | undefined;
  /**
   * The stamp put on this event when it persisted (epoch ms); derives `reachedAt` only on `hole-reached`. The live side reads back
   * the `timeCreated` of the entry just appended from the sequence-capture layer; cold replay is directly `StoredEvent.timeCreated`
   * - the same number on both sides, so the payloads are byte-identical. Absent (an old journal without this column) means no enrichment.
   */
  reachedAt?: number;
}): DynamicWorkflowRunProgressPayload {
  const {
    event,
    runId,
    sequence,
    toolCallId,
    launchInputId,
    resumedFrom,
    concurrencyCeiling,
    subagentModel,
    modelBindings,
    holeTypeOf,
    reachedAt,
  } = input;
  const protocolEvent = toProtocolEvent(sequence, event);
  const actorRef = actorSessionRefOf(event);
  return {
    runId,
    ...(toolCallId === undefined ? {} : { toolCallId }),
    sequence,
    eventType: protocolEvent.type,
    // `run-settled` carries one extra bit `resumable`:
    // the resume-gate predicate exists only in the CLI; the projection and the UI only transport this bit, never deriving it from status on their own.
    // The predicate = stopped AND not superseded; cold replay gives the same key for an orphan-converged
    // row - two chains, one predicate (isResumableSettlement). stopReason / supersededBy surface as-is with the event payload.
    // `run-started` carries an extra `resumedFrom`: the engine event does not have it (the engine does not read lineage), but the card draws this edge.
    // The same seam also carries `concurrencyCeiling` (= default concurrency): the engine emits only its own caps, while "is this cap the
    // default" requires comparing it against the host default (see the field comment above). The two are unrelated; each absent means each not shown.
    // `run-caps-changed` walks **the same** seam with the same default: after an in-place retune the read faces need it to judge whether the new cap
    // should be written down or cleared; without it this event is just two numbers with no scale.
    payload:
      event.type === "run-settled" && isResumableSettlement(event.status, event.stopReason)
        ? { ...protocolEvent.payload, resumable: true }
        : event.type === "run-started"
          ? {
              ...protocolEvent.payload,
              ...(resumedFrom === undefined ? {} : { resumedFrom }),
              ...(concurrencyCeiling === undefined ? {} : { concurrencyCeiling }),
              ...(subagentModel === undefined ? {} : { subagentModel }),
            }
          : event.type === "run-caps-changed"
            ? {
                ...protocolEvent.payload,
                ...(concurrencyCeiling === undefined ? {} : { concurrencyCeiling }),
              }
            : event.type === "actor-created"
              ? withActorModel(protocolEvent.payload, "model", event.persona?.model, modelBindings)
              : event.type === "node-dispatched"
                ? withActorModel(
                    protocolEvent.payload,
                    "actorModel",
                    event.actorPersonaModel,
                    modelBindings,
                  )
                : event.type === "hole-reached"
                  ? withHoleFacts(
                      protocolEvent.payload,
                      holeTypeOf?.(event.instance.siteId),
                      reachedAt,
                    )
                  : protocolEvent.payload,
    ...(protocolEvent.truncated ? { truncated: true } : {}),
    ...(actorRef === undefined ? {} : { actorSessionId: mintActorSessionId(runId, actorRef) }),
    // The third derived field (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Token telemetry for subagents"): the instrumentation fact layer needs the anchor only on these two
    // event kinds - actor-created registers the sub-agent ownership, run-settled settles all sub-agents of the run.
    ...((event.type === "actor-created" || event.type === "run-settled") &&
    launchInputId !== undefined
      ? { launchInputId }
      : {}),
  };
}

/**
 * The payload supplemented with the sub-agent canonical model string: `actor-created` writes `model`, the birth-fact-repeating ask `node-dispatched` writes
 * `actorModel` (the read face builds the collected sub-agent with its model from it). Present only when the persona named a model and this-run
 * binding table knows it; unfound (only a 9010-bypassing assertion can do that) means no enrichment - the session-creation step will say it
 * clearly with DriverError, and here we do not guess for it.
 */
function withActorModel(
  payload: Record<string, unknown>,
  key: "model" | "actorModel",
  personaModel: string | undefined,
  modelBindings: Record<string, string> | undefined,
): Record<string, unknown> {
  const model = personaModel === undefined ? undefined : modelBindings?.[personaModel];
  return model === undefined ? payload : { ...payload, [key]: model };
}

/**
 * `hole-reached` gets two host-derived fields on its payload (docs/execution-engine.md "Holes"; the key names are pinned by shared,
 * v4 reducer): `type` is the hole type-argument source text, `reachedAt` the arrival moment. Each absent means each not shown.
 */
function withHoleFacts(
  payload: Record<string, unknown>,
  type: string | undefined,
  reachedAt: number | undefined,
): Record<string, unknown> {
  return {
    ...payload,
    ...(type === undefined ? {} : { type }),
    ...(reachedAt === undefined ? {} : { reachedAt }),
  };
}

/**
 * Which sub-agent this event names (the ref to supplement with `actorSessionId`); undefined when it names none.
 *
 * Three event kinds: `actor-created` (the sub-agent birth), and two ask events that repeat the birth fact and so carry `actor`
 * (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Events") - the dispatch, and
 * the cache-hit settlement. When the latter answer came from a predecessor, the payload carries `sourceSessionId` and the read faces prefer it; what we supplement here is
 * this-run instance - when the answer was produced inside this run the read faces point at it (docs/dynamic-workflow/presentation.md
 * "Reduction"). The world-read dispatch and settlement carry no `actor`, so nothing is supplemented - they have no transcript to open; the live
 * settlement is not a birth event and carries no `actor`, so nothing is supplemented there either.
 */
function actorSessionRefOf(event: RunEvent): ActorRef | undefined {
  if (event.type === "actor-created") return event.actor;
  if (event.type === "node-dispatched") return event.actor;
  if (event.type === "node-settled" && event.cached === true) return event.actor;
  return undefined;
}
