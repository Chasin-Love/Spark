import { Emitter, type Event } from "@spark/rpc";
import { ESTIMATED_TOKEN_CHAR_DIVISOR, calculateOutputTps } from "@spark/shared";
import {
  GENERATION_STREAMING_PUSH_INTERVAL_MS,
  type GenerationMetrics,
  type WorkspaceRef,
} from "@spark/shared/extension-host";
import type {
  ConversationTelemetryInput,
  ModelRequestMetricsFact,
} from "@spark/shared/zcode-protocol-v4";
import type { ISparkAgentService } from "#src/spark-agent/sparkAgent.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import {
  createWorkspaceSubscriptions,
  type WorkbenchState,
} from "#src/extensions/workbenchState.js";

// Generation rate (docs/plugins/extension-host.md section 10): the Window Host is the only aggregation point.
// - Streaming estimate: stream.chunk character count / divisor constant / time since this request's first chunk, pushed at most every 500ms per request.
// - Accurate value: the provider's output tokens of model.request.metrics / (durationMs - timeToFirstContentMs).
// - Only main-turn requests are counted; with no extension subscription nothing is aggregated.

/** The querySource of main-turn requests; side-path requests such as title generation, compact and sub-agents are not counted. */
const MAIN_TURN_QUERY_SOURCE = "main_turn";

interface StreamState {
  requestId: string;
  workspace: WorkspaceRef;
  model: { providerId: string; modelId: string };
  /** The time of this request's first chunk (the occurredAt recorded by the CLI). The firstChunk of stream.chunk is judged per part and cannot be used. */
  firstChunkAt?: number;
  chars: number;
  /** Local clock: the time of the last push, used for the 500ms per-request throttle. */
  lastPushAt: number;
}

export interface GenerationPump {
  readonly onDidGenerate: Event<GenerationMetrics>;
  dispose(): void;
}

export function createGenerationPump(deps: {
  agent: Pick<
    ISparkAgentService,
    "onDynamicConversationTelemetryFact" | "onDynamicModelRequestMetrics"
  >;
  workbench: WorkbenchState;
  logger: Pick<ServiceLogger, "debug" | "info">;
  now?: () => number;
}): GenerationPump {
  const now = deps.now ?? Date.now;
  /** stream.chunk carries no requestId: record the main-turn request currently in progress per session (from model.request.status). */
  const streams = new Map<string, StreamState>();

  const handleFact = (workspace: WorkspaceRef, fact: ConversationTelemetryInput) => {
    if (fact.kind === "model.request.status") {
      const current = streams.get(fact.sessionId);
      if (fact.status === "model_request_started") {
        if (fact.querySource === MAIN_TURN_QUERY_SOURCE) {
          streams.set(fact.sessionId, {
            requestId: fact.requestId,
            workspace,
            model: { providerId: fact.providerId, modelId: fact.modelId },
            chars: 0,
            lastPushAt: Number.NEGATIVE_INFINITY,
          });
        }
        return;
      }
      if (current?.requestId !== fact.requestId) return;
      if (fact.status === "model_retry_scheduled") {
        // A retry streams from the start: the first chunk time and character count are void.
        delete current.firstChunkAt;
        current.chars = 0;
        return;
      }
      if (fact.status === "model_request_completed" || fact.status === "model_request_failed") {
        streams.delete(fact.sessionId);
      }
      return;
    }
    if (fact.kind !== "stream.chunk" || fact.parentToolCallId) return;
    const stream = streams.get(fact.sessionId);
    if (!stream) return;
    stream.firstChunkAt ??= fact.occurredAt;
    stream.chars += fact.chunkLength;
    const elapsedMs = fact.occurredAt - stream.firstChunkAt;
    // A replayed or batch-arriving stream may arrive at the same instant: with no elapsed time there is no rate.
    if (elapsedMs <= 0) return;
    const pushedAt = now();
    if (pushedAt - stream.lastPushAt < GENERATION_STREAMING_PUSH_INTERVAL_MS) return;
    stream.lastPushAt = pushedAt;
    const outputTokensPerSecond = (stream.chars / ESTIMATED_TOKEN_CHAR_DIVISOR / elapsedMs) * 1000;
    emitter.fire({
      sessionId: fact.sessionId,
      workspace: stream.workspace,
      requestId: stream.requestId,
      model: stream.model,
      phase: "streaming",
      outputTokensPerSecond,
    });
    // At most 2 per second per request, the same order of magnitude as the message stream: log at debug only.
    deps.logger.debug(
      undefined,
      `generation streaming sessionId=${fact.sessionId} requestId=${stream.requestId} tps=${outputTokensPerSecond.toFixed(2)}`,
    );
  };

  const handleMetrics = (workspace: WorkspaceRef, fact: ModelRequestMetricsFact) => {
    if (fact.querySource !== MAIN_TURN_QUERY_SOURCE) return;
    if (streams.get(fact.sessionId)?.requestId === fact.requestId) streams.delete(fact.sessionId);
    const firstContentMs = fact.timeToFirstContentMs;
    // The same definition as the developer tools panel: generation duration = durationMs - timeToFirstContentMs, and an accurate value exists only when both are present and the former is larger.
    const generationMs =
      firstContentMs !== undefined && fact.durationMs > firstContentMs
        ? fact.durationMs - firstContentMs
        : null;
    const outputTokensPerSecond = calculateOutputTps(fact.outputTokens, generationMs);
    if (outputTokensPerSecond === null) return;
    emitter.fire({
      sessionId: fact.sessionId,
      workspace,
      requestId: fact.requestId,
      model: { providerId: fact.providerId, modelId: fact.modelId },
      phase: "final",
      outputTokensPerSecond,
      ...(fact.outputTokens !== undefined ? { outputTokens: fact.outputTokens } : {}),
      ...(firstContentMs !== undefined ? { timeToFirstTokenMs: firstContentMs } : {}),
    });
    deps.logger.debug(
      undefined,
      `generation final sessionId=${fact.sessionId} requestId=${fact.requestId} tps=${outputTokensPerSecond.toFixed(2)}`,
    );
  };

  const telemetry = createWorkspaceSubscriptions(
    (workspace) => deps.agent.onDynamicConversationTelemetryFact(workspace),
    handleFact,
    (workspaceKey) => deps.logger.info(undefined, `generation pump subscribed ${workspaceKey}`),
  );
  const metrics = createWorkspaceSubscriptions(
    (workspace) => deps.agent.onDynamicModelRequestMetrics?.(workspace),
    handleMetrics,
  );
  let active = false;
  const sync = () => {
    const workspaces = deps.workbench.workspaces();
    telemetry.sync(workspaces);
    metrics.sync(workspaces);
  };
  const emitter = new Emitter<GenerationMetrics>({
    // When no extension subscribes to models.onDidGenerate, no aggregation is done.
    onWillAddFirstListener: () => {
      active = true;
      sync();
      deps.logger.info(undefined, `generation pump started workspaces=${telemetry.size()}`);
    },
    onDidRemoveLastListener: () => {
      active = false;
      telemetry.disposeAll();
      metrics.disposeAll();
      streams.clear();
      deps.logger.info(undefined, "generation pump stopped");
    },
  });
  const reportSubscription = deps.workbench.onDidChangeReport(() => {
    if (active) sync();
  });

  return {
    onDidGenerate: emitter.event,
    dispose() {
      reportSubscription.dispose();
      telemetry.disposeAll();
      metrics.disposeAll();
      streams.clear();
      emitter.dispose();
    },
  };
}
