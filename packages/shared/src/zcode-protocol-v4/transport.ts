import { localTtftFactsSchema } from "../local-ttft/contract.js";
/* eslint-disable max-lines -- the logical/physical/candidate schemas of the three topics must share the same generic transport declaration, to avoid forking across files. */
// Transport shell: connection handshake / subscription / frame envelope.
// The phases are type placeholders (enabled when the second half connects to the channel layer), and the data shapes are already finalized per spec.
import { z } from "zod";
import { APP_USAGE_RANGES, appUsageSnapshotSchema } from "../usage-stats.js";
import { zcodeWorkspaceRefSchema } from "../zcode-protocol-legacy-types.js";
import {
  PROTOCOL_V4_LIMITS,
  V4_WIRE_PROTOCOL_VERSION,
  conversationRowTargetSchema,
  timestampSchema,
  v4ColdResumeWorkspaceSchema,
} from "./core.js";
import { conversationDeltaSchema } from "./delta.js";
import { displayConversationRowSchema, toolCallRowSchema } from "./rows.js";
import { sessionsIndexDeltaSchema, sessionsIndexSnapshotSchema } from "./sessions-index.js";
import { WORKFLOW_RUN_STOP_REASONS } from "./workflow-observation-display.js";
import { conversationSnapshotSchema } from "./snapshot.js";
import { workspaceConfigDeltaSchema, workspaceConfigSnapshotSchema } from "./workspace-config.js";
import { createTopicWireFrameSchema, topicWireFrameCandidateSchema } from "./wire.js";

// -- Connection and handshake --
export const hostCapabilitiesSchema = z.object({
  nativeDialogs: z.boolean(),
  localTerminal: z.boolean(),
  // ws binary (for relay link probing).
  binaryFrames: z.boolean(),
  compression: z.enum(["none", "permessage-deflate"]),
  // Wire-compatible: an old Host missing it is equivalent to false; callers must judge with === true.
  workspaceHookReview: z.boolean().optional(),
  independentPlanState: z.boolean().optional(),
  genUiContext: z.boolean().optional(),
  /**
   * This Host sends `workflowRun.*` key-level increments (the two ops of delta.ts), so the actors /
   * nodes of `workflowRuns` can reach 1024 instead of the old bound of 256. A consumer without this bit still receives the whole-key
   * `state.updated`, and it first goes through `clampWorkflowRunsForLegacy` to be trimmed to the old bound.
   */
  workflowRunDeltas: z.boolean().optional(),
  pluginDiscovery: z.boolean().optional(),
  historyFirst: z.boolean().optional(),
  /**
   * This Host enables and forwards `v4/conversation/inputPrediction`. An old Host missing it is equivalent to false,
   * and the phone must judge with === true, otherwise it does not send prediction requests.
   */
  inputPrediction: z.boolean().optional(),
  /** This Host supports the `residency: "resident-only"` of rowsRange; missing is equivalent to false, and the phone must not preload. */
  residentRowsRange: z.boolean().optional(),
});
export type HostCapabilities = z.infer<typeof hostCapabilitiesSchema>;

export const helloMessageSchema = z
  .object({
    kind: z.literal("hello"),
    protocolVersion: z.literal(V4_WIRE_PROTOCOL_VERSION),
    connectionId: z.string(),
    clientMode: z.enum(["desktop-continuous", "web-remote-replayable"]),
    deliveryProfile: z.enum(["continuous", "replayable"]),
    // First clock calibration.
    serverTime: timestampSchema,
    capabilities: hostCapabilitiesSchema,
    // Only the slot is left here.
    auth: z.object({ userId: z.string().optional() }),
  })
  .strict()
  .superRefine((hello, context) => {
    const expectedProfile = hello.clientMode === "desktop-continuous" ? "continuous" : "replayable";
    if (hello.deliveryProfile !== expectedProfile) {
      context.addIssue({
        code: "custom",
        message: "trusted clientMode and deliveryProfile must match",
        path: ["deliveryProfile"],
      });
    }
  });
export type HelloMessage = z.infer<typeof helloMessageSchema>;

// clientMode is registered once at connection level, and does not go into the command envelope.
export const clientHelloSchema = z
  .object({
    kind: z.literal("clientHello"),
    protocolVersion: z.literal(V4_WIRE_PROTOCOL_VERSION),
    clientId: z.string(),
    clientKind: z.enum(["desktop", "web", "mobileRemote", "mobileApp"]).optional(),
    appVersion: z.string(),
    // Missing means an old client, without the Settings-centered review UI.
    capabilities: z
      .object({
        workspaceHookReviewUi: z.boolean().optional(),
        /**
         * This client recognizes `workflowRun.*` increments. Note: the declaration rule is **one-way**: the client may carry this key only when it has seen
         * `workflowRunDeltas === true` in the Host's hello: this capabilities object
         * is `.strict()`, and an old Host seeing an unknown key fails the whole clientHello parse, and the connection cannot be established.
         */
        workflowRunDeltas: z.boolean().optional(),
        pluginDiscoveryUi: z.boolean().optional(),
        historyFirst: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type ClientHello = z.infer<typeof clientHelloSchema>;

export function hostSupportsWorkspaceHookReview(capabilities: HostCapabilities): boolean {
  return capabilities.workspaceHookReview === true;
}

export function clientSupportsWorkspaceHookReview(clientHello: ClientHello): boolean {
  return clientHello.capabilities?.workspaceHookReviewUi === true;
}

export function hostSupportsWorkflowRunDeltas(capabilities: HostCapabilities): boolean {
  return capabilities.workflowRunDeltas === true;
}

export function clientSupportsWorkflowRunDeltas(clientHello: ClientHello): boolean {
  return clientHello.capabilities?.workflowRunDeltas === true;
}

// -- Sec. 3.1 Subscription --
export const subscribeParamsSchema = z
  .object({
    // "conversation/<sessionId>" | "sessions-index/<workspaceId>" | ...
    topic: z.string(),
    // Water mark invariant: allowed to carry only when the client truly holds a state consistent as of that moment.
    base: z.object({ logEpoch: z.string(), seq: z.number() }).optional(),
    // A manual retry consumes only the current failed attempt; an ordinary reconnect does not rerun the hook.
    retryInitialization: z.string().min(1).optional(),
    // QoS hint, affects only scheduling, not semantics.
    visibility: z.enum(["foreground", "background"]).optional(),
  })
  .strict();
export type SubscribeParams = z.infer<typeof subscribeParamsSchema>;

export const subscribeAckSchema = z.object({
  subscriptionId: z.string(),
  // resume = base is valid, resume the increments from base.seq; otherwise snapshot.
  mode: z.enum(["snapshot", "resume"]),
  logEpoch: z.string(),
});
export type SubscribeAck = z.infer<typeof subscribeAckSchema>;

const openTimingMsSchema = z.number().int().nonnegative().optional();
const openTimingCountSchema = z.number().int().nonnegative().optional();

/**
 * Low-frequency diagnostic timing of the first open of a Desktop session; hung only on the conversation subscribe ACK,
 * and does not enter snapshot, delta, sessions-index or workspace-config.
 */
export const conversationOpenTimingSchema = z
  .object({
    version: z.literal(1),
    hostPrepareMs: openTimingMsSchema,
    providerRegistrySyncMs: openTimingMsSchema,
    taskMetaReadMs: openTimingMsSchema,
    cliRequestMs: openTimingMsSchema,
    cliBootstrapMs: openTimingMsSchema,
    cliSessionRestoreMs: openTimingMsSchema,
    historyReadyMs: openTimingMsSchema,
    initialFrameEncodeMs: openTimingMsSchema,
    cliProcessState: z.enum(["spawned", "reused"]).optional(),
    sessionRuntimeState: z.enum(["cold", "warm"]).optional(),
    snapshotRowCount: openTimingCountSchema,
  })
  .strict();
export type ConversationOpenTiming = z.infer<typeof conversationOpenTimingSchema>;

const conversationSubscribeAckSchema = subscribeAckSchema.extend({
  openTiming: conversationOpenTimingSchema.optional(),
});
export type ConversationSubscribeAck = z.infer<typeof conversationSubscribeAckSchema>;

// -- Frame envelope (generic frames use a factory to construct the schema of a concrete topic) --
export function createTopicFrameSchema<S extends z.ZodTypeAny, D extends z.ZodTypeAny>(
  snapshotSchema: S,
  deltaSchema: D,
) {
  return z.object({
    topic: z.string(),
    // Generation identifier, preventing interleaving of old streams.
    subscriptionId: z.string(),
    // Interval accounting (fromSeq, toSeq]; the fromSeq of a snapshot frame is fixed at 0.
    fromSeq: z.number(),
    toSeq: z.number(),
    // CLI clock, for clockOffset estimation.
    sentAt: timestampSchema,
    payload: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("snapshot"), snapshot: snapshotSchema }),
      z.object({ kind: z.literal("deltas"), deltas: z.array(deltaSchema) }),
    ]),
  });
}

export interface TopicFrame<S, D> {
  topic: string;
  subscriptionId: string;
  fromSeq: number;
  toSeq: number;
  sentAt: Timestamp;
  payload: { kind: "snapshot"; snapshot: S } | { kind: "deltas"; deltas: D[] };
}
type Timestamp = z.infer<typeof timestampSchema>;

// The concrete frame schema of the conversation topic (five-piece instantiation).
// Used by the transport shell / golden tests for frame legality validation; reused by the host channel layer.
export const conversationTopicFrameSchema = createTopicFrameSchema(
  conversationSnapshotSchema,
  conversationDeltaSchema,
)
  .extend({
    ttft: localTtftFactsSchema.optional(),
    ttftRelated: z.array(localTtftFactsSchema).max(16).optional(),
  })
  .superRefine((frame, context) => {
    if (!frame.topic.startsWith("conversation/") || frame.topic.length === "conversation/".length) {
      context.addIssue({ code: "custom", message: "invalid conversation topic", path: ["topic"] });
    }
  });
export type ConversationTopicFrame = z.infer<typeof conversationTopicFrameSchema>;
export const conversationTopicWireFrameSchema = createTopicWireFrameSchema(
  conversationTopicFrameSchema,
).superRefine((wire, context) => {
  if (!wire.topic.startsWith("conversation/") || wire.topic.length === "conversation/".length) {
    context.addIssue({ code: "custom", message: "invalid conversation topic", path: ["topic"] });
  }
});
export type ConversationTopicWireFrame = z.infer<typeof conversationTopicWireFrameSchema>;
export const conversationTopicWireCandidateSchema = topicWireFrameCandidateSchema.superRefine(
  (wire, context) => {
    if (!wire.topic.startsWith("conversation/") || wire.topic.length === "conversation/".length) {
      context.addIssue({ code: "custom", message: "invalid conversation topic", path: ["topic"] });
    }
  },
);
export type ConversationTopicWireCandidate = z.infer<typeof conversationTopicWireCandidateSchema>;

// The concrete frame schema of the sessions-index topic (five-piece instantiation; the live data source of the sidebar list).
export const sessionsIndexTopicFrameSchema = createTopicFrameSchema(
  sessionsIndexSnapshotSchema,
  sessionsIndexDeltaSchema,
).superRefine((frame, context) => {
  if (
    !frame.topic.startsWith("sessions-index/") ||
    frame.topic.length === "sessions-index/".length
  ) {
    context.addIssue({ code: "custom", message: "invalid sessions-index topic", path: ["topic"] });
  }
});
export type SessionsIndexTopicFrame = z.infer<typeof sessionsIndexTopicFrameSchema>;
export const sessionsIndexTopicWireFrameSchema = createTopicWireFrameSchema(
  sessionsIndexTopicFrameSchema,
).superRefine((wire, context) => {
  if (!wire.topic.startsWith("sessions-index/") || wire.topic.length === "sessions-index/".length) {
    context.addIssue({ code: "custom", message: "invalid sessions-index topic", path: ["topic"] });
  }
});
export type SessionsIndexTopicWireFrame = z.infer<typeof sessionsIndexTopicWireFrameSchema>;
export const sessionsIndexTopicWireCandidateSchema = topicWireFrameCandidateSchema.superRefine(
  (wire, context) => {
    if (
      !wire.topic.startsWith("sessions-index/") ||
      wire.topic.length === "sessions-index/".length
    ) {
      context.addIssue({
        code: "custom",
        message: "invalid sessions-index topic",
        path: ["topic"],
      });
    }
  },
);
export type SessionsIndexTopicWireCandidate = z.infer<typeof sessionsIndexTopicWireCandidateSchema>;

// The concrete frame schema of the workspace-config topic (additive change; the live data source of the config catalog).
export const workspaceConfigTopicFrameSchema = createTopicFrameSchema(
  workspaceConfigSnapshotSchema,
  workspaceConfigDeltaSchema,
).superRefine((frame, context) => {
  if (
    !frame.topic.startsWith("workspace-config/") ||
    frame.topic.length === "workspace-config/".length
  ) {
    context.addIssue({
      code: "custom",
      message: "invalid workspace-config topic",
      path: ["topic"],
    });
  }
});
export type WorkspaceConfigTopicFrame = z.infer<typeof workspaceConfigTopicFrameSchema>;
export const workspaceConfigTopicWireFrameSchema = createTopicWireFrameSchema(
  workspaceConfigTopicFrameSchema,
).superRefine((wire, context) => {
  if (
    !wire.topic.startsWith("workspace-config/") ||
    wire.topic.length === "workspace-config/".length
  ) {
    context.addIssue({
      code: "custom",
      message: "invalid workspace-config topic",
      path: ["topic"],
    });
  }
});
export type WorkspaceConfigTopicWireFrame = z.infer<typeof workspaceConfigTopicWireFrameSchema>;
export const workspaceConfigTopicWireCandidateSchema = topicWireFrameCandidateSchema.superRefine(
  (wire, context) => {
    if (
      !wire.topic.startsWith("workspace-config/") ||
      wire.topic.length === "workspace-config/".length
    ) {
      context.addIssue({
        code: "custom",
        message: "invalid workspace-config topic",
        path: ["topic"],
      });
    }
  },
);
export type WorkspaceConfigTopicWireCandidate = z.infer<
  typeof workspaceConfigTopicWireCandidateSchema
>;

/** The common logical / physical routing surface of the three production topics. */
export const routedTopicFrameSchema = z.union([
  conversationTopicFrameSchema,
  sessionsIndexTopicFrameSchema,
  workspaceConfigTopicFrameSchema,
]);
export type RoutedTopicFrame = z.infer<typeof routedTopicFrameSchema>;
export const routedTopicWireFrameSchema = z.union([
  conversationTopicWireFrameSchema,
  sessionsIndexTopicWireFrameSchema,
  workspaceConfigTopicWireFrameSchema,
]);
export type RoutedTopicWireFrame = z.infer<typeof routedTopicWireFrameSchema>;
export const routedTopicWireCandidateSchema = z.union([
  conversationTopicWireCandidateSchema,
  sessionsIndexTopicWireCandidateSchema,
  workspaceConfigTopicWireCandidateSchema,
]);
export type RoutedTopicWireCandidate = z.infer<typeof routedTopicWireCandidateSchema>;

// -- v4 RPC entry and exit (host channel layer) --
// The carrier reuses the existing JSON-RPC (stdio NDJSON / socket), with method names prefixed v4/ coexisting with the old protocol;
// after the old session/* methods are deleted, this is the only protocol surface.
export const V4_METHODS = {
  connectionFlow: "v4/connection/flow",
  controllerSubscribe: "v4/controller/subscribe",
  controllerResync: "v4/controller/resync",
  controllerUnsubscribe: "v4/controller/unsubscribe",
  conversationSubscribe: "v4/conversation/subscribe",
  sessionsIndexReconcile: "v4/sessionsIndex/reconcile",
  conversationResync: "v4/conversation/resync",
  conversationUnsubscribe: "v4/conversation/unsubscribe",
  // Row paging query (rows/range): read-only, stateless, safe to resend on timeout.
  conversationRowsRange: "v4/conversation/rowsRange",
  // Phone input prediction (input-prediction.ts): a read-only query; when an old CLI does not recognize it the phone silently has no hint.
  conversationInputPrediction: "v4/conversation/inputPrediction",
  // The terminal ExitPlanMode catalog of the currently effective branch; read-only, stateless, safe to resend on timeout.
  conversationPlans: "v4/conversation/plans",
  conversationFileChanges: "v4/conversation/fileChanges",
  backgroundBashOutput: "v4/conversation/backgroundBashOutput",
  offPeakControl: "v4/conversation/offPeakControl",
  conversationFileRewindPreview: "v4/conversation/fileRewindPreview",
  // Event log paging of a workflow run (the audit surface of the detail page): read-only, stateless, safe to resend on timeout.
  // A new method is naturally skew-safe: an old desktop simply never calls it.
  conversationWorkflowRunEvents: "v4/conversation/workflowRunEvents",
  conversationWorkflowRuns: "v4/conversation/workflowRuns",
  // The user-facing artifacts of a workflow run. Three of the same family:
  // read-only, stateless, safe to resend on timeout; the schema is in workflow-artifacts.ts (which also has the term disambiguation).
  //   Artifacts    the artifact manifest (the durable read for cold recovery and hub detail)
  //   ArtifactData entry paging for preset dashboards (cursor = journal sequence)
  //   ArtifactRead the bytes of content artifacts, one chunk of <= 512 KiB, the shape word for word as attachmentRead
  conversationWorkflowRunArtifacts: "v4/conversation/workflowRunArtifacts",
  conversationWorkflowRunArtifactData: "v4/conversation/workflowRunArtifactData",
  conversationWorkflowRunArtifactRead: "v4/conversation/workflowRunArtifactRead",
  // The workspace transcript of a workflow run. Two of the same family,
  // split as artifacts' 1/3: Workspace is a light row manifest (no body), and NodeResult is the bounded body of one node.
  conversationWorkflowRunWorkspace: "v4/conversation/workflowRunWorkspace",
  conversationWorkflowRunNodeResult: "v4/conversation/workflowRunNodeResult",
  // usage query (same pattern as rows/range: read-only, stateless, safe to resend on timeout).
  // The usage fact source is in the CLI's session store (model_usage/turn_usage aggregation), and the host side has no copy,
  // so it is converged into a v4 query rather than a host direct connection; the old words usage/stats, session/usage are thereby consumed down to zero.
  usageStats: "v4/usage/stats",
  conversationUsage: "v4/conversation/usage",
  // Context composition (context-composition/contract.ts): read-only, existing-only;
  // an old CLI returns method-not-found, and the App treats it as null.
  conversationContextComposition: "v4/conversation/contextComposition",
  // Complete deletion of project data (schema in session-data.ts): measure is read-only; purge is idempotent, and a session that no longer exists succeeds with 0 bytes.
  // A new method is skew-safe: an old CLI returns method-not-found, and the Host accordingly does not show the "delete data" option.
  sessionDataMeasure: "v4/storage/sessionData/measure",
  sessionDataPurge: "v4/storage/sessionData/purge",
  // Spark: undo of a soft delete (clears time_deleted; never recreates data). Idempotent.
  sessionRestore: "v4/storage/sessionData/restore",
  sessionDeletionPreview: "v4/storage/sessionData/deletionPreview",
  // Batch pre-check of archive permanent deletion: the whole batch shares one reference scan, and results are returned item by item in order. An old CLI returns method-not-found,
  // and the Host accordingly falls back to calling deletionPreview item by item.
  sessionDeletionPreviewBatch: "v4/storage/sessionData/deletionPreviewBatch",
  sessionDeletionExecute: "v4/storage/sessionData/deletionExecute",
  // Attachment transactions: full-data RPC is forbidden. The decoded bytes of each chunk are <=512KiB,
  // and both the renderer->host Channel and the host->CLI NDJSON must prove <=1MiB per request.
  attachmentBegin: "v4/attachment/begin",
  attachmentChunk: "v4/attachment/chunk",
  attachmentCommit: "v4/attachment/commit",
  attachmentAbort: "v4/attachment/abort",
  // Preview of sent images: read-only, authorized by session row, and the response is still chunked at 512KiB.
  attachmentRead: "v4/attachment/read",
  // Share reads userInput attachments: allows non-media types such as text/plain, still authorized by row/index and returned in chunks.
  conversationAttachmentRead: "v4/conversation/attachmentRead",
  // Share pre-checks userInput attachment metadata: only row/index authorization and stat, without reading the complete file.
  conversationAttachmentStat: "v4/conversation/attachmentStat",
  // Desktop local sent video: returns only the local playback source authorized by the same row/index.
  attachmentPreviewSource: "v4/attachment/previewSource",
  commandsQuery: "v4/commands/query",
  command: "v4/command",
} as const;
export type V4Method = (typeof V4_METHODS)[keyof typeof V4_METHODS];

/** A bounded output query authorized per task, which accepts no arbitrary path or read budget enlarged by the caller. */
export const v4BackgroundBashOutputParamsSchema = z.strictObject({
  sessionId: z.string().min(1),
  workId: z.string().min(1),
});
export type V4BackgroundBashOutputParams = z.infer<typeof v4BackgroundBashOutputParamsSchema>;

export const v4ConnectionFlowStateSchema = z.enum(["saturated", "drained", "closed"]);
export type V4ConnectionFlowState = z.infer<typeof v4ConnectionFlowStateSchema>;

export const v4ConnectionFlowParamsSchema = z
  .object({
    connectionId: z.string().min(1),
    state: v4ConnectionFlowStateSchema,
  })
  .strict();
export type V4ConnectionFlowParams = z.infer<typeof v4ConnectionFlowParamsSchema>;

export const v4ConnectionFlowResultSchema = z.object({}).strict();

export const V4_NOTIFICATIONS = {
  offPeakLifecycle: "v4/offPeak/lifecycle",
  // Downstream frames (snapshot / deltas), params = ConversationTopicFrame.
  conversationFrame: "v4/conversation/frame",
  // Body-less facts from live ingest only; they do not enter topic snapshot/recovery.
  conversationTelemetryFact: "v4/telemetry/event",
  localTtftFacts: "v4/telemetry/local-ttft",
  // Produced only by the current process's live ToolCallResult; history and replayable links must not fabricate them.
  cuaPermissionObservation: "v4/cua/permission-observation",
  pluginUiToolResult: "v4/plugin-ui/tool-result",
  // Context composition change: carries only { sessionId, revision }, live-only, not in the snapshot.
  conversationContextCompositionChanged: "v4/conversation/contextCompositionChanged",
  // Model request metrics (modelRequestMetricsFactSchema of telemetry.ts): live-only, and an old App that does not recognize it ignores it.
  modelRequestMetrics: "v4/telemetry/model-request-metrics",
  turnAdmissionTelemetry: "v4/telemetry/turn-admission",
} as const;

/** 3.3.6 The SSH historical task ownership proof and the sessions-index cold seed share the same bounded window. */
export const MAX_LEGACY_TASK_IDS_PER_SUBSCRIBE = 200;

// subscribe request = generic SubscribeParams + connectionId (resubscribe replacement is judged by
// (connectionId, topic); in the stdio single-pipe scenario the host assigns one for each downstream client).
export const v4ConversationSubscribeParamsSchema = subscribeParamsSchema.extend({
  additionalDirectories: z.array(z.string().trim().min(1)).max(256).optional(),
  connectionId: z.string(),
  clientMode: z.enum(["desktop-continuous", "web-remote-replayable"]),
  // The workspace of the current trusted attachment; cold resume prefers it to recover identity, and live does not consume it.
  workspace: zcodeWorkspaceRefSchema.optional(),
  /** The allowlist of old task ownership the host reads exactly from the tasks-index of the current remote workspace. */
  legacyTaskIds: z.array(z.string().min(1)).max(MAX_LEGACY_TASK_IDS_PER_SUBSCRIBE).optional(),
  /**
   * Sessions under a local workspace whose cwd differs from the workspace directory (managed worktree tasks, docs/git/worktree.md
   * Sec. 6.6.2). The CLI's local cold listing scans only by directory and cannot see them; the host provides the ids exactly from the tasks-index,
   * and the CLI reads summaries only for those ids, without rewriting any storage field.
   */
  worktreeSessionIds: z.array(z.string().min(1)).max(MAX_LEGACY_TASK_IDS_PER_SUBSCRIBE).optional(),
  // For host->CLI cold resume only; a live conversation does not consume this hint.
  resumeThoughtLevel: z.string().trim().min(1).optional(),
  /**
   * Whether this subscription receives `workflowRun.*` key-level increments. The same family as `clientMode`: injected by the **trusted host** from this connection's
   * clientHello, and the UI-facing subscribe cannot choose it: whether a client can recognize increments is a fact of the connection,
   * not a taste a single subscription can pick. Absent = treated as an old consumer (whole-key patch + old-bound trimming).
   */
  workflowRunDeltas: z.boolean().optional(),
  pluginDiscoveryUi: z.boolean().optional(),
  historyFirst: z.boolean().optional(),
});
export type V4ConversationSubscribeParams = z.infer<typeof v4ConversationSubscribeParamsSchema>;

// The public subscribe response strictly contains only the ACK. The initial snapshot/resume is sent by the server's
// request-scoped post-response outbox as an owned notification after the response line.
export const v4ConversationSubscribeResultSchema = z
  .object({
    ack: conversationSubscribeAckSchema,
  })
  .strict();
export type V4ConversationSubscribeResult = z.infer<typeof v4ConversationSubscribeResultSchema>;

// sessions-index and conversation share the same subscribe RPC; the public response is likewise ACK-only.
export const v4SessionsIndexSubscribeResultSchema = z
  .object({
    ack: subscribeAckSchema,
  })
  .strict();
export type V4SessionsIndexSubscribeResult = z.infer<typeof v4SessionsIndexSubscribeResultSchema>;

// workspace-config also replies only with ACK; the initial frame goes through the same post-response notification timing.
export const v4WorkspaceConfigSubscribeResultSchema = z
  .object({
    ack: subscribeAckSchema,
  })
  .strict();
export type V4WorkspaceConfigSubscribeResult = z.infer<
  typeof v4WorkspaceConfigSubscribeResultSchema
>;

// Same-sub recovery of an active subscription. topic/connection/profile must be looked up from the host-owned registry,
// and the client can only declare the water mark it has acknowledged and whether to force a snapshot.
export const conversationResyncParamsSchema = z
  .object({
    subscriptionId: z.string().trim().min(1).max(1024),
    base: z
      .object({
        logEpoch: z.string().trim().min(1).max(1024),
        seq: z.number().int().nonnegative(),
      })
      .strict()
      .nullable(),
    forceSnapshot: z.boolean().optional(),
  })
  .strict();
export type ConversationResyncParams = z.infer<typeof conversationResyncParamsSchema>;

// CLI-facing shape: topic/connectionId can only be injected from the owned registry by the connection facade.
export const v4ConversationResyncParamsSchema = conversationResyncParamsSchema
  .extend({
    topic: z.string().trim().min(1).max(2048),
    connectionId: z.string().trim().min(1).max(1024),
  })
  .strict();
export type V4ConversationResyncParams = z.infer<typeof v4ConversationResyncParamsSchema>;

export const v4ConversationResyncResultSchema = z
  .object({
    ack: subscribeAckSchema,
  })
  .strict();
export type V4ConversationResyncResult = z.infer<typeof v4ConversationResyncResultSchema>;

export const v4ConversationUnsubscribeParamsSchema = z
  .object({
    topic: z.string().trim().min(1).max(2048),
    subscriptionId: z.string().trim().min(1).max(1024),
    connectionId: z.string().trim().min(1).max(1024),
  })
  .strict();
export type V4ConversationUnsubscribeParams = z.infer<typeof v4ConversationUnsubscribeParamsSchema>;

// -- rows/range (cursor-based row paging, loadOlder) --
// No index semantics: total order = rowId ascending; the client merges keyed by rowId.
export const v4ConversationRowsRangeParamsSchema = z.object({
  workspace: v4ColdResumeWorkspaceSchema,
  sessionId: z.string(),
  /** Host attachment injects this trusted value; renderer callers omit it. */
  clientMode: z.enum(["desktop-continuous", "web-remote-replayable"]).optional(),
  // Take rows with rowId < beforeRowId; default = going forward from the current tail.
  beforeRowId: z.number().optional(),
  limit: z.number().min(1).max(PROTOCOL_V4_LIMITS.rowsRangeMaxLimit),
  /**
   * The phone preloads only hot sessions: if the session is not in memory report proto.sessionNotResident, without cold recovery or rebuilding the projection;
   * the Host likewise reuses only an already running workspace CLI and does not start a process for it. Default = existing behavior (cold recovery on demand).
   */
  residency: z.literal("resident-only").optional(),
});
export type V4ConversationRowsRangeParams = z.infer<typeof v4ConversationRowsRangeParamsSchema>;

export const v4ConversationRowsRangeResultSchema = z.object({
  // rowId ascending. History backfill is at the same tier as the snapshot's window, degrading row by row (closed rule 13):
  // when pulling an old page, meeting a row that cannot be understood must not fail the whole rows/range, which would keep the session from ever scrolling to the top.
  rows: z.array(displayConversationRowSchema),
  // The water mark/epoch at the time the server takes values; shared with read-only queries such as fileChanges, to avoid stitching published data across revisions.
  atSeq: z.number(),
  atRevision: z.number().int().nonnegative(),
  atLogEpoch: z.string(),
  // Whether there are still earlier rows in the beforeRowId direction.
  hasMore: z.boolean(),
});
export type V4ConversationRowsRangeResult = z.infer<typeof v4ConversationRowsRangeResultSchema>;

// ── conversation plans directory ──
// The catalog comes from the CLI's complete effective projection, and cannot be derived from the renderer's bounded tail window.
export const v4ConversationPlansParamsSchema = z
  .object({
    workspace: v4ColdResumeWorkspaceSchema,
    sessionId: z.string().min(1),
  })
  .strict();
export type V4ConversationPlansParams = z.infer<typeof v4ConversationPlansParamsSchema>;

export const v4ConversationPlansResultSchema = z
  .object({
    // The terminal ExitPlanMode of the currently effective branch, rowId descending (newest first).
    plans: z.array(toolCallRowSchema),
    atSeq: z.number().int().nonnegative(),
    atLogEpoch: z.string().min(1),
  })
  .strict();
export type V4ConversationPlansResult = z.infer<typeof v4ConversationPlansResultSchema>;

const readonlyDiffHunkSchema = z
  .object({
    oldStart: z.number(),
    oldLines: z.number(),
    newStart: z.number(),
    newLines: z.number(),
    lines: z.array(z.string()),
  })
  .strict();

export const v4ConversationFileChangesParamsSchema = z
  .object({
    workspace: v4ColdResumeWorkspaceSchema,
    sessionId: z.string().min(1),
    target: conversationRowTargetSchema,
    baseRevision: z.number().int().nonnegative(),
    baseLogEpoch: z.string().trim().min(1),
  })
  .strict();
export type V4ConversationFileChangesParams = z.infer<typeof v4ConversationFileChangesParamsSchema>;

export const v4ConversationFileChangesResultSchema = z
  .object({
    files: z.number().int().nonnegative(),
    additions: z.number().int().nonnegative(),
    deletions: z.number().int().nonnegative(),
    state: z.enum(["active", "reverted"]).optional(),
    items: z.array(
      z
        .object({
          path: z.string().min(1),
          additions: z.number().int().nonnegative(),
          deletions: z.number().int().nonnegative(),
          writeCount: z.number().int().nonnegative(),
          toolNames: z.array(z.string()),
          patches: z.array(readonlyDiffHunkSchema),
        })
        .strict(),
    ),
  })
  .strict();
export type V4ConversationFileChangesResult = z.infer<typeof v4ConversationFileChangesResultSchema>;

// -- workflow run event log --
// The same family as rows/range and plans in shape: read-only, stateless, safe to resend on timeout. cursor = journal sequence
// (monotonically allocated by `appendEvent`), refetched when workflowRuns[].lastEventSequence rises.
// Deliberately **not** a v4 command: the ACK result of a command is that closed "change result" discriminated union, commandResultSchema,
// and stuffing a page of read-only events into it would put a read into the vocabulary of writes, and also carry the baseRevision/idempotence machinery for nothing.

/**
 * The two bounds of one page of the event log, by which the gateway takes data (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md
 * "Reading the journal"). Bytes are counted in serialized bytes in storage, at a quarter of the protocol single-frame limit: the entry count alone
 * cannot hold bytes, and 500 events carrying large report items are enough to reach the single-frame limit.
 */
export const WORKFLOW_RUN_EVENTS_PAGE_LIMITS = {
  maxEvents: 500,
  maxBytes: PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes / 4,
} as const;

export const v4ConversationWorkflowRunEventsParamsSchema = z
  .object({
    workspace: v4ColdResumeWorkspaceSchema,
    sessionId: z.string().min(1),
    runId: z.string().min(1),
    /** Only take events whose sequence is strictly greater than this value; when omitted, start from the beginning. */
    afterSequence: z.number().int().nonnegative().optional(),
    limit: z.number().int().positive().max(WORKFLOW_RUN_EVENTS_PAGE_LIMITS.maxEvents).optional(),
  })
  .strict();
export type V4ConversationWorkflowRunEventsParams = z.infer<
  typeof v4ConversationWorkflowRunEventsParamsSchema
>;

export const v4ConversationWorkflowRunEventsResultSchema = z
  .object({
    events: z.array(
      z
        .object({
          sequence: z.number().int().nonnegative(),
          type: z.string().min(1).max(64),
          // The payload has already been bounded on the CLI side through boundDynamicWorkflowRunEventPayload (the same serialization
          // also feeds the workflowRuns projection). The engine's event shape is not restated here: the read end interprets by kind.
          payload: z.record(z.string(), z.unknown()),
          truncated: z.boolean().optional(),
        })
        .strict(),
    ),
    /** Events remain after this page (a page may close early on the entry-count or byte upper bound). */
    hasMore: z.boolean(),
  })
  .strict();
// **Deliberately carries no `atSeq` / `atLogEpoch`**, though rows/range and plans of the same family both carry them.
//
// In that family those two fields are a **stale-read guard**: they read the conversation projection, and the projection's
// `rowId` is meaningful only within one log epoch (a rebuild / fork / rewind renumbers), so the read end's contract is
// "atLogEpoch != the store's current epoch -> discard the whole result".
//
// This query reads the **journal** (`dwf_event`), which has nothing to do with the conversation log, and whose cursor never goes stale:
// the JournalStorePort contract of the journal requires sequence to be append-only,
// continuing across resume from the existing maximum, neither reset nor reused, and the numbering of existing entries unchanged. That is to say a
// `(runId, sequence)` cursor is always valid: there is no "staleness" to guard against.
//
// More importantly: carrying `atLogEpoch` is not a harmless symmetry. Under the read-end contract of the same family, a session rewind
// entirely unrelated to the run (an epoch change) would make the detail page throw away a **legal** journal page whole. Better one field fewer
// than carrying a field whose correct semantics cannot be defined here.
export type V4ConversationWorkflowRunEventsResult = z.infer<
  typeof v4ConversationWorkflowRunEventsResultSchema
>;

// -- dwf run enumeration --
// A journal-backed post-restart discovery surface: the `workflowRuns` projection is memory-only (cold-merge classification),
// and is empty after a restart: the tool card join and the availability of the Resume button can only be restored from dwf_run rows. Of the same family as
// workflowRunEvents (read-only, stateless, safe to resend on timeout), and likewise deliberately not a v4 command,
// and likewise carries no atSeq/atLogEpoch (reads the journal, unrelated to the conversation log, see the argument of the previous query).
// A new method is naturally skew-safe: an old desktop never calls it.
export const v4ConversationWorkflowRunsParamsSchema = z
  .object({
    workspace: v4ColdResumeWorkspaceSchema,
    sessionId: z.string().min(1),
    /** The upper limit on the number returned; default and clamping are on the CLI side (the enumeration surface is bounded, and never scans the store unboundedly). */
    limit: z.number().int().positive().max(64).optional(),
  })
  .strict();
export type V4ConversationWorkflowRunsParams = z.infer<
  typeof v4ConversationWorkflowRunsParamsSchema
>;

export const v4ConversationWorkflowRunSummarySchema = z
  .object({
    runId: z.string().min(1),
    /** The CreateWorkflow tool call id that launched the run (the association key tool card -> detail page/Resume); absent for old runs. */
    toolCallId: z.string().min(1).optional(),
    /**
     * The display label, derived by the server at read time (`name` -> first line of the script -> runId). optional is skew-safe:
     * an old CLI does not send this key, and the read side falls back to runId: one fewer label is a degradation, not an error.
     * The upper bound is aligned with the 80 characters of the derivation side, with a doubling of headroom (a user-chosen `name` is not bound by the derivation limit).
     */
    label: z.string().min(1).max(160).optional(),
    /** Last update time (epoch ms, the journal's `dwf_run.time_updated`). Absent means no time is displayed. */
    updatedAt: z.number().int().nonnegative().optional(),
    // The same five-value vocabulary as the workflowRuns projection;
    // this query uses an independent schema, and adding a query state does not change the state keys on the projection side.
    status: z.enum(["completed", "errored", "pending", "running", "stopped"]),
    /** Present only when `status === "stopped"`. The word list is shared with the observation surface: it was once copied here separately, so when the engine added
     * `superseded` this strict schema rejected the whole page of the run catalog (on the desktop it showed as
     * "failed to read run summary", with the task list count and the catalog page both blank).*/
    stopReason: z.enum(WORKFLOW_RUN_STOP_REASONS).optional(),
    // lineage: a revised run carries its predecessor,
    // and a superseded run carries its successor (only with `stopReason: "superseded"`). Both optional: an old CLI does not send them.
    resumedFrom: z.string().min(1).optional(),
    supersededBy: z.string().min(1).optional(),
    /** The structured failure code of errored / stopped(provider|interrupted) (`ProviderStop` / `Interrupted` ...). */
    failureCode: z.string().min(1).max(64).optional(),
    failureMessage: z.string().max(2048).optional(),
    /** Whether it can be resumed. The CLI computes it with the same predicate as the resume gate: the UI never derives it itself (two predicates would drift). */
    resumable: z.boolean(),
  })
  .strict();
export type V4ConversationWorkflowRunSummary = z.infer<
  typeof v4ConversationWorkflowRunSummarySchema
>;

export const v4ConversationWorkflowRunsResultSchema = z
  .object({
    /** Most recently updated first (sorted in the storage layer). */
    runs: z.array(v4ConversationWorkflowRunSummarySchema),
  })
  .strict();
export type V4ConversationWorkflowRunsResult = z.infer<
  typeof v4ConversationWorkflowRunsResultSchema
>;

export const v4ConversationFileRewindPreviewParamsSchema = z
  .object({
    workspace: v4ColdResumeWorkspaceSchema,
    sessionId: z.string().min(1),
    target: conversationRowTargetSchema,
    baseRevision: z.number().int().nonnegative(),
    baseLogEpoch: z.string().trim().min(1),
  })
  .strict();
export type V4ConversationFileRewindPreviewParams = z.infer<
  typeof v4ConversationFileRewindPreviewParamsSchema
>;

const v4WorkspaceFileRewindSafeFileSchema = z
  .object({
    action: z.enum(["restore", "delete"]),
    operationCount: z.number().int().nonnegative(),
    path: z.string().min(1),
    toolNames: z.array(z.string()),
  })
  .strict();

const v4WorkspaceFileRewindUnsafeFileSchema = z
  .object({
    currentHash: z.string().optional(),
    expectedHash: z.string().optional(),
    message: z.string().optional(),
    operationCount: z.number().int().nonnegative(),
    path: z.string().min(1),
    reason: z.enum([
      "checkpoint_missing",
      "checkpoint_unreadable",
      "external_modified",
      "file_read_failed",
      "unsupported_checkpoint",
    ]),
    toolNames: z.array(z.string()),
  })
  .strict();

const v4WorkspaceFileRewindIgnoredFileSchema = z
  .object({
    operationCount: z.number().int().nonnegative(),
    path: z.string().min(1),
    reason: z.literal("bash_ignored"),
    toolNames: z.array(z.string()),
  })
  .strict();

export const v4ConversationFileRewindCheckpointSchema = z
  .object({
    checkpointId: z.string().min(1),
    messageId: z.string().min(1),
    toolMessageId: z.string().min(1).optional(),
    toolName: z.string().min(1),
    fileCount: z.number().int().nonnegative(),
  })
  .strict();
export type V4ConversationFileRewindCheckpoint = z.infer<
  typeof v4ConversationFileRewindCheckpointSchema
>;

export const v4ConversationFileRewindPreviewResultSchema = z
  .object({
    canApply: z.boolean(),
    ignoredFiles: z.array(v4WorkspaceFileRewindIgnoredFileSchema),
    safeFiles: z.array(v4WorkspaceFileRewindSafeFileSchema),
    unsafeFiles: z.array(v4WorkspaceFileRewindUnsafeFileSchema),
    // v120: the turn's restorable checkpoints in chronological order, so the dialog can offer per-action restore.
    // Optional only so old CLIs stay compatible; the CLI own snapshot always carries it.
    checkpoints: z.array(v4ConversationFileRewindCheckpointSchema).optional(),
  })
  .strict();
export type V4ConversationFileRewindPreviewResult = z.infer<
  typeof v4ConversationFileRewindPreviewResultSchema
>;

// ── usage query──
// App-level usage aggregation: the range/timeZone arguments have the same shape as the old usage/stats (consumer semantics unchanged),
// and the result = AppUsageSnapshot (the shape is owned by the neutral module usage-stats.ts, not coupled to the old vocabulary file).
export const v4UsageStatsParamsSchema = z
  .object({
    range: z.enum(APP_USAGE_RANGES),
    timeZone: z.string().optional(),
  })
  .strict();
export type V4UsageStatsParams = z.infer<typeof v4UsageStatsParamsSchema>;
export const v4UsageStatsResultSchema = appUsageSnapshotSchema;
export type V4UsageStatsResult = z.infer<typeof v4UsageStatsResultSchema>;

// Session-level token usage (the landing of the old session/usage in the v4 namespace: the session is a first-class protocol concept,
// while task is a UI projection concept and does not enter the protocol vocabulary). The fields have the same shape as the old result, and the old schema dies along with the word.
export const v4ConversationUsageParamsSchema = z
  .object({
    sessionId: z.string().min(1),
  })
  .strict();
export type V4ConversationUsageParams = z.infer<typeof v4ConversationUsageParamsSchema>;
export const v4ConversationUsageResultSchema = z
  .object({
    sessionId: z.string().min(1),
    totalTokens: z.number().int().nonnegative(),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    reasoningTokens: z.number().int().nonnegative(),
    cacheCreationTokens: z.number().int().nonnegative(),
    cacheReadTokens: z.number().int().nonnegative(),
    modelRequestCount: z.number().int().nonnegative(),
    modelErrorCount: z.number().int().nonnegative(),
    inputBaselineBySource: z.record(z.string(), z.number().int().nonnegative()),
  })
  .strict();
export type V4ConversationUsageResult = z.infer<typeof v4ConversationUsageResultSchema>;

// -- Attachment upload transaction --
// The UI's high layer still uses put(input)->ref; this full-data schema only describes renderer-internal calls, and is never used as a
// production RPC method. On the wire only begin/chunk/commit/abort can be used.
export const v4AttachmentPutParamsSchema = z
  .object({
    sessionId: z.string().min(1),
    fileName: z.string().min(1),
    mime: z.string().min(1),
    // base64 (no data: prefix); decoded byte count <= PROTOCOL_V4_LIMITS.attachmentMaxBytes.
    dataBase64: z.string().min(1),
  })
  .strict();
export type V4AttachmentPutParams = z.infer<typeof v4AttachmentPutParamsSchema>;
export const v4AttachmentPutResultSchema = z.object({
  ref: z.string().min(1),
});
export type V4AttachmentPutResult = z.infer<typeof v4AttachmentPutResultSchema>;

const v4AttachmentUploadIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const v4AttachmentChecksumSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/);

export const v4AttachmentBeginParamsSchema = z
  .object({
    workspace: v4ColdResumeWorkspaceSchema,
    connectionId: z.string().min(1),
    uploadId: v4AttachmentUploadIdSchema,
    sessionId: z.string().min(1),
    fileName: z
      .string()
      .min(1)
      .max(255)
      .regex(/^[^\0\r\n]+$/),
    mime: z
      .string()
      .min(3)
      .max(255)
      .regex(/^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*$/),
    totalBytes: z.number().int().min(0).max(PROTOCOL_V4_LIMITS.attachmentMaxBytes),
    totalChunks: z.number().int().min(0).max(PROTOCOL_V4_LIMITS.attachmentUploadMaxChunks),
    checksum: v4AttachmentChecksumSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.totalBytes === 0) !== (value.totalChunks === 0)) {
      context.addIssue({
        code: "custom",
        message: "zero-byte upload must declare zero chunks",
        path: ["totalChunks"],
      });
    }
  });
export type V4AttachmentBeginParams = z.infer<typeof v4AttachmentBeginParamsSchema>;

export const v4AttachmentBeginResultSchema = z.discriminatedUnion("state", [
  z
    .object({
      uploadId: v4AttachmentUploadIdSchema,
      state: z.literal("staging"),
      nextChunkIndex: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      uploadId: v4AttachmentUploadIdSchema,
      state: z.literal("committed"),
      nextChunkIndex: z.number().int().nonnegative(),
      ref: z.string().min(1),
    })
    .strict(),
]);
export type V4AttachmentBeginResult = z.infer<typeof v4AttachmentBeginResultSchema>;

function decodedBase64ByteLength(value: string): number | null {
  if (value.length === 0) return 0;
  if (value.length % 4 !== 0) return null;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const contentLength = value.length - padding;
  for (let index = 0; index < contentLength; index += 1) {
    const code = value.charCodeAt(index);
    const valid =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 43 ||
      code === 47;
    if (!valid) return null;
  }
  for (let index = contentLength; index < value.length; index += 1) {
    if (value.charCodeAt(index) !== 61) return null;
  }
  return (value.length / 4) * 3 - padding;
}

export const v4AttachmentChunkParamsSchema = z
  .object({
    connectionId: z.string().min(1),
    uploadId: v4AttachmentUploadIdSchema,
    sessionId: z.string().min(1),
    chunkIndex: z.number().int().nonnegative(),
    dataBase64: z.string(),
  })
  .strict()
  .superRefine((value, context) => {
    const decodedBytes = decodedBase64ByteLength(value.dataBase64);
    if (decodedBytes === null) {
      context.addIssue({ code: "custom", message: "invalid base64", path: ["dataBase64"] });
      return;
    }
    if (decodedBytes > PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes) {
      context.addIssue({
        code: "too_big",
        maximum: PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes,
        origin: "string",
        inclusive: true,
        message: "attachment chunk exceeds decoded byte limit",
        path: ["dataBase64"],
      });
    }
  });
export type V4AttachmentChunkParams = z.infer<typeof v4AttachmentChunkParamsSchema>;

export const v4AttachmentChunkResultSchema = z
  .object({
    uploadId: v4AttachmentUploadIdSchema,
    nextChunkIndex: z.number().int().nonnegative(),
  })
  .strict();
export type V4AttachmentChunkResult = z.infer<typeof v4AttachmentChunkResultSchema>;

const v4AttachmentTerminalParamsSchema = z
  .object({
    connectionId: z.string().min(1),
    uploadId: v4AttachmentUploadIdSchema,
    sessionId: z.string().min(1),
  })
  .strict();
export const v4AttachmentCommitParamsSchema = v4AttachmentTerminalParamsSchema;
export type V4AttachmentCommitParams = z.infer<typeof v4AttachmentCommitParamsSchema>;
export const v4AttachmentCommitResultSchema = v4AttachmentPutResultSchema.strict();
export type V4AttachmentCommitResult = z.infer<typeof v4AttachmentCommitResultSchema>;
export const v4AttachmentAbortParamsSchema = v4AttachmentTerminalParamsSchema;
export type V4AttachmentAbortParams = z.infer<typeof v4AttachmentAbortParamsSchema>;
export const v4AttachmentAbortResultSchema = z.object({}).strict();

/** Sent image/video/PDF preview query; the ref must be re-authorized by the CLI against the current session projection. */
export const v4AttachmentReadParamsSchema = z
  .object({
    workspace: v4ColdResumeWorkspaceSchema,
    sessionId: z.string().min(1),
    ref: z.string().min(1),
    // The new renderer uses a stable row identity + attachment ordinal to eliminate same-path ambiguity across turns; the two must appear as a pair.
    target: conversationRowTargetSchema.optional(),
    attachmentIndex: z.number().int().nonnegative().optional(),
    offset: z.number().int().nonnegative(),
    limit: z.number().int().positive().max(PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.target === undefined) === (value.attachmentIndex === undefined)) return;
    context.addIssue({
      code: "custom",
      message: "target and attachmentIndex must be provided together",
      path: value.target === undefined ? ["target"] : ["attachmentIndex"],
    });
  });
export type V4AttachmentReadParams = z.infer<typeof v4AttachmentReadParamsSchema>;

/** Desktop local sent video source query; remote and Web must return chunked. PDF always goes chunked. */
export const v4AttachmentPreviewSourceParamsSchema = z
  .object({
    workspace: v4ColdResumeWorkspaceSchema,
    sessionId: z.string().min(1),
    ref: z.string().min(1),
    target: conversationRowTargetSchema.optional(),
    attachmentIndex: z.number().int().nonnegative().optional(),
    clientMode: z.enum(["desktop-continuous", "web-remote-replayable"]),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.target === undefined) === (value.attachmentIndex === undefined)) return;
    context.addIssue({
      code: "custom",
      message: "target and attachmentIndex must be provided together",
      path: value.target === undefined ? ["target"] : ["attachmentIndex"],
    });
  });
export type V4AttachmentPreviewSourceParams = z.infer<typeof v4AttachmentPreviewSourceParamsSchema>;

export const v4AttachmentPreviewSourceResultSchema = z.union([
  z
    .object({
      kind: z.literal("local_path"),
      path: z.string().min(1),
      mediaType: z.string().refine((value) => value.startsWith("video/"), {
        message: "local attachment preview only supports video media types",
      }),
    })
    .strict(),
  z.object({ kind: z.literal("chunked") }).strict(),
]);
export type V4AttachmentPreviewSourceResult = z.infer<typeof v4AttachmentPreviewSourceResultSchema>;

export const v4AttachmentReadResultSchema = z
  .object({
    dataBase64: z.string(),
    mediaType: z
      .string()
      .refine(
        (value) =>
          value.startsWith("image/") ||
          value.startsWith("video/") ||
          value.split(";", 1)[0]?.trim().toLowerCase() === "application/pdf" ||
          value.split(";", 1)[0]?.trim().toLowerCase() === "text/plain",
        "attachment preview only supports image/video/pdf/plain text types",
      ),
    totalBytes: z.number().int().nonnegative().max(PROTOCOL_V4_LIMITS.attachmentPreviewMaxBytes),
    nextOffset: z.number().int().positive().nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      // Root cause: the runtime already supported material text, while the response schema still accepted only media, causing cross-process preview failure.
      (value.mediaType.startsWith("image/") ||
        value.mediaType.split(";", 1)[0]?.trim().toLowerCase() === "text/plain") &&
      value.totalBytes > PROTOCOL_V4_LIMITS.attachmentMaxBytes
    ) {
      context.addIssue({
        code: "too_big",
        maximum: PROTOCOL_V4_LIMITS.attachmentMaxBytes,
        origin: "number",
        inclusive: true,
        message: "image/text preview exceeds total byte limit",
        path: ["totalBytes"],
      });
    }
    const decodedBytes = decodedBase64ByteLength(value.dataBase64);
    if (decodedBytes === null) {
      context.addIssue({ code: "custom", message: "invalid base64", path: ["dataBase64"] });
      return;
    }
    if (decodedBytes > PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes) {
      context.addIssue({
        code: "too_big",
        maximum: PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes,
        origin: "string",
        inclusive: true,
        message: "attachment read chunk exceeds decoded byte limit",
        path: ["dataBase64"],
      });
    }
    if (value.nextOffset !== null && value.nextOffset > value.totalBytes) {
      context.addIssue({
        code: "custom",
        message: "nextOffset exceeds totalBytes",
        path: ["nextOffset"],
      });
    }
  });
export type V4AttachmentReadResult = z.infer<typeof v4AttachmentReadResultSchema>;

/** Share reads user input attachments, allowing any authorized MIME, without changing the semantics of the media preview read. */
export const v4ConversationAttachmentReadParamsSchema = z
  .object({
    workspace: v4ColdResumeWorkspaceSchema,
    sessionId: z.string().min(1),
    ref: z.string().min(1),
    target: conversationRowTargetSchema,
    attachmentIndex: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
    limit: z.number().int().positive().max(PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes),
  })
  .strict();
export type V4ConversationAttachmentReadParams = z.infer<
  typeof v4ConversationAttachmentReadParamsSchema
>;

export const v4ConversationAttachmentReadResultSchema = z
  .object({
    dataBase64: z.string(),
    mediaType: z.string().min(1),
    totalBytes: z.number().int().nonnegative().max(PROTOCOL_V4_LIMITS.attachmentPreviewMaxBytes),
    nextOffset: z.number().int().positive().nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    const decodedBytes = decodedBase64ByteLength(value.dataBase64);
    if (decodedBytes === null) {
      context.addIssue({ code: "custom", message: "invalid base64", path: ["dataBase64"] });
      return;
    }
    if (decodedBytes > PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes) {
      context.addIssue({
        code: "too_big",
        maximum: PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes,
        origin: "string",
        inclusive: true,
        message: "attachment read chunk exceeds decoded byte limit",
        path: ["dataBase64"],
      });
    }
    if (value.nextOffset !== null && value.nextOffset > value.totalBytes) {
      context.addIssue({
        code: "custom",
        message: "nextOffset exceeds totalBytes",
        path: ["nextOffset"],
      });
    }
  });
export type V4ConversationAttachmentReadResult = z.infer<
  typeof v4ConversationAttachmentReadResultSchema
>;

/** The metadata-only attachment check in the Share selection phase. */
export const v4ConversationAttachmentStatParamsSchema = z
  .object({
    workspace: v4ColdResumeWorkspaceSchema,
    sessionId: z.string().min(1),
    ref: z.string().min(1),
    target: conversationRowTargetSchema,
    attachmentIndex: z.number().int().nonnegative(),
  })
  .strict();
export type V4ConversationAttachmentStatParams = z.infer<
  typeof v4ConversationAttachmentStatParamsSchema
>;

export const v4ConversationAttachmentStatResultSchema = z
  .object({
    mediaType: z.string().min(1),
    // stat is a metadata-only probe, and must be able to express a real size above the transport limit, otherwise
    // "known over capacity" cannot be presented as a blocking item in the selection phase (see the attachmentStatMaxBytes comment).
    totalBytes: z.number().int().nonnegative().max(PROTOCOL_V4_LIMITS.attachmentStatMaxBytes),
    mtimeMs: z.number().finite().optional(),
  })
  .strict();
export type V4ConversationAttachmentStatResult = z.infer<
  typeof v4ConversationAttachmentStatResultSchema
>;

/** Construct the conversation topic key (the dual of parseConversationTopic). */
export function conversationTopic(sessionId: string): string {
  return `conversation/${sessionId}`;
}

/** Parse the conversation topic key ("conversation/<sessionId>"). */
export function parseConversationTopic(topic: string): string | null {
  if (!topic.startsWith("conversation/")) return null;
  const sessionId = topic.slice("conversation/".length);
  return sessionId.length > 0 ? sessionId : null;
}
