// Stateless conversation projection views and candidate replay; state is still held by publisher/ProductProjection.
import { Buffer } from "node:buffer";
import { SessionEventType, type SessionEvent } from "@spark/contracts";
import type {
  CommandEnvelope,
  ConversationDelta,
  ConversationSnapshot,
  ConversationTopicFrame,
  DeliveryProfile,
  DeliveryProfileName,
  QueueItem,
  ToolCallRow,
  V4ConversationPlansResult,
  V4ConversationRowsRangeResult,
} from "@spark/shared/zcode-protocol-v4";
import {
  DELIVERY_PROFILES,
  PROTOCOL_V4_LIMITS,
  filterConversationRowsForProfile,
  utf8JsonByteLength,
} from "@spark/shared/zcode-protocol-v4";
import type { ProductProjection } from "../product-projection.js";
import { workflowRunDeltaGrowthUpperBound } from "../conversation-workflow-run-deltas.js";
import type {
  CandidateHydrationInput,
  CandidateHydrationResult,
  ConversationInputAdmission,
  ConversationWireIdentity,
} from "./contract.js";
export class ProjectionPayloadTooLargeError extends Error {
  readonly reasonCode = "proto.payloadTooLarge";

  constructor(readonly logicalBytes: number) {
    super(
      `conversation projection exceeds ${PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes} bytes`,
    );
    this.name = "ProjectionPayloadTooLargeError";
  }
}

// A running body must leave room for the bounded terminal patch of TurnError/TurnComplete; otherwise, once the body
// fills 16MiB exactly, the final state that stops the turn cannot itself enter a transportable snapshot.
export const PROJECTION_TERMINAL_RESERVE_BYTES = 64 * 1024;

const TERMINAL_PLAN_STATUSES: ReadonlySet<ToolCallRow["status"]> = new Set([
  "success",
  "error",
  "cancelled",
]);

/**
 * Cold replay measures transient deltas at high frequency; TextEncoder would allocate a full Uint8Array for every measurement.
 * The CLI is pinned to Node, so here the exact UTF-8 byte count of the same JSON text is computed directly, with no approximate estimate.
 */
export function coldHydrationJsonByteLength(value: unknown): number {
  const json = JSON.stringify(value);
  return json === undefined ? 0 : Buffer.byteLength(json, "utf8");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasPlanMarkdown(row: ToolCallRow): boolean {
  if (isRecord(row.input)) {
    const plan = row.input.plan;
    if (typeof plan === "string" && plan.trim().length > 0) return true;
  }
  if (!row.inputText.trim()) return false;
  try {
    const parsed: unknown = JSON.parse(row.inputText);
    return isRecord(parsed) && typeof parsed.plan === "string" && parsed.plan.trim().length > 0;
  } catch {
    return false;
  }
}

// The row.actions schema has only 4 true booleans and one short enum; with JSON keys and parent wrapping it stays under
// 128 bytes. Reserve per full row of the wire tail between batch checkpoints, so deferred materialize
// cannot make the payload upper bound an underestimate.
const HYDRATION_ACTION_BYTES_PER_WIRE_ROW = 128;
const HYDRATION_EVENT_WIRE_OVERHEAD_BYTES = 64;
// In a logical snapshot frame the sequence number appears in both frame.toSeq and snapshot.seq.
const HYDRATION_SEQUENCE_NUMBER_OCCURRENCES = 2;

function hydrationSequenceNumberBytes(sequenceNumber: number): number {
  return String(sequenceNumber).length * HYDRATION_SEQUENCE_NUMBER_OCCURRENCES;
}

export function conversationWireSnapshot(
  snapshot: ConversationSnapshot,
  profile: DeliveryProfile = DELIVERY_PROFILES.continuous,
): ConversationSnapshot {
  const visibleRows = filterConversationRowsForProfile(snapshot.rows.window, profile);
  const visibleSnapshot: ConversationSnapshot = {
    ...snapshot,
    rows: {
      ...snapshot.rows,
      window: visibleRows,
      totalCount: visibleRows.length,
      firstRowId: visibleRows[0]?.rowId ?? null,
    },
  };
  const limit = PROTOCOL_V4_LIMITS.snapshotTailWindowRows;
  if (visibleRows.length <= limit) return visibleSnapshot;
  return {
    ...visibleSnapshot,
    rows: { ...visibleSnapshot.rows, window: visibleRows.slice(-limit) },
  };
}

export function measureInputAdmissionBytes(
  snapshot: ConversationSnapshot,
  envelope: CommandEnvelope,
  admission: ConversationInputAdmission,
  measureWireSnapshot: (snapshot: ConversationSnapshot) => number,
): number | null {
  const raw = envelope.payload as {
    text?: string;
    displayText?: string;
    attachments?: QueueItem["attachments"];
    firstInput?: { text: string; attachments?: QueueItem["attachments"] };
  };
  const input = envelope.type === "createSession" ? raw.firstInput : raw;
  if (
    !input ||
    (envelope.type !== "createSession" &&
      envelope.type !== "sendText" &&
      envelope.type !== "sendGoalCommand" &&
      envelope.type !== "compact")
  ) {
    return null;
  }
  const queueItem: QueueItem = {
    sourceCommandId: envelope.commandId,
    queueItemId: admission.queueItemId,
    clientId: envelope.clientId || "cli",
    kind:
      envelope.type === "compact"
        ? "compact"
        : envelope.type === "sendGoalCommand"
          ? "sendGoalCommand"
          : "sendText",
    text:
      envelope.type === "compact"
        ? "/compact"
        : envelope.type === "sendGoalCommand"
          ? raw.displayText?.trim() || `/goal ${(input.text ?? "").trim()}`
          : (input.text ?? ""),
    attachments: input.attachments ?? [],
    delivery: { requested: "queue", admitted: "queue" },
    order: {
      admissionSeq: admission.admissionSeq,
      queuePosition: snapshot.queue.items.length,
    },
    steer: { state: "notRequested" },
    dispatch: { state: "queued" },
    admittedAt: admission.admittedAt,
  };
  const candidate: ConversationSnapshot = {
    ...snapshot,
    queue: { ...snapshot.queue, items: [...snapshot.queue.items, queueItem] },
  };
  return measureWireSnapshot(conversationWireSnapshot(candidate));
}

export function measureConversationSnapshotBytes(
  snapshot: ConversationSnapshot,
  identity: ConversationWireIdentity,
): number {
  // subscriptionId/time/seq use the longest regular representation this publisher can produce, ensuring the measurement is not payload-only.
  const frame: ConversationTopicFrame = {
    topic: identity.topic,
    subscriptionId: `sub-${identity.logEpoch}-${Number.MAX_SAFE_INTEGER}`,
    fromSeq: 0,
    toSeq: snapshot.seq,
    sentAt: Number.MAX_SAFE_INTEGER,
    payload: { kind: "snapshot", snapshot },
  };
  return utf8JsonByteLength(frame);
}

export function conversationRowsRange(
  snapshot: ConversationSnapshot,
  params: { beforeRowId?: number; limit: number },
  deliveryProfile: DeliveryProfileName = "replayable",
): V4ConversationRowsRangeResult {
  const limit = Math.max(1, Math.min(params.limit, PROTOCOL_V4_LIMITS.rowsRangeMaxLimit));
  const visibleRows = filterConversationRowsForProfile(
    snapshot.rows.window,
    DELIVERY_PROFILES[deliveryProfile],
  );
  const eligible =
    params.beforeRowId === undefined
      ? visibleRows
      : visibleRows.filter((row) => row.rowId < (params.beforeRowId as number));
  const rows = eligible.slice(-limit);
  return {
    rows,
    atSeq: snapshot.seq,
    atRevision: snapshot.revision,
    atLogEpoch: snapshot.logEpoch,
    hasMore: eligible.length > rows.length,
  };
}

/**
 * Returns the complete final plan catalog of the current effective branch.
 * The wire snapshot keeps only the tail window; a renderer scanning visible rows would miss early plans,
 * and after edit/retry it may keep old catalog entries the authoritative projection already trimmed.
 */
export function conversationPlans(snapshot: ConversationSnapshot): V4ConversationPlansResult {
  const plans = snapshot.rows.window
    .filter(
      (row): row is ToolCallRow =>
        row.kind === "toolCall" &&
        row.toolName === "ExitPlanMode" &&
        TERMINAL_PLAN_STATUSES.has(row.status) &&
        hasPlanMarkdown(row),
    )
    .toSorted((left, right) => right.rowId - left.rowId);
  return {
    plans,
    atSeq: snapshot.seq,
    atLogEpoch: snapshot.logEpoch,
  };
}

export function applyConversationEvent(
  projection: ProductProjection,
  event: SessionEvent,
  bytesUpperBound: number,
  measureWireSnapshot: (snapshot: ConversationSnapshot) => number,
): { deltas: ConversationDelta[]; bytesUpperBound: number } {
  const projectionLimit =
    event.type === SessionEventType.TurnComplete || event.type === SessionEventType.TurnError
      ? PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes
      : PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes - PROJECTION_TERMINAL_RESERVE_BYTES;
  const streamingAppend = projection.establishedStreamingAppend(event);
  const streamingUpperBound =
    streamingAppend === null ? null : utf8JsonByteLength(streamingAppend) + 64;
  let deltas: ConversationDelta[] | null;
  if (streamingUpperBound !== null && bytesUpperBound + streamingUpperBound <= projectionLimit) {
    deltas = projection.applyEvent(event);
    bytesUpperBound += streamingUpperBound;
  } else {
    let candidateBytes = 0;
    let nextUpperBound = 0;
    deltas = projection.applyEventAtomically(event, (snapshot, produced) => {
      // dwf fast path: when this event only produces key-level deltas, their byte count is the growth upper bound of the snapshot (one upsert
      // adds at most its own content, removed only shrinks the snapshot), so the whole snapshot need not be serialized again -
      // that one JSON.stringify is MB-scale overhead paid per engine event, and the other half of this rework.
      // The criterion uses the **actual output** rather than a rehearsal, so a whole-key patch degraded from diff naturally falls back to the exact path.
      const growth = workflowRunDeltaGrowthUpperBound(produced);
      if (growth !== null && bytesUpperBound + growth <= projectionLimit) {
        nextUpperBound = bytesUpperBound + growth;
        return true;
      }
      candidateBytes = measureWireSnapshot(conversationWireSnapshot(snapshot));
      nextUpperBound = candidateBytes;
      return candidateBytes <= projectionLimit;
    });
    if (deltas === null) throw new ProjectionPayloadTooLargeError(candidateBytes);
    bytesUpperBound = nextUpperBound;
  }
  return { deltas, bytesUpperBound };
}

export function hydrateConversationCandidate({
  projection,
  events,
  initialBytesUpperBound,
  measureWireSnapshot,
}: CandidateHydrationInput): CandidateHydrationResult {
  projection.beginHydrationReplay();
  let measuredBytes = initialBytesUpperBound;
  let measuredSequenceNumberBytes = hydrationSequenceNumberBytes(projection.getSnapshot().seq);
  let encodedGrowthSinceMeasurement = 0;

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]!;
    const deltas = projection.applyHydrationEvent(event);
    const finalEvent = index === events.length - 1;
    const projectionLimit = projectionLimitForEvent(event);
    const mustMeasureSnapshot = finalEvent || deltas.some((delta) => delta.op === "row.removed");

    if (finalEvent) projection.completeHydrationReplay();
    const snapshot = projection.getSnapshot();
    if (!mustMeasureSnapshot && deltas.length > 0) {
      let wireRowIds: Set<number> | undefined;
      const wireDeltas = deltas.filter((delta) => {
        if (delta.op === "state.updated" || delta.op === "row.appended") return true;
        if (delta.op === "row.removed") return false;
        // 4b-2: plugin resource notifications go only through live deltas, never into cold-start measurement.
        if (
          delta.op === "pluginUi.resourceUpdated" ||
          delta.op === "pluginUi.resourceListChanged" ||
          delta.op === "pluginUi.appToolCall" ||
          delta.op === "pluginUi.instanceClosed"
        )
          return false;
        // Key-level deltas act on state keys, not inside the 60-row wire tail - there is no "already slid out of the window so not counted",
        // counted uniformly under the same rule as state.updated.
        if (delta.op === "workflowRun.updated" || delta.op === "workflowRun.removed") return true;
        wireRowIds ??= new Set(
          snapshot.rows.window
            .slice(-PROTOCOL_V4_LIMITS.snapshotTailWindowRows)
            .map((row) => row.rowId),
        );
        const rowId = delta.op === "row.upserted" ? delta.row.rowId : delta.rowId;
        return wireRowIds.has(rowId);
      });
      if (wireDeltas.length > 0) {
        encodedGrowthSinceMeasurement +=
          coldHydrationJsonByteLength({ kind: "deltas", deltas: wireDeltas }) +
          HYDRATION_EVENT_WIRE_OVERHEAD_BYTES;
      }
    }

    const actionBytesUpperBound = finalEvent
      ? 0
      : Math.min(snapshot.rows.window.length, PROTOCOL_V4_LIMITS.snapshotTailWindowRows) *
        HYDRATION_ACTION_BYTES_PER_WIRE_ROW;
    const currentSequenceNumberBytes = hydrationSequenceNumberBytes(snapshot.seq);
    const sequenceNumberGrowth = Math.max(
      0,
      currentSequenceNumberBytes - measuredSequenceNumberBytes,
    );
    let upperBound =
      measuredBytes + encodedGrowthSinceMeasurement + sequenceNumberGrowth + actionBytesUpperBound;
    if (mustMeasureSnapshot || upperBound > projectionLimit) {
      // If a conservative delta cumulative over-cap fell straight back to strict, a repeated upsert
      // would mis-fallback even without growing the snapshot; a fixed 32-event re-measure would also re-serialize checkpoints repeatedly.
      measuredBytes = measureWireSnapshot(conversationWireSnapshot(projection.getSnapshot()));
      measuredSequenceNumberBytes = currentSequenceNumberBytes;
      encodedGrowthSinceMeasurement = 0;
      upperBound = measuredBytes + actionBytesUpperBound;
    }
    if (upperBound > projectionLimit) return null;
  }

  if (events.length === 0) {
    projection.completeHydrationReplay();
    measuredBytes = measureWireSnapshot(conversationWireSnapshot(projection.getSnapshot()));
  }
  return measuredBytes;
}

function projectionLimitForEvent(event: SessionEvent): number {
  return event.type === SessionEventType.TurnComplete || event.type === SessionEventType.TurnError
    ? PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes
    : PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes - PROJECTION_TERMINAL_RESERVE_BYTES;
}
