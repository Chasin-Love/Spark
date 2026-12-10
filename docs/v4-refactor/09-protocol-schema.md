# Protocol Schema: V4 Conversation Core Loop

This document is the structural quick reference for [10-protocol-spec.md](./10-protocol-spec.md), defining the common shapes of V4 wire v3, conversation topic, input intent, dedupe and fork. Field semantics, limits and guards are governed by 10; subscription recovery and backpressure are in [04](./04-sync-and-recovery.md) and [05](./05-transport-and-backpressure.md) respectively.

## 0. Design Position

1. The UI only applies the CLI-authoritative projection, never inferring queue/fork state from phase, array position or raw messages.
2. Small objects are replaced whole; rows allow only the five closed delta kinds; snapshots are always atomically replaced.
3. All committed inputs share one CLI `CommandInbox` FIFO; the UI only keeps drafts and optimistic overlays.
4. transport/profile can only change intermediate frames, never command, queue, row or final-state semantics.

## 1. Wire v3 Handshake and Trusted Connections

```ts
interface HelloMessage {
  kind: "hello";
  protocolVersion: 3; // wire version; the projection snapshot schema is still versioned independently
  connectionId: string;
  clientMode: "desktop-continuous" | "web-remote-replayable";
  deliveryProfile: "continuous" | "replayable";
  serverTime: number;
  capabilities: HostCapabilities;
  auth: { userId?: string };
}

interface ClientHello {
  kind: "clientHello";
  protocolVersion: 3;
  clientId: string;
  clientKind?: "desktop" | "web" | "mobileRemote" | "mobileApp"; // telemetry/display only
  appVersion: string;
}
```

`connectionId/clientMode/deliveryProfile` are assigned by the host per attachment type and cannot be overridden by the client: desktop (including SSH/WSL/Docker) = `continuous`, phone remote/WebSocket = `replayable`.

```ts
interface SubscribeParams {
  topic: string;
  base?: { logEpoch: string; seq: number };
  visibility?: "foreground" | "background";
  // clientMode / deliveryProfile / connectionId are forbidden: the connection facade injects them automatically.
}

interface SubscribeAck {
  subscriptionId: string;
  mode: "snapshot" | "resume";
  logEpoch: string;
}

interface ConversationResyncParams {
  subscriptionId: string;
  base: { logEpoch: string; seq: number } | null;
  forceSnapshot?: boolean;
}
```

Method names: `v4/conversation/subscribe`, `v4/conversation/unsubscribe`, `v4/conversation/resync`. A port closing is equivalent to unsubscribe for every subscription of that `connectionId`.

The subscribe response returns only `SubscribeAck`. After the ACK is written, initial snapshot/resume and online frames uniformly use the owning attachment's `TopicWireFrame` notification; embedding a logical snapshot or `frames[]` in the response is forbidden.

## 2. Logical TopicFrame and Physical TopicWireFrame

```ts
interface TopicFrame<S, D> {
  topic: string;
  subscriptionId: string;
  fromSeq: number;
  toSeq: number;
  sentAt: number;
  payload:
    | { kind: "snapshot"; snapshot: S }
    | { kind: "deltas"; deltas: D[] };
}

type TopicWireFrame<S, D> =
  | {
      wireVersion: 3;
      kind: "complete";
      logicalFrameId: string;
      frame: TopicFrame<S, D>;
    }
  | {
      wireVersion: 3;
      kind: "fragment";
      logicalFrameId: string;
      subscriptionId: string;
      fragmentIndex: number;
      fragmentCount: number;
      logicalBytes: number;
      checksum: { algorithm: "crc32"; value: string };
      dataBase64: string;
    };
```

- Every physical JSON/RPC frame including its envelope is strictly `<=1 MiB`.
- After profile filter + coalesce, the subscriber buffer must be simultaneously `<=500 ops` and `<=max(1 MiB, snapshot upper bound)` (see 05 section 3); on overflow it clears and switches to resync, sending only the latest snapshot next time.
- A snapshot/resume logical frame may be sharded, assembly `<=16 MiB`; it is applied atomically after integrity verification; missing shards, conflicts or overflow trigger resync.
- `toSeq <= localSeq` is silently dropped; a gap triggers single-flight resync; a gap after resume forces a snapshot.

## 3. ConversationSnapshot and Authoritative Actions

```ts
interface ConversationSnapshot {
  protocolVersion: 1; // projection schema version, separate from wire v3
  sessionId: string;
  logEpoch: string;
  seq: number;
  revision: number;
  control: SessionControl;
  availability: SessionActionAvailability;
  inputRouting: InputRouting;
  config: SessionConfigState;
  usage: SessionUsageState;
  queue: QueueState;
  pendingInteractions: PendingInteraction[];
  pendingCommands: CommandStateSummary[];
  backgroundWorks: BackgroundWorkSummary[];
  goal: GoalState | null;
  plan: PlanState | null;
  rows: RowsWindow;
}

type ActionAvailability =
  | { allowed: true }
  | { allowed: false; reasonCode: string };

interface SessionActionAvailability {
  fork: ActionAvailability; // session/global operation lock; target eligibility still reads row.actions.canFork
  compact: ActionAvailability;
  switchModelConfig: ActionAvailability;
  setFollowupMode: ActionAvailability;
  queueEdit: ActionAvailability;
  sendQueuedNow: ActionAvailability;
  resumeGoal: ActionAvailability;
}

interface RowActions {
  canFork?: true;
  canEdit?: true;
  canRetry?: true;
}
```

The conditions under which the UI shows fork come from `availability.fork` and the target row's `actions.canFork`; inferring from `control.phase`, whether the assistant is at the array tail, or raw message type is forbidden.

## 4. ConversationInputIntent: Full-Field Conservation of Input

```ts
interface ConversationInputIntent {
  sourceCommandId: string;      // the original submission commandId, carried through all subsequent facts
  queueItemId: string;          // assigned at admission, unchanged across edit/reorder/reserve/drain
  clientId: string;
  kind: "sendText" | "sendGoalCommand";
  text: string;                 // the original text; no parsed-summary substitute is stored
  attachments: AttachmentRef[]; // [] when there are no attachments, avoiding field loss to undefined along the way
  delivery: {
    requested: "auto" | "startNow" | "queue" | "guide";
    admitted: "startNow" | "queue" | "guide";
    fallbackReasonCode?: string;
  };
  order: {
    admissionSeq: number;       // the CLI serial admission order
    queuePosition?: number;
  };
  steer: {
    state: "notRequested" | "submitting" | "steering" | "guided" | "fellBack";
    reasonCode?: string;
  };
  dispatch: {
    state: "admitted" | "queued" | "reserved" | "promoting" | "drained";
    reservationId?: string;
  };
  admittedAt: number;
}

type QueueItem = ConversationInputIntent & {
  dispatch: ConversationInputIntent["dispatch"] & {
    state: "queued" | "reserved" | "promoting";
  };
};

interface QueueState {
  items: QueueItem[]; // order = the authoritative FIFO order after CLI admission/reorder
  autoDrain: boolean;
}
```

The same intent runs through:

```text
CommandInbox admission
  -> QueueItem(sourceCommandId=S, queueItemId=Q)
  -> drain/guided event(sourceCommandId=S, queueItemId=Q)
  -> UserInputRow(sourceCommandId=S, attachments, guided, clientId)
  -> transcript message anchor(sourceCommandId=S)
```

When guide does not apply, attachments are present, or compact/verifier is busy, the complete intent must be kept and fall back to the ordinary queue. empty/oversize/runtime reject must return `rejected/failed`; the UI must not be cleared first and the payload then lost.

`editQueueItem` updates in place, preserving `queueItemId/sourceCommandId/clientId/order/attachments`; only explicitly submitted new fields change. `sendQueuedNow` is:

```text
reserve(Q) -> stop barrier -> start/promote(Q) -> remove(Q)
   │                              │
   └─ timeout/failure -> release ─┘ (original item, original position, original fields kept)
```

Repeated clicks on the same Q or multi-end competition can have only one reservation owner.

## 5. Rows, Markers and Persistence Anchors

```ts
interface UserInputRow extends RowBase {
  kind: "userInput";
  text: string;
  origin: "realUser" | "backgroundResult" | "goalContinuation" | "mailbox" | "synthetic";
  sourceCommandId?: string; // required for realUser/guided
  queueItemId?: string;
  clientId?: string;
  guided?: true;
  attachments?: AttachmentRef[];
}

interface TimelineMarkerRow extends RowBase {
  kind: "timelineMarker";
  sourceCommandId?: string; // required for markers produced by user commands
  marker: TimelineMarker;
}

interface MessageAnchorMetadata {
  sourceCommandId?: string;
  productTurnId?: string;
  orderedMessageIds?: string[];
  boundaryMessageId?: string;
}

interface ChildSessionMetadata {
  parentSessionId: string;
  sourceCommandId: string; // a fork duplicate returns the same child
  forkTarget: StableForkTarget;
}
```

QueueItems, drain events, user rows, message anchors, user-produced markers and fork child metadata must preserve the original `sourceCommandId`; promotion/send-now must not swap in a new command id.

## 6. Command ACK, Query and Single-Flight

```ts
interface CommandKey {
  sessionId: string;
  commandId: string;
}

interface CommandsQueryParams {
  commands: CommandKey[]; // 1..64
}

interface CommandsQueryResult {
  results: Array<{
    key: CommandKey;
    result: CommandAck | "unknown";
  }>;
}
```

The query order for each key is fixed:

```text
in-memory LRU
  -> transcript user/message anchor sourceCommandId
  -> timeline marker sourceCommandId
  -> fork child metadata sourceCommandId
  -> discarded input ledger
  -> unknown
```

A discarded hit returns `CommandAck{status:"failed", reasonCode:"fault.command.inputDiscardedOnRestart", result:{type:"inputDisposition",delivery}}`, not `unknown`. For the same key, `command execute` and `commands/query` share the single-flight/mutex entry; a query must not falsely report unknown in the window of "execution started, LRU/transcript not yet written", nor trigger a second side effect.

The UI pending registry TTL is 24h: ordinary text/goal entries keep a resendable payload, sensitive interactions keep only a digest; records are deleted as soon as the QueueItem/guided projection appears. After a CLI restart, discarded `queue/guide` entries are silently settled, `unknown` is kept as a pending clue with no resend prompt, and only a discarded `startNow` that never entered the transcript prompts the user to confirm resending; discarded input is never auto-recovered or auto-replayed.

## 7. Stable Assistant Fork

```ts
interface StableForkTarget {
  productTurnId: string;
  transcriptTurnId: string;
  orderedMessageIds: string[];
  boundaryMessageId: string;
}

type StableForkGoalBoundary =
  | { kind: "none" }
  | {
      kind: "snapshot";
      target: SessionGoal;
      verificationEntryIds: string[];
    };

resolveStableForkTarget(target: { rowId: number; entityId: string }, baseLogEpoch: string):
  | {
      ok: true;
      target: StableForkTarget;
      goalBoundary: StableForkGoalBoundary;
    }
  | { ok: false; reasonCode:
      | "guard.forkAssistantOnly"
      | "guard.forkTargetNotStable"
      | "guard.forkTargetAmbiguous"
      | "guard.compactOperationLock" };
```

The only legal target is the **last completed assistant segment of a `completedSuccess` product turn**. New data follows the persisted turn anchor; old data falls back only when the message/turn boundary is unique.

New data's final assistant anchor must persist the raw message segment, boundary and explicit `goalBoundary` before `TurnComplete` is published. A missing `goalBoundary` only means historical data; new data without a goal must write `{ kind: "none" }`, and must not guess the fork-point state from the parent's current goal. `snapshot.verificationEntryIds` only contains verifier entries already persisted before that transcript boundary.

- While a primary turn, foreground subagent, goal continuation or goal verifier is running, an earlier stable target may be forked.
- compact is still a global operation lock.
- streaming/interrupted/failed partials, intermediate assistant segments, and user/tool/timeline are all rejected.
- A running fork copies only the stable transcript, the fork-point config and the pre-fork-point goal; it does not copy the queue, active/background work or continuation inbox, does not rewind the shared workspace, and the parent keeps running.
- The existing workspace checkpoint behavior for completed/idle is not widened in this round.
- A retry with the same `sourceCommandId` returns the same child.
- E10/FX08 copy tool blocks, the final assistant after tool results and the file facts already produced in that turn by logical turn boundary; truncating by "the last raw assistant message" is not enough.

## 8. Delta and Final Invariants

```ts
type ConversationDelta =
  | { op: "row.appended"; row: ConversationRow }
  | { op: "row.upserted"; row: ConversationRow }
  | { op: "row.removed"; fromRowId: number }
  | { op: "row.delta"; rowId: number; path: StreamablePath; append: string }
  | { op: "state.updated"; patch: StatePatch };
```

coalesce must not cross `row.removed`; `state.updated` only does key-level whole replacement; the stream path is a closed whitelist. Whenever a structure cannot be safely expressed, the buffer overflows or the seq is discontinuous, send a snapshot resync instead of introducing a compensating reducer in the UI.

Final invariant: every committed input must be in exactly one of `queue / guided row / transcript / explicit rejected|failed|discarded`; at no time may "the UI is cleared but the authoritative layer has no record" happen.
