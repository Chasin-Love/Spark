// Conversation topic publisher (transport shell).
// The CLI-side authoritative runtime: in-memory bounded delta log (logEpoch + retention window) + subscribe(base)
// adjudication (resume/snapshot) + per-subscriber flush pipeline (filter -> coalesce -> frame).
//
// Responsibility boundary:
// - This class only does authoritative bookkeeping of event -> frame, no network IO / timers - flush timing is host-driven
//   (the host channel layer schedules by profile.flushWindowMs; tests call manually), keeping testable pure advancement.
// - Recovery and continuation share one pipeline: the initial frames of resume = the deltas within (base.seq, current] of the retention window,
//   filtered by the subscriber profile then coalesced,
//   so the golden test snapshot(W)+continuation-equals-full-replay directly covers the recovery path.
// - Resubscribe = replace: a repeated subscribe on the same connectionId voids the old subscription and clears its
//   flush buffer; the old subscriptionId produces no more frames, and the client drops old-generation frames by subId.
import {
  pluginInstallDeltasForConnection,
  pluginInstallSnapshotForConnection,
} from "../plugin-discovery/subscription.js";
import { type SessionEvent } from "@spark/contracts";
import type {
  CommandEnvelope,
  ConversationDelta,
  ConversationRowTarget,
  ConversationSnapshot,
  ConversationTopicFrame,
  DeliveryProfile,
  DeliveryProfileName,
  SubscribeAck,
  TopicFrameDeliveryKind,
  V4ConversationPlansResult,
  V4ConversationRowsRangeResult,
} from "@spark/shared/zcode-protocol-v4";
import {
  isWireConversationRow,
  DELIVERY_PROFILES,
  statePatchSchema,
  PROTOCOL_V4_LIMITS,
  clampWorkflowRunsForLegacy,
  coalesceConversationDeltas,
  filterConversationDeltasForProfile,
  utf8JsonByteLength,
} from "@spark/shared/zcode-protocol-v4";
import { encodeConversationDeltasForLegacy } from "./conversation-workflow-run-deltas.js";
import {
  ProductProjection,
  type ConversationRowTargetAction,
  type ConversationRowTargetResolution,
  type SessionConfigSeed,
  type SessionSubagentsSeed,
  type SessionUsageSeed,
  type StableForkCandidateResolution,
} from "./product-projection.js";
import type { TopicFrameReservation } from "./topic-frame-reservation.js";

import {
  applyConversationEvent,
  conversationPlans,
  conversationRowsRange,
  conversationWireSnapshot,
  hydrateConversationCandidate,
  measureConversationSnapshotBytes,
  measureInputAdmissionBytes,
  ProjectionPayloadTooLargeError,
  PROJECTION_TERMINAL_RESERVE_BYTES,
} from "./materialization/index.js";
export {
  coldHydrationJsonByteLength,
  ProjectionPayloadTooLargeError,
  PROJECTION_TERMINAL_RESERVE_BYTES,
} from "./materialization/index.js";

interface LogEntry {
  seq: number;
  deltas: ConversationDelta[];
}

interface Subscription {
  subscriptionId: string;
  connectionId: string;
  profile: DeliveryProfile;
  /**
   * Whether this subscription recognizes `workflowRun.*` key-level deltas (handshake capability bit, injected by the trusted host).
   * false = an old consumer: deltas fold into whole-key patches, snapshots trim to the old boundary (conversation-workflow-run-deltas.ts).
   */
  workflowRunDeltas: boolean;
  pluginDiscoveryUi: boolean;
  /** flush buffer: already profile-filtered and encoded for the subscription at push; coalesced and framed at flush. */
  buffer: ConversationDelta[];
  bufferBytes: number;
  /** After the buffer exceeds the limit, only the recovery intent is kept; no more delta backlog for slow subscribers. */
  resyncRequired: boolean;
  /** Frame-range bookkeeping watermark: the next frame fromSeq (the (fromSeq, toSeq] semantics). */
  sentSeq: number;
  /** The stable logical frame kept during encode/write. */
  inFlight: TopicFrameReservation<ConversationTopicFrame> | null;
  nextLogicalFrameOrdinal: number;
}

export interface ConversationSubscribeParams {
  connectionId: string;
  base?: { logEpoch: string; seq: number };
  /** Default replayable (ws default; MessagePort hosts pass continuous explicitly). */
  deliveryProfile?: DeliveryProfileName;
  /**
   * The clientHello of this connection declared recognizing `workflowRun.*` deltas. Same family as deliveryProfile: trusted-host
   * injected; a UI-facing subscribe cannot choose it. Default false - a missing capability bit is always treated as an old consumer.
   */
  workflowRunDeltas?: boolean;
  pluginDiscoveryUi?: boolean;
}

export interface ConversationSubscribeResult {
  ack: SubscribeAck;
  reservation: TopicFrameReservation<ConversationTopicFrame> | null;
  /** When initial encode fails and the ACK was not admitted, atomically restores the replaced old subscription. */
  rollback(): boolean;
  /** The snapshot frame or the continuation frames of resume; null on resume with nothing new (the client watermark is already aligned). */
  readonly frame: ConversationTopicFrame | null;
}

export interface ConversationResyncRequest {
  base: { logEpoch: string; seq: number } | null;
  forceSnapshot?: boolean;
}

export interface ConversationTopicPublisherOptions {
  /** CLI clock (source of frame.sentAt / clockOffset estimation). */
  now?: () => number;
  /** Event retention window (entries), default PROTOCOL_V4_LIMITS.eventRetentionPerSession. */
  retention?: number;
  /** Per-subscriber post-coalesce op cap; mainly for protocol config and boundary tests. */
  subscriberBufferMaxOps?: number;
  /** Per-subscriber UTF-8 byte cap of the logical deltas payload. */
  subscriberBufferMaxBytes?: number;
}

export interface ConversationSubscriberBufferLimits {
  maxOps?: number;
  /** Byte floor (default 1MiB); the actual cap is in conversationSubscriberBufferByteLimit. */
  maxBytes?: number;
  /** Conservative upper bound of the current wire snapshot logical frame; default 0 = adjudicate only by the floor. */
  snapshotBytesUpperBound?: number;
}

export type ConversationSubscriberBufferResult =
  | {
      kind: "buffered";
      deltas: ConversationDelta[];
      encodedBytes: number;
    }
  | { kind: "overflow" };

function nonNegativeHardBound(value: number | undefined, maximum: number, name: string): number {
  const resolved = value ?? maximum;
  if (!Number.isFinite(resolved) || resolved < 0) {
    throw new RangeError(`${name} must be a non-negative finite number`);
  }
  return Math.min(Math.floor(resolved), maximum);
}

/**
 * The actual byte cap of a subscriber buffer = min(max(floor, snapshot bound), 16MiB - 64KiB) (05 section 3).
 * Reason for the fix: overflow means replacing the backlogged deltas with a smaller snapshot; the old implementation fixed 1MiB, so a single large
 * delta (like a tool row upsert of 3MiB bash output) degraded to snapshot, while the snapshot, with the same row still in
 * the tail window, was only bigger, and made the client replace wholesale, dropping already-paginated history rows, with the turn navigator fully re-
 * paginating right away - once per round in long sessions. The outer clamp leaves assembly headroom for the frame shell; the deltas frame stays <=16MiB.
 */
export function conversationSubscriberBufferByteLimit(
  floorBytes: number,
  snapshotBytesUpperBound: number,
): number {
  return Math.min(
    Math.max(floorBytes, snapshotBytesUpperBound),
    PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes - PROJECTION_TERMINAL_RESERVE_BYTES,
  );
}

/**
 * Profile-filtered deltas enter this pure function; first merged with the existing buffer and coalesced,
 * then adjudicated by the dual op/UTF-8 bytes caps - the caps must truly execute; storing bare delta[] without adjudication would let
 * slow subscribers keep piling up and eventually produce uncontrollably large frames.
 */
export function appendConversationSubscriberBuffer(
  current: readonly ConversationDelta[],
  incoming: readonly ConversationDelta[],
  limits: ConversationSubscriberBufferLimits = {},
): ConversationSubscriberBufferResult {
  const maxOps = nonNegativeHardBound(
    limits.maxOps,
    PROTOCOL_V4_LIMITS.subscriberBufferMaxOps,
    "maxOps",
  );
  const maxBytes = nonNegativeHardBound(
    limits.maxBytes,
    PROTOCOL_V4_LIMITS.subscriberBufferMaxBytes,
    "maxBytes",
  );
  const byteLimit = conversationSubscriberBufferByteLimit(
    maxBytes,
    limits.snapshotBytesUpperBound ?? 0,
  );
  const deltas = coalesceConversationDeltas([...current, ...incoming]);
  if (deltas.length > maxOps) return { kind: "overflow" };
  const encodedBytes = utf8JsonByteLength({ kind: "deltas", deltas });
  if (encodedBytes > byteLimit) return { kind: "overflow" };
  return { kind: "buffered", deltas, encodedBytes };
}

export class ConversationTopicPublisher {
  readonly topic: string;
  private projection: ProductProjection;
  private readonly now: () => number;
  private readonly retention: number;
  private readonly subscriberBufferMaxOps: number;
  private readonly subscriberBufferMaxBytes: number;
  /** Bounded log: ascending seq; resume is only legal within (floorSeq, currentSeq]. */
  private readonly log: LogEntry[] = [];
  /** Lower bound of the retention window: a recovery request with base.seq < floorSeq can no longer continue losslessly -> snapshot only. */
  private floorSeq = 0;
  private readonly subscriptions = new Map<string, Subscription>();
  private readonly subscriptionIdByConnection = new Map<string, string>();
  private nextSubscriptionSerial = 1;
  private nextLogicalFrameSerial = 1;
  /** Conservative upper bound of the current snapshot logical frame; streaming append only accumulates deltas, exact serialization only near the cap. */
  private wireSnapshotBytesUpperBound: number;

  constructor(
    private readonly sessionId: string,
    private readonly logEpoch: string,
    options: ConversationTopicPublisherOptions = {},
  ) {
    this.topic = `conversation/${sessionId}`;
    this.projection = new ProductProjection(sessionId, logEpoch);
    this.now = options.now ?? Date.now;
    this.retention = options.retention ?? PROTOCOL_V4_LIMITS.eventRetentionPerSession;
    this.subscriberBufferMaxOps = nonNegativeHardBound(
      options.subscriberBufferMaxOps,
      PROTOCOL_V4_LIMITS.subscriberBufferMaxOps,
      "subscriberBufferMaxOps",
    );
    this.subscriberBufferMaxBytes = nonNegativeHardBound(
      options.subscriberBufferMaxBytes,
      PROTOCOL_V4_LIMITS.subscriberBufferMaxBytes,
      "subscriberBufferMaxBytes",
    );
    this.wireSnapshotBytesUpperBound = this.measureWireSnapshotBytes(this.getWireSnapshot());
  }

  getSnapshot(): ConversationSnapshot {
    return this.projection.getSnapshot();
  }

  /** Initialization only changes a few times; published along the existing snapshot recovery boundary, introducing no second event stream. */
  setRuntimeInitialization(
    state: NonNullable<ConversationSnapshot["runtimeInitialization"]>,
  ): void {
    this.projection.setRuntimeInitialization(state);
    this.wireSnapshotBytesUpperBound = this.measureWireSnapshotBytes(this.getWireSnapshot());
    this.appendDeltas(this.currentSeq, [
      { op: "state.updated", patch: statePatchSchema.parse(this.getSnapshot()) },
    ]);
  }

  setPendingCommands(
    pendingCommands: ConversationSnapshot["pendingCommands"],
    minimumSeq = 0,
  ): void {
    const candidate = {
      ...this.getSnapshot(),
      pendingCommands,
      seq: Math.max(this.currentSeq + 1, minimumSeq),
    };
    const bytes = this.measureWireSnapshotBytes(this.getWireSnapshot(candidate));
    if (bytes > PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes - PROJECTION_TERMINAL_RESERVE_BYTES)
      throw new ProjectionPayloadTooLargeError(bytes);
    const deltas = this.projection.setPendingCommands(pendingCommands, minimumSeq);
    this.wireSnapshotBytesUpperBound = bytes;
    this.appendDeltas(this.currentSeq, deltas);
  }

  /** The logical TopicFrame byte measure shared by tests/gates (not the raw snapshot size). */
  getWireSnapshotLogicalBytes(): number {
    return this.measureWireSnapshotBytes(this.getWireSnapshot());
  }

  resolveStableForkCandidate(rowId: number): StableForkCandidateResolution {
    return this.projection.resolveStableForkCandidate(rowId);
  }

  /** config seed injection: changes the projection initial value directly, producing no delta and entering no event log. Semantics in ProductProjection.seedConfig. */
  seedConfig(seed: SessionConfigSeed): void {
    this.projection.seedConfig(seed);
    this.wireSnapshotBytesUpperBound = this.measureWireSnapshotBytes(this.getWireSnapshot());
  }

  /** The share-import hint is static read-only metadata, not entering delta/revision; can be re-seeded idempotently after hydration. */
  seedSharedContextImport(
    source: ConversationSnapshot["sharedContextImport"] | null | undefined,
  ): void {
    this.projection.seedSharedContextImport(source);
    this.wireSnapshotBytesUpperBound = this.measureWireSnapshotBytes(this.getWireSnapshot());
  }

  /** usage seed injection: cold recovery overrides the transcript-synthesized 0 placeholder with the persisted token watermark. */
  seedUsage(seed: SessionUsageSeed): void {
    this.projection.seedUsage(seed);
    this.wireSnapshotBytesUpperBound = this.measureWireSnapshotBytes(this.getWireSnapshot());
  }

  /** The store-verified subagent manifest of cold hydration, producing no delta. */
  seedSubagents(
    seed?: SessionSubagentsSeed,
    workflows?: import("@spark/contracts").DynamicWorkflowActivityHistory | null,
  ): void {
    if (workflows !== undefined) this.projection.seedWorkflowActivityHistory(workflows);
    if (seed) this.projection.seedSubagents(seed);
    this.wireSnapshotBytesUpperBound = this.measureWireSnapshotBytes(this.getWireSnapshot());
  }

  /**
   * Snapshot for delivery: rows only carry the tail window (snapshotTailWindowRows),
   * while totalCount/firstRowId keep the full-order measure - the client judges reached-top by `window[0].rowId === firstRowId`,
   * pulling earlier history via the rows/range cursor. The projection internal snapshot stays complete
   * (the rows/range data source and findRow/messageId anchors all depend on it); truncation happens only at the framing boundary.
   */
  private getWireSnapshot(snapshot = this.projection.getSnapshot()): ConversationSnapshot {
    return this.getWireSnapshotForProfile(DELIVERY_PROFILES.continuous, snapshot);
  }

  private getWireSnapshotForProfile(
    profile: DeliveryProfile,
    snapshot = this.getSnapshot(),
  ): ConversationSnapshot {
    return conversationWireSnapshot(snapshot, profile);
  }

  /**
   * The snapshot frame of one subscriber: the profile decides row visibility, the capability bit decides whether `workflowRuns` sends full or old-boundary.
   *
   * Snapshot and deltas must be of the same tier: a client receiving old-boundary whole-key patches, if the snapshot suddenly brings 512 nodes,
   * its `.max(256)` would fail parsing the **whole frame** (a parse error on a known key does not strip just one key).
   */
  private getWireSnapshotForSubscription(subscription: Subscription): ConversationSnapshot {
    const snapshot = pluginInstallSnapshotForConnection(
      this.getWireSnapshotForProfile(subscription.profile),
      subscription.pluginDiscoveryUi,
    );
    if (subscription.workflowRunDeltas || snapshot.workflowRuns === undefined) return snapshot;
    const workflowRuns = clampWorkflowRunsForLegacy(snapshot.workflowRuns);
    return workflowRuns === snapshot.workflowRuns ? snapshot : { ...snapshot, workflowRuns };
  }

  /**
   * The **per-subscriber** encoding of a batch of deltas: profile filter + whole-key folding for old consumers.
   *
   * Folding takes the **current** projection state, so historical deltas during recovery replay fold into the end state - intermediate states are skipped, the end state consistent,
   * same rule as the existing coalesce behavior (the file header of conversation-workflow-run-deltas.ts).
   */
  private encodeDeltasForSubscription(
    deltas: readonly ConversationDelta[],
    subscription: Subscription,
  ): readonly ConversationDelta[] {
    const filtered = pluginInstallDeltasForConnection(
      filterConversationDeltasForProfile(deltas, subscription.profile),
      subscription.pluginDiscoveryUi,
    );
    if (subscription.workflowRunDeltas) return filtered;
    return encodeConversationDeltasForLegacy(filtered, this.projection.getSnapshot().workflowRuns);
  }

  /**
   * The candidate projection for input admission: a complete QueueItem expresses the same intent, covering text and attachment references.
   * QueueItem metadata is no smaller than the user row after immediate start, so input passing this gate will not first become
   * untransportable at a later first snapshot. This method is read-only, writing no admission / event log.
   */
  measureInputAdmissionProjectionBytes(
    envelope: CommandEnvelope,
    admission: { admissionSeq: number; admittedAt: number; queueItemId: string },
  ): number | null {
    return measureInputAdmissionBytes(this.getSnapshot(), envelope, admission, (snapshot) =>
      this.measureWireSnapshotBytes(snapshot),
    );
  }

  private measureWireSnapshotBytes(snapshot: ConversationSnapshot): number {
    return measureConversationSnapshotBytes(snapshot, {
      topic: this.topic,
      logEpoch: this.logEpoch,
    });
  }

  /**
   * rows/range (cursor-based): takes the last limit rows with rowId < beforeRowId
   * (returned in ascending rowId). Data source = the projection full rows (already poured in by event replay/transcript hydration),
   * reduced from the same fold as the subscription stream, naturally satisfying byte-identical-with-the-full-replay-prefix.
   * Read-only, stateless, safe on timeout resend; atLogEpoch lets clients discard stale reads wholesale.
   */
  getRowsRange(
    params: { beforeRowId?: number; limit: number },
    deliveryProfile: DeliveryProfileName = "replayable",
  ): V4ConversationRowsRangeResult {
    return conversationRowsRange(this.getSnapshot(), params, deliveryProfile);
  }

  getPlans(): V4ConversationPlansResult {
    return conversationPlans(this.getSnapshot());
  }

  /** rowId -> authoritative messageId (forkAssistant/editUserQuery bridge translation). */
  getMessageIdForRow(rowId: number): string | null {
    return this.projection.getMessageIdForRow(rowId);
  }

  resolveRowActionTarget(
    target: ConversationRowTarget,
    action: ConversationRowTargetAction,
  ): ConversationRowTargetResolution {
    return this.projection.resolveRowActionTarget(target, action);
  }

  /** rowId -> all transcript messageIds within the same product turn. */
  getMessageIdsForTurnRow(rowId: number): string[] {
    return this.projection.getMessageIdsForTurnRow(rowId);
  }

  /** The fork target must be the last assistantText segment of the owning turn. */
  isLatestAssistantSegmentRow(rowId: number): boolean {
    return this.projection.isLatestAssistantSegmentRow(rowId);
  }

  /** latestAssistantRetryOnly: the retry target must be the timeline-latest assistantText with a realUser cause. */
  isLatestRetryAssistantRow(rowId: number): boolean {
    return this.projection.isLatestRetryAssistantRow(rowId);
  }

  /** latestQueryEditOnly: only the last-turn realUser userInput row is editable. */
  isLatestEditableUserRow(rowId: number): boolean {
    return this.projection.isLatestEditableUserRow(rowId);
  }

  /** rowId -> product turnId (editUserQuery looks up the user messageId back when there is no assistant anchor). */
  getTurnIdForRow(rowId: number): string | null {
    return this.projection.getTurnIdForRow(rowId);
  }

  /** assistant conservation: the count of rejected body-stream events (>0 = the projection may be missing segments). */
  getDroppedContentStreamEventCount(): number {
    return this.projection.getDroppedContentStreamEventCount();
  }

  /** rowId -> the rewind anchor messageId of its turn (editUserQuery user row location). */
  getTurnRewindAnchor(rowId: number): string | null {
    return this.projection.getTurnRewindAnchor(rowId);
  }

  private get currentSeq(): number {
    return this.projection.getSnapshot().seq;
  }

  /** Applies an authoritative event: projection advance + log bookkeeping + fan-out to each subscriber flush buffer. */
  ingest(event: SessionEvent): void {
    const applied = applyConversationEvent(
      this.projection,
      event,
      this.wireSnapshotBytesUpperBound,
      (snapshot) => this.measureWireSnapshotBytes(snapshot),
    );
    this.wireSnapshotBytesUpperBound = applied.bytesUpperBound;
    this.appendDeltas(event.sequenceNumber, applied.deltas);
  }

  private appendDeltas(seq: number, deltas: ConversationDelta[]): void {
    this.log.push({ seq, deltas });
    while (this.log.length > this.retention) {
      const evicted = this.log.shift();
      if (evicted) this.floorSeq = evicted.seq;
    }
    if (deltas.length === 0) return;
    for (const subscription of this.subscriptions.values()) {
      if (subscription.resyncRequired) continue;
      const filtered = this.encodeDeltasForSubscription(deltas, subscription);
      const next = appendConversationSubscriberBuffer(
        subscription.buffer,
        filtered,
        this.subscriberBufferLimits(),
      );
      if (next.kind === "overflow") {
        subscription.buffer = [];
        subscription.bufferBytes = 0;
        subscription.resyncRequired = true;
        continue;
      }
      subscription.buffer = next.deltas;
      subscription.bufferBytes = next.encodedBytes;
    }
  }

  /**
   * Re-materializes the projection inside the existing publisher, keeping connection-owned subscriptions.
   *
   * The gateway used to delete the publisher and create a new instance; the projection recovered, but the old instance
   * lost its subscription registry / ownership / in-flight reservation with it. Re-materialization belongs to
   * a state replacement of the same topic authority; it should only resync existing subscriptions, not change the publisher identity.
   */
  rehydrate(
    events: readonly SessionEvent[],
    options: { onPayloadTooLarge?: (error: ProjectionPayloadTooLargeError) => void } = {},
  ): void {
    // Replay must not first clear the current projection/log/subscription delivery and then replay one by one:
    // any ordinary reducer exception would leave the topic in a half-replayed state. The candidate publisher takes over no subscriptions;
    // only after a complete replay (including logical size validation) succeeds does it adopt the authoritative data plane at once.
    let candidate = new ConversationTopicPublisher(this.sessionId, this.logEpoch, {
      now: this.now,
      retention: this.retention,
      subscriberBufferMaxOps: this.subscriberBufferMaxOps,
      subscriberBufferMaxBytes: this.subscriberBufferMaxBytes,
    });
    const usedBatchHydration = candidate.tryBatchHydration(events);
    if (!usedBatchHydration) {
      // An exceeded conservative upper bound does not mean the authoritative projection necessarily exceeds it; re-run the original per-event atomic
      // admission from an empty candidate, keeping the 16MiB fail-closed and the old semantics of "continue to the end state after rejecting a single oversize".
      candidate = new ConversationTopicPublisher(this.sessionId, this.logEpoch, {
        now: this.now,
        retention: this.retention,
        subscriberBufferMaxOps: this.subscriberBufferMaxOps,
        subscriberBufferMaxBytes: this.subscriberBufferMaxBytes,
      });
      for (const event of events) {
        try {
          candidate.ingest(event);
        } catch (error) {
          if (!(error instanceof ProjectionPayloadTooLargeError)) throw error;
          if (!options.onPayloadTooLarge) throw error;
          options.onPayloadTooLarge(error);
        }
      }
    }

    const previous = this.projection.getSnapshot();
    // Same-process subscription hydration must not wipe the startup window of durable admission; a new publisher still cold-starts empty.
    const pendingCommands = previous.pendingCommands.filter((command) => {
      const snapshot = candidate.getSnapshot();
      return (
        !snapshot.queue.items.some((item) => item.sourceCommandId === command.commandId) &&
        !snapshot.rows.window.some(
          (row) => row.kind === "turnHeader" && row.sourceCommandId === command.commandId,
        )
      );
    });
    if (pendingCommands.length) candidate.setPendingCommands(pendingCommands, previous.seq + 1);
    if (previous.runtimeInitialization) {
      // The first frame is already published outward; final recovery must not roll back seq/revision of the same epoch.
      candidate.projection.setRuntimeInitialization(
        previous.runtimeInitialization,
        previous.seq + 1,
        previous.revision + 1,
      );
    }
    this.projection = candidate.projection;
    const current = this.getSnapshot();
    if (
      previous.runtimeInitialization &&
      previous.rows.window.length === current.rows.window.length &&
      previous.rows.window.every(
        (row, index) =>
          row.rowId === current.rows.window[index]?.rowId &&
          row.kind === current.rows.window[index]?.kind,
      )
    ) {
      // Normal initialization only backfills controls/summaries; it must not use a tail-window snapshot to drop history the user already paged out and its scroll anchors.
      // What truly changes history structure (like a compact fix) still goes through the existing complete snapshot boundary.
      const deltas: ConversationDelta[] = [
        { op: "state.updated", patch: statePatchSchema.parse(current) },
      ];
      current.rows.window.forEach((row, index) => {
        // The **consumer-side** type of rows.window includes unreadable placeholder rows (the per-row degradation of closed rule 13). A sender-side
        // self-produced snapshot can never have one; this only narrows the type back to wire rows; if one really appeared, it must not go on the wire.
        if (!isWireConversationRow(row)) return;
        if (JSON.stringify(row) !== JSON.stringify(previous.rows.window[index]))
          deltas.push({ op: "row.upserted", row });
      });
      this.wireSnapshotBytesUpperBound = this.measureWireSnapshotBytes(this.getWireSnapshot());
      this.appendDeltas(current.seq, deltas);
      return;
    }

    if (usedBatchHydration || previous.runtimeInitialization) {
      // Batch replay defers derived actions to the final materialization; if clients were allowed
      // to continue this log from a mid per-event-old-snapshot base, the old canEdit/canRetry the batch never held could not be
      // point-revoked. rehydrate already requires all existing subscriptions to resync, so a snapshot
      // recovery boundary is established at the current seq; new events after it still resume normally from that watermark, not changing the replayable recovery semantics.
      this.log.splice(0, this.log.length);
      this.floorSeq = candidate.currentSeq;
    } else {
      // strict fallback has no deferred materialization, fully keeping the original retained-log recovery semantics.
      this.log.splice(0, this.log.length, ...candidate.log);
      this.floorSeq = candidate.floorSeq;
    }
    this.wireSnapshotBytesUpperBound = candidate.wireSnapshotBytesUpperBound;
    for (const subscription of this.subscriptions.values()) {
      subscription.buffer = [];
      subscription.bufferBytes = 0;
      subscription.resyncRequired = true;
      subscription.sentSeq = 0;
      // After adopt, frames reserved on the old projection can no longer commit; a failed replay never touched that reservation.
      subscription.inFlight = null;
    }
  }

  /**
   * Cold-recovery fast path: only modifies the not-yet-published candidate. The protocol wire snapshot is fixed to only the last 60 rows,
   * so row updates only accumulate deltas still in the tail, then reserve the full schema bound per row
   * for actions not yet materialized; conservative growth that slid out of the tail is eliminated by exact measurement on hitting the payload limit.
   * Finally only one full-row actions convergence runs; the total cost grows linearly with event/row count.
   */
  private tryBatchHydration(events: readonly SessionEvent[]): boolean {
    const bytes = hydrateConversationCandidate({
      projection: this.projection,
      events,
      initialBytesUpperBound: this.wireSnapshotBytesUpperBound,
      measureWireSnapshot: (snapshot) => this.measureWireSnapshotBytes(snapshot),
    });
    if (bytes === null) return false;
    this.wireSnapshotBytesUpperBound = bytes;
    return true;
  }

  /**
   * Subscription adjudication: base.logEpoch matches and base.seq is within the retention window -> resume,
   * otherwise snapshot. A resubscribe on the same connectionId = replacing the old subscription and clearing its flush buffer.
   */
  subscribe(params: ConversationSubscribeParams): ConversationSubscribeResult {
    const result = this.subscribeReserved(params);
    result.reservation?.commit();
    return result;
  }

  /** Production gateway entry: initial frames must also wait for the whole physical batch to be accepted before commit. */
  subscribeReserved(params: ConversationSubscribeParams): ConversationSubscribeResult {
    const previousId = this.subscriptionIdByConnection.get(params.connectionId);
    const previousSubscription =
      previousId === undefined ? undefined : this.subscriptions.get(previousId);
    if (previousId !== undefined) this.subscriptions.delete(previousId);

    const profile = DELIVERY_PROFILES[params.deliveryProfile ?? "replayable"];
    const subscription: Subscription = {
      subscriptionId: `sub-${this.logEpoch}-${this.nextSubscriptionSerial++}`,
      connectionId: params.connectionId,
      profile,
      workflowRunDeltas: params.workflowRunDeltas === true,
      pluginDiscoveryUi: params.pluginDiscoveryUi === true,
      buffer: [],
      bufferBytes: 0,
      resyncRequired: false,
      sentSeq: 0,
      inFlight: null,
      nextLogicalFrameOrdinal: 1,
    };
    this.subscriptions.set(subscription.subscriptionId, subscription);
    this.subscriptionIdByConnection.set(params.connectionId, subscription.subscriptionId);
    const rollback = (): boolean => {
      // After the initial reservation commit the replacement is already admitted; a late rollback is forbidden.
      if (
        subscription.inFlight === null ||
        this.subscriptions.get(subscription.subscriptionId) !== subscription ||
        this.subscriptionIdByConnection.get(params.connectionId) !== subscription.subscriptionId
      ) {
        return false;
      }
      this.subscriptions.delete(subscription.subscriptionId);
      if (previousId !== undefined && previousSubscription) {
        this.subscriptions.set(previousId, previousSubscription);
        this.subscriptionIdByConnection.set(params.connectionId, previousId);
      } else {
        this.subscriptionIdByConnection.delete(params.connectionId);
      }
      return true;
    };

    // The same seq may correspond to different card projections. When the base origin of a capability change or suspended card is unknown, correct with a snapshot.
    const sameProjection = previousSubscription
      ? previousSubscription.pluginDiscoveryUi === subscription.pluginDiscoveryUi
      : !this.getSnapshot().pendingInteractions.some((item) => item.kind === "pluginInstall");
    const base = sameProjection ? params.base : undefined;
    const resumable =
      base !== undefined &&
      base.logEpoch === this.logEpoch &&
      base.seq >= this.floorSeq &&
      base.seq <= this.currentSeq;

    if (!resumable) {
      const reservation = this.reserveFrame(
        subscription,
        {
          ...this.frameShell(subscription),
          fromSeq: 0,
          toSeq: this.currentSeq,
          payload: {
            kind: "snapshot",
            snapshot: this.getWireSnapshotForSubscription(subscription),
          },
        },
        false,
        "initial",
      );
      return this.subscribeResult(this.ackFor(subscription, "snapshot"), reservation, rollback);
    }

    // resume: replays (base.seq, current] within the retention window, through the same filter->encode->coalesce pipeline as the online continuation.
    const replay = coalesceConversationDeltas(
      this.encodeDeltasForSubscription(
        this.log.flatMap((entry) => (entry.seq > base.seq ? entry.deltas : [])),
        subscription,
      ),
    );
    if (base.seq === this.currentSeq) {
      subscription.sentSeq = base.seq;
      return this.subscribeResult(this.ackFor(subscription, "resume"), null, () => false);
    }
    subscription.sentSeq = base.seq;
    const reservation = this.reserveFrame(
      subscription,
      {
        ...this.frameShell(subscription),
        fromSeq: base.seq,
        toSeq: this.currentSeq,
        payload: { kind: "deltas", deltas: replay },
      },
      false,
      "initial",
    );
    return this.subscribeResult(this.ackFor(subscription, "resume"), reservation, rollback);
  }

  unsubscribe(subscriptionId: string, connectionId?: string): void {
    const subscription = this.subscriptions.get(subscriptionId);
    if (!subscription) return;
    if (connectionId !== undefined && subscription.connectionId !== connectionId) {
      return;
    }
    this.subscriptions.delete(subscriptionId);
    if (this.subscriptionIdByConnection.get(subscription.connectionId) === subscriptionId) {
      this.subscriptionIdByConnection.delete(subscription.connectionId);
    }
  }

  hasSubscription(subscriptionId: string, connectionId?: string): boolean {
    const subscription = this.subscriptions.get(subscriptionId);
    return Boolean(
      subscription && (connectionId === undefined || subscription.connectionId === connectionId),
    );
  }

  /** Resident reclaim decision: the session cannot be deactivated while any subscriber remains. */
  hasSubscribers(): boolean {
    return this.subscriptions.size > 0;
  }

  connectionIdForSubscription(subscriptionId: string): string | null {
    return this.subscriptions.get(subscriptionId)?.connectionId ?? null;
  }

  /**
   * Drains one subscriber flush buffer into one frame (host-driven by flushWindowMs).
   * Returns null with nothing new; the frame range (sentSeq, currentSeq] covers seqs filtered out midway,
   * so the client continuity check `frame.fromSeq === store.seq` is unaffected by profile filtering.
   */
  reserveFlush(subscriptionId: string): TopicFrameReservation<ConversationTopicFrame> | null {
    const subscription = this.subscriptions.get(subscriptionId);
    if (!subscription) return null;
    if (subscription.inFlight) return subscription.inFlight;
    if (subscription.resyncRequired) {
      subscription.buffer = [];
      subscription.bufferBytes = 0;
      return this.reserveFrame(
        subscription,
        {
          ...this.frameShell(subscription),
          fromSeq: 0,
          toSeq: this.currentSeq,
          payload: {
            kind: "snapshot",
            snapshot: this.getWireSnapshotForSubscription(subscription),
          },
        },
        true,
        "online",
      );
    }
    if (subscription.buffer.length === 0 && subscription.sentSeq === this.currentSeq) {
      return null;
    }
    const deltas = subscription.buffer;
    const frame: ConversationTopicFrame = {
      ...this.frameShell(subscription),
      fromSeq: subscription.sentSeq,
      toSeq: this.currentSeq,
      payload: { kind: "deltas", deltas },
    };
    subscription.buffer = [];
    subscription.bufferBytes = 0;
    return this.reserveFrame(subscription, frame, false, "online");
  }

  /** Old unit-test convenience surface; the production gateway must reserve and commit only after emit-all succeeds. */
  flush(subscriptionId: string): ConversationTopicFrame | null {
    const reservation = this.reserveFlush(subscriptionId);
    if (!reservation || !reservation.commit()) return null;
    return reservation.frame;
  }

  /**
   * Active-subscription same-sub recovery: the client base is the only recovery start; sentSeq cannot be used
   * to guess how far the client has applied. A new recovery admission voids the old reservation; a late commit
   * returns false because the inFlight identity no longer matches.
   */
  resyncReserved(
    subscriptionId: string,
    request: ConversationResyncRequest,
  ): ConversationSubscribeResult | null {
    const subscription = this.subscriptions.get(subscriptionId);
    if (!subscription) return null;

    const previous = {
      buffer: subscription.buffer,
      bufferBytes: subscription.bufferBytes,
      resyncRequired: subscription.resyncRequired,
      sentSeq: subscription.sentSeq,
      inFlight: subscription.inFlight,
    };

    // Old resync would commit the current reservation first, then send a snapshot based on the server sentSeq,
    // which would misrecord frames the client never received as delivered. same-sub recovery must supersede directly.
    subscription.inFlight = null;
    subscription.buffer = [];
    subscription.bufferBytes = 0;
    subscription.resyncRequired = false;

    const base = request.base;
    const resumable =
      !request.forceSnapshot &&
      base !== null &&
      base.logEpoch === this.logEpoch &&
      base.seq >= this.floorSeq &&
      base.seq <= this.currentSeq;

    if (!resumable) {
      subscription.sentSeq = 0;
      const reservation = this.reserveFrame(
        subscription,
        {
          ...this.frameShell(subscription),
          fromSeq: 0,
          toSeq: this.currentSeq,
          payload: {
            kind: "snapshot",
            snapshot: this.getWireSnapshotForSubscription(subscription),
          },
        },
        false,
        "recovery",
      );
      return this.subscribeResult(
        this.ackFor(subscription, "snapshot"),
        reservation,
        this.resyncRollback(subscription, reservation, previous),
      );
    }

    subscription.sentSeq = base.seq;
    const replay = coalesceConversationDeltas(
      this.encodeDeltasForSubscription(
        this.log.flatMap((entry) => (entry.seq > base.seq ? entry.deltas : [])),
        subscription,
      ),
    );
    const reservation = this.reserveFrame(
      subscription,
      {
        ...this.frameShell(subscription),
        fromSeq: base.seq,
        toSeq: this.currentSeq,
        payload: { kind: "deltas", deltas: replay },
      },
      false,
      "recovery",
    );
    return this.subscribeResult(
      this.ackFor(subscription, "resume"),
      reservation,
      this.resyncRollback(subscription, reservation, previous),
    );
  }

  private resyncRollback(
    subscription: Subscription,
    reservation: TopicFrameReservation<ConversationTopicFrame>,
    previous: Pick<
      Subscription,
      "buffer" | "bufferBytes" | "resyncRequired" | "sentSeq" | "inFlight"
    >,
  ): () => boolean {
    let rolledBack = false;
    return (): boolean => {
      if (rolledBack) return true;
      if (
        this.subscriptions.get(subscription.subscriptionId) !== subscription ||
        subscription.inFlight !== reservation
      ) {
        return false;
      }
      const recoveryBuffer = subscription.buffer;
      const recoveryResyncRequired = subscription.resyncRequired;
      const merged = appendConversationSubscriberBuffer(
        previous.buffer,
        recoveryBuffer,
        this.subscriberBufferLimits(),
      );
      if (merged.kind === "overflow" || previous.resyncRequired || recoveryResyncRequired) {
        subscription.buffer = [];
        subscription.bufferBytes = 0;
        subscription.resyncRequired = true;
      } else {
        subscription.buffer = merged.deltas;
        subscription.bufferBytes = merged.encodedBytes;
        subscription.resyncRequired = false;
      }
      subscription.sentSeq = previous.sentSeq;
      subscription.inFlight = previous.inFlight;
      rolledBack = true;
      return true;
    };
  }

  private subscriberBufferLimits(): ConversationSubscriberBufferLimits {
    return {
      maxOps: this.subscriberBufferMaxOps,
      maxBytes: this.subscriberBufferMaxBytes,
      snapshotBytesUpperBound: this.wireSnapshotBytesUpperBound,
    };
  }

  /** Overflow degradation (05 section two-tier backpressure): clears the buffer, replies with a snapshot frame to re-align. */
  resync(subscriptionId: string): ConversationTopicFrame | null {
    const reservation = this.resyncReserved(subscriptionId, {
      base: null,
      forceSnapshot: true,
    })?.reservation;
    if (!reservation || !reservation.commit()) return null;
    return reservation.frame;
  }

  private reserveFrame(
    subscription: Subscription,
    frame: ConversationTopicFrame,
    snapshotRecovery: boolean,
    deliveryKind: TopicFrameDeliveryKind,
  ): TopicFrameReservation<ConversationTopicFrame> {
    let committed = false;
    const reservation: TopicFrameReservation<ConversationTopicFrame> = {
      deliveryKind,
      logicalFrameId: `${subscription.subscriptionId}-lf-${this.nextLogicalFrameSerial++}`,
      logicalFrameOrdinal: subscription.nextLogicalFrameOrdinal++,
      frame,
      commit: () => {
        if (committed) return true;
        if (
          this.subscriptions.get(subscription.subscriptionId) !== subscription ||
          subscription.inFlight !== reservation
        ) {
          return false;
        }
        subscription.sentSeq = frame.toSeq;
        subscription.inFlight = null;
        if (snapshotRecovery) {
          // While a snapshot is in flight, resyncRequired stops accepting deltas.
          // If the authoritative watermark advances again, the next reservation must send the latest snapshot.
          subscription.resyncRequired = this.currentSeq > frame.toSeq;
        }
        committed = true;
        return true;
      },
    };
    subscription.inFlight = reservation;
    return reservation;
  }

  private subscribeResult(
    ack: SubscribeAck,
    reservation: TopicFrameReservation<ConversationTopicFrame> | null,
    rollback: () => boolean,
  ): ConversationSubscribeResult {
    return {
      ack,
      reservation,
      rollback,
      // Compatibility with old publisher unit tests: reading frame means the local transport already accepted.
      // The production gateway only reads reservations and never triggers this getter.
      get frame() {
        reservation?.commit();
        return reservation?.frame ?? null;
      },
    };
  }

  private ackFor(subscription: Subscription, mode: SubscribeAck["mode"]): SubscribeAck {
    return {
      subscriptionId: subscription.subscriptionId,
      mode,
      logEpoch: this.logEpoch,
    };
  }

  private frameShell(
    subscription: Subscription,
  ): Pick<ConversationTopicFrame, "topic" | "subscriptionId" | "sentAt"> {
    return {
      topic: this.topic,
      subscriptionId: subscription.subscriptionId,
      sentAt: this.now(),
    };
  }
}
