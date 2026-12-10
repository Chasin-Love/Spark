import type { SessionLifecycleSnapshot } from "@spark/shared";
import { sendWithConversationDelayE2E } from "@/v4/conversationTransportDelayE2E.js";
import { getLocalTtftObserver } from "@/v4/telemetry/local-ttft/contract.js";
import { calibrateLocalTtftClock, localTtftNow } from "@spark/shared";
/* oxlint-disable eslint(max-lines) -- the transport keeps upload, chunked reads and the runtime lifecycle within the same host boundary. */
// The desktop/host implementation of ConversationTransport: bridges to the v4 forwarding surface of ISparkAgentService
// (dependency injection principle -- the data layer is unaware of host details,
// and when web connects directly to the ws relay just swap in a different implementation).
import type { ISparkAgentService } from "@spark/services";
import {
  conversationTopicFrameSchema,
  PROTOCOL_V4_LIMITS,
  parseConversationTopic,
  TopicWireFrameAssembler,
  type CommandAck,
  type CommandEnvelope,
  type CommandsQueryParams,
  type CommandsQueryResult,
  type ConversationTopicFrame,
  type ConversationTopicWireCandidate,
  type ConversationResyncParams,
  type SubscribeParams,
  type TopicFrameDeliveryKind,
  type V4AttachmentPutParams,
  type V4AttachmentPutResult,
  type V4ConversationFileChangesParams,
  type V4ConversationFileChangesResult,
  type V4ConversationFileRewindPreviewParams,
  type V4ConversationFileRewindPreviewResult,
  type V4ConversationPlansParams,
  type V4ConversationPlansResult,
  type V4ConversationRowsRangeParams,
  type V4ConversationRowsRangeResult,
  type V4ConversationSubscribeResult,
  type V4ConversationResyncResult,
} from "@spark/shared/forge-protocol-v4";
import type { ConversationTransport } from "@/v4/transport.js";
import { ensureAgentV4ConnectionHandshake } from "@/v4/agentV4ConnectionHandshake.js";
import { createWorkflowRunTransportMethods } from "@/v4/agentConversationTransportWorkflowRuns.js";
import { createAckActivationBarrier } from "@/v4/ackActivationBarrier.js";
import { createTopicWireDecoder } from "@/v4/topicWireDecoder.js";
import { logger } from "@/logger.js";
import {
  uploadAttachmentTransaction,
  type AttachmentUploadOptions,
} from "@/v4/attachmentUploadTransaction.js";

export interface AgentConversationTransportTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  /** Desktop local media protocol URL; not injected for Web/remote, so chunked reads are kept. */
  createLocalMediaPreviewUrl?: (path: string) => string;
}

type ConversationV4AgentService = Pick<
  ISparkAgentService,
  | "subscribeConversationV4"
  | "resyncConversationV4"
  | "helloConversationV4"
  | "initializeConversationV4"
  | "unsubscribeConversationV4"
  | "sendConversationCommandV4"
  | "queryConversationCommandsV4"
  | "conversationRowsRangeV4"
  | "conversationPlansV4"
  | "conversationWorkflowRunEventsV4"
  | "conversationWorkflowRunsV4"
  | "conversationWorkflowRunArtifactsV4"
  | "conversationWorkflowRunArtifactDataV4"
  | "conversationWorkflowRunArtifactReadV4"
  | "conversationWorkflowRunWorkspaceV4"
  | "conversationWorkflowRunNodeResultV4"
  | "conversationFileChangesV4"
  | "conversationFileRewindPreviewV4"
  | "attachmentBeginV4"
  | "attachmentChunkV4"
  | "attachmentCommitV4"
  | "attachmentAbortV4"
  | "attachmentPreviewSourceV4"
  | "attachmentReadV4"
  | "getSessionLifecycle"
  | "onDynamicSessionLifecycle"
  | "onDynamicConversationFrame"
  | "onDynamicLocalTtftFacts"
  | "onAgentRuntimeRestarted"
> &
  Partial<Pick<ISparkAgentService, "onAgentRuntimeLifecycle">>;

/**
 * The v4 conversation transport surface on one host connection (= one workspace).
 * connectionId is filled in by the host side; here only workspace location and frame listener lifecycle are handled.
 */
export function createAgentConversationTransport(
  agentService: ConversationV4AgentService,
  target: AgentConversationTransportTarget,
): ConversationTransport {
  const workspace = {
    workspacePath: target.workspacePath,
    ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
  };
  let calibrationFlight: Promise<void> | undefined;
  const calibrate = () => {
    const observer = getLocalTtftObserver();
    if (
      target.workspaceIdentity?.trim() ||
      !observer?.needsCalibration(target.workspacePath) ||
      calibrationFlight
    )
      return;
    const start = localTtftNow();
    calibrationFlight = agentService
      .queryConversationCommandsV4({
        ...workspace,
        commands: [{ sessionId: null, commandId: `ttft-clock-${crypto.randomUUID()}` }],
        clock: true,
      })
      .then((result) => {
        const clock = result.clock && calibrateLocalTtftClock(start, localTtftNow(), result.clock);
        if (clock) observer.calibrate(target.workspacePath, clock);
      })
      .catch(() => {})
      .finally(() => {
        calibrationFlight = undefined;
      });
  };
  const ensureHandshake = async () => {
    const hello = await ensureAgentV4ConnectionHandshake(agentService);
    calibrate();
    return hello;
  };
  const listeners = new Set<
    (frame: ConversationTopicFrame, context?: { deliveryKind: TopicFrameDeliveryKind }) => void
  >();
  const faultListeners = new Set<
    (fault: {
      topic: string;
      subscriptionId: string;
      reasonCode?: string;
      deliveryKind?: TopicFrameDeliveryKind;
    }) => void
  >();
  const runtimeRestartListeners = new Set<
    Parameters<ConversationTransport["onRuntimeRestart"]>[0]
  >();
  const runtimeLifecycleListeners = new Set<(state: "available" | "unavailable") => void>();
  const decoder = createTopicWireDecoder(
    new TopicWireFrameAssembler(conversationTopicFrameSchema),
    (frame: ConversationTopicFrame, deliveryKind) => {
      try {
        if (!target.workspaceIdentity?.trim()) {
          getLocalTtftObserver()?.receive(target.workspacePath, frame, deliveryKind);
          // Bug reason: calibration was refreshed only incidentally in ensureHandshake, and during queueing/slow-send waits there are no transport calls,
          // so by the first output the calibration had passed its 60-second validity and the cross-process phase was dropped entirely. Refresh an expired calibration when a content frame arrives.
          calibrate();
        }
      } catch (error) {
        logger.debug("[local-ttft] observation failed", { error });
      }
      for (const listener of listeners) listener(frame, { deliveryKind });
    },
    (fault) => {
      for (const listener of faultListeners) listener(fault);
    },
  );
  const barrier = createAckActivationBarrier<ConversationTopicWireCandidate>((wire) => {
    decoder.accept(wire);
  });
  const topicBySubscriptionId = new Map<string, string>();
  let ttftUpstream: { dispose(): void } | undefined;
  let upstream: { dispose(): void } | null = null;
  let runtimeRestartUpstream: { dispose(): void } | null = null;
  let runtimeLifecycleUpstream: { dispose(): void } | null = null;
  let runtimeGeneration = 0;
  const sessionGenerations = new Map<string, number>();
  const sessionLifecycleListeners = new Set<(snapshot: SessionLifecycleSnapshot) => void>();
  let sessionLifecycleUpstream: { dispose(): void } | null = null;
  const targetWorkspaceKey = target.workspaceIdentity?.trim() || target.workspacePath;
  const lifecycleContext = {
    workspaceKey: targetWorkspaceKey,
    workspacePath: target.workspacePath,
    ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
  };

  // Bug reason: if the upstream callback is created inside onX(listener), it shares scope with the unsubscribe closure,
  // and after Set.delete the first listener and its closed store are still retained. Upstream creation captures only the transport itself.
  const attachSessionLifecycleUpstream = () => {
    sessionLifecycleUpstream ??= agentService.onDynamicSessionLifecycle(workspace)((snapshot) => {
      if (snapshot.state === "stopping") {
        const topic = `conversation/${snapshot.sessionId}`;
        sessionGenerations.set(topic, (sessionGenerations.get(topic) ?? 0) + 1);
        for (const [id, subscriptionTopic] of topicBySubscriptionId) {
          if (subscriptionTopic !== topic) continue;
          barrier.forget(id);
          decoder.discard(topic, id);
          topicBySubscriptionId.delete(id);
        }
      }
      for (const callback of sessionLifecycleListeners) callback(snapshot);
    });
  };
  const attachFrameUpstream = () => {
    if (!upstream) {
      if (!target.workspaceIdentity?.trim())
        ttftUpstream = agentService.onDynamicLocalTtftFacts?.(workspace)((facts) => {
          try {
            getLocalTtftObserver()?.checkpoint(target.workspacePath, facts);
            // The CLI sends checkpoints at admitted/execution/each preparation stage: when a queued input starts executing,
            // a fresh calibration within 60 seconds is available before the first output, with no extra timer or protocol.
            calibrate();
          } catch (error) {
            logger.debug("[local-ttft] checkpoint failed", { error });
          }
        });
      upstream = agentService.onDynamicConversationFrame(workspace)((frame) =>
        barrier.accept(frame),
      );
      logger.lifecycle.info("v4 conversation frame upstream attached", {
        ...lifecycleContext,
        event: "v4.conversation.frames.upstream_attached",
        listenerCount: listeners.size,
        module: "ui.v4.conversation_transport",
        runtimeGeneration,
        status: "completed",
      });
    }
  };
  const attachRuntimeRestartUpstream = () => {
    runtimeRestartUpstream ??= agentService.onAgentRuntimeRestarted((event) => {
      if (event.workspaceKey !== targetWorkspaceKey) return;
      if (!target.workspaceIdentity?.trim())
        getLocalTtftObserver()?.interrupt(target.workspacePath);
      runtimeGeneration += 1;
      // A runtime generation can reuse subId/ordinal; ownership and the assembler must be invalidated atomically.
      barrier.clear();
      decoder.clear();
      topicBySubscriptionId.clear();
      for (const restartListener of runtimeRestartListeners) restartListener("runtimeRestart");
    });
  };
  const attachRuntimeLifecycleUpstream = () => {
    runtimeLifecycleUpstream ??=
      agentService.onAgentRuntimeLifecycle?.((event) => {
        if (event.workspaceKey !== targetWorkspaceKey) return;
        if (event.state === "unavailable" && !target.workspaceIdentity?.trim())
          getLocalTtftObserver()?.interrupt(target.workspacePath);
        // Only forward, without touching runtimeGeneration/barrier/decoder/topicBySubscriptionId: that is
        // the semantics of onRuntimeRestart (the new runtime exists and can be safely resubscribed). On unavailable
        // the old CLI is dead and no more frames will arrive, while incrementing generation early would misjudge the ownership of the
        // later restart. available and restart arrive at the same moment, and cleanup is done by that path.
        for (const lifecycleListener of runtimeLifecycleListeners) {
          lifecycleListener(event.state);
        }
      }) ?? null;
  };

  const decodeBase64Chunk = (value: string): Uint8Array => {
    const decoded = atob(value);
    const bytes = new Uint8Array(decoded.length);
    for (let index = 0; index < decoded.length; index += 1) {
      bytes[index] = decoded.charCodeAt(index);
    }
    return bytes;
  };
  return {
    getSessionLifecycle(sessionId) {
      return agentService.getSessionLifecycle({ ...workspace, sessionId });
    },
    onSessionLifecycle(listener) {
      sessionLifecycleListeners.add(listener);
      attachSessionLifecycleUpstream();
      return () => {
        sessionLifecycleListeners.delete(listener);
        if (sessionLifecycleListeners.size === 0) {
          sessionLifecycleUpstream?.dispose();
          sessionLifecycleUpstream = null;
        }
      };
    },
    async subscribe(params: SubscribeParams): Promise<V4ConversationSubscribeResult> {
      const sessionId = parseConversationTopic(params.topic);
      if (!sessionId) {
        return Promise.reject(new Error(`Unsupported v4 topic: ${params.topic}`));
      }
      const startedAt = Date.now();
      logger.lifecycle.info("v4 conversation subscription started", {
        ...lifecycleContext,
        event: "v4.conversation.subscribe.started",
        module: "ui.v4.conversation_transport",
        runtimeGeneration,
        sessionId,
        status: "started",
        topic: params.topic,
      });
      let pending: ReturnType<typeof barrier.begin> | undefined;
      try {
        await ensureHandshake();
        pending = barrier.begin(params.topic);
        const subscribeRuntimeGeneration = runtimeGeneration;
        const subscribeSessionGeneration = sessionGenerations.get(params.topic) ?? 0;
        const result = await agentService.subscribeConversationV4({
          ...workspace,
          sessionId,
          ...(params.base ? { base: params.base } : {}),
          ...(params.visibility ? { visibility: params.visibility } : {}),
          ...(params.retryInitialization
            ? { retryInitialization: params.retryInitialization }
            : {}),
        });
        if (
          subscribeRuntimeGeneration !== runtimeGeneration ||
          subscribeSessionGeneration !== (sessionGenerations.get(params.topic) ?? 0)
        ) {
          // A late ACK from an old runtime may reuse the new runtime's subId; here only the
          // local pending may be dropped, and the same-named subscription must not be blindly unsubscribed on the new runtime.
          barrier.cancel(pending);
          logger.lifecycle.warn("v4 conversation subscription ACK became stale", {
            ...lifecycleContext,
            durationMs: Date.now() - startedAt,
            event: "v4.conversation.subscribe.stale_ack",
            module: "ui.v4.conversation_transport",
            runtimeGeneration,
            sessionId,
            status: "failed",
            topic: params.topic,
          });
          throw new Error("fault.subscription.runtimeRestarted");
        }
        try {
          barrier.bind(pending, result.ack.subscriptionId);
        } catch (error) {
          // Once the physical batch overflows before the ACK it is already incomplete, and the host
          // subscription must be revoked and an explicit fault handed to the caller, and an activatable ACK must not be returned.
          try {
            await agentService.unsubscribeConversationV4({
              ...workspace,
              subscriptionId: result.ack.subscriptionId,
            });
          } catch (cleanupError) {
            logger.warn("[v4-conversation] failed to undo rejected subscription", cleanupError);
          }
          throw error;
        }
        topicBySubscriptionId.set(result.ack.subscriptionId, params.topic);
        logger.lifecycle.info("v4 conversation subscription acknowledged", {
          ...lifecycleContext,
          durationMs: Date.now() - startedAt,
          event: "v4.conversation.subscribe.acknowledged",
          module: "ui.v4.conversation_transport",
          runtimeGeneration,
          sessionId,
          status: "completed",
          subscriptionId: result.ack.subscriptionId,
          topic: params.topic,
        });
        return result;
      } catch (error) {
        if (pending) barrier.cancel(pending);
        logger.lifecycle.warn("v4 conversation subscription failed", {
          ...lifecycleContext,
          durationMs: Date.now() - startedAt,
          errorMessage: error instanceof Error ? error.message : String(error),
          event: "v4.conversation.subscribe.failed",
          module: "ui.v4.conversation_transport",
          runtimeGeneration,
          sessionId,
          status: "failed",
          topic: params.topic,
        });
        throw error;
      }
    },
    activate(subscriptionId: string): void {
      const activation = barrier.activate(subscriptionId);
      if (activation?.previousSubscriptionId) {
        decoder.discard(activation.topic, activation.previousSubscriptionId);
        topicBySubscriptionId.delete(activation.previousSubscriptionId);
      }
      logger.lifecycle.info("v4 conversation subscription activated", {
        ...lifecycleContext,
        event: "v4.conversation.subscribe.activated",
        module: "ui.v4.conversation_transport",
        runtimeGeneration,
        status: "completed",
        subscriptionId,
        ...(activation?.topic ? { topic: activation.topic } : {}),
      });
    },
    async resync(params: ConversationResyncParams): Promise<V4ConversationResyncResult> {
      await ensureHandshake();
      const topic = topicBySubscriptionId.get(params.subscriptionId);
      if (!topic) throw new Error("fault.subscription.notOwned");
      // The decoder fail-closed gate must be opened before the RPC; the assembler ordinal tombstone is still kept,
      // so a K+1 recovery arriving earlier than the Promise continuation within the same read can enter, while <=K is still dropped.
      decoder.recover(topic, params.subscriptionId);
      return agentService.resyncConversationV4({
        ...workspace,
        subscriptionId: params.subscriptionId,
        base: params.base,
        ...(params.forceSnapshot !== undefined ? { forceSnapshot: params.forceSnapshot } : {}),
      });
    },
    async unsubscribe(subscriptionId: string): Promise<void> {
      // Release local ownership first; even when the old service proxy's handshake/RPC has already failed, frames must not keep being delivered.
      const startedAt = Date.now();
      barrier.forget(subscriptionId);
      const subscriptionTopic = topicBySubscriptionId.get(subscriptionId);
      topicBySubscriptionId.delete(subscriptionId);
      if (subscriptionTopic) decoder.discard(subscriptionTopic, subscriptionId);
      logger.lifecycle.info("v4 conversation unsubscription started", {
        ...lifecycleContext,
        event: "v4.conversation.unsubscribe.started",
        module: "ui.v4.conversation_transport",
        runtimeGeneration,
        status: "started",
        subscriptionId,
        ...(subscriptionTopic ? { topic: subscriptionTopic } : {}),
      });
      try {
        await ensureHandshake();
        await agentService.unsubscribeConversationV4({
          ...workspace,
          subscriptionId,
        });
        logger.lifecycle.info("v4 conversation unsubscription completed", {
          ...lifecycleContext,
          durationMs: Date.now() - startedAt,
          event: "v4.conversation.unsubscribe.completed",
          module: "ui.v4.conversation_transport",
          runtimeGeneration,
          status: "completed",
          subscriptionId,
          ...(subscriptionTopic ? { topic: subscriptionTopic } : {}),
        });
      } catch (error) {
        logger.lifecycle.warn("v4 conversation unsubscription failed", {
          ...lifecycleContext,
          durationMs: Date.now() - startedAt,
          errorMessage: error instanceof Error ? error.message : String(error),
          event: "v4.conversation.unsubscribe.failed",
          module: "ui.v4.conversation_transport",
          runtimeGeneration,
          status: "failed",
          subscriptionId,
          ...(subscriptionTopic ? { topic: subscriptionTopic } : {}),
        });
        throw error;
      }
    },
    async sendCommand(
      envelope: CommandEnvelope,
      context?: { projectId?: string | null },
    ): Promise<CommandAck> {
      const hello = await ensureHandshake();
      const payload = envelope.payload as {
        planEnabled?: boolean;
        config?: { planEnabled?: boolean };
        firstInput?: { planEnabled?: boolean };
        genUiContext?: unknown[];
      };
      // An old Host strips unknown fields; yolo + Plan must not be wrongly sent as full-access execution.
      if (
        hello.capabilities.independentPlanState !== true &&
        (payload.planEnabled || payload.config?.planEnabled || payload.firstInput?.planEnabled)
      ) {
        throw new Error("proto.independentPlanUnsupported");
      }
      // An old Host may strip unknown fields first, and the execution side check cannot recover the state already lost.
      if (
        envelope.type === "sendText" &&
        payload.genUiContext?.length &&
        hello.capabilities.genUiContext !== true
      ) {
        throw new Error("proto.genUiContextUnsupported");
      }
      return sendWithConversationDelayE2E(envelope, () =>
        agentService.sendConversationCommandV4({ ...workspace, ...context, envelope }),
      );
    },
    async queryCommands(params: CommandsQueryParams): Promise<CommandsQueryResult> {
      await ensureHandshake();
      return agentService.queryConversationCommandsV4({
        ...workspace,
        commands: params.commands,
      });
    },
    async rowsRange(params: V4ConversationRowsRangeParams): Promise<V4ConversationRowsRangeResult> {
      await ensureHandshake();
      return agentService.conversationRowsRangeV4({
        ...workspace,
        sessionId: params.sessionId,
        ...(params.beforeRowId !== undefined ? { beforeRowId: params.beforeRowId } : {}),
        limit: params.limit,
      });
    },
    async plans(params: V4ConversationPlansParams): Promise<V4ConversationPlansResult> {
      await ensureHandshake();
      return agentService.conversationPlansV4({
        ...workspace,
        sessionId: params.sessionId,
      });
    },
    // The two read-only queries of the dwf journal are split into agentConversationTransportWorkflowRuns.ts (max-lines boundary).
    ...createWorkflowRunTransportMethods({ agentService, ensureHandshake, workspace }),
    async fileChanges(
      params: V4ConversationFileChangesParams,
    ): Promise<V4ConversationFileChangesResult> {
      await ensureHandshake();
      return agentService.conversationFileChangesV4({
        ...workspace,
        sessionId: params.sessionId,
        target: params.target,
        baseRevision: params.baseRevision,
        baseLogEpoch: params.baseLogEpoch,
      });
    },
    async fileRewindPreview(
      params: V4ConversationFileRewindPreviewParams,
    ): Promise<V4ConversationFileRewindPreviewResult> {
      await ensureHandshake();
      return agentService.conversationFileRewindPreviewV4({
        ...workspace,
        sessionId: params.sessionId,
        target: params.target,
        baseRevision: params.baseRevision,
        baseLogEpoch: params.baseLogEpoch,
      });
    },
    async attachmentPut(
      params: V4AttachmentPutParams,
      options?: AttachmentUploadOptions,
    ): Promise<V4AttachmentPutResult> {
      await ensureHandshake();
      return uploadAttachmentTransaction(agentService, workspace, params, options);
    },
    async attachmentRead(params) {
      params.signal?.throwIfAborted();
      await ensureHandshake();
      params.signal?.throwIfAborted();
      if (target.createLocalMediaPreviewUrl && params.mediaType?.startsWith("video/")) {
        const source = await agentService.attachmentPreviewSourceV4({
          ...workspace,
          sessionId: params.sessionId,
          ref: params.ref,
          ...(params.target ? { target: params.target } : {}),
          ...(params.attachmentIndex !== undefined
            ? { attachmentIndex: params.attachmentIndex }
            : {}),
        });
        params.signal?.throwIfAborted();
        if (source.kind === "local_path") {
          return {
            url: target.createLocalMediaPreviewUrl(source.path),
            mediaType: source.mediaType,
          };
        }
      }
      const chunks: Uint8Array[] = [];
      let offset = 0;
      let totalBytes: number | null = null;
      let mediaType: string | null = null;

      for (let chunkIndex = 0; ; chunkIndex += 1) {
        params.signal?.throwIfAborted();
        // Sent video reads once misused the upload transaction's 64-chunk limit, so videos over 20MiB could not be previewed.
        if (chunkIndex >= PROTOCOL_V4_LIMITS.attachmentPreviewMaxChunks) {
          throw new Error("fault.attachment.previewTooManyChunks");
        }
        const result = await agentService.attachmentReadV4({
          ...workspace,
          sessionId: params.sessionId,
          ref: params.ref,
          ...(params.target ? { target: params.target } : {}),
          ...(params.attachmentIndex !== undefined
            ? { attachmentIndex: params.attachmentIndex }
            : {}),
          offset,
          limit: PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes,
        });
        // The old request-id guard only ignored late results, and after the Dialog closed it would still keep fetching
        // up to 30MiB of video. The high-level read owns cancellation semantics, and stops immediately after each in-flight chunk returns.
        params.signal?.throwIfAborted();
        totalBytes ??= result.totalBytes;
        mediaType ??= result.mediaType;
        if (result.totalBytes !== totalBytes || result.mediaType !== mediaType) {
          throw new Error("fault.attachment.previewChangedDuringRead");
        }
        const chunk = decodeBase64Chunk(result.dataBase64);
        const nextOffset = offset + chunk.byteLength;
        if (nextOffset > totalBytes) {
          throw new Error("fault.attachment.previewSizeMismatch");
        }
        if (result.nextOffset !== null && result.nextOffset !== nextOffset) {
          throw new Error("fault.attachment.previewOffsetMismatch");
        }
        chunks.push(chunk);
        if (result.nextOffset === null) {
          if (nextOffset !== totalBytes) {
            throw new Error("fault.attachment.previewTruncated");
          }
          params.signal?.throwIfAborted();
          const bytes = new Uint8Array(totalBytes);
          let writeOffset = 0;
          for (const part of chunks) {
            bytes.set(part, writeOffset);
            writeOffset += part.byteLength;
          }
          return { bytes, mediaType };
        }
        if (chunk.byteLength === 0) {
          throw new Error("fault.attachment.previewEmptyChunk");
        }
        offset = result.nextOffset;
      }
    },
    async attachmentReadRange(params) {
      params.signal?.throwIfAborted();
      await ensureHandshake();
      params.signal?.throwIfAborted();
      const result = await agentService.attachmentReadV4({
        ...workspace,
        sessionId: params.sessionId,
        ref: params.ref,
        ...(params.target ? { target: params.target } : {}),
        ...(params.attachmentIndex !== undefined
          ? { attachmentIndex: params.attachmentIndex }
          : {}),
        offset: params.offset,
        limit: params.limit,
      });
      params.signal?.throwIfAborted();
      return {
        bytes: decodeBase64Chunk(result.dataBase64),
        mediaType: result.mediaType,
        totalBytes: result.totalBytes,
        nextOffset: result.nextOffset,
      };
    },
    onFrame(
      listener: (
        frame: ConversationTopicFrame,
        context?: { deliveryKind: TopicFrameDeliveryKind },
      ) => void,
    ): () => void {
      listeners.add(listener);
      attachFrameUpstream();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          upstream?.dispose();
          ttftUpstream?.dispose();
          ttftUpstream = undefined;
          upstream = null;
          logger.lifecycle.info("v4 conversation frame upstream detached", {
            ...lifecycleContext,
            event: "v4.conversation.frames.upstream_detached",
            listenerCount: 0,
            module: "ui.v4.conversation_transport",
            runtimeGeneration,
            status: "completed",
          });
        }
      };
    },
    onAssemblyFault(listener) {
      faultListeners.add(listener);
      return () => faultListeners.delete(listener);
    },
    onRuntimeRestart(listener) {
      runtimeRestartListeners.add(listener);
      attachRuntimeRestartUpstream();
      return () => {
        runtimeRestartListeners.delete(listener);
        if (runtimeRestartListeners.size === 0) {
          runtimeRestartUpstream?.dispose();
          runtimeRestartUpstream = null;
        }
      };
    },
    ...(agentService.onAgentRuntimeLifecycle
      ? {
          onRuntimeLifecycle(listener: (state: "available" | "unavailable") => void) {
            runtimeLifecycleListeners.add(listener);
            attachRuntimeLifecycleUpstream();
            return () => {
              runtimeLifecycleListeners.delete(listener);
              if (runtimeLifecycleListeners.size === 0) {
                runtimeLifecycleUpstream?.dispose();
                runtimeLifecycleUpstream = null;
              }
            };
          },
        }
      : {}),
  };
}
